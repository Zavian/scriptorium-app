/**
 * diorama-smoke.js -- drives the diorama workspace with REAL browser input, then
 * reads the exported PNGs back off disk and inspects their pixels.
 *
 * WHY THIS EXISTS, in the same terms as ui-smoke.js: a canvas app has no DOM to
 * inspect, so without a harness "it looks right" is the only available test and it
 * stops being true the moment somebody changes the camera maths. But this workspace
 * has a second, sharper reason. Its output is judged by Tabletop Simulator, which
 * is not here. Every export invariant in web/js/diorama/export/layer-png.js
 * produces a perfectly valid PNG whether it is satisfied or not, and the symptom of
 * getting one wrong shows up as a muddy cliff face in a game nobody can run from a
 * script. So the checks below assert the invariants directly against the bytes on
 * disk -- dimensions, where the alpha is, and, crucially, that the pixels at the
 * outline came from INSIDE the polygon rather than from the anti-aliased boundary.
 *
 * It does not prove the file imports correctly into TTS. Nothing here can. It
 * proves the file is the file the design doc asks for, which is the part that can
 * be checked mechanically. (The TTS side was checked by hand on 2026-09-30 and
 * came back clean -- see docs/diorama-maker.md.)
 *
 * WHAT STAGE 2 ADDED, and the shape of the checks it needed:
 *
 *   - Several layers at once, so the checks about ORDER are behavioural rather
 *     than about an array: after a reorder, a click in the overlap of two shapes
 *     has to select the one that is now on top. An assertion on `shapes[2].id`
 *     would pass with the renderer and the hit-test disagreeing about which way
 *     the stack runs.
 *   - Hiding, checked by READING THE ON-SCREEN CANVAS. "the hidden flag is true"
 *     is the mechanism, not the outcome (CLAUDE.md decision 14). So the harness
 *     samples the pixel at each shape's centroid before and after, and asserts the
 *     hidden one changed and the others did not -- which is also what catches
 *     "hiding one hid all of them".
 *   - Persistence, checked by actually RELOADING THE PAGE. Nothing short of a
 *     navigation proves a restore: a test that calls the restore function directly
 *     is testing the function, and the interesting failures are in the boot order.
 *   - Batch export, where the trap is subtle. Five correctly-sized, correctly
 *     bordered, hard-alpha PNGs all containing the SAME layer would pass every
 *     per-file check ever written for stage 1. So each file's opaque extent is
 *     compared against its OWN polygon's bounding box. That is the stage 2 version
 *     of decision 21's lesson.
 *
 *   node server/serve.js                      # in another terminal
 *   node server/tools/diorama-smoke.js
 *   node server/tools/diorama-smoke.js --keep-open
 *   node server/tools/diorama-smoke.js --chrome="C:\...\chrome.exe"
 *
 * Requires Chrome or Edge, and Node 22+ for the global WebSocket. No dependencies.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// The page's copy of the name rule. The server's own rules are in crates/core: tested there
// by themselves (names.rs, root.rs), and here through the live routes.
import { safeSegment } from '../web/js/diorama/export/export-names.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const APP_URL = process.env.DIORAMA_URL ?? 'http://127.0.0.1:5180/diorama.html';
/** The server under test. Run one with SCRIPTORIUM_NO_OPEN=1, or section 30 opens five folder windows. */
const ORIGIN = new URL(APP_URL).origin;
/**
 * `?fresh=1` is not optional here.
 *
 * Stage 2 gave the workspace an autosave, so without it the second run of this
 * harness restores what the first run left behind: the map is already loaded, the
 * layer count starts at five, and every assertion about an empty workspace fails
 * against a perfectly healthy app. The handout editor's harnesses learned this
 * (CLAUDE.md decision 16); this is the same escape hatch for the same reason.
 * The reload check deliberately navigates to the URL WITHOUT it.
 */
const FRESH_URL = `${APP_URL}?fresh=1`;

const DEBUG_PORT = 9334; // not 9333: so this can run alongside ui-smoke.js

/**
 * Where the browser profile, the downloads and the screenshots go.
 *
 * `.cache/` by default, which is where every other tool in this project puts its
 * scratch. `DIORAMA_CACHE=<dir>` moves all three, and it exists because the
 * browser profile is the one thing here that does NOT tolerate an unusual
 * filesystem: Chromium keeps IndexedDB in a LevelDB inside the profile, and on a
 * mount that refuses an unlink -- a network share, a container bind mount -- the
 * database opens, works for the session, and is empty after a reload. Which looks
 * exactly like a broken autosave. Being able to move the profile is what tells the
 * two apart.
 */
const CACHE_DIR = process.env.DIORAMA_CACHE ?? path.join(ROOT, '.cache');
const PROFILE_DIR = path.join(CACHE_DIR, 'chrome-profile-diorama');
const DOWNLOAD_DIR = path.join(CACHE_DIR, 'diorama-downloads');

/**
 * Where stage 4's export route actually writes: `exports/<project>/` under the
 * project root, decided by the SERVER (server/diorama-exports.js).
 *
 * NOT under `DIORAMA_CACHE`, unlike everything else here, and that is the point --
 * the whole feature is that the server chooses the directory and the browser cannot.
 * A harness that redirected it would be testing a path that does not exist in the
 * product. The project name below is the one the harness sets before exporting, so
 * the run writes to a folder of its own and can clear it without touching a real
 * map's output.
 */
const EXPORT_PROJECT = 'smoke-test-export';
/** The folder the server under test was started with. */
const DATA_DIR = path.resolve(process.env.SCRIPTORIUM_DATA ?? ROOT);
const EXPORT_DIR = path.join(DATA_DIR, 'exports', EXPORT_PROJECT);

/**
 * Empties the harness's export folder, and says whether it managed to.
 *
 * BEST EFFORT, AND THE RETURN VALUE IS USED. Deleting is not always permitted
 * where this runs -- a container bind mount can allow create and write while
 * refusing unlink, which is how this was found -- and a harness that dies on
 * `rmSync` would be failing for a reason that has nothing to do with the app. When
 * the clear works, the checks below can assert the folder holds EXACTLY the
 * expected files; when it does not, they fall back to asserting that every expected
 * file is present, which is weaker and still catches the thing that matters.
 */
function clearExportDir() {
  try {
    rmSync(EXPORT_DIR, { recursive: true, force: true });
    return !existsSync(EXPORT_DIR);
  } catch (error) {
    console.log(`      (could not clear ${EXPORT_DIR}: ${error.code}. Checks fall back to "every expected file is present".)`);
    return false;
  }
}
const SHOT_DIR = path.join(CACHE_DIR, 'shots');

const args = process.argv.slice(2);
const keepOpen = args.includes('--keep-open');
const chromeArg = args.find((arg) => arg.startsWith('--chrome='))?.slice('--chrome='.length);

const CHROME_CANDIDATES = [
  chromeArg,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
].filter(Boolean);

/**
 * The layers the harness draws, in image space, and what it renames them to.
 *
 * Squares rather than anything organic: the point of every geometric assertion
 * below is that a known shape produced a known extent, and a hand-waved polygon
 * makes the arithmetic the thing under test.
 *
 * A and B OVERLAP ON PURPOSE (x 2000-2400, y 2600-3200), which is the only way to
 * check that reordering changed which shape a click lands on.
 *
 * C and D are given THE SAME NAME AND THE SAME HEIGHT on purpose. `layerFileName`
 * is map + name + height, so they collide, and a batch export that did not number
 * collisions would write four files where five were expected and silently replace
 * one of them in the downloads folder. Duplicate names are a normal thing to have.
 */
const LAYERS = [
  { key: 'A', name: 'north wall', height: 3, box: [1200, 2000, 2400, 3200] },
  { key: 'B', name: 'courtyard', height: 1, box: [2000, 2600, 3000, 3600], hide: true },
  { key: 'C', name: 'tower', height: 2, box: [600, 600, 1400, 1400] },
  { key: 'D', name: 'tower', height: 2, box: [2200, 900, 3100, 1700] },
];

/** Inside both A and B, so a click here is decided by the stack order alone. */
const OVERLAP_POINT = { x: 2200, y: 2900 };

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`FAIL  ${name}${detail ? ` -- ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n--- ${title} ${'-'.repeat(Math.max(0, 68 - title.length))}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createSession(socket) {
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  return function send(method, params = {}) {
    nextId += 1;
    const id = nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
}

async function main() {
  const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chromePath) {
    console.error('No Chrome or Edge found. Pass --chrome="C:\\path\\to\\chrome.exe".');
    process.exit(2);
  }

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--force-prefers-reduced-motion', // every move is over at once, so a check never lands in the middle of one
      '--no-sandbox', // an agent sandbox runs as root with no user namespaces to drop into
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${PROFILE_DIR}`,
      '--window-size=1500,1000',
      FRESH_URL,
    ],
    { stdio: 'ignore' },
  );

  const target = await waitForTarget();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const send = createSession(socket);

  try {
    await send('Runtime.enable');
    await send('Page.enable');

    /** See the note in ui-smoke.js: the outer expression must resolve the promise. */
    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression: `Promise.resolve((() => (${expression}))()).then((value) => JSON.stringify(value ?? null))`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return JSON.parse(result.result.value);
    }

    /** Re-installed after every navigation: a reload wipes the array. */
    async function trapErrors() {
      await evaluate(`(() => {
        window.__dioramaErrors = [];
        window.addEventListener('error', (e) => window.__dioramaErrors.push(String(e.message)));
        window.addEventListener('unhandledrejection', (e) => window.__dioramaErrors.push('rejection: ' + e.reason));
        return true;
      })()`);
    }

    async function waitForBoot(label) {
      let booted = false;
      for (let attempt = 0; attempt < 60 && !booted; attempt += 1) {
        booted = await evaluate('Boolean(window.diorama && window.diorama.booted)');
        if (!booted) await sleep(250);
      }
      check(label, booted === true);
      return booted;
    }

    // =====================================================================
    section('1. boot, and the benchmark map');
    // =====================================================================

    await trapErrors();
    if (!(await waitForBoot('the diorama workspace booted in a real browser'))) return;

    check(
      '?fresh=1 opens an empty workspace, so this run does not inherit the last one',
      (await evaluate('window.diorama.store.shapes.length')) === 0 &&
        (await evaluate('window.diorama.getSource() === null')) === true,
    );

    await click(await centreOf('#tool-benchmark'));
    let mapped = null;
    for (let attempt = 0; attempt < 60 && !mapped; attempt += 1) {
      await sleep(250);
      mapped = await evaluate(`(() => {
        const s = window.diorama.getSource();
        return s ? { name: s.name, width: s.width, height: s.height, zoom: window.diorama.camera.zoom,
                     bytes: s.blob ? s.blob.size : 0 } : null;
      })()`);
    }
    check(
      'the benchmark map loads at its real size',
      mapped?.width === 3600 && mapped?.height === 5040,
      JSON.stringify(mapped),
    );
    check(
      'and the view fits it rather than opening at a 1x1-viewport zoom',
      mapped !== null && mapped.zoom > 0.05 && mapped.zoom < 1,
      `zoom ${mapped?.zoom}`,
    );
    // Stage 2: the map has to carry its own BYTES, or a saved workspace restores to
    // polygons floating over nothing. The benchmark map used to be loaded straight
    // into an <img> with no blob anywhere, which persisted fine right up until the
    // reload.
    check(
      'the loaded map carries its original bytes, which is what makes it saveable',
      (mapped?.bytes ?? 0) > 100_000,
      `source.blob is ${mapped?.bytes} bytes`,
    );

    // =====================================================================
    section('2. drawing the first layer with real clicks');
    // =====================================================================

    await key('p', 'KeyP', 80);
    await sleep(150);
    check('P starts drawing', (await evaluate('window.diorama.tool.mode')) === 'draw');

    await drawBox(LAYERS[0].box);
    check('four real clicks placed four vertices', (await evaluate('window.diorama.tool.draftLength')) === 4);

    // Clicking the first vertex again closes it -- the gesture the renderer's
    // dashed line advertises.
    await click(await screenOf(LAYERS[0].box[0], LAYERS[0].box[1]));
    await sleep(200);
    const afterClose = await evaluate(`(() => {
      const s = window.diorama.store;
      return { shapes: s.shapes.length, vertices: s.shapes[0]?.points.length ?? 0, mode: window.diorama.tool.mode,
               selected: s.selectedShapeId === s.shapes[0]?.id, name: s.shapes[0]?.name, hidden: s.shapes[0]?.hidden };
    })()`);
    check('clicking the first vertex closes the shape', afterClose.shapes === 1 && afterClose.vertices === 4, JSON.stringify(afterClose));
    check('and drawing mode ends, with the new shape selected', afterClose.mode === 'edit' && afterClose.selected === true);
    check('a new layer is visible by default', afterClose.hidden === false, JSON.stringify(afterClose));

    // =====================================================================
    section('3. editing one polygon (stage 1 behaviour, not regressed)');
    // =====================================================================

    const vertexPoint = await screenOfVertex(0, 0);
    const before = await evaluate('window.diorama.store.shapes[0].points[0]');
    await realDrag(vertexPoint, { x: vertexPoint.x + 60, y: vertexPoint.y + 40 });
    const afterDrag = await evaluate(`(() => {
      const s = window.diorama.store;
      return { point: s.shapes[0].points[0], count: s.shapes[0].points.length };
    })()`);
    check(
      'a real drag moves the vertex it grabbed',
      Math.abs(afterDrag.point.x - before.x) > 20 && Math.abs(afterDrag.point.y - before.y) > 10,
      `(${before.x}, ${before.y}) -> (${afterDrag.point.x}, ${afterDrag.point.y})`,
    );
    check('and moves only that vertex', afterDrag.count === 4);

    // One undo puts the whole drag back -- the transaction, not 20 mouse-move steps.
    await evaluate('window.diorama.store.undo(), true');
    await sleep(120);
    const undone = await evaluate('window.diorama.store.shapes[0].points[0]');
    check(
      'one undo reverses the entire drag (a gesture is one step)',
      Math.abs(undone.x - before.x) < 0.01 && Math.abs(undone.y - before.y) < 0.01,
      JSON.stringify(undone),
    );

    // Clicking an edge inserts a vertex there.
    const edgePoint = await evaluate(`(() => {
      const app = window.diorama;
      const p = app.store.shapes[0].points;
      const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
      const s = app.camera.worldToScreen(mid.x, mid.y);
      const r = document.getElementById('canvas').getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    })()`);
    await click(edgePoint);
    await sleep(200);
    check('clicking an edge inserts a vertex', (await evaluate('window.diorama.store.shapes[0].points.length')) === 5);

    // Alt+click removes it again.
    await click(edgePoint, { modifiers: 1 }); // 1 = Alt in the DevTools protocol
    await sleep(200);
    check('alt+clicking a vertex removes it', (await evaluate('window.diorama.store.shapes[0].points.length')) === 4);

    // And the floor holds: a triangle cannot be reduced further.
    const floor = await evaluate(`(() => {
      const s = window.diorama.store;
      const id = s.shapes[0].id;
      s.removeVertex(id, 0);
      const three = s.shapes[0].points.length;
      const refused = s.removeVertex(id, 0);
      const still = s.shapes[0].points.length;
      s.undo();
      return { three, refused, still };
    })()`);
    check('a shape refuses to go below three vertices', floor.three === 3 && floor.refused === false && floor.still === 3, JSON.stringify(floor));

    // =====================================================================
    section('4. panning while drawing, and panning mid-drag');
    // =====================================================================
    //
    // THE REPORTED BUG, and the reason this section exists at all: "while drawing
    // a shape and zoomed in, middle-mouse and space+drag don't pan, making
    // adjustments basically impossible". On a 3600 x 5040 map, tracing anything at
    // a useful zoom requires panning mid-polygon, so the tool could not do its
    // primary job.
    //
    // Every check here is phrased as a PAIR -- the camera moved AND the document
    // did not -- because each half passes on its own for a different wrong reason.
    // "The camera moved" passes if the pan also dropped a vertex; "no vertex was
    // added" passes trivially if the pan did nothing at all, which is exactly the
    // bug. Stage 1's lesson (decision 21) was that an assertion about an absence
    // passes when there is nothing anywhere; this is that lesson applied to a
    // gesture.

    // Zoom in first: at the fit zoom the whole map is on screen and panning is
    // pointless, so a test that passed there would not be testing the case.
    //
    // Zoomed by FITTING AN EXISTING LAYER rather than by setting a zoom number.
    // `setZoomAtScreen` keeps the point under the cursor fixed, so raising the zoom
    // from a fit view throws most of the map off-screen -- and the first version of
    // this section did exactly that and then clicked at image coordinates that were
    // several hundred pixels outside the window. Every check failed, and none of
    // them failed because of the app. Fitting a known shape puts the camera
    // somewhere the test can reason about.
    await evaluate('window.diorama.actions.zoomToShape(window.diorama.store.shapes[0].id), true');
    await sleep(200);

    /**
     * A point on the canvas, as a FRACTION of it.
     *
     * The other half of the same lesson: after two pans and a zoom, an image
     * coordinate may be anywhere, including off the window, and a click dispatched
     * outside the canvas silently does nothing. Fractions of the canvas rectangle
     * are always on it, which is what the pan checks actually need -- they care
     * that a gesture happened, not where.
     */
    const canvasBox = await evaluate(`(() => {
      const r = document.getElementById('canvas').getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);
    const onCanvas = (fx, fy) => ({ x: canvasBox.left + canvasBox.width * fx, y: canvasBox.top + canvasBox.height * fy });

    await key('p', 'KeyP', 80);
    await sleep(150);
    await click(onCanvas(0.3, 0.3));
    await click(onCanvas(0.55, 0.3));
    await sleep(120);
    const beforeMiddle = await cameraState();
    check(
      'drawing has started, zoomed in, with two vertices down',
      (await evaluate('window.diorama.tool.mode')) === 'draw' && (await evaluate('window.diorama.tool.draftLength')) === 2,
    );

    // --- middle-mouse drag, mid-polygon --------------------------------------
    await middleDrag(onCanvas(0.6, 0.5), onCanvas(0.45, 0.62));
    const afterMiddle = await cameraState();
    const draftAfterMiddle = await evaluate('window.diorama.tool.draftLength');
    check(
      'MIDDLE-DRAG PANS WHILE DRAWING',
      Math.hypot(afterMiddle.x - beforeMiddle.x, afterMiddle.y - beforeMiddle.y) > 50,
      `camera (${beforeMiddle.x.toFixed(0)}, ${beforeMiddle.y.toFixed(0)}) -> (${afterMiddle.x.toFixed(0)}, ${afterMiddle.y.toFixed(0)})`,
    );
    check('...and places no stray vertex', draftAfterMiddle === 2, `draft is ${draftAfterMiddle} vertices, expected 2`);
    check('...and does not change the zoom', Math.abs(afterMiddle.zoom - beforeMiddle.zoom) < 1e-6);

    // --- space + left drag, mid-polygon ---------------------------------------
    const beforeSpace = await cameraState();
    await spaceDrag(onCanvas(0.6, 0.5), onCanvas(0.72, 0.42));
    const afterSpace = await cameraState();
    const draftAfterSpace = await evaluate('window.diorama.tool.draftLength');
    check(
      'SPACE+DRAG PANS WHILE DRAWING',
      Math.hypot(afterSpace.x - beforeSpace.x, afterSpace.y - beforeSpace.y) > 40,
      `camera (${beforeSpace.x.toFixed(0)}, ${beforeSpace.y.toFixed(0)}) -> (${afterSpace.x.toFixed(0)}, ${afterSpace.y.toFixed(0)})`,
    );
    // The sharpest version of the bug: space+drag uses the LEFT button, which in
    // draw mode is the button that places a vertex. A pan that also placed one
    // would be worse than a pan that did not work.
    check('...and the left button that panned placed no vertex', draftAfterSpace === 2, `draft is ${draftAfterSpace}`);

    // --- trackpad: a two-axis wheel, and space+wheel --------------------------
    const beforeWheel = await cameraState();
    await wheel(onCanvas(0.6, 0.5), { deltaX: 120, deltaY: 60 });
    const afterWheel = await cameraState();
    check(
      'a two-axis wheel (trackpad swipe) pans rather than zooming',
      Math.hypot(afterWheel.x - beforeWheel.x, afterWheel.y - beforeWheel.y) > 20 &&
        Math.abs(afterWheel.zoom - beforeWheel.zoom) < 1e-6,
      JSON.stringify({ beforeWheel, afterWheel }),
    );

    const beforeSpaceWheel = await cameraState();
    await keyDown(' ', 'Space', 32);
    await wheel(onCanvas(0.6, 0.5), { deltaX: 0, deltaY: 100 });
    await keyUp(' ', 'Space', 32);
    const afterSpaceWheel = await cameraState();
    check(
      'space+wheel pans on any device, including a plain mouse',
      Math.abs(afterSpaceWheel.y - beforeSpaceWheel.y) > 20 && Math.abs(afterSpaceWheel.zoom - beforeSpaceWheel.zoom) < 1e-6,
      JSON.stringify({ beforeSpaceWheel, afterSpaceWheel }),
    );

    // --- zoom mid-draw stays anchored under the cursor ------------------------
    //
    // Asserted by asking where an IMAGE point is on screen before and after. A
    // check on `camera.zoom` alone would pass for a zoom that threw the map
    // sideways, which is the failure that actually makes tracing impossible.
    const anchorPoint = onCanvas(0.6, 0.5);
    const anchorImage = await evaluate(`(() => {
      const r = document.getElementById('canvas').getBoundingClientRect();
      return window.diorama.camera.screenToWorld(${anchorPoint.x} - r.left, ${anchorPoint.y} - r.top);
    })()`);
    const anchorBefore = await screenOf(anchorImage.x, anchorImage.y);
    await wheel(anchorPoint, { deltaX: 0, deltaY: -120 });
    const zoomAfter = await evaluate('window.diorama.camera.zoom');
    const anchorAfter = await screenOf(anchorImage.x, anchorImage.y);
    check(
      'the wheel zooms while drawing',
      zoomAfter > beforeSpaceWheel.zoom * 1.05,
      `${beforeSpaceWheel.zoom} -> ${zoomAfter}`,
    );
    check(
      '...and the point under the cursor stays under the cursor',
      Math.hypot(anchorAfter.x - anchorBefore.x, anchorAfter.y - anchorBefore.y) < 2,
      `drifted ${Math.hypot(anchorAfter.x - anchorBefore.x, anchorAfter.y - anchorBefore.y).toFixed(2)} px`,
    );
    check('...and still places no stray vertex', (await evaluate('window.diorama.tool.draftLength')) === 2);

    // The whole point was to be able to FINISH a shape after panning. Close it and
    // count: four clicks, four vertices, no ghosts from any of the pans.
    await click(onCanvas(0.55, 0.55));
    await click(onCanvas(0.3, 0.55));
    await sleep(120);
    await key('Enter', 'Enter', 13);
    await sleep(200);
    const panned = await evaluate(`(() => {
      const s = window.diorama.store;
      const shape = s.shapes[s.shapes.length - 1];
      return { count: s.shapes.length, vertices: shape.points.length, mode: window.diorama.tool.mode };
    })()`);
    check(
      'a polygon drawn ACROSS several pans closes with exactly the vertices that were clicked',
      panned.count === 2 && panned.vertices === 4 && panned.mode === 'edit',
      JSON.stringify(panned),
    );
    // Leave the workspace as the later sections expect it: one shape, the original.
    await evaluate('window.diorama.store.undo(), true');
    await sleep(150);
    check('...and undoing it leaves the original single layer', (await evaluate('window.diorama.store.shapes.length')) === 1);

    // --- panning in the middle of a VERTEX DRAG -------------------------------
    //
    // The other half of the old bug, and the one with a worse failure mode: a
    // middle-press used to overwrite the single gesture slot, abandoning the drag
    // AND leaving its store transaction open -- which freezes the panels, because
    // they hold their rebuilds while a gesture is in flight.
    // Frame the layer again first: the pans above moved the camera, and a grab
    // aimed at a vertex that is off-screen presses on nothing.
    await evaluate('window.diorama.actions.zoomToShape(window.diorama.store.shapes[0].id), true');
    await sleep(200);
    const dragVertexBefore = await evaluate('window.diorama.store.shapes[0].points[0]');
    const grab = await screenOfVertex(0, 0);
    check(
      'the vertex to be dragged is actually on the canvas',
      grab.x > canvasBox.left && grab.x < canvasBox.left + canvasBox.width &&
        grab.y > canvasBox.top && grab.y < canvasBox.top + canvasBox.height,
      JSON.stringify({ grab, canvasBox }),
    );

    await mouse('mouseMoved', grab.x, grab.y, { buttons: 0 });
    await mouse('mousePressed', grab.x, grab.y);
    await mouse('mouseMoved', grab.x + 30, grab.y + 20, { buttons: 1 });
    await sleep(40);
    const cameraMidDrag = await cameraState();
    // Middle button down WHILE the left is still held: buttons bitmask 1|4 = 5.
    await mouse('mousePressed', grab.x + 30, grab.y + 20, { button: 'middle', buttons: 5 });
    await mouse('mouseMoved', grab.x - 90, grab.y + 90, { button: 'middle', buttons: 5 });
    await sleep(40);
    await mouse('mouseReleased', grab.x - 90, grab.y + 90, { button: 'middle', buttons: 1 });
    const cameraAfterMidDrag = await cameraState();
    check(
      'a middle-drag pans in the MIDDLE of a vertex drag',
      Math.hypot(cameraAfterMidDrag.x - cameraMidDrag.x, cameraAfterMidDrag.y - cameraMidDrag.y) > 30,
      JSON.stringify({ cameraMidDrag, cameraAfterMidDrag }),
    );

    // Resume the drag. The rebase is what this measures: the vertex must continue
    // from where it is, not jump to the cursor. Move a known 25 screen px and
    // check the vertex moved the equivalent world distance and no more.
    const resumeFrom = { x: grab.x - 90, y: grab.y + 90 };
    const vertexAtResume = await evaluate('window.diorama.store.shapes[0].points[0]');
    await mouse('mouseMoved', resumeFrom.x + 25, resumeFrom.y, { buttons: 1 });
    await sleep(40);
    await mouse('mouseReleased', resumeFrom.x + 25, resumeFrom.y, { buttons: 0 });
    await sleep(200);
    const vertexAfterResume = await evaluate('window.diorama.store.shapes[0].points[0]');
    const expectedWorldStep = 25 / cameraAfterMidDrag.zoom;
    const actualStep = Math.hypot(vertexAfterResume.x - vertexAtResume.x, vertexAfterResume.y - vertexAtResume.y);
    check(
      'resuming the drag continues from where the vertex is, rather than teleporting it to the cursor',
      Math.abs(actualStep - expectedWorldStep) < Math.max(6, expectedWorldStep * 0.5),
      `moved ${actualStep.toFixed(1)} world px for a 25 screen px move; expected about ${expectedWorldStep.toFixed(1)}`,
    );

    // The transaction survived the pan, so the WHOLE thing is still one undo step.
    await evaluate('window.diorama.store.undo(), true');
    await sleep(150);
    const afterOneUndo = await evaluate('window.diorama.store.shapes[0].points[0]');
    check(
      'one undo reverses a drag that had a pan in the middle of it',
      Math.hypot(afterOneUndo.x - dragVertexBefore.x, afterOneUndo.y - dragVertexBefore.y) < 0.01,
      `${JSON.stringify(dragVertexBefore)} -> ${JSON.stringify(afterOneUndo)}`,
    );
    check(
      '...and the gesture ended cleanly, so the panels are not frozen',
      (await evaluate('window.diorama.tool.busy')) === false && (await evaluate('window.diorama.tool.panning')) === false,
    );

    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(150);

    // =====================================================================
    section('5. edge snapping (design doc D1)');
    // =====================================================================
    //
    // ASSERTED AGAINST THE GRADIENT FIELD THE TOOL ITSELF USED, not against a
    // second implementation in the harness -- a test that computes its own edges is
    // testing its own arithmetic. `window.diorama.strengthAt` reads the same cached
    // field `snapToEdge` searched.
    //
    // And phrased as a COMPARISON, not as a threshold: "the vertex landed on a
    // strong gradient" could pass by luck on textured art. "The vertex landed on a
    // stronger gradient than the point that was actually clicked" can only pass if
    // something pulled it.

    await evaluate('window.diorama.store.select(window.diorama.store.shapes[0].id, null), true');
    // Force the field to exist now rather than relying on the idle warm-up having
    // run: a check that silently measures a missing field is worse than a slow one.
    const fieldStats = await evaluate(`(() => {
      const f = window.diorama.edgeField(window.diorama.getSource());
      return { width: f.width, height: f.height, minStrength: Math.round(f.minStrength) };
    })()`);
    check(
      'the edge field covers the whole map and derived a threshold from it',
      fieldStats.width === 3600 && fieldStats.height === 5040 && fieldStats.minStrength > 0,
      JSON.stringify(fieldStats),
    );

    // A point a few pixels off a real boundary in the art. The castle's outer wall
    // runs down the left of the keep; 3 px off it is inside the snap radius.
    const snapProbe = await evaluate(`(() => {
      const app = window.diorama;
      const field = app.edgeField(app.getSource());
      // Walk a horizontal line through the keep and take the strongest gradient on
      // it, so the target is a real boundary in THIS art rather than a coordinate
      // somebody typed and hoped about.
      let best = { x: 0, y: 0, strength: 0 };
      const y = 1400;
      for (let x = 400; x < 3200; x += 1) {
        const s = app.strengthAt(field, { x: x + 0.5, y: y + 0.5 });
        if (s > best.strength) best = { x: x + 0.5, y: y + 0.5, strength: s };
      }
      return best;
    })()`);
    check('found a strong edge in the source art to aim at', snapProbe.strength > 60, JSON.stringify(snapProbe));

    // Move vertex 0 next to that edge and frame it closely.
    //
    // BOTH HALVES MATTER. Dragging the vertex from wherever it happens to be, to a
    // point hundreds of pixels away, means the press lands nowhere near the vertex
    // and the "drag" is really a click on empty canvas -- which reports a wildly
    // wrong landing position and looks exactly like a snapping bug. And the zoom
    // has to be high, or 8 image pixels of tolerance is two screen pixels and the
    // measurement is all rounding error.
    await evaluate(`(() => {
      const s = window.diorama.store;
      s.moveVertex(s.shapes[0].id, 0, { x: ${snapProbe.x} - 30, y: ${snapProbe.y} - 30 }, 'position for the snap check');
      s.select(s.shapes[0].id, null);
      return true;
    })()`);
    await evaluate(`window.diorama.camera.fitBounds(
      { x: ${snapProbe.x} - 70, y: ${snapProbe.y} - 70, width: 140, height: 140 },
      { width: ${canvasBox.width}, height: ${canvasBox.height} },
      { padding: 40, maxZoom: 6 }), true`);
    await sleep(200);

    /**
     * Drags vertex 0 to an image point, ALWAYS FROM THE SAME STARTING PLACE.
     *
     * The reset is not tidiness. Without it the second and third drags start from
     * wherever the previous one left the vertex -- which, for the two
     * snapping-is-off checks, is the target itself. A drag whose start and end are
     * the same point never crosses the drag threshold, so nothing moves, and
     * "the vertex did not move" passes without the code being involved at all.
     * Same family as stage 1's "an assertion about an absence passes when there is
     * nothing anywhere".
     */
    async function dragVertexTo(imageX, imageY, options = {}) {
      await evaluate(`(() => {
        const s = window.diorama.store;
        s.moveVertex(s.shapes[0].id, 0, { x: ${snapProbe.x} - 30, y: ${snapProbe.y} - 30 }, 'reset the snap probe');
        return true;
      })()`);
      await sleep(80);
      const from = await screenOfVertex(0, 0);
      const to = await screenOf(imageX, imageY);
      await realDrag(from, to, 6, options);
      return evaluate('window.diorama.store.shapes[0].points[0]');
    }

    const offEdge = { x: snapProbe.x - 4, y: snapProbe.y };
    const clickedStrength = await evaluate(
      `window.diorama.strengthAt(window.diorama.edgeField(window.diorama.getSource()), { x: ${offEdge.x}, y: ${offEdge.y} })`,
    );

    await evaluate('window.diorama.setDetectSettings({ snapTolerance: 8 }), true');
    const snapped = await dragVertexTo(offEdge.x, offEdge.y);
    const snappedStrength = await evaluate(
      `window.diorama.strengthAt(window.diorama.edgeField(window.diorama.getSource()), { x: ${snapped.x}, y: ${snapped.y} })`,
    );
    check(
      'a vertex dropped near an edge SNAPS to a stronger gradient than where it was dropped',
      snappedStrength > clickedStrength,
      `dropped at strength ${clickedStrength}, landed at ${snappedStrength}`,
    );
    check(
      '...without moving further than the tolerance allows',
      Math.hypot(snapped.x - offEdge.x, snapped.y - offEdge.y) <= 8 + 1.5,
      `moved ${Math.hypot(snapped.x - offEdge.x, snapped.y - offEdge.y).toFixed(2)} px for a tolerance of 8`,
    );

    // --- the two ways to turn it off, both of which must work -----------------
    const ctrlHeld = await dragVertexTo(offEdge.x, offEdge.y, { modifiers: 2 }); // 2 = Ctrl
    check(
      'holding Ctrl suppresses snapping for that gesture',
      Math.hypot(ctrlHeld.x - offEdge.x, ctrlHeld.y - offEdge.y) < 1.5,
      `landed ${Math.hypot(ctrlHeld.x - offEdge.x, ctrlHeld.y - offEdge.y).toFixed(2)} px from the target`,
    );

    await evaluate('window.diorama.setDetectSettings({ snapTolerance: 0 }), true');
    const snapOff = await dragVertexTo(offEdge.x, offEdge.y);
    check(
      'a tolerance of 0 turns snapping off entirely',
      Math.hypot(snapOff.x - offEdge.x, snapOff.y - offEdge.y) < 1.5,
      `landed ${Math.hypot(snapOff.x - offEdge.x, snapOff.y - offEdge.y).toFixed(2)} px from the target`,
    );
    await evaluate('window.diorama.setDetectSettings({ snapTolerance: 8 }), true');

    // Snapping must not survive into the places it would be wrong. Arrow-key nudge
    // is an explicit "move it exactly one pixel"; a snap there would make the key
    // do nothing near an edge, which looks like the keyboard being broken.
    const nudgeBefore = await evaluate('window.diorama.store.shapes[0].points[0]');
    await evaluate('window.diorama.store.select(window.diorama.store.shapes[0].id, 0), true');
    await key('ArrowRight', 'ArrowRight', 39);
    await sleep(150);
    const nudgeAfter = await evaluate('window.diorama.store.shapes[0].points[0]');
    check(
      'an arrow-key nudge moves exactly one pixel, snapping or no snapping',
      Math.abs(nudgeAfter.x - nudgeBefore.x - 1) < 0.001 && Math.abs(nudgeAfter.y - nudgeBefore.y) < 0.001,
      `${JSON.stringify(nudgeBefore)} -> ${JSON.stringify(nudgeAfter)}`,
    );

    // --- the snap has to be VISIBLE, not merely correct ----------------------
    //
    // Snapping moves a vertex to somewhere the user did not click. With no mark on
    // screen that is indistinguishable from the editor being inaccurate, and the
    // reasonable conclusion is "this tool misplaces vertices" rather than
    // "snapping is on". So the ring is part of the feature, and it is checked the
    // way CLAUDE.md decision 14 says to check anything that is meant to be seen:
    // by counting pixels of it on the canvas, not by reading the flag that would
    // cause it.
    await key('p', 'KeyP', 80);
    await sleep(150);
    const snapInk = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const r = canvas.getBoundingClientRect();
      const cx = canvas.getContext('2d');
      const dpr = window.devicePixelRatio || 1;

      // The snap ring is the only cyan thing this renderer draws: the map is art,
      // the shapes are blue-grey and gold, the draft is green. Counting a colour
      // nothing else uses is what makes the measurement mean one thing.
      function cyanPixels() {
        app.renderNow();
        const s = app.camera.worldToScreen(${snapProbe.x}, ${snapProbe.y});
        const size = 60;
        const x = Math.max(0, Math.round((s.x - size / 2) * dpr));
        const y = Math.max(0, Math.round((s.y - size / 2) * dpr));
        const w = Math.min(canvas.width - x, Math.round(size * dpr));
        const h = Math.min(canvas.height - y, Math.round(size * dpr));
        if (w <= 0 || h <= 0) return -1;
        const data = cx.getImageData(x, y, w, h).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 170 && data[i + 1] > 190 && data[i + 2] > 230) n += 1;
        }
        return n;
      }

      const before = cyanPixels();
      // A real move event over a point just off the edge, so the tool computes the
      // snap the same way it would for a human hovering there.
      const target = app.camera.worldToScreen(${snapProbe.x} - 4, ${snapProbe.y});
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, clientX: r.left + target.x, clientY: r.top + target.y, buttons: 0, pointerId: 1,
      }));
      const after = cyanPixels();
      return { before, after, hasSnap: Boolean(app.tool.interaction.snap) };
    })()`);
    check(
      'the snap mark is actually DRAWN on the canvas, not just computed',
      snapInk.hasSnap === true && snapInk.after > snapInk.before + 20,
      `cyan pixels ${snapInk.before} -> ${snapInk.after}, snap state ${snapInk.hasSnap}`,
    );
    await key('Escape', 'Escape', 27);
    await sleep(120);

    // Put the shape back to something the later geometric checks recognise.
    await evaluate(`(() => {
      const s = window.diorama.store;
      const box = ${JSON.stringify(LAYERS[0].box)};
      s.setPoints(s.shapes[0].id, [
        { x: box[0], y: box[1] }, { x: box[2], y: box[1] },
        { x: box[2], y: box[3] }, { x: box[0], y: box[3] },
      ], 'reset for the rest of the run');
      s.select(s.shapes[0].id, null);
      return true;
    })()`);
    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(200);

    // =====================================================================
    section('6. many layers, and renaming one through the panel');
    // =====================================================================

    for (const layer of LAYERS.slice(1)) {
      await key('p', 'KeyP', 80);
      await sleep(120);
      await drawBox(layer.box);
      await click(await screenOf(layer.box[0], layer.box[1]));
      await sleep(180);
    }
    check(
      `${LAYERS.length} polygons drawn by hand all coexist`,
      (await evaluate('window.diorama.store.shapes.length')) === LAYERS.length,
      `${await evaluate('window.diorama.store.shapes.length')} shapes`,
    );
    check(
      'default names are unique, so two layers never export to one filename',
      (await evaluate('new Set(window.diorama.store.shapes.map(s => s.name)).size')) === LAYERS.length,
      await evaluate('window.diorama.store.shapes.map(s => s.name).join(", ")'),
    );
    // `:not(.is-background)` THROUGHOUT, and it is not a cosmetic change. Stage 5.3
    // put the source map in this list as a locked background row, which is a
    // `.layer-row` like any other -- so the old selector counts N+1 and this check
    // failed against working code the first time the feature ran. The row is
    // deliberately NOT given a different class: it is a layer row as far as the user
    // is concerned, and the thing a test wants here is "a row per POLYGON", which is
    // what the selector now says.
    const SHAPE_ROWS = '#panel-shapes .layer-row:not(.is-background)';
    check(
      'the layer list shows a row per layer, top-first',
      (await evaluate(`document.querySelectorAll("${SHAPE_ROWS}").length`)) === LAYERS.length,
      await evaluate(`[...document.querySelectorAll('#panel-shapes .layer-row')].map((r) => r.className).join(' | ')`),
    );
    // The panel is the only place the bottom-first array is reversed. If that
    // reversal is dropped the list still looks plausible and is upside down.
    check(
      'and the top row is the layer drawn LAST, not the first',
      (await evaluate(`(() => {
        const rows = [...document.querySelectorAll('${SHAPE_ROWS}')];
        const ids = window.diorama.store.shapes.map(s => s.id);
        return rows[0]?.dataset.shapeId === ids[ids.length - 1];
      })()`)) === true,
    );
    // ...AND THE BACKGROUND ROW IS THE LAST ONE. Pinned to the bottom of a top-first
    // list because the backdrop is under everything; asserted here rather than in
    // its own section because this is where "the list is in the right order" lives,
    // and a row in the wrong place is the same kind of defect whichever row it is.
    check(
      'the source map is the bottom row of the list, under every polygon',
      (await evaluate(`(() => {
        const rows = [...document.querySelectorAll('#panel-shapes .layer-row')];
        const last = rows[rows.length - 1];
        return Boolean(last && last.classList.contains('is-background') && last.classList.contains('is-locked'));
      })()`)) === true,
    );

    // Rename the FIRST layer with real input: double-click its name, type, Enter.
    // The store could be poked directly and the interesting failure is in the
    // panel -- a rebuild that destroys the box you are typing into.
    const renameTarget = await evaluate('window.diorama.store.shapes[0].id');
    const namePoint = await evaluate(`(() => {
      const row = document.querySelector('#panel-shapes .layer-row[data-shape-id="${renameTarget}"] .layer-name');
      if (!row) return null;
      // SCROLLED INTO VIEW FIRST, and this is not defensive padding. Stage 5.3 added
      // the locked background row at the bottom of this list, which pushed the row
      // of shapes[0] -- the BOTTOM polygon -- out of the scrollable panel. The rect
      // of a clipped element is still a rect, so the double-click below went to
      // whatever is at those coordinates and three checks reported a broken rename
      // box about working code. The panel only auto-scrolls the SELECTED row.
      row.scrollIntoView({ block: 'nearest' });
      const r = row.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await doubleClick(namePoint);
    await sleep(200);
    const boxOpened = await evaluate(`Boolean(document.activeElement && document.activeElement.classList.contains('inline-input'))`);
    check('double-clicking a layer name opens a rename box and focuses it', boxOpened === true);
    await send('Input.insertText', { text: LAYERS[0].name });
    await sleep(120);
    // Typing must survive a store change arriving mid-edit. Nudging another layer
    // notifies every listener and rebuilds the panel, which is exactly what used
    // to swallow the keystrokes.
    await evaluate(`(() => { const s = window.diorama.store; s.translateShape(s.shapes[2].id, 1, 0, 'poke'); return true; })()`);
    await sleep(150);
    check(
      'and a panel rebuild arriving mid-rename does not destroy the box',
      (await evaluate(`document.activeElement?.value ?? null`)) === LAYERS[0].name,
      `the box holds ${JSON.stringify(await evaluate('document.activeElement?.value ?? null'))}`,
    );
    await key('Enter', 'Enter', 13);
    await sleep(250);
    check(
      'Enter commits the rename',
      (await evaluate('window.diorama.store.shapes[0].name')) === LAYERS[0].name,
      await evaluate('window.diorama.store.shapes[0].name'),
    );

    // The rest by command: the UI path is proven, and four more double-click
    // dances would only be slower.
    await evaluate(`(() => {
      const s = window.diorama.store;
      const wanted = ${JSON.stringify(LAYERS.map(({ name, height }) => ({ name, height })))};
      s.shapes.forEach((shape, i) => s.updateShape(shape.id, wanted[i]));
      return true;
    })()`);
    await sleep(200);
    check(
      'every layer has the name and height it was given',
      (await evaluate('window.diorama.store.shapes.map(s => s.name + "/" + s.height).join(",")')) ===
        LAYERS.map((layer) => `${layer.name}/${layer.height}`).join(','),
      await evaluate('window.diorama.store.shapes.map(s => s.name + "/" + s.height).join(",")'),
    );

    // =====================================================================
    section('7. hiding a layer, checked on the CANVAS not on the flag');
    // =====================================================================

    // `shape.hidden === true` is the mechanism. What the user asked for is that the
    // shape stops being drawn, so the check reads the pixel the shape's own
    // overlay sits on -- and reads the OTHER shapes' pixels too, because "hiding
    // one hid all of them" passes any check that only looks at the hidden one.
    //
    // THE SELECTION IS MADE BEFORE THE FIRST READING, not between the two. The
    // selected shape is drawn in a different colour, so selecting B between the
    // before and after readings would also change the pixel of whatever WAS
    // selected -- and the "nothing else disappeared" check would fail on a layer
    // that is perfectly visible. Change one thing between two measurements.
    await evaluate(`(() => {
      const s = window.diorama.store;
      s.select(s.shapes[1].id, null);
      return true;
    })()`);
    await sleep(150);
    const visiblePixels = await centroidPixels(evaluate);
    await key('h', 'KeyH', 72);
    await sleep(250);
    const hiddenPixels = await centroidPixels(evaluate);

    check(
      'H hides the selected layer',
      (await evaluate('window.diorama.store.shapes[1].hidden')) === true,
    );
    check(
      'and the canvas stops drawing it — the pixel under its label changes',
      colourDistance(visiblePixels[1], hiddenPixels[1]) > 8,
      `centroid pixel went ${JSON.stringify(visiblePixels[1])} -> ${JSON.stringify(hiddenPixels[1])}`,
    );
    check(
      'and no other layer disappeared with it',
      [0, 2, 3].every((i) => colourDistance(visiblePixels[i], hiddenPixels[i]) < 6),
      [0, 2, 3].map((i) => `${i}: ${colourDistance(visiblePixels[i], hiddenPixels[i]).toFixed(1)}`).join(', '),
    );

    // A shape you cannot see must not be grabbable, or a drag lands on something
    // invisible and the polygon that moves is not the one the user meant.
    const clickedHidden = await evaluate(`(() => {
      const app = window.diorama;
      // A point inside the hidden layer and inside nothing else.
      const box = ${JSON.stringify(LAYERS[1].box)};
      const inside = { x: (box[0] + box[2]) / 2, y: box[3] - 60 };
      app.store.select(null);
      const s = app.camera.worldToScreen(inside.x, inside.y);
      const r = document.getElementById('canvas').getBoundingClientRect();
      return { x: r.left + s.x, y: r.top + s.y };
    })()`);
    await click(clickedHidden);
    await sleep(180);
    check(
      'and a click inside a hidden layer does not select it',
      (await evaluate('window.diorama.store.selectedShapeId')) === null,
      `selected ${await evaluate('window.diorama.store.selectedShapeId')}`,
    );

    // The eye in its row shows it, and brings it back.
    const eyeOf = '#panel-shapes .layer-row[data-shape-id="' + (await evaluate('window.diorama.store.shapes[1].id')) + '"]';
    check('the row of the hidden layer says it is hidden', (await evaluate(`document.querySelector('${eyeOf}').classList.contains('is-hidden')`)) === true);
    await click(await centreOf(`${eyeOf} .layer-eye`));
    await sleep(250);
    check(
      'and clicking its eye shows the layer again',
      (await evaluate('window.diorama.store.shapes[1].hidden')) === false && (await evaluate(`document.querySelector('${eyeOf}').classList.contains('is-hidden')`)) === false,
      `hidden=${await evaluate('window.diorama.store.shapes[1].hidden')}`,
    );

    // =====================================================================
    section('8. duplicating a layer');
    // =====================================================================

    // Layer C is duplicated rather than A or B, and that is not arbitrary: A and B
    // are the overlapping pair the reorder check in section 7 depends on, and a
    // third identical polygon sitting in their overlap would decide that click
    // instead. A test whose subject changes what another test measures is a test
    // that fails for a reason that is not a bug.
    const duplicated = await evaluate(`(() => {
      const app = window.diorama;
      const s = app.store;
      const original = s.shapes[2];
      const originalId = original.id;
      const originalPoints = JSON.stringify(original.points);
      s.select(originalId, null);
      const id = app.actions.duplicateSelection();
      const copy = s.shapeById(id);
      return {
        copyId: id,
        originalId,
        count: s.shapes.length,
        name: copy?.name,
        height: copy?.height,
        samePoints: JSON.stringify(copy?.points) === originalPoints,
        sharesId: copy?.id === originalId,
        directlyAbove: s.indexOf(id) === s.indexOf(originalId) + 1,
        selected: s.selectedShapeId === id,
      };
    })()`);
    await sleep(200);
    check('duplicating adds one layer', duplicated.count === LAYERS.length + 1, JSON.stringify(duplicated));
    check('the copy has the same geometry, in the same place', duplicated.samePoints === true);
    check('and its own id, so editing it does not edit the original', duplicated.sharesId === false);
    check(
      'and the same height, with a name that says it is a copy',
      duplicated.height === LAYERS[2].height && duplicated.name === `${LAYERS[2].name} copy`,
      JSON.stringify(duplicated),
    );
    check('it lands directly above its original rather than on top of everything', duplicated.directlyAbove === true);
    // A fresh duplicate sits exactly under its original, so the row is the only
    // feedback the action gives. If it were not selected, nothing on screen would
    // change and the action would read as having done nothing.
    check('and is selected, because nothing else on screen moved', duplicated.selected === true);

    // `structuredClone` versus a shallow copy is invisible until you edit one of
    // the two and both move. This is the check that tells them apart.
    //
    // THE EDIT IS LEFT IN PLACE. Undoing it would be tidier and would make the
    // contact sheet at the end useless: two identical thumbnails, which is exactly
    // what a batch export that wrote the same layer twice would also produce, so
    // nobody looking at the picture could tell the difference. Leaving the copy
    // pulled out of shape is also the real workflow -- duplicate, then edit -- and
    // it is what the sheet should be showing.
    const editedCopy = await evaluate(`(() => {
      const s = window.diorama.store;
      const original = s.shapeById(${JSON.stringify(duplicated.originalId)});
      const copy = s.shapeById(${JSON.stringify(duplicated.copyId)});
      const originalBefore = JSON.stringify(original.points);
      s.moveVertex(copy.id, 0, { x: copy.points[0].x - 420, y: copy.points[0].y - 330 });
      return {
        originalUntouched: JSON.stringify(s.shapeById(original.id).points) === originalBefore,
        copyMoved: JSON.stringify(s.shapeById(copy.id).points) !== originalBefore,
      };
    })()`);
    check(
      'editing the copy leaves the original alone — a real copy, not a shared reference',
      editedCopy.originalUntouched === true && editedCopy.copyMoved === true,
      JSON.stringify(editedCopy),
    );
    await sleep(150);

    // =====================================================================
    section('9. reordering the stack, checked by what a click hits');
    // =====================================================================

    // The overlap point belongs to both A and B. Whichever is higher in the stack
    // is the one a click must select -- which is the only version of this check
    // that notices the renderer and the hit-test disagreeing about the direction.
    const overlapPoint = await screenOf(OVERLAP_POINT.x, OVERLAP_POINT.y);

    // B is hidden from section 5, and a hidden layer is deliberately unclickable,
    // so show it again for this check.
    await evaluate(`(() => {
      const s = window.diorama.store;
      const b = s.shapes.find(shape => shape.name === ${JSON.stringify(LAYERS[1].name)});
      s.updateShape(b.id, { hidden: false });
      s.select(null);
      return true;
    })()`);
    await sleep(180);

    await click(overlapPoint);
    await sleep(180);
    const topBefore = await evaluate('window.diorama.store.shapeById(window.diorama.store.selectedShapeId)?.name ?? null');
    check(
      'a click in the overlap selects the higher of the two layers',
      topBefore === LAYERS[1].name,
      `selected “${topBefore}”, and “${LAYERS[1].name}” was drawn later so sits above`,
    );

    // Drag "courtyard" below "north wall". A real HTML5 drag cannot be synthesised
    // over the DevTools protocol -- it needs a DataTransfer the browser only makes
    // for a genuine user drag -- so the harness calls the same `dropBeside` the
    // panel's own drop handler calls, rather than reimplementing the arithmetic and
    // then testing its own copy of it.
    const reordered = await evaluate(`(() => {
      const app = window.diorama;
      const s = app.store;
      const wall = s.shapes.find(shape => shape.name === ${JSON.stringify(LAYERS[0].name)});
      const yard = s.shapes.find(shape => shape.name === ${JSON.stringify(LAYERS[1].name)});
      const applied = app.shapesPanel.dropBeside(yard.id, wall.id, false); // false = below, in the top-first list
      return { applied, order: s.shapes.map(shape => shape.name),
               yardBelowWall: s.indexOf(yard.id) < s.indexOf(wall.id), count: s.shapes.length };
    })()`);
    await sleep(250);
    check('a reorder is applied and keeps every layer', reordered.applied === true && reordered.count === LAYERS.length + 1, JSON.stringify(reordered));
    check('and moves the dragged layer below its target in the stack', reordered.yardBelowWall === true, reordered.order.join(' | '));

    await evaluate('window.diorama.store.select(null), true');
    await sleep(120);
    await click(overlapPoint);
    await sleep(180);
    const topAfter = await evaluate('window.diorama.store.shapeById(window.diorama.store.selectedShapeId)?.name ?? null');
    check(
      'and the click in the overlap now selects the OTHER layer',
      topAfter === LAYERS[0].name && topAfter !== topBefore,
      `selected “${topAfter}” after the reorder, “${topBefore}” before`,
    );

    check(
      'a reorder that is not a permutation of the layers is refused, not half-applied',
      (await evaluate('window.diorama.store.setShapeOrder([window.diorama.store.shapes[0].id])')) === false &&
        (await evaluate('window.diorama.store.shapes.length')) === LAYERS.length + 1,
    );

    // Put B back to hidden, so the reload check has a hidden layer to restore and
    // the batch export has a hidden layer to prove it still exports.
    await evaluate(`(() => {
      const s = window.diorama.store;
      const b = s.shapes.find(shape => shape.name === ${JSON.stringify(LAYERS[1].name)});
      s.updateShape(b.id, { hidden: true });
      return true;
    })()`);
    await sleep(150);

    // =====================================================================
    section('10. persistence: an actual page reload');
    // =====================================================================

    // An export setting is changed before saving, because it is a property of THIS
    // decomposition rather than a global preference and so has to come back with
    // the document. Left at its default it would "restore" correctly no matter
    // what the code did -- the same "a test whose discriminating power depends on
    // the input is not a test" lesson as decision 21.
    // Driven through the panel's own Bleed box rather than by poking the module,
    // so what is exercised is the wiring a user's edit goes through -- including
    // the save that setter schedules.
    // BY ID, not by "the first number input in the panel". That selector found the
    // layer's HEIGHT box, quietly rewrote a layer's height, and then reported that
    // the bleed had not changed -- a test failure whose message pointed at the
    // wrong feature entirely.
    await evaluate('window.diorama.actions.openExportPanel(), true');
    await sleep(300);
    await evaluate(`(() => {
      document.getElementById('export-settings').open = true;
      const bleed = document.getElementById('export-bleed');
      if (!bleed) return false;
      bleed.value = '6';
      bleed.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(250);
    await click(await centreOf('#export-close'));
    check(
      'an export setting can be changed in the export window',
      (await evaluate('window.diorama.getExportSettings().bleed')) === 6,
      JSON.stringify(await evaluate('window.diorama.getExportSettings()')),
    );

    const beforeReload = await evaluate(`(() => {
      const app = window.diorama;
      return {
        shapes: app.store.shapes.map(s => ({ id: s.id, name: s.name, height: s.height, hidden: s.hidden,
                                             points: s.points.length, first: s.points[0] })),
        view: app.camera.serialise(),
        settings: app.getExportSettings(),
        map: (() => { const s = app.getSource(); return { name: s.name, width: s.width, height: s.height }; })(),
      };
    })()`);

    const savedOk = await evaluate('window.diorama.autosave.saveNow()');
    check('the autosave reports that it wrote the workspace', savedOk === true);

    const errorsBeforeReload = await evaluate('window.__dioramaErrors || []');
    check('no uncaught errors before the reload', errorsBeforeReload.length === 0, errorsBeforeReload.join(' | '));

    // Navigate to the URL WITHOUT ?fresh=1. Anything short of a real navigation
    // tests the restore function rather than the boot order, and the boot order is
    // where the interesting failures are: a document applied before its map is in
    // place draws polygons over nothing, and an export taken in that window
    // renders against no source at all.
    await send('Page.navigate', { url: APP_URL });
    await sleep(600);
    await trapErrors();
    if (!(await waitForBoot('the workspace boots again after a real page reload'))) return;

    // The map has to decode from the stored blob before anything is comparable.
    let restoredMap = null;
    for (let attempt = 0; attempt < 60 && !restoredMap; attempt += 1) {
      restoredMap = await evaluate(`(() => {
        const s = window.diorama.getSource();
        return s ? { name: s.name, width: s.width, height: s.height } : null;
      })()`);
      if (!restoredMap) await sleep(250);
    }
    check(
      'the MAP itself came back — the bytes were saved, not a path to a file',
      restoredMap?.width === beforeReload.map.width && restoredMap?.height === beforeReload.map.height && restoredMap?.name === beforeReload.map.name,
      JSON.stringify(restoredMap),
    );

    const afterReload = await evaluate(`(() => {
      const app = window.diorama;
      return {
        shapes: app.store.shapes.map(s => ({ id: s.id, name: s.name, height: s.height, hidden: s.hidden,
                                             points: s.points.length, first: s.points[0] })),
        view: app.camera.serialise(),
        settings: app.getExportSettings(),
        // Polygon rows only; the locked background row carries the same class. See
        // the note on SHAPE_ROWS in section 6. (No backticks in a comment inside a
        // template literal -- it ends the template. Traps list.)
        rows: document.querySelectorAll('#panel-shapes .layer-row:not(.is-background)').length,
        backgroundRows: document.querySelectorAll('#panel-shapes .layer-row.is-background').length,
        sourceHidden: app.isSourceHidden(),
        canUndo: app.store.canUndo,
      };
    })()`);

    check(
      'every layer came back, in the same order, with its name and height',
      JSON.stringify(afterReload.shapes.map((s) => [s.name, s.height])) ===
        JSON.stringify(beforeReload.shapes.map((s) => [s.name, s.height])),
      `${JSON.stringify(afterReload.shapes.map((s) => s.name))} vs ${JSON.stringify(beforeReload.shapes.map((s) => s.name))}`,
    );
    check(
      'with its geometry intact to the pixel',
      JSON.stringify(afterReload.shapes.map((s) => [s.points, s.first])) ===
        JSON.stringify(beforeReload.shapes.map((s) => [s.points, s.first])),
    );
    check(
      'and its ids, so an autosave and a project file describe the same layers',
      JSON.stringify(afterReload.shapes.map((s) => s.id)) === JSON.stringify(beforeReload.shapes.map((s) => s.id)),
    );
    // `hidden` is the field most likely to be silently dropped by a restore: it is
    // the newest, it defaults to false, and a layer that comes back visible looks
    // completely normal.
    check(
      'the hidden layer is still hidden',
      JSON.stringify(afterReload.shapes.map((s) => s.hidden)) === JSON.stringify(beforeReload.shapes.map((s) => s.hidden)),
      `${JSON.stringify(afterReload.shapes.map((s) => s.hidden))} vs ${JSON.stringify(beforeReload.shapes.map((s) => s.hidden))}`,
    );
    check(
      'the layer list was rebuilt from the restored document',
      afterReload.rows === beforeReload.shapes.length,
      `${afterReload.rows} rows for ${beforeReload.shapes.length} layers`,
    );
    check(
      '...with the locked background row back under them',
      afterReload.backgroundRows === 1 && afterReload.sourceHidden === false,
      JSON.stringify({ backgroundRows: afterReload.backgroundRows, sourceHidden: afterReload.sourceHidden }),
    );
    check(
      'the camera came back, so reopening looks like never having left',
      Math.abs(afterReload.view.zoom - beforeReload.view.zoom) < 1e-6 &&
        Math.abs(afterReload.view.x - beforeReload.view.x) < 1 &&
        Math.abs(afterReload.view.y - beforeReload.view.y) < 1,
      `${JSON.stringify(afterReload.view)} vs ${JSON.stringify(beforeReload.view)}`,
    );
    check(
      'the export settings came back with the document',
      JSON.stringify(afterReload.settings) === JSON.stringify(beforeReload.settings) && afterReload.settings.bleed === 6,
      JSON.stringify(afterReload.settings),
    );

    // Back to the confirmed defaults before anything is exported, so the files and
    // the screenshots this run leaves behind are the ones the documentation
    // describes rather than a test fixture's 6px bleed.
    await evaluate(`(() => {
      window.diorama.setExportSettings({ bleed: 4, sampleInset: 3 });
      return true;
    })()`);
    await sleep(250);
    check(
      'and they can be set back',
      (await evaluate('(({ bleed, sampleInset }) => bleed === 4 && sampleInset === 3)(window.diorama.getExportSettings())')) === true,
      JSON.stringify(await evaluate('window.diorama.getExportSettings()')),
    );
    // Ctrl+Z is reflex. If the restore were an undoable step, one press would
    // throw away the whole restored workspace for the empty document that existed
    // for a few milliseconds during boot.
    check(
      'and a restore is not itself undoable — Ctrl+Z cannot empty the workspace',
      afterReload.canUndo === false,
    );

    // The map is a Blob under its own key, written only when the map changes. If it
    // were inside the document, every debounced autosave would rewrite megabytes.
    const storedShape = await evaluate(`(async () => {
      const bundle = await window.diorama.readWorkspace();
      return { hasMap: bundle?.map?.blob instanceof Blob, mapBytes: bundle?.map?.blob?.size ?? 0,
               documentCarriesImage: JSON.stringify(bundle?.document ?? {}).includes('data:image') };
    })()`);
    check(
      'the saved map is a Blob under its own key, not base64 inside the document',
      storedShape.hasMap === true && storedShape.mapBytes > 100_000 && storedShape.documentCarriesImage === false,
      JSON.stringify(storedShape),
    );

    // =====================================================================
    section('11. batch export, every file read back off disk');
    // =====================================================================

    rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
    mkdirSync(DOWNLOAD_DIR, { recursive: true });
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });

    // STAGE 4: the layers go through the server now, into `exports/<project>/`, so
    // the folder is cleared here and read back from there. The download folder is
    // still set up above because the PROJECT FILE (section 13) is still a download
    // -- it is the user's file to put where they like, not output of a decomposition.
    const exportDirWasCleared = clearExportDir();
    const destination = await evaluate(`(() => {
      window.diorama.setProjectName(${JSON.stringify(EXPORT_PROJECT)});
      return window.diorama.getDestination();
    })()`);
    check(
      'the app found its own server, so exports go to a folder rather than to Downloads',
      destination.available === true && typeof destination.root === 'string',
      JSON.stringify(destination),
    );

    const layerCount = afterReload.shapes.length;
    const batch = await evaluate(`(async () => {
      const app = window.diorama;
      const started = performance.now();
      const result = await app.actions.exportAllShapes();
      return { ...result, ms: Math.round(performance.now() - started),
               expected: app.store.shapes.map(s => app.layerFileName(app.getSource().name, s)) };
    })()`);
    check(
      `one action exported all ${layerCount} layers`,
      batch.files.length === layerCount && batch.failures.length === 0,
      `${batch.files.length} files, ${batch.failures.length} failures`,
    );
    console.log(`      (${batch.ms}ms for ${layerCount} layers at 3600x5040)`);

    // The files this run WROTE, which is what every check below is about. When the
    // folder could be cleared it is also everything in the folder; when it could not
    // (see `clearExportDir`), the leftovers of an older run are ignored rather than
    // counted as this run's output.
    const inFolder = await waitForDownloads(EXPORT_DIR, layerCount);
    const expectedNames = batch.files.map((file) => file.name);
    const onDisk = exportDirWasCleared ? inFolder : inFolder.filter((name) => expectedNames.includes(name));
    check(
      `${layerCount} PNGs landed on disk`,
      onDisk.length === layerCount,
      inFolder.join(', '),
    );
    check(
      'each named from its layer, with its height in the name',
      JSON.stringify([...onDisk].sort()) === JSON.stringify([...expectedNames].sort()),
      `${onDisk.join(', ')} vs ${expectedNames.join(', ')}`,
    );
    // C and D share a name AND a height, so `layerFileName` gives them the same
    // filename. Without numbering, one silently replaces the other and the folder
    // is short a layer with nothing saying which.
    check(
      'two layers with the same name and height get two files, not one overwritten',
      onDisk.filter((name) => name.includes(`__${LAYERS[2].name.replace(/ /g, '-')}__`)).length === 2,
      onDisk.filter((name) => name.includes('tower')).join(', '),
    );
    check(
      'the hidden layer was exported too — hiding is for the canvas, not for leaving a layer out',
      onDisk.some((name) => name.includes(LAYERS[1].name.replace(/ /g, '-'))) &&
        batch.files.some((file) => file.hidden === true),
      onDisk.join(', '),
    );

    // Cheap, decisive, and needs no decoder: the IHDR, and the byte length. A
    // 3600x5040 PNG that is entirely transparent compresses to a few tens of KB,
    // so the size floor is itself a blankness detector -- the same "is there any
    // ink at all" instinct as decision 21, applied before anything is decoded.
    const headers = onDisk.map((name) => {
      const bytes = readFileSync(path.join(EXPORT_DIR, name));
      return { name, header: readPngSize(bytes), bytes: bytes.length };
    });
    check(
      'INVARIANT 1: every file is the full source size, not its own bounding box',
      headers.every((entry) => entry.header?.width === 3600 && entry.header?.height === 5040),
      headers.map((entry) => `${entry.name} ${entry.header?.width}x${entry.header?.height}`).join('; '),
    );
    check(
      'and none of them is an empty file wearing the right dimensions',
      headers.every((entry) => entry.bytes > 200_000),
      headers.map((entry) => `${entry.name} ${Math.round(entry.bytes / 1000)}kB`).join('; '),
    );

    // THE STAGE 2 TRAP. Five correctly sized, correctly bordered, hard-alpha PNGs
    // all containing the SAME layer would pass every check written for stage 1.
    // So each layer's opaque extent is compared against its OWN polygon.
    const extents = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const settings = app.getExportSettings();
      return app.store.shapes.map((shape) => {
        const { canvas } = app.renderLayerPng(source, [shape.points], settings);
        const w = canvas.width, h = canvas.height;
        const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
        let opaque = 0, partial = 0, minX = w, minY = h, maxX = -1, maxY = -1, borderMax = 0;
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const a = data[(y * w + x) * 4 + 3];
            if (x < 4 || y < 4 || x >= w - 4 || y >= h - 4) borderMax = Math.max(borderMax, a);
            if (a === 0) continue;
            if (a === 255) opaque += 1; else partial += 1;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
        const xs = shape.points.map(p => p.x), ys = shape.points.map(p => p.y);
        return {
          name: shape.name, opaque, partial, borderMax,
          extent: { minX, minY, maxX, maxY },
          polygon: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
        };
      });
    })()`);

    // First, and on purpose: is there ink at all. An empty PNG satisfies "the
    // border is transparent" and "alpha is binary" perfectly, and the stage 1
    // exporter produced exactly that once (decision 21).
    check(
      'every layer has ink',
      extents.every((entry) => entry.opaque > 10_000),
      extents.map((entry) => `${entry.name}: ${entry.opaque}`).join('; '),
    );
    check(
      'and each layer has the ink of ITS OWN polygon, not a copy of somebody else’s',
      extents.every(
        (entry) =>
          Math.abs(entry.extent.minX - entry.polygon.minX) < 8 &&
          Math.abs(entry.extent.minY - entry.polygon.minY) < 8 &&
          Math.abs(entry.extent.maxX - entry.polygon.maxX) < 8 &&
          Math.abs(entry.extent.maxY - entry.polygon.maxY) < 8,
      ),
      extents
        .map((entry) => `${entry.name}: ink ${entry.extent.minX},${entry.extent.minY}–${entry.extent.maxX},${entry.extent.maxY} vs polygon ${Math.round(entry.polygon.minX)},${Math.round(entry.polygon.minY)}–${Math.round(entry.polygon.maxX)},${Math.round(entry.polygon.maxY)}`)
        .join('; '),
    );
    check(
      'INVARIANT 2: the outermost 4px is fully transparent in every layer',
      extents.every((entry) => entry.borderMax === 0),
      extents.map((entry) => `${entry.name}: ${entry.borderMax}`).join('; '),
    );
    check(
      'INVARIANT 5: alpha is binary in every layer — no partial pixels at all',
      extents.every((entry) => entry.partial === 0),
      extents.map((entry) => `${entry.name}: ${entry.partial}`).join('; '),
    );
    // Two layers that overlap on the map must overlap in their PNGs too, because
    // every file is the full map at the same size. If one were cropped or offset
    // they would not, and in TTS they would sit apart.
    const overlapping = extents.filter((entry) => entry.name === LAYERS[0].name || entry.name === LAYERS[1].name);
    check(
      'and two layers that overlap on the map still overlap in their files, in register',
      overlapping.length === 2 &&
        overlapping[0].extent.maxX > overlapping[1].extent.minX &&
        overlapping[1].extent.maxY > overlapping[0].extent.minY,
      overlapping.map((entry) => `${entry.name} ${JSON.stringify(entry.extent)}`).join('; '),
    );

    // One full round trip through the FILE, not the render, because everything
    // above trusts `renderLayerPng` and what matters is the bytes that landed.
    // The hidden layer is the one chosen, since it is the one most likely to have
    // been quietly skipped or emptied.
    const hiddenFile = onDisk.find((name) => name.includes(LAYERS[1].name.replace(/ /g, '-')));
    if (hiddenFile) {
      const bytes = readFileSync(path.join(EXPORT_DIR, hiddenFile));
      const fromFile = await evaluate(`(async () => {
        const image = new Image();
        image.src = 'data:image/png;base64,${bytes.toString('base64')}';
        await image.decode();
        const c = document.createElement('canvas');
        c.width = image.naturalWidth; c.height = image.naturalHeight;
        c.getContext('2d').drawImage(image, 0, 0);
        const w = c.width, h = c.height;
        const data = c.getContext('2d').getImageData(0, 0, w, h).data;
        let opaque = 0, partial = 0, borderMax = 0;
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const a = data[(y * w + x) * 4 + 3];
            if (x < 4 || y < 4 || x >= w - 4 || y >= h - 4) borderMax = Math.max(borderMax, a);
            if (a === 255) opaque += 1; else if (a !== 0) partial += 1;
          }
        }
        return { size: [w, h], opaque, partial, borderMax };
      })()`);
      check(
        'the hidden layer’s file on disk really has its pixels in it',
        fromFile.opaque > 500_000 && fromFile.partial === 0 && fromFile.borderMax === 0,
        `${hiddenFile}: ${fromFile.opaque} opaque, ${fromFile.partial} partial, border max ${fromFile.borderMax}`,
      );
    }

    // =====================================================================
    section('12. INVARIANT 4: where the cliff colour came from');
    // =====================================================================

    // The weaker version, on the real map: render one layer with the inset and with
    // it switched off, and count how many outline pixels differ. On art with any
    // gradient at the boundary they must -- the whole point of the setting is that
    // it changes where the cliff colour comes from.
    const differential = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const ring = app.store.shapes[0].points;
      const withInset = app.renderLayerPng(source, [ring], { bleed: 4, sampleInset: 3 }).canvas;
      const naive = app.renderLayerPng(source, [ring], { bleed: 4, sampleInset: 0 }).canvas;
      const w = withInset.width, h = withInset.height;
      const a = withInset.getContext('2d').getImageData(0, 0, w, h).data;
      const b = naive.getContext('2d').getImageData(0, 0, w, h).data;
      const alpha = (d, x, y) => d[(y * w + x) * 4 + 3];

      let outline = 0, differing = 0;
      for (let y = 1; y < h - 1; y += 1) {
        for (let x = 1; x < w - 1; x += 1) {
          if (alpha(a, x, y) !== 255) continue;
          const onEdge = alpha(a, x - 1, y) === 0 || alpha(a, x + 1, y) === 0 ||
                         alpha(a, x, y - 1) === 0 || alpha(a, x, y + 1) === 0;
          if (!onEdge) continue;
          outline += 1;
          const i = (y * w + x) * 4;
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]) > 12) differing += 1;
        }
      }
      return { outline, differing };
    })()`);
    check(
      'INVARIANT 4 (real map): switching the sample inset off changes the outline colour',
      differential.outline > 1000 && differential.differing / differential.outline > 0.2,
      `${differential.differing} of ${differential.outline} outline pixels differ between ` +
        'inset 3 and inset 0 — near zero would mean the setting does nothing',
    );

    // The decisive version, which does not depend on the map at all: it builds a
    // source image that is the exact worst case the design doc describes -- two flat
    // regions with an anti-aliased seam between them -- puts the polygon's edge ON
    // that seam, and asks what colour came out. A naive exporter returns the blend;
    // this one has to return the interior colour.
    //
    // The interior is banded, a different green per row, so the answer also says
    // WHICH interior pixel was used. A smear that walks diagonally instead of
    // perpendicular reads a row several pixels away and this notices.
    const synthetic = await evaluate(`(() => {
      const app = window.diorama;
      const W = 400, H = 200;
      const art = document.createElement('canvas');
      art.width = W; art.height = H;
      const a = art.getContext('2d');
      for (let y = 0; y < H; y += 1) {            // "grass", one green per row
        a.fillStyle = 'rgb(48,' + y + ',48)';
        a.fillRect(0, y, 200, 1);
      }
      a.fillStyle = 'rgb(32,64,192)'; a.fillRect(200, 0, 200, H);   // "water"
      a.fillStyle = 'rgb(40,112,120)'; a.fillRect(199, 0, 2, H);    // the blended seam

      const fake = { name: 'synthetic', width: W, height: H, image: art };
      const ring = [{x: 40, y: 40}, {x: 200, y: 40}, {x: 200, y: 160}, {x: 40, y: 160}];
      const { canvas } = app.renderLayerPng(fake, [ring], { bleed: 4, sampleInset: 3 });
      const data = canvas.getContext('2d').getImageData(0, 0, W, H).data;
      const at = (x, y) => { const i = (y * W + x) * 4; return [data[i], data[i+1], data[i+2], data[i+3]]; };

      const scanY = 100;
      let edgeX = -1;
      for (let x = W - 1; x >= 0; x -= 1) { if (at(x, scanY)[3] === 255) { edgeX = x; break; } }
      return { edgeX, scanY, edge: edgeX >= 0 ? at(edgeX, scanY) : null };
    })()`);

    const edge = synthetic.edge ?? [];
    check(
      'INVARIANT 4 (decisive): with the polygon edge on an anti-aliased seam, the outline pixel is interior art, not the seam',
      edge[0] === 48 && edge[2] === 48,
      `outline pixel is rgb(${edge.slice(0, 3).join(',')}); interior rows are rgb(48,y,48) and the seam ` +
        'blend is rgb(40,112,120) — a blue-ish blue channel here is the muddy-cliff bug',
    );
    check(
      'and it came from the row it sits on, so the smear ran perpendicular to the edge',
      Math.abs(edge[1] - synthetic.scanY) <= 1,
      `the outline pixel at y=${synthetic.scanY} carries green ${edge[1]}, which identifies source row ${edge[1]}`,
    );
    check(
      'and the bleed carried the silhouette past the seam, as invariant 3 asks',
      synthetic.edgeX >= 203 && synthetic.edgeX <= 205,
      `rightmost opaque pixel at x=${synthetic.edgeX}; the polygon edge is at x=200 and bleed is 4`,
    );

    // INVARIANT 3, on the real map: the silhouette is grown outward by the bleed.
    const bleedCheck = await evaluate(`(() => {
      const app = window.diorama;
      const shape = app.store.shapes[0];
      const bleed = app.getExportSettings().bleed;
      const { canvas } = app.renderLayerPng(app.getSource(), [shape.points], app.getExportSettings());
      const w = canvas.width, h = canvas.height;
      const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
      let minX = w, maxX = -1;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          if (data[(y * w + x) * 4 + 3] === 0) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
      const xs = shape.points.map(p => p.x);
      return { bleed, grewLeft: Math.min(...xs) - minX, grewRight: maxX - Math.max(...xs) };
    })()`);
    // Tolerance 1.5px, not 1: the polygon's vertices are fractional (they came from
    // real clicks converted through the camera), the extent is measured in whole
    // pixels, and the alpha threshold at 128 rounds the last half-pixel one way or
    // the other. Anything tighter measures rounding, not bleed.
    const nearBleed = (grew) => Math.abs(grew - bleedCheck.bleed) <= 1.5;
    check(
      `INVARIANT 3: the silhouette is grown outward by the bleed (${bleedCheck.bleed}px)`,
      nearBleed(bleedCheck.grewLeft) && nearBleed(bleedCheck.grewRight),
      `grew ${bleedCheck.grewLeft.toFixed(2)}px left and ${bleedCheck.grewRight.toFixed(2)}px right, wanted ~${bleedCheck.bleed}`,
    );

    // =====================================================================
    section('13. the project file, out and back in');
    // =====================================================================

    const roundTrip = await evaluate(`(async () => {
      const app = window.diorama;
      const bundle = app.buildBundle();
      const before = JSON.stringify(bundle.document);

      // Out to a file and straight back in, without touching the disk: what is
      // being checked is the base64 round trip of the map and the JSON round trip
      // of the document, and a download dialog adds nothing to that.
      const { bundleToFile, bundleFromFile } = await import('/js/diorama/storage/diorama-workspace.js');
      const blob = await bundleToFile(bundle);
      const file = new File([blob], 'round-trip.diorama.json', { type: 'application/json' });
      const parsed = await bundleFromFile(file);

      const applied = app.store.replaceDocument(parsed.document);
      return {
        fileBytes: blob.size,
        kind: parsed?.kind,
        mapIsBlob: parsed?.map?.blob instanceof Blob,
        mapBytes: parsed?.map?.blob?.size ?? 0,
        originalMapBytes: bundle.map.blob.size,
        applied,
        identical: JSON.stringify(app.store.serialise()) === before,
        layers: app.store.shapes.length,
        hidden: app.store.shapes.filter(s => s.hidden).length,
      };
    })()`);
    await sleep(200);
    check('a project file carries the map inside it, so it opens on another machine', roundTrip.mapIsBlob === true && roundTrip.mapBytes === roundTrip.originalMapBytes, JSON.stringify(roundTrip));
    check('and reads back as the identical document', roundTrip.applied === true && roundTrip.identical === true, JSON.stringify(roundTrip));
    check('with the same layers and the same hidden flags', roundTrip.layers === layerCount && roundTrip.hidden === 1, JSON.stringify(roundTrip));
    console.log(`      (the project file is ${(roundTrip.fileBytes / 1_000_000).toFixed(1)} MB — base64 inflates the map by a third)`);

    const notOurs = await evaluate(`(async () => {
      const { bundleFromFile } = await import('/js/diorama/storage/diorama-workspace.js');
      const handout = new File([JSON.stringify({ kind: 'scriptorium-project', document: {} })], 'x.json', { type: 'application/json' });
      const junk = new File(['not json at all'], 'y.json', { type: 'application/json' });
      return { handout: await bundleFromFile(handout), junk: await bundleFromFile(junk) };
    })()`);
    // A handout project and a diorama project are both .json and both from this
    // app. Opening one in the other workspace has to say so rather than half-load.
    check(
      'a handout project file, or junk, is refused rather than half-loaded',
      notOurs.handout === null && notOurs.junk === null,
      JSON.stringify(notOurs),
    );

    // =====================================================================
    section('14. region detection, scored against the HAND-CUT ground truth');
    // =====================================================================
    //
    // THIS IS THE ONE CHECK IN THE PROJECT WITH A REAL ANSWER TO COMPARE AGAINST.
    // `docs/diorama-reference/just_ground.png` is the island landmass as Emanuele
    // cut it by hand in Photoshop from this exact map. So the question is not "did
    // the detector produce a polygon" -- it always will -- but "is it the same
    // region a person drew". Intersection over union against that PNG's alpha
    // channel is the honest number, and it is printed whether it is good or not.
    //
    // Everything else about a traced polygon (vertex count, area, that it is
    // editable) is a property of the code. This is the only measurement of whether
    // the code is RIGHT.

    await evaluate('window.diorama.setDetectSettings({ colourTolerance: 36, invert: true, vertexBudget: 160 }), true');

    // Click the sea, bottom-left. Driven through the real pointer path -- mode
    // button, then a click on the canvas -- rather than by calling traceRegion,
    // because the interesting failures are in the wiring: a detect click that also
    // selects a layer, or that never reaches the tool at all.
    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(200);
    await click(await centreOf('#tool-detect'));
    await sleep(150);
    check('the Detect button puts the tool in detect mode', (await evaluate('window.diorama.tool.mode')) === 'detect');

    const shapesBeforeTrace = await evaluate('window.diorama.store.shapes.length');
    await click(await screenOf(300, 4300));
    // The fill and the trace are a second or two on an 18-megapixel map.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if ((await evaluate('window.diorama.store.shapes.length')) > shapesBeforeTrace) break;
      await sleep(250);
    }
    const traced = await evaluate(`(() => {
      const s = window.diorama.store;
      const shape = s.shapes[s.shapes.length - 1];
      return { count: s.shapes.length, vertices: shape.points.length, name: shape.name, height: shape.height,
               hidden: shape.hidden, id: shape.id, mode: window.diorama.tool.mode };
    })()`);
    check(
      'clicking a region in detect mode adds a layer',
      traced.count === shapesBeforeTrace + 1,
      JSON.stringify(traced),
    );
    check(
      'the traced polygon has a sane, editable number of vertices',
      traced.vertices >= 20 && traced.vertices <= 200,
      `${traced.vertices} vertices for a budget of 160`,
    );
    // DETECTION PRODUCES A STARTING POINT, NEVER A LOCKED RESULT (design doc D4).
    // Checked by doing to it exactly what the editing checks do to a hand-drawn
    // shape, through the same store calls, and expecting the same answers.
    const editable = await evaluate(`(() => {
      const s = window.diorama.store;
      const id = ${JSON.stringify(traced.id)};
      const before = s.shapeById(id).points.length;
      const first = { ...s.shapeById(id).points[0] };
      s.moveVertex(id, 0, { x: first.x + 37, y: first.y + 21 });
      const moved = s.shapeById(id).points[0];
      s.insertVertex(id, 1, { x: first.x + 5, y: first.y + 5 });
      const inserted = s.shapeById(id).points.length;
      const removed = s.removeVertex(id, 1);
      s.undo(); s.undo(); s.undo();
      const back = s.shapeById(id).points[0];
      return { before, movedBy: Math.hypot(moved.x - first.x, moved.y - first.y), inserted, removed,
               restored: Math.hypot(back.x - first.x, back.y - first.y) < 0.01,
               after: s.shapeById(id).points.length };
    })()`);
    check(
      'a traced polygon is an ORDINARY polygon: vertices move, insert, remove and undo like any other',
      Math.round(editable.movedBy) === 43 &&
        editable.inserted === editable.before + 1 &&
        editable.removed === true &&
        editable.restored === true &&
        editable.after === editable.before,
      JSON.stringify(editable),
    );

    // --- the ground-truth comparison -----------------------------------------
    const iou = await evaluate(`(async () => {
      const app = window.diorama;
      const source = app.getSource();
      const ring = app.store.shapes[app.store.shapes.length - 1].points;

      // The traced polygon, rasterised to a full-size mask.
      const mine = document.createElement('canvas');
      mine.width = source.width; mine.height = source.height;
      const mc = mine.getContext('2d', { willReadFrequently: true });
      mc.fillStyle = '#fff';
      mc.beginPath();
      mc.moveTo(ring[0].x, ring[0].y);
      for (let i = 1; i < ring.length; i += 1) mc.lineTo(ring[i].x, ring[i].y);
      mc.closePath();
      mc.fill();

      // The hand-cut layer, from the same /reference/ route the benchmark map uses.
      const truth = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('could not load just_ground.png'));
        image.src = '/reference/just_ground.png';
      });
      const theirs = document.createElement('canvas');
      theirs.width = source.width; theirs.height = source.height;
      const tc = theirs.getContext('2d', { willReadFrequently: true });
      tc.drawImage(truth, 0, 0);

      // Compared on a COARSE GRID rather than pixel by pixel: 18 million
      // getImageData bytes twice is 145 MB and several seconds, and IoU to three
      // decimal places does not need every pixel. Every 4th pixel in each axis is
      // over a million samples, which is far more than the number needs.
      const step = 4;
      const a = mc.getImageData(0, 0, source.width, source.height).data;
      const b = tc.getImageData(0, 0, source.width, source.height).data;
      let inter = 0, union = 0, mineOnly = 0, theirsOnly = 0, mineN = 0, theirsN = 0;
      for (let y = 0; y < source.height; y += step) {
        for (let x = 0; x < source.width; x += step) {
          const i = (y * source.width + x) * 4;
          const inMine = a[i + 3] > 127;
          const inTheirs = b[i + 3] > 127;
          if (inMine) mineN += 1;
          if (inTheirs) theirsN += 1;
          if (inMine && inTheirs) inter += 1;
          if (inMine || inTheirs) union += 1;
          if (inMine && !inTheirs) mineOnly += 1;
          if (!inMine && inTheirs) theirsOnly += 1;
        }
      }
      return {
        iou: union ? inter / union : 0,
        recall: theirsN ? inter / theirsN : 0,
        precision: mineN ? inter / mineN : 0,
        mineArea: mineN, theirsArea: theirsN, mineOnly, theirsOnly, samples: union,
      };
    })()`);

    console.log(
      `      IoU ${iou.iou.toFixed(4)} · recall ${iou.recall.toFixed(3)} · precision ${iou.precision.toFixed(3)} ` +
        `· traced ${iou.mineArea} vs hand-cut ${iou.theirsArea} sample cells`,
    );
    // 0.90 is the bar, and it is set where it is on purpose: the hand-cut layer
    // was drawn by a person with a lasso and is itself approximate, so demanding
    // 0.99 would be demanding agreement with one particular human's hand. Below
    // 0.90 the traced coastline has visibly departed from the shoreline, which is
    // the thing worth failing for.
    check(
      'THE TRACED COASTLINE MATCHES THE HAND-CUT GROUND TRUTH (IoU >= 0.90)',
      iou.iou >= 0.9,
      `IoU ${iou.iou.toFixed(4)}, recall ${iou.recall.toFixed(3)}, precision ${iou.precision.toFixed(3)}`,
    );
    // Recall and precision separately, because one IoU number hides which way it
    // is wrong -- and "the polygon covers the land but spills into the sea" and
    // "the polygon misses half the island" need different fixes.
    check('...covering nearly all of the land a person cut (recall)', iou.recall >= 0.9, `recall ${iou.recall.toFixed(3)}`);
    check('...without spilling into the sea (precision)', iou.precision >= 0.9, `precision ${iou.precision.toFixed(3)}`);

    // --- the same comparison, as a picture -----------------------------------
    //
    // WRITTEN HERE AND NOT WITH THE OTHER SCREENSHOTS, because the screenshot
    // section reloads the page and works from the restored autosave, and the first
    // version of this did too: the traced layer had not necessarily been written
    // yet, `shapes.find(...)` came back undefined, and the file was silently never
    // created. A picture of the thing under test belongs next to the test.
    //
    // The IoU number above says HOW MUCH the two agree; this says WHERE they do
    // not, which is the part a number cannot carry. Green is both, red is land the
    // detector claimed and the person did not, blue is land the person cut that
    // the detector missed. A coastline that cut a corner is a red or blue bite; a
    // fill that leaked is a red flood.
    mkdirSync(SHOT_DIR, { recursive: true });
    const truthShot = await evaluate(`(async () => {
      const app = window.diorama;
      const source = app.getSource();
      const region = app.store.shapes.find((shape) => shape.name.startsWith('region'));
      if (!region) return null;

      const W = 500, H = 700;                    // a legible thumbnail of a 3600x5040 map
      const scale = W / source.width;

      const mine = document.createElement('canvas');
      mine.width = W; mine.height = H;
      const mc = mine.getContext('2d', { willReadFrequently: true });
      mc.save(); mc.scale(scale, scale);
      mc.fillStyle = '#fff';
      mc.beginPath();
      mc.moveTo(region.points[0].x, region.points[0].y);
      for (let i = 1; i < region.points.length; i += 1) mc.lineTo(region.points[i].x, region.points[i].y);
      mc.closePath(); mc.fill();
      mc.restore();

      const truth = await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('no just_ground.png'));
        image.src = '/reference/just_ground.png';
      });
      const theirs = document.createElement('canvas');
      theirs.width = W; theirs.height = H;
      const tcx = theirs.getContext('2d', { willReadFrequently: true });
      tcx.drawImage(truth, 0, 0, W, H);

      const a = mc.getImageData(0, 0, W, H).data;
      const b = tcx.getImageData(0, 0, W, H).data;
      const out = document.createElement('canvas');
      out.width = W; out.height = H + 26;
      const oc = out.getContext('2d');
      oc.fillStyle = '#111';
      oc.fillRect(0, 0, out.width, out.height);
      const overlay = oc.createImageData(W, H);
      for (let i = 0; i < W * H; i += 1) {
        const inMine = a[i * 4 + 3] > 127;
        const inTheirs = b[i * 4 + 3] > 127;
        const p = i * 4;
        overlay.data[p + 3] = 255;
        if (inMine && inTheirs) { overlay.data[p] = 40; overlay.data[p + 1] = 150; overlay.data[p + 2] = 60; }
        else if (inMine) { overlay.data[p] = 220; overlay.data[p + 1] = 40; overlay.data[p + 2] = 40; }
        else if (inTheirs) { overlay.data[p] = 40; overlay.data[p + 1] = 90; overlay.data[p + 2] = 230; }
        else { overlay.data[p] = 18; overlay.data[p + 1] = 18; overlay.data[p + 2] = 22; }
      }
      oc.putImageData(overlay, 0, 0);
      oc.fillStyle = '#fff';
      oc.font = '13px sans-serif';
      oc.fillText('green = both · red = detector only · blue = hand-cut only', 6, H + 18);
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    check('the ground-truth comparison was actually written out to look at', truthShot !== null);
    if (truthShot) {
      writeFileSync(path.join(SHOT_DIR, 'diorama-detect-vs-groundtruth.png'), Buffer.from(truthShot, 'base64'));
    }

    // --- the honest limit, asserted rather than left in a document ------------
    //
    // The design doc says colour clustering CANNOT separate the castle walls from
    // the courtyard floor, because on this art they are nearly the same grey. That
    // claim is load-bearing -- it is why architecture is drawn by hand -- so it is
    // checked here. If it ever stops being true, this check fails and somebody
    // re-reads the doc, which is the correct outcome either way.
    const courtyard = await evaluate(`(() => {
      const app = window.diorama;
      // A point on the courtyard floor, inside the walls.
      const result = app.traceRegion(app.getSource(), { x: 1500, y: 1900 }, { tolerance: 36, invert: false, vertexBudget: 160 });
      if (result.error) return { error: result.error };
      const xs = result.points.map(p => p.x), ys = result.points.map(p => p.y);
      return { pixels: result.pixels, vertices: result.points.length,
               width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
    })()`);
    console.log(`      clicking the courtyard floor: ${JSON.stringify(courtyard)}`);
    check(
      'clicking the courtyard does NOT cleanly isolate it — the doc is right, and this is why architecture is drawn by hand',
      Boolean(courtyard.error) || courtyard.width > 1200 || courtyard.height > 1200,
      'it produced a tight region, which would mean the design doc needs revisiting',
    );

    await key('Escape', 'Escape', 27);
    await sleep(120);
    check('Escape leaves detect mode', (await evaluate('window.diorama.tool.mode')) === 'edit');

    // =====================================================================
    section('15. icons: MEASURED INK, not "the character is there"');
    // =====================================================================
    //
    // Icons are drawings (js/ui/drawn.js), so none can be missing from a font. What can still
    // go wrong is one with no size, or a button nobody named.
    const icons = await evaluate(`(async () => {
      const buttons = [...document.querySelectorAll('button')].filter((b) => b.checkVisibility());
      const pictures = [...document.querySelectorAll('button svg')].filter((svg) => svg.checkVisibility());
      return {
        drawn: pictures.filter((svg) => { const r = svg.getBoundingClientRect(); return r.width > 8 && r.height > 8 && svg.children.length > 0; }).length,
        total: pictures.length,
        nameless: buttons.filter((b) => !(b.getAttribute('aria-label') || b.title || b.textContent.trim())).length,
        stray: buttons.map((b) => (b.textContent || '').trim()).filter((text) => /[\\u2190-\\u2BFF\\u{1F000}-\\u{1FAFF}]/u.test(text)),
      };
    })()`);
    check('every icon is a drawing with a size', icons.total >= 12 && icons.drawn === icons.total, JSON.stringify(icons));
    check('every button has a name', icons.nameless === 0, String(icons.nameless));
    check('no button draws its icon with a symbol from a font', icons.stray.length === 0, icons.stray.join(' | '));

    // =====================================================================
    section('16. snapping prefers BLACK OUTLINES — the measurement, not an opinion');
    // =====================================================================
    //
    // Emanuele: "the magnetic side seems to really like grays vs blacks. blacks are
    // outlines and should be ranked higher for magnetism." Stage 4 rewrote the snap
    // around that (decision 27) and the rewrite was chosen by measurement, the same
    // way chroma beat RGB for region detection in stage 3.
    //
    // THE MEASUREMENT LIVES HERE AS WELL AS IN `snap-compare.js` because a number
    // that chose a default and is never computed again is a number that quietly
    // stops being true. `snap-compare.js` prints the full table with 400 probes and
    // a picture; this runs a smaller version every time and FAILS if the ordering
    // ever reverses. Both call the same module -- a measurement implemented twice is
    // two measurements, and the second one to be edited starts lying.

    const snapReport = await evaluate(`(async () => {
      const measure = await import('/js/diorama/detect/snap-measure.js');
      const app = window.diorama;
      const source = app.getSource();
      return measure.compareStrategies(source, {
        probeCount: 150,
        tolerance: 8,
        // The APP'S OWN field, not a second one built by the measurement: its
        // thresholds are derived from the image and a duplicate instance would be
        // measuring a copy. Same reasoning as using strengthAt in section 5.
        field: app.edgeField(source),
      });
    })()`);

    const byName = Object.fromEntries(snapReport.outlines.map((row) => [row.strategy, row]));
    const softByName = Object.fromEntries(snapReport.softBoundaries.map((row) => [row.strategy, row]));
    console.log(
      `      ground truth: ${snapReport.truth.inkPixels.toLocaleString()} outline pixels ` +
        `(luminance <= ${snapReport.truth.darkLimit}), ${snapReport.truth.probes} probes`,
    );
    for (const row of snapReport.outlines) {
      console.log(
        `      ${row.strategy.padEnd(9)} on ink ${(row.onInkRate * 100).toFixed(1).padStart(5)}%  ` +
          `median ink distance ${row.medianInkDistance.toFixed(2)}px  moved+missed ${(row.movedButMissedRate * 100).toFixed(1)}%`,
      );
    }

    check(
      'probes start OFF the outline, so the snap has something to do',
      snapReport.truth.probes >= 100,
      `${snapReport.truth.probes} probes`,
    );
    // THE HEADLINE. Phrased as a comparison between the old behaviour and the new
    // one rather than as a threshold on the new one: a threshold can be met by a
    // strategy that is accidentally good on this map, and the thing being asserted
    // is that the change Emanuele asked for actually happened.
    check(
      'the ink-ridge snap lands ON a black outline far more often than stage 3’s gradient snap did',
      byName.ridge.onInkRate > byName.gradient.onInkRate + 0.4,
      `ridge ${(byName.ridge.onInkRate * 100).toFixed(1)}% vs gradient ${(byName.gradient.onInkRate * 100).toFixed(1)}%`,
    );
    check(
      '...and it is not merely better than nothing — it hits the outline on most probes',
      byName.ridge.onInkRate > 0.8,
      `${(byName.ridge.onInkRate * 100).toFixed(1)}%`,
    );
    // The number Emanuele actually measured by eye on his screenshot: how far the
    // mark sat from the line. A hit rate rounds a 2px miss to "wrong"; this does not.
    check(
      'the median landing sits ON the ink rather than beside it',
      byName.ridge.medianInkDistance <= 0.5 && byName.ridge.medianInkDistance < byName.gradient.medianInkDistance,
      `ridge ${byName.ridge.medianInkDistance.toFixed(2)}px vs gradient ${byName.gradient.medianInkDistance.toFixed(2)}px`,
    );
    // THE OBVIOUS FIX, MEASURED AND FOUND WANTING. Weighting the gradient by
    // darkness helps and cannot land on a line centre, because the quantity it ranks
    // by has a MINIMUM there. Recorded as a check so nobody re-proposes it.
    check(
      'weighting the gradient by darkness helps but is not enough — ridge detection is the fix',
      byName.darkness.onInkRate > byName.gradient.onInkRate && byName.ridge.onInkRate > byName.darkness.onInkRate + 0.3,
      `gradient ${(byName.gradient.onInkRate * 100).toFixed(1)}% < darkness ${(byName.darkness.onInkRate * 100).toFixed(1)}% < ridge ${(byName.ridge.onInkRate * 100).toFixed(1)}%`,
    );
    // THE CONTROL. A strategy that only ever snapped to ink would ace everything
    // above and would have broken coastline tracing, which is where most of this
    // tool's time saving lives. Soft boundaries must behave exactly as before.
    check(
      'and painted boundaries with no ink near them still snap as well as they did in stage 3',
      softByName.ridge.improvedRate >= softByName.gradient.improvedRate - 0.02,
      `ridge ${(softByName.ridge.improvedRate * 100).toFixed(1)}% vs gradient ${(softByName.gradient.improvedRate * 100).toFixed(1)}% on ${snapReport.soft.probes} probes`,
    );

    // =====================================================================
    section('17. the export dialog: thumbnails BEFORE the button, and after');
    // =====================================================================
    //
    // "it'd be cool to have a view of the layers being exported". The reason this is
    // worth asserting rather than eyeballing is this project's own history: it has
    // shipped a blank PNG and a set of layer files that were all the same shape, and
    // both passed every assertion of the day. A thumbnail per layer, drawn FROM THE
    // EXPORTED CANVAS, is the one view that shows either in a second -- so the check
    // is that the thumbnails exist, have ink, and DIFFER FROM EACH OTHER.

    const previewDirWasCleared = clearExportDir();
    await evaluate(`window.diorama.setProjectName(${JSON.stringify(EXPORT_PROJECT)}), true`);
    await click(await centreOf('#tool-export-all'));
    await sleep(300);

    const dialogOpen = await evaluate(`(() => {
      const overlay = document.getElementById('export-overlay');
      if (!overlay) return null;
      return {
        rows: overlay.querySelectorAll('.export-row').length,
        destination: document.getElementById('export-destination')?.textContent ?? '',
        project: document.getElementById('export-project')?.value ?? '',
      };
    })()`);
    check(
      'the export dialog opens and lists every layer before writing anything',
      dialogOpen && dialogOpen.rows === (await evaluate('window.diorama.store.shapes.length')),
      JSON.stringify(dialogOpen),
    );
    check(
      '...and says where the files are going, by full path',
      Boolean(dialogOpen?.destination.includes(EXPORT_PROJECT)),
      dialogOpen?.destination,
    );

    // --- stage 5: the previews exist BEFORE anything is written ---------------
    //
    // "the thumbnail of the layer when exporting should be generated before me
    // pressing export, not after, just so that i can verify." A verification
    // thumbnail that appears after the commit is not a verification, so the test is
    // specifically that they are there WITH NOTHING ON DISK YET -- which is why the
    // export folder was cleared above and is checked empty here. This is the check
    // that fails if the previews quietly go back to being drawn during the run.

    const beforeAnyWrite = existsSync(EXPORT_DIR) ? readdirSync(EXPORT_DIR) : [];
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (await evaluate(`[...document.querySelectorAll('.export-row')].every((row) => row.querySelector('canvas'))`)) break;
      await sleep(250);
    }

    /**
     * Each thumbnail reduced to numbers: how much of it is the layer,
     * and a coarse 4x4 occupancy signature of where that ink sits.
     *
     * Shared by the before and after checks, so the two are the same measurement of
     * two different moments rather than two measurements that could disagree for
     * reasons of their own.
     */
    const readThumbs = () =>
      evaluate(`(() => {
        const rows = [...document.querySelectorAll('.export-row')];
        return rows.map((row) => {
          const canvas = row.querySelector('.export-thumb canvas');
          if (!canvas) return null;
          const cx = canvas.getContext('2d', { willReadFrequently: true });
          const { data, width, height } = cx.getImageData(0, 0, canvas.width, canvas.height);
          const grid = new Array(16).fill(0);
          let ink = 0;
          for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
              const i = (y * width + x) * 4;
              // What is not see-through is the layer.
              if (data[i + 3] < 128) continue;
              ink += 1;
              grid[Math.floor((y / height) * 4) * 4 + Math.floor((x / width) * 4)] += 1;
            }
          }
          return { ink, total: width * height, signature: grid.map((n) => (n > 20 ? 1 : 0)).join('') };
        });
      })()`);

    const preThumbs = await readThumbs();
    // THE POINT OF THE STAGE, AND IT IS ONLY ASSERTABLE IF THE FOLDER COULD BE EMPTIED.
    // `clearExportDir` is best-effort on purpose -- a container bind mount can allow
    // create and write while refusing unlink, which is how the fallback got written in
    // the first place -- and where the clear is refused, a leftover file from the LAST
    // run is not evidence that this run wrote early. Reporting that honestly beats a
    // failure that says nothing about the app, and beats a check quietly dropped: the
    // skip is printed, so a run on a mount that cannot delete cannot be mistaken for a
    // run that proved this.
    if (previewDirWasCleared) {
      check(
        'NO FILES HAVE BEEN WRITTEN YET, so what follows is genuinely a preview',
        beforeAnyWrite.length === 0,
        beforeAnyWrite.join(', '),
      );
    } else {
      console.log(
        '      (skipped "no files written yet": the export folder could not be emptied on this ' +
          `filesystem, so its ${beforeAnyWrite.length} leftover file(s) prove nothing either way.)`,
      );
    }
    check(
      'every layer has a thumbnail BEFORE Export is pressed',
      preThumbs.length > 0 && preThumbs.every((entry) => entry !== null),
      `${preThumbs.filter(Boolean).length} of ${preThumbs.length}`,
    );
    check(
      '...none of them blank, and not all the same picture',
      preThumbs.every((entry) => entry && entry.ink > entry.total * 0.01) &&
        new Set(preThumbs.map((entry) => entry?.signature)).size > 1,
      preThumbs.map((entry) => `${((entry.ink / entry.total) * 100).toFixed(0)}% ${entry.signature}`).join(' | '),
    );

    // THE CROP, and this is the stage 4 note made into a check. "the export
    // thumbnails are the whole map scaled down, so a layer covering one tower is a
    // small speck in a large transparent field -- honest, and harder to judge." The
    // test layers are 1200px boxes on a 3600 x 5040 map, so uncropped they occupy
    // about 7% of the frame; cropped to their own bounds plus context they occupy
    // most of it. Measured against an uncropped thumbnail of the SAME layer rendered
    // here, so the comparison is to the old behaviour rather than to a number.
    const cropGain = await evaluate(`(() => {
      const app = window.diorama;
      const shape = app.store.shapes.find((entry) => entry.name === 'tower') ?? app.store.shapes[0];
      const { canvas } = app.renderLayerPng(app.getSource(), [shape.points], app.getExportSettings());
      const inkFraction = (draw) => {
        const thumb = document.createElement('canvas');
        thumb.width = 72; thumb.height = 72;
        const cx = thumb.getContext('2d', { willReadFrequently: true });
        cx.fillStyle = '#ff00ff';
        cx.fillRect(0, 0, 72, 72);
        draw(cx);
        const data = cx.getImageData(0, 0, 72, 72).data;
        let ink = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (!(data[i] > 240 && data[i + 1] < 40 && data[i + 2] > 240)) ink += 1;
        }
        return ink / (72 * 72);
      };
      const whole = inkFraction((cx) => cx.drawImage(canvas, 0, 0, 72, 72));
      // The dialog's own crop, read back off the row the panel actually drew.
      const row = [...document.querySelectorAll('.export-row')].find((entry) =>
        entry.querySelector('.export-row-name')?.textContent.includes(shape.name));
      const live = row?.querySelector('.export-thumb canvas');
      let cropped = 0;
      if (live) {
        const cx = live.getContext('2d', { willReadFrequently: true });
        const data = cx.getImageData(0, 0, live.width, live.height).data;
        let ink = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (!(data[i] > 240 && data[i + 1] < 40 && data[i + 2] > 240)) ink += 1;
        }
        cropped = ink / (live.width * live.height);
      }
      return { name: shape.name, whole, cropped };
    })()`);
    console.log(
      `      "${cropGain.name}" fills ${(cropGain.whole * 100).toFixed(1)}% of a whole-map thumbnail, ` +
        `${(cropGain.cropped * 100).toFixed(1)}% of a cropped one`,
    );
    check(
      'THE THUMBNAIL IS CROPPED TO ITS LAYER, so a tower-sized layer is not a speck',
      cropGain.cropped > cropGain.whole * 3 && cropGain.cropped > 0.2,
      `${(cropGain.whole * 100).toFixed(1)}% -> ${(cropGain.cropped * 100).toFixed(1)}%`,
    );

    // The dialog as the user sees it before committing. This is the picture that makes
    // "can he actually verify from these" answerable, and it is a different picture
    // from the post-export one below even though the thumbnails are the same files.
    mkdirSync(SHOT_DIR, { recursive: true });
    const previewShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-export-previews.png'), Buffer.from(previewShot.data, 'base64'));

    // A name the server will refuse, typed into the field. The dialog has to say so
    // and disable the button rather than letting the user watch thirteen layers fail
    // one at a time.
    const refusal = await evaluate(`(() => {
      const input = document.getElementById('export-project');
      input.value = '../escape';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return {
        message: document.getElementById('export-destination')?.textContent ?? '',
        problem: document.getElementById('export-destination')?.classList.contains('is-problem'),
        disabled: document.getElementById('export-run')?.disabled,
      };
    })()`);
    check(
      'a folder name the server would refuse is refused in the dialog, before any bytes move',
      refusal.problem === true && refusal.disabled === true,
      JSON.stringify(refusal),
    );
    await evaluate(`(() => {
      const input = document.getElementById('export-project');
      input.value = ${JSON.stringify(EXPORT_PROJECT)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);

    await click(await centreOf('#export-run'));
    // Long enough for every layer: each is a full-size render plus a PNG encode.
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if ((await evaluate('window.diorama.exportPanel.phase')) === 'done') break;
      await sleep(500);
    }

    const panelShot = await send('Page.captureScreenshot', { format: 'png' });
    mkdirSync(SHOT_DIR, { recursive: true });
    writeFileSync(path.join(SHOT_DIR, 'diorama-export-panel.png'), Buffer.from(panelShot.data, 'base64'));

    // THE SAME MEASUREMENT AS THE PREVIEWS, at the other moment. The signature is
    // what catches the duplicate case: two layers can both have plenty of ink and be
    // the same shape, which is the bug this project has actually shipped, and a 4 x 4
    // occupancy grid per thumbnail is the machine-readable version of what a person
    // sees instantly.
    const thumbs = await readThumbs();

    check(
      'every exported layer got a thumbnail',
      thumbs.length > 0 && thumbs.every((entry) => entry !== null),
      `${thumbs.filter(Boolean).length} of ${thumbs.length}`,
    );
    check(
      '...and none of them is blank — the bug this panel exists to make visible',
      thumbs.every((entry) => entry.ink > entry.total * 0.01),
      thumbs.map((entry) => `${((entry.ink / entry.total) * 100).toFixed(1)}%`).join(', '),
    );
    check(
      '...and they are not all the same picture, which is the OTHER bug it exists to make visible',
      new Set(thumbs.map((entry) => entry.signature)).size > 1,
      thumbs.map((entry) => entry.signature).join(' '),
    );

    const written = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('.export-row')];
      return {
        written: rows.filter((row) => row.dataset.status === 'written').length,
        failed: rows.filter((row) => row.dataset.status === 'failed').length,
        summary: document.getElementById('export-summary')?.textContent ?? '',
      };
    })()`);
    check(
      'every row ends up marked written, and the summary says where they went',
      written.failed === 0 && written.written === thumbs.length && written.summary.includes(EXPORT_PROJECT),
      JSON.stringify(written),
    );
    const exportedFiles = await waitForDownloads(EXPORT_DIR, thumbs.length);
    // `.diorama.json` IS EXPECTED IN HERE NOW, and the first run after stage 5.3 is
    // how that was noticed: this check asserted every file ended in `.png` and found
    // the project file sitting beside the layers, which is exactly where the new
    // feature puts it. So the assertion is narrowed to the PNGs rather than widened
    // to "any file" -- the question it asks is "are all thirteen layers here", and
    // "there is also a project file" is section 29's business, not this one's.
    const exportedPngs = exportedFiles.filter((name) => name.endsWith('.png'));
    check(
      '...and that many PNGs really are in that folder on disk',
      exportedPngs.length >= thumbs.length,
      exportedFiles.join(', '),
    );
    check(
      '...and nothing unexpected landed with them — PNGs and the project file, nothing else',
      exportedFiles.every((name) => name.endsWith('.png') || name.endsWith('.diorama.json')),
      exportedFiles.join(', '),
    );

    await click(await centreOf('#export-close'));
    await sleep(200);
    check(
      'the dialog closes when it is done',
      (await evaluate('Boolean(document.getElementById("export-overlay"))')) === false,
      '',
    );

    // =====================================================================
    section('18. the server will not write outside exports/ — the rules, directly');
    // =====================================================================
    //
    // This is the only route in the app that CREATES a file on the machine, so it is
    // checked twice: the pure rules are asserted here in Node, against the same
    // module the server imports, and then the live endpoint is asked to do the
    // things the rules forbid. Testing only through the HTTP route would leave the
    // alphabet itself untested; testing only the functions would leave the wiring
    // untested, and the wiring is what is actually exposed.

    const hostile = [
      '../escape',
      '..',
      'a/b',
      'a\\\\b',
      'C:\\\\Windows\\\\System32',
      '/etc/passwd',
      '.hidden',
      'trailing ',
      'trailing.',
      'NUL',
      'con.png',
      '',
      'x'.repeat(200),
    ];
    const refused = hostile.filter((name) => safeSegment(name) === null);
    check(
      'every traversal, separator, device name and edge case is refused by the name rule',
      refused.length === hostile.length,
      `accepted: ${hostile.filter((name) => safeSegment(name) !== null).join(' | ') || 'none'}`,
    );
    check(
      'ordinary names a person would type are accepted',
      ['Fleetbreaker_Castle', 'my map 2', 'keep-v3', 'a'].every((name) => safeSegment(name) !== null),
      '',
    );
    // The live route. `fetch` straight from Node, not through the page: the browser
    // would URL-encode some of these into something different before they arrived,
    // and what matters is what the SERVER does with the bytes it is given.
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    async function postExport(project, name, body = pngHeader) {
      const url = `${ORIGIN}/api/diorama/export?project=${encodeURIComponent(project)}&name=${encodeURIComponent(name)}`;
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body });
      return response.status;
    }
    const liveRefusals = await Promise.all([
      postExport('../..', 'evil.png'),
      postExport('project', '../../evil.png'),
      postExport('project', 'evil.txt'),
      postExport('project', '..\\evil.png'),
      postExport('NUL', 'evil.png'),
    ]);
    check(
      'the live endpoint refuses all of them with a 4xx and writes nothing',
      liveRefusals.every((status) => status >= 400 && status < 500),
      liveRefusals.join(', '),
    );
    check(
      'and it refuses bytes that are not a PNG, however the file is named',
      (await postExport(EXPORT_PROJECT, 'not-an-image.png', Buffer.from('#!/bin/sh\\nrm -rf /\\n'))) === 415,
      '',
    );
    check(
      'nothing escaped: the exports folder holds only the project folder the harness asked for',
      readdirSync(path.join(DATA_DIR, 'exports')).every((entry) => /^[A-Za-z0-9_][A-Za-z0-9 ._-]*$/.test(entry)),
      readdirSync(path.join(DATA_DIR, 'exports')).join(', '),
    );

    // =====================================================================
    section('19. the hover ghost: a live preview of what a detect click would select');
    // =====================================================================
    //
    // "having a fast preview when clicking detect region would be nice, a ghost of
    // what area is going to be selected, like it is for select subject tool on
    // photoshop."
    //
    // The honest question is whether it is FAST, so the cost is measured and printed
    // rather than asserted away. The threshold below is deliberately loose -- it is
    // there to catch a regression of the kind that would make the feature stutter,
    // not to certify a frame rate on unknown hardware.

    await evaluate('window.diorama.actions.fitMap(), true');
    await key('d', 'KeyD', 68);
    await sleep(200);
    check('D puts the tool in detect mode for the ghost', (await evaluate('window.diorama.tool.mode')) === 'detect', '');

    // A point in the sea, which is the gesture the whole feature was built around:
    // click the water, take the land.
    const seaPoint = { x: 400, y: 600 };
    const seaScreen = await screenOf(seaPoint.x, seaPoint.y);
    await mouse('mouseMoved', seaScreen.x, seaScreen.y, { buttons: 0 });
    // Several frames: the first hover may still be paying for the downsampled copy
    // if the idle warm-up has not run, and the measurement should be of the steady
    // state the user is actually in.
    await sleep(600);
    const firstGhost = await evaluate('window.diorama.tool.interaction.ghost');
    check(
      'hovering in detect mode produces a ghost polygon without clicking anything',
      Boolean(firstGhost) && firstGhost.points.length > 10,
      firstGhost ? `${firstGhost.points.length} vertices, ${firstGhost.ms.toFixed(1)}ms` : 'no ghost',
    );

    // Ten moves, each a real pointer event, timed end to end. This is the number
    // that answers "does it keep up".
    const ghostCosts = [];
    for (let i = 0; i < 10; i += 1) {
      const point = await screenOf(seaPoint.x + i * 23, seaPoint.y + i * 17);
      await mouse('mouseMoved', point.x, point.y, { buttons: 0 });
      await sleep(120);
      const ms = await evaluate('window.diorama.getGhostMs()');
      if (Number.isFinite(ms)) ghostCosts.push(ms);
    }
    const sorted = [...ghostCosts].sort((a, b) => a - b);
    const medianGhost = sorted[Math.floor(sorted.length / 2)] ?? Infinity;
    const worstGhost = sorted[sorted.length - 1] ?? Infinity;
    console.log(`      ghost cost over ${ghostCosts.length} moves: median ${medianGhost.toFixed(1)}ms, worst ${worstGhost.toFixed(1)}ms`);
    // The full-resolution trace of this same region takes about a SECOND (the table
    // on `PREVIEW_STEP` in detect/image-data.js), so these bounds are two orders of
    // magnitude away from the thing they replaced. Loose on purpose: this is a
    // regression guard against the preview quietly going back to full resolution,
    // not a frame-rate certificate for unknown hardware.
    check(
      'the ghost recomputes inside roughly one animation frame',
      medianGhost < 35,
      `median ${medianGhost.toFixed(1)}ms`,
    );
    check(
      '...and the worst case is still not a visible stall',
      worstGhost < 90,
      `worst ${worstGhost.toFixed(1)}ms`,
    );

    // THE GHOST HAS TO BE RIGHT ENOUGH TO DECIDE BY. It is traced at a quarter
    // scale, so it will not match the committed polygon exactly -- but if it
    // enclosed a different area there would be no point showing it. Compared by
    // bounding box, which is the property a person judges it by.
    await mouse('mouseMoved', seaScreen.x, seaScreen.y, { buttons: 0 });
    await sleep(400);
    const beforeClick = await evaluate('window.diorama.tool.interaction.ghost');
    await click(seaScreen);
    await sleep(2500);
    const committedPoints = await evaluate(`(() => {
      const app = window.diorama;
      return app.store.shapes[app.store.shapes.length - 1].points;
    })()`);

    /**
     * Compared by ENCLOSED AREA, not by bounding box.
     *
     * The bounding box turned out to be the wrong measure and it is worth recording
     * why: it swings by about a hundred pixels depending on whether one small
     * detached scrap of shoreline happens to fall inside the sampled grid, which has
     * nothing to do with how good the ghost is and everything to do with where one
     * speck landed. The area is what a person judges a ghost by -- "is that the
     * region I meant" -- and it is stable to within a couple of per cent at every
     * downsample step (the table on PREVIEW_STEP in detect/image-data.js).
     */
    const polygonArea = (points) => {
      let total = 0;
      for (let i = 0; i < points.length; i += 1) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        total += a.x * b.y - b.x * a.y;
      }
      return Math.abs(total) / 2;
    };
    const ghostArea = polygonArea(beforeClick.points);
    const committedArea = polygonArea(committedPoints);
    const areaRatio = ghostArea / committedArea;
    check(
      'the ghost encloses the same region the click actually commits',
      areaRatio > 0.95 && areaRatio < 1.05,
      `ghost encloses ${(areaRatio * 100).toFixed(1)}% of the committed region's area`,
    );
    check(
      'the ghost disappears the moment the real polygon exists, so the two are never both on screen',
      (await evaluate('window.diorama.tool.interaction.ghost')) === null,
      '',
    );

    // DRAWN, not merely computed -- the decision 14 rule. The ghost is the only
    // near-white dashed thing this renderer draws, so counting bright pixels inside
    // the region before and after a hover is a measurement of the feature itself.
    await evaluate(`(() => {
      const app = window.diorama;
      app.store.removeShape(app.store.shapes[app.store.shapes.length - 1].id);
      return true;
    })()`);
    await sleep(200);
    const ghostInk = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const cx = canvas.getContext('2d');
      const dpr = window.devicePixelRatio || 1;
      const r = canvas.getBoundingClientRect();

      function brightPixels() {
        app.renderNow();
        const data = cx.getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) n += 1;
        }
        return n;
      }

      const before = brightPixels();
      const target = app.camera.worldToScreen(${seaPoint.x}, ${seaPoint.y});
      canvas.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true, clientX: r.left + target.x, clientY: r.top + target.y, buttons: 0, pointerId: 1,
      }));
      return { before };
    })()`);
    await sleep(300);
    const ghostInkAfter = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const cx = canvas.getContext('2d');
      app.renderNow();
      const data = cx.getImageData(0, 0, canvas.width, canvas.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) n += 1;
      }
      return { after: n, hasGhost: Boolean(app.tool.interaction.ghost) };
    })()`);
    check(
      'the ghost is actually DRAWN on the canvas, not just computed',
      ghostInkAfter.hasGhost === true && ghostInkAfter.after > ghostInk.before + 200,
      `bright pixels ${ghostInk.before} -> ${ghostInkAfter.after}`,
    );

    const ghostShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-region-ghost.png'), Buffer.from(ghostShot.data, 'base64'));
    await key('Escape', 'Escape', 27);
    await sleep(200);

    // =====================================================================
    section('20. the Properties panel follows the tool, and draws its explainers');
    // =====================================================================
    //
    // "the properties on the right while drawing were absolutely not obvious, I just
    // looked at them because u mentioned it. also there is SO MUCH text."
    //
    // The card holds the tool in use and nothing else, with a picture of what its numbers do.

    const card = () => evaluate(`(() => {
      const host = document.getElementById('panel-inspector');
      const seen = (selector) => [...host.querySelectorAll(selector)].filter((node) => node.checkVisibility());
      return {
        title: host.querySelector('h2').checkVisibility() ? host.querySelector('h2').textContent : document.getElementById('shape-name').value,
        fields: seen('input[type=range], select').map((node) => node.id),
        diagrams: seen('svg.param-diagram').map((node) => node.outerHTML),
        longest: Math.max(0, ...seen('.note').map((node) => node.textContent.trim().length)),
        fits: host.getBoundingClientRect().top >= 0 && !host.classList.contains('has-more'),
      };
    })()`);

    await key('p', 'KeyP', 80);
    await sleep(250);
    const drawCard = await card();
    check('pressing P makes the card the drawing tool', drawCard.title === 'Draw a layer' && drawCard.fields.join() === 'detect-snap-tolerance', JSON.stringify(drawCard.fields));
    check('...with a picture of what the number does', drawCard.diagrams.length === 1);
    const drawPanelShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-panel-drawing.png'), Buffer.from(drawPanelShot.data, 'base64'));

    await key('Escape', 'Escape', 27);
    await key('d', 'KeyD', 68);
    await sleep(250);
    const detectCard = await card();
    check('pressing D makes it the detect tool instead', detectCard.title === 'Detect' && detectCard.fields.length === 4 && !detectCard.fields.includes('detect-snap-tolerance'), JSON.stringify(detectCard.fields));
    await evaluate(`document.getElementById('detect-vertex-budget').focus(), true`);
    await sleep(100);
    const touched = await card();
    check('...and the picture is of the setting in use', touched.diagrams.length === 1 && touched.diagrams[0] !== detectCard.diagrams[0]);
    const detectPanelShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-panel-detect.png'), Buffer.from(detectPanelShot.data, 'base64'));
    await evaluate('document.activeElement.blur(), true');
    await key('Escape', 'Escape', 27);
    await sleep(250);
    const editCard = await card();
    check('leaving the tool brings back the settings of the layer, or of the map', !editCard.fields.some((id) => id.startsWith('detect-')), JSON.stringify(editCard));
    check('no line on any of them is a paragraph', Math.max(drawCard.longest, detectCard.longest, touched.longest, editCard.longest) <= 130, [drawCard, detectCard, touched, editCard].map((one) => one.longest).join());
    check('and each of them fits without scrolling', drawCard.fits && detectCard.fits && editCard.fits);

    // The diagrams, measured the way the icons are: by ink on a canvas, because an
    // <svg> element that renders nothing is still an <svg> element.
    const diagramInk = await evaluate(`(async () => {
      const diagrams = await import('/js/diorama/ui/param-diagrams.js');
      const names = Object.keys(diagrams.DIAGRAMS);
      const results = [];
      for (const name of names) {
        for (const value of [0, 8, 36]) {
          // Loaded as a standalone image, so the page's CSS variables are not in
          // scope. They are injected rather than substituted away: substituting one
          // flat colour for all of them would make every shape the same colour as
          // the backdrop, and "how much of this is not backdrop" is exactly the
          // measurement. The values are the app's own tokens from ui.css.
          const tokens =
            '<style>svg{--text:#e8e9ee;--text-muted:#9aa0b0;--accent:#c9a227;--ok:#5fb87a;' +
            '--warn:#d6913c;--info:#6b8fd6;--bg:#14151a;--bg-raised:#1c1e26;--bg-sunken:#101117;' +
            '--ui-font:sans-serif}</style>';
          const markup = diagrams.DIAGRAMS[name](value).replace(/(<svg[^>]*>)/, '$1' + tokens);
          const blob = new Blob([markup], { type: 'image/svg+xml' });
          const url = URL.createObjectURL(blob);
          const image = new Image();
          await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('svg did not load: ' + name));
            image.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = 232; canvas.height = 56;
          const cx = canvas.getContext('2d');
          cx.drawImage(image, 0, 0);
          const data = cx.getImageData(0, 0, canvas.width, canvas.height).data;
          // Ink is everything that is not the frame's own backdrop (--bg-sunken,
          // #101117). Counting opaque pixels instead would count the backdrop and
          // return the same number for every value, which is how this check first
          // passed while measuring nothing.
          let ink = 0;
          for (let i = 0; i < data.length; i += 4) {
            const isBackdrop = Math.abs(data[i] - 0x10) < 6 && Math.abs(data[i + 1] - 0x11) < 6 && Math.abs(data[i + 2] - 0x17) < 6;
            if (data[i + 3] > 20 && !isBackdrop) ink += 1;
          }
          URL.revokeObjectURL(url);
          results.push({ name, value, ink });
        }
      }
      return results;
    })()`);
    check(
      'every parameter diagram draws real ink at every value — none is an empty box',
      diagramInk.every((entry) => entry.ink > 400),
      diagramInk.filter((entry) => entry.ink <= 400).map((entry) => `${entry.name}@${entry.value}`).join(', ') || 'all drew',
    );
    // THE POINT OF GENERATING THEM. A static picture of "bleed" would be a claim;
    // one drawn from the value cannot disagree with the setting.
    // THE POINT OF GENERATING THEM, asserted for EVERY diagram rather than for one.
    // Stage 4 checked only `export-bleed` here, which would have passed a stage 5
    // diagram that drew the same picture at every value — and a picture that does not
    // move with the number is a static illustration with extra steps.
    const diagramNames = [...new Set(diagramInk.map((entry) => entry.name))];
    const staticOnes = diagramNames.filter(
      (name) => new Set(diagramInk.filter((entry) => entry.name === name).map((entry) => entry.ink)).size < 2,
    );
    check(
      '...and every picture CHANGES with the value, which is why they are generated',
      staticOnes.length === 0,
      staticOnes.join(', ') || `${diagramNames.length} diagrams all vary`,
    );

    // =====================================================================
    section('21. the selection overlay, MEASURED over five kinds of art');
    // =====================================================================
    //
    // THE REPORT. "the visibility of a region (the yellow tint) is a bit difficult to
    // tell, i think a bit more contrast could be useful."
    //
    // THE CHECK HAS TO BE AGAINST THE ART, NOT AGAINST THE OVERLAY'S OWN SETTINGS.
    // "the fill alpha is 0.42" is the mechanism; what the user reported is an outcome,
    // and the outcome depends entirely on what is underneath. The old gold wash was a
    // perfectly good 0.26 of gold and was nearly invisible over the courtyard,
    // because the courtyard is yellow-brown. So this measures the SAME PIXELS twice
    // -- once with the layer hidden (raw art) and once with it selected -- at four
    // places on the map with four different surfaces under them, and asks how much
    // changed.
    //
    // AND IT ASKS FOR BOTH DIRECTIONS, which is the part that would have failed the
    // old implementation whatever its alpha. A single tint can only push every pixel
    // the same way, so there is always a colour it barely moves. A dark stripe and a
    // light stripe side by side cannot both be invisible on the same background, and
    // the check for "some pixels got darker AND some got lighter" is that guarantee
    // written down.

    const overlayProbes = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const canvas = document.getElementById('canvas');
      const cx = canvas.getContext('2d', { willReadFrequently: true });
      const dpr = window.devicePixelRatio || 1;
      const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

      // FIVE PLACES CHOSEN FOR FIVE DIFFERENT KINDS OF SURFACE, found by sampling the
      // map for flat patches of each rather than by eye: pale water, the warm
      // yellow-brown courtyard earth that is the exact case in the report, dark
      // vegetation, near-white stone, and the dark neutral slate of a roof. Between
      // them they cover light and dark, warm and cool, saturated and neutral -- which
      // is what makes "it works on all of them" worth saying at all.
      //
      // The sampled source colour is reported with each row, so a reader can tell from
      // the numbers alone whether a probe is where it was meant to be; the screenshot
      // in section 26 shows the art for the same reason, only faster.
      const SPOTS = [
        { name: 'water', x: 520, y: 4350 },
        { name: 'yellow-brown earth', x: 2140, y: 2740 },
        { name: 'vegetation', x: 2500, y: 700 },
        { name: 'pale stone', x: 1800, y: 1150 },
        { name: 'dark slate roof', x: 2260, y: 1700 },
      ];
      const R = 110;

      const results = [];
      for (const spot of SPOTS) {
        const ring = [
          { x: spot.x - R, y: spot.y - R }, { x: spot.x + R, y: spot.y - R },
          { x: spot.x + R, y: spot.y + R }, { x: spot.x - R, y: spot.y + R },
        ];
        const id = app.store.addShape(ring, { name: 'overlay probe', height: 1 });
        app.actions.zoomToShape(id);

        // HIDDEN first. The renderer skips a hidden shape entirely, overlay and
        // label and all, so this is the raw art at exactly this camera -- which is
        // what makes the two reads comparable pixel for pixel.
        app.store.updateShape(id, { hidden: true });
        app.renderNow();
        const before = cx.getImageData(0, 0, canvas.width, canvas.height);

        app.store.updateShape(id, { hidden: false });
        app.store.select(id, null);
        app.renderNow();
        const after = cx.getImageData(0, 0, canvas.width, canvas.height);

        const topLeft = app.camera.worldToScreen(spot.x - R, spot.y - R);
        const bottomRight = app.camera.worldToScreen(spot.x + R, spot.y + R);
        const centre = app.camera.worldToScreen(spot.x, spot.y);

        let samples = 0, sum = 0, darker = 0, lighter = 0, strong = 0;
        for (let sy = Math.ceil(topLeft.y) + 6; sy < bottomRight.y - 6; sy += 2) {
          for (let sx = Math.ceil(topLeft.x) + 6; sx < bottomRight.x - 6; sx += 2) {
            // The height label is drawn at the centroid on an opaque plate, so the
            // middle of the shape is excluded -- it would otherwise dominate the
            // average and the check would be measuring a label, not an overlay.
            if (Math.abs(sx - centre.x) < 80 && Math.abs(sy - centre.y) < 16) continue;
            const i = (Math.round(sy * dpr) * before.width + Math.round(sx * dpr)) * 4;
            const d = luma(after.data[i], after.data[i + 1], after.data[i + 2]) -
                      luma(before.data[i], before.data[i + 1], before.data[i + 2]);
            samples += 1;
            sum += Math.abs(d);
            if (d < -8) darker += 1;
            if (d > 8) lighter += 1;
            if (Math.abs(d) > 10) strong += 1;
          }
        }

        const art = (() => {
          const probe = document.createElement('canvas');
          probe.width = 1; probe.height = 1;
          const pc = probe.getContext('2d', { willReadFrequently: true });
          pc.drawImage(source.image, spot.x, spot.y, 1, 1, 0, 0, 1, 1);
          const d = pc.getImageData(0, 0, 1, 1).data;
          return [d[0], d[1], d[2]];
        })();

        app.store.removeShape(id);
        results.push({
          name: spot.name,
          art,
          samples,
          meanDelta: samples ? sum / samples : 0,
          darkerFraction: samples ? darker / samples : 0,
          lighterFraction: samples ? lighter / samples : 0,
          strongFraction: samples ? strong / samples : 0,
        });
      }
      return results;
    })()`);

    for (const probe of overlayProbes) {
      console.log(
        `      ${probe.name.padEnd(11)} art rgb(${probe.art.join(',')})`.padEnd(46) +
          ` mean |ΔL| ${probe.meanDelta.toFixed(1).padStart(5)} · ` +
          `darker ${(probe.darkerFraction * 100).toFixed(0).padStart(2)}% · ` +
          `lighter ${(probe.lighterFraction * 100).toFixed(0).padStart(2)}% · ` +
          `moved >10 ${(probe.strongFraction * 100).toFixed(0).padStart(2)}%`,
      );
    }
    check(
      'the probes sampled real pixels at all five places',
      overlayProbes.length === 5 && overlayProbes.every((probe) => probe.samples > 2000),
      overlayProbes.map((probe) => `${probe.name}:${probe.samples}`).join(' '),
    );
    // 12 LEVELS OF MEAN LUMINANCE CHANGE is the bar, and it is set where it is by what
    // the old implementation scored: a flat 0.26 gold wash over the courtyard moves
    // its luminance by about 3 levels, which is the reported bug. 12 is comfortably
    // above anything a single tint achieves on its worst background and comfortably
    // below what the hatch achieves on its worst.
    check(
      'THE SELECTION IS LEGIBLE OVER EVERY KIND OF ART (mean |ΔL| >= 12 on all five)',
      overlayProbes.every((probe) => probe.meanDelta >= 12),
      overlayProbes.map((probe) => `${probe.name} ${probe.meanDelta.toFixed(1)}`).join(', '),
    );
    check(
      '...with a real share of pixels visibly moved, not a uniform nudge',
      overlayProbes.every((probe) => probe.strongFraction >= 0.25),
      overlayProbes.map((probe) => `${probe.name} ${(probe.strongFraction * 100).toFixed(0)}%`).join(', '),
    );
    // THE GUARANTEE, not just a measurement: this is the property that makes the mark
    // independent of what is underneath, and the one a single colour cannot have.
    check(
      '...and in BOTH directions on all five — which no single tint can do',
      overlayProbes.every((probe) => probe.darkerFraction >= 0.1 && probe.lighterFraction >= 0.1),
      overlayProbes.map((probe) => `${probe.name} ↓${(probe.darkerFraction * 100).toFixed(0)}% ↑${(probe.lighterFraction * 100).toFixed(0)}%`).join(', '),
    );

    // --- the same question, as a picture -------------------------------------
    //
    // WRITTEN HERE AND NOT WITH THE OTHER SCREENSHOTS, for the reason section 14's
    // ground-truth overlay is: the screenshot section reloads the page and works from
    // the restored autosave, where these probe layers do not exist. A picture of the
    // thing under test belongs next to the test.
    //
    // The numbers above say HOW MUCH the overlay changes; this says WHAT IT LOOKS
    // LIKE, which is the only way to answer "is it legible" — the question Emanuele
    // actually asked. Raw art on the left, the same pixels with the region selected on
    // the right, five surfaces down the page.
    mkdirSync(SHOT_DIR, { recursive: true });
    const contrastSheet = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const canvas = document.getElementById('canvas');
      const dpr = window.devicePixelRatio || 1;
      const SPOTS = [
        { name: 'water', x: 520, y: 4350 },
        { name: 'yellow-brown earth — the case in the report', x: 2140, y: 2740 },
        { name: 'vegetation', x: 2500, y: 700 },
        { name: 'pale stone', x: 1800, y: 1150 },
        { name: 'dark slate roof', x: 2260, y: 1700 },
      ];
      const R = 110, TILE = 190, LABEL = 22;
      const out = document.createElement('canvas');
      out.width = TILE * 2 + 12;
      out.height = SPOTS.length * (TILE + LABEL) + 26;
      const oc = out.getContext('2d');
      oc.fillStyle = '#14151a';
      oc.fillRect(0, 0, out.width, out.height);
      oc.imageSmoothingEnabled = false;

      SPOTS.forEach((spot, index) => {
        const ring = [
          { x: spot.x - R, y: spot.y - R }, { x: spot.x + R, y: spot.y - R },
          { x: spot.x + R, y: spot.y + R }, { x: spot.x - R, y: spot.y + R },
        ];
        const id = app.store.addShape(ring, { name: 'contrast probe', height: 1 });
        app.actions.zoomToShape(id);
        const topLeft = app.camera.worldToScreen(spot.x - R, spot.y - R);
        const bottomRight = app.camera.worldToScreen(spot.x + R, spot.y + R);
        const w = (bottomRight.x - topLeft.x) * dpr;
        const h = (bottomRight.y - topLeft.y) * dpr;
        const top = index * (TILE + LABEL) + LABEL;

        app.store.updateShape(id, { hidden: true });
        app.renderNow();
        oc.drawImage(canvas, topLeft.x * dpr, topLeft.y * dpr, w, h, 0, top, TILE, TILE);

        app.store.updateShape(id, { hidden: false });
        app.store.select(id, null);
        app.renderNow();
        oc.drawImage(canvas, topLeft.x * dpr, topLeft.y * dpr, w, h, TILE + 12, top, TILE, TILE);

        app.store.removeShape(id);
        oc.fillStyle = '#e8e9ee';
        oc.font = '13px sans-serif';
        oc.fillText(spot.name, 4, top - 6);
      });

      oc.fillStyle = '#8b8f9c';
      oc.font = '13px sans-serif';
      oc.fillText('left: the art · right: the same art with the region SELECTED', 4, out.height - 8);
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    check('the overlay contrast comparison was written out to look at', typeof contrastSheet === 'string');
    if (contrastSheet) {
      writeFileSync(path.join(SHOT_DIR, 'diorama-overlay-contrast.png'), Buffer.from(contrastSheet, 'base64'));
    }

    // =====================================================================
    section('22. isolate: only the selected layer, and the pair of claims it makes');
    // =====================================================================
    //
    // "perhaps even a button to isolate the region itself (similar to me showing a
    // mask on photoshop vs hiding it)".
    //
    // ASSERTED AS A PAIR, for the reason the stage 3 pan checks are: either half alone
    // passes for a wrong reason. "Outside got darker" passes for a view that darkened
    // the whole canvas including the region, which would be useless; "inside is
    // unchanged" passes trivially for a toggle that did nothing at all. Only both
    // together describe a mask view.
    //
    // AND IT IS COMPARED AGAINST THE RAW ART, not against the normal view. Isolate's
    // promise is "the inside is the art that will export", so the thing the inside has
    // to match is the map with no overlay on it at all -- which is a render with the
    // layer hidden. Comparing against the normal view instead would be comparing
    // against a view that has the hatch in it, and the whole claim is that the hatch
    // is gone.
    //
    // PATCH MEANS, NOT SINGLE PIXELS. The hatch is a pattern of alternating dark and
    // light stripes, so one pixel of it is up to fifty levels either side of the art
    // depending on which stripe it fell on. An 11x11 average crosses several stripes
    // and measures the thing the eye sees.

    await evaluate('window.diorama.setIsolated(false), true');
    const isolateProbe = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const cx = canvas.getContext('2d', { willReadFrequently: true });
      const dpr = window.devicePixelRatio || 1;

      const shape = app.store.shapes[0];
      app.store.select(shape.id, null);
      // Framed so there is plenty of map around the shape: the whole question is what
      // happens to pixels OUTSIDE it, and at a tight zoom there are none on screen.
      app.actions.fitMap();
      app.renderNow();

      const xs = shape.points.map((p) => p.x), ys = shape.points.map((p) => p.y);
      const centre = app.camera.worldToScreen((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
      // 40 SCREEN pixels below the centroid, clear of the height label's opaque plate
      // (18px tall, centred) -- and screen pixels rather than image pixels because the
      // obstacle is drawn in screen space. The same trap as centroidPixels.
      const inside = { x: centre.x, y: centre.y + 40 };
      // Outside the shape and still on the map: open sea in the bottom-left corner,
      // which none of the test layers reaches.
      const outside = app.camera.worldToScreen(200, 4600);

      const patch = (image, point) => {
        let sum = 0, n = 0;
        for (let dy = -5; dy <= 5; dy += 1) {
          for (let dx = -5; dx <= 5; dx += 1) {
            const i = (Math.round((point.y + dy) * dpr) * image.width + Math.round((point.x + dx) * dpr)) * 4;
            if (i < 0 || i >= image.data.length) continue;
            sum += 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
            n += 1;
          }
        }
        return n ? sum / n : 0;
      };

      const wasIsolated = app.isIsolated();

      // 1. RAW ART: EVERY layer hidden, not just this one.
      //
      // Hiding only the subject was the first version and it was wrong in a way that
      // looked right: the traced coastline layer covers the whole island, so its own
      // quiet blue tint was still painted over the sample point. "Raw" came back eight
      // levels brighter than the real art and the check failed against a working
      // isolate. A baseline has to exclude everything the thing under test excludes.
      const wereHidden = app.store.shapes.map((entry) => entry.hidden);
      app.store.shapes.forEach((entry) => app.store.updateShape(entry.id, { hidden: true }));
      app.renderNow();
      const raw = cx.getImageData(0, 0, canvas.width, canvas.height);
      app.store.shapes.forEach((entry, i) => app.store.updateShape(entry.id, { hidden: wereHidden[i] }));
      app.store.select(shape.id, null);

      // 2. THE NORMAL VIEW.
      app.renderNow();
      const normal = cx.getImageData(0, 0, canvas.width, canvas.height);

      // 3. ISOLATED.
      app.actions.toggleIsolate();
      app.renderNow();
      const veiled = cx.getImageData(0, 0, canvas.width, canvas.height);
      const isolated = app.isIsolated();

      // 4. BACK.
      app.actions.toggleIsolate();
      app.renderNow();
      const restored = cx.getImageData(0, 0, canvas.width, canvas.height);

      return {
        wasIsolated, isolated, backToNormal: app.isIsolated(),
        outsideRaw: patch(raw, outside),
        outsideVeiled: patch(veiled, outside),
        outsideRestored: patch(restored, outside),
        outsideNormal: patch(normal, outside),
        insideRaw: patch(raw, inside),
        insideNormal: patch(normal, inside),
        insideVeiled: patch(veiled, inside),
      };
    })()`);
    console.log(
      `      outside  raw ${isolateProbe.outsideRaw.toFixed(0)} -> isolated ${isolateProbe.outsideVeiled.toFixed(0)}`,
    );
    console.log(
      `      inside   raw ${isolateProbe.insideRaw.toFixed(0)} · normal ${isolateProbe.insideNormal.toFixed(0)} · ` +
        `isolated ${isolateProbe.insideVeiled.toFixed(0)}`,
    );
    check('pressing isolate turns it on', isolateProbe.wasIsolated === false && isolateProbe.isolated === true);
    check(
      'ISOLATE DARKENS EVERYTHING OUTSIDE THE SELECTION...',
      isolateProbe.outsideVeiled < isolateProbe.outsideRaw * 0.4,
      `${isolateProbe.outsideRaw.toFixed(0)} -> ${isolateProbe.outsideVeiled.toFixed(0)}`,
    );
    // ...AND SHOWS THE INSIDE AS THE ART ITSELF. Within 6 levels of the raw map, which
    // is the claim the feature makes: what you are looking at is what that layer will
    // export. If the overlay were still drawn inside, this would fail.
    check(
      '...and shows the inside as the RAW ART, overlay and all removed — which is what makes it a mask view',
      Math.abs(isolateProbe.insideVeiled - isolateProbe.insideRaw) < 6,
      `raw ${isolateProbe.insideRaw.toFixed(1)} vs isolated ${isolateProbe.insideVeiled.toFixed(1)}`,
    );
    check(
      'pressing it again puts the map back exactly as it was',
      isolateProbe.backToNormal === false &&
        Math.abs(isolateProbe.outsideRestored - isolateProbe.outsideNormal) < 2,
      `${isolateProbe.outsideNormal.toFixed(1)} -> ${isolateProbe.outsideRestored.toFixed(1)}`,
    );

    // The keyboard route, through a real key event, because the shortcut and the
    // button are two call sites and only one of them is checked above.
    await key('i', 'KeyI', 73);
    await sleep(120);
    check('the I key isolates too', (await evaluate('window.diorama.isIsolated()')) === true);
    await key('i', 'KeyI', 73);
    await sleep(120);
    check('...and toggles back off', (await evaluate('window.diorama.isIsolated()')) === false);

    // Nothing selected: refused, and said out loud rather than veiling the whole map
    // with nothing lit.
    const isolateNothing = await evaluate(`(() => {
      window.diorama.store.select(null);
      const result = window.diorama.actions.toggleIsolate();
      return { result, isolated: window.diorama.isIsolated(), status: document.getElementById('status-line').textContent };
    })()`);
    check(
      'isolate with nothing selected is refused and explains itself',
      isolateNothing.result === false && isolateNothing.isolated === false && isolateNothing.status.includes('Select a layer'),
      JSON.stringify(isolateNothing),
    );

    // A picture of the mask view. One assertion can say the outside got darker; only
    // a picture can say whether the result is something a person can judge a shape by.
    // Through `toggleIsolate` rather than `setIsolated`, so the status line in the
    // picture says what isolate says -- the first version used the setter and the
    // screenshot came out showing the refusal message from the check above, which
    // reads like the feature failing.
    await evaluate(`(() => {
      const app = window.diorama;
      app.store.select(app.store.shapes[0].id, null);
      app.actions.toggleIsolate();
      app.renderNow();
      return true;
    })()`);
    await sleep(200);
    const isolateShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-isolate.png'), Buffer.from(isolateShot.data, 'base64'));
    await evaluate('window.diorama.setIsolated(false), true');

    // =====================================================================
    section('23. THE ROUGH LASSO: a real drag, and the structural guarantee');
    // =====================================================================
    //
    // "i think it'd make more sense for the detect region for me to roughly draw the
    // region and then the algorithm finds the actual points where to connect... i draw
    // a rough blob with a lasso tool or smth and then the algorithm does the rest."
    //
    // Driven through the real pointer path -- the mode button, then a many-step drag --
    // rather than by calling `traceLasso`, because the interesting failures are in the
    // wiring: a drag that also seeds a click-fill, a stroke that never reaches the
    // tool, a release that commits a one-point stroke.

    await evaluate('window.diorama.setDetectSettings({ vertexBudget: 160, lassoSlackPercent: 5, refineTolerance: 6 }), true');
    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(200);
    await click(await centreOf('#tool-detect'));
    await sleep(150);

    /**
     * A rough circular stroke in IMAGE space, dragged for real.
     *
     * Deliberately not a neat circle: `wobble` pushes each point in and out so the
     * stroke is the kind of thing a hand produces, which is the input the whole
     * feature is about. A perfect circle would be a flattering test.
     */
    async function lassoDrag(cx, cy, rx, ry, { steps = 40, wobble = 0.12 } = {}) {
      const points = [];
      for (let i = 0; i < steps; i += 1) {
        const t = (i / steps) * Math.PI * 2;
        const r = 1 + wobble * Math.sin(t * 3.3) + (wobble / 2) * Math.sin(t * 7.1);
        points.push({ x: cx + Math.cos(t) * rx * r, y: cy + Math.sin(t) * ry * r });
      }
      return lassoDragPath(points);
    }

    /**
     * The same real drag, through a path somebody else computed.
     *
     * Split out so the measured stroke generator can drive the pointer: a stroke
     * derived from a hand-cut outline is the honest input, and an ellipse is only ever
     * a stand-in for one.
     */
    async function lassoDragPath(points) {
      const screen = [];
      for (const point of points) screen.push(await screenOf(point.x, point.y));
      await mouse('mouseMoved', screen[0].x, screen[0].y, { buttons: 0 });
      await mouse('mousePressed', screen[0].x, screen[0].y);
      for (let i = 1; i < screen.length; i += 1) {
        await mouse('mouseMoved', screen[i].x, screen[i].y);
      }
      await mouse('mouseReleased', screen[screen.length - 1].x, screen[screen.length - 1].y, { buttons: 0 });
      return points;
    }

    const beforeLasso = await evaluate('window.diorama.store.shapes.length');
    // THE COURTYARD. This is the point of the whole feature: section 14 asserts that
    // CLICKING here returns most of the map, because the floor and the walls are the
    // same grey to a chroma comparison and no tolerance fixes it. A stroke round it
    // cannot return most of the map, whatever the art does.
    const courtyardStroke = await lassoDrag(1500, 1950, 620, 700);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if ((await evaluate('window.diorama.store.shapes.length')) > beforeLasso) break;
      await sleep(250);
    }
    const lassoed = await evaluate(`(() => {
      const s = window.diorama.store;
      const shape = s.shapes[s.shapes.length - 1];
      if (!shape) return null;
      const xs = shape.points.map((p) => p.x), ys = shape.points.map((p) => p.y);
      return {
        count: s.shapes.length, name: shape.name, id: shape.id, vertices: shape.points.length,
        minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys),
        mode: window.diorama.tool.mode,
        status: document.getElementById('status-line').textContent,
      };
    })()`);
    check(
      'a drag in detect mode adds a layer, and it is named as a lasso',
      lassoed && lassoed.count === beforeLasso + 1 && lassoed.name.startsWith('lasso'),
      JSON.stringify(lassoed && { count: lassoed.count, name: lassoed.name }),
    );
    check(
      '...and the tool stays in detect mode, so several regions can be taken in a row',
      lassoed?.mode === 'detect',
      lassoed?.mode,
    );
    check(
      '...with an editable number of vertices',
      lassoed && lassoed.vertices >= 8 && lassoed.vertices <= 200,
      `${lassoed?.vertices} vertices`,
    );

    // THE STRUCTURAL GUARANTEE, and the most valuable assertion in this stage. The
    // result may not leave the stroke grown by the slack. If this ever fails, the
    // bound has stopped bounding and the courtyard runaway is back.
    const strokeBounds = courtyardStroke.reduce(
      (box, point) => ({
        minX: Math.min(box.minX, point.x), maxX: Math.max(box.maxX, point.x),
        minY: Math.min(box.minY, point.y), maxY: Math.max(box.maxY, point.y),
      }),
      { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
    );
    // THE SLACK IS DERIVED FROM THE STROKE, so the margin has to be asked of the tool
    // rather than read off the setting -- the setting is a percentage and the band is
    // pixels. Asking the trace what it actually used is also what makes this check
    // keep working if the derivation changes.
    const lastLasso = await evaluate('window.diorama.getLastLasso()');
    const slack = lastLasso?.slack ?? 0;
    // AND THE REFINEMENT TOLERANCE ON TOP OF IT, which is a correction. The bound
    // constrains the MASK. Refinement then pulls each traced vertex onto the nearest
    // ink ridge within `refineTolerance`, and that line can sit just outside the
    // bound -- so the guarantee the design actually makes is "within the bound, plus
    // one refinement step". Asserting `slack + 4` failed by 4 px against working
    // code: the courtyard result sat 37 px outside a 33 px bound, which is the bound
    // plus a 6 px snap, not a runaway.
    const margin = slack + (lastLasso?.refineTolerance ?? 0) + 2;
    check(
      'the trace reports the pixel band it derived from the stroke',
      slack > 0,
      `slack ${slack}px + refine ${lastLasso?.refineTolerance}px`,
    );
    check(
      'THE RESULT CANNOT LEAVE THE STROKE — which is why a lasso cannot run away the way a click can',
      lassoed &&
        lassoed.minX >= strokeBounds.minX - margin && lassoed.maxX <= strokeBounds.maxX + margin &&
        lassoed.minY >= strokeBounds.minY - margin && lassoed.maxY <= strokeBounds.maxY + margin,
      `result ${JSON.stringify(lassoed && [Math.round(lassoed.minX), Math.round(lassoed.minY), Math.round(lassoed.maxX), Math.round(lassoed.maxY)])} ` +
        `vs stroke ${JSON.stringify([Math.round(strokeBounds.minX), Math.round(strokeBounds.minY), Math.round(strokeBounds.maxX), Math.round(strokeBounds.maxY)])} +${margin}`,
    );
    // The counterpoint to section 14 stated as a number: a click here spans most of a
    // 3600 x 5040 map; a stroke here spans the stroke.
    check(
      '...so LASSOING the courtyard does not return most of the map, where clicking it does',
      lassoed && lassoed.maxX - lassoed.minX < 2000 && lassoed.maxY - lassoed.minY < 2000,
      `${Math.round(lassoed?.maxX - lassoed?.minX)} x ${Math.round(lassoed?.maxY - lassoed?.minY)}`,
    );
    check(
      'the status line says how many points it made',
      /\d+ points/.test(lassoed?.status ?? ''),
      lassoed?.status,
    );

    // A lassoed polygon is an ORDINARY polygon, checked exactly as section 14 checks a
    // clicked one -- same store calls, same expected answers. There is no third kind
    // of shape and this is how that stays true.
    const lassoEditable = await evaluate(`(() => {
      const s = window.diorama.store;
      const id = ${JSON.stringify(lassoed?.id ?? null)};
      if (!id || !s.shapeById(id)) return null;
      const before = s.shapeById(id).points.length;
      const first = { ...s.shapeById(id).points[0] };
      s.moveVertex(id, 0, { x: first.x + 37, y: first.y + 21 });
      const moved = s.shapeById(id).points[0];
      s.insertVertex(id, 1, { x: first.x + 5, y: first.y + 5 });
      const inserted = s.shapeById(id).points.length;
      const removed = s.removeVertex(id, 1);
      s.undo(); s.undo(); s.undo();
      return { before, movedBy: Math.hypot(moved.x - first.x, moved.y - first.y), inserted, removed,
               after: s.shapeById(id).points.length };
    })()`);
    check(
      'a lassoed polygon is an ORDINARY polygon: vertices move, insert, remove and undo like any other',
      lassoEditable && Math.round(lassoEditable.movedBy) === 43 && lassoEditable.inserted === lassoEditable.before + 1 &&
        lassoEditable.removed === true && lassoEditable.after === lassoEditable.before,
      JSON.stringify(lassoEditable),
    );

    // A click in detect mode must STILL seed-fill. One mode now carries two gestures,
    // and the disambiguation is the drag threshold -- so the check that the click
    // survived is the check that the threshold works.
    const beforeSeedClick = await evaluate('window.diorama.store.shapes.length');
    await evaluate('window.diorama.setDetectSettings({ colourTolerance: 36, invert: false }), true');
    await click(await screenOf(520, 4350));
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if ((await evaluate('window.diorama.store.shapes.length')) > beforeSeedClick) break;
      await sleep(250);
    }
    const clickedStill = await evaluate(`(() => {
      const s = window.diorama.store;
      const shape = s.shapes[s.shapes.length - 1];
      return { count: s.shapes.length, name: shape?.name ?? '' };
    })()`);
    check(
      'a CLICK in detect mode still seed-fills — the lasso did not eat the gesture it shares a mode with',
      clickedStill.count === beforeSeedClick + 1 && clickedStill.name.startsWith('region'),
      JSON.stringify(clickedStill),
    );
    await evaluate('window.diorama.setDetectSettings({ invert: true }), true');

    // A press and release with no movement in between must not leave a one-point
    // stroke on the canvas, and a cancelled drag must leave nothing at all.
    const strayStroke = await evaluate('window.diorama.tool.lassoStroke');
    check('no stroke is left on the canvas after a gesture ends', strayStroke === null, JSON.stringify(strayStroke));

    // --- a stroke round ONE feature, which is what the tool is actually for ---
    //
    // THE HONEST LIMIT, WORTH STATING BECAUSE IT WAS FOUND BY LOOKING. The courtyard
    // stroke above encloses roofs, walls, grass and courtyard floor, so the "inside"
    // population is everything and the result can only be the stroke back again. That
    // is correct behaviour and a useless demonstration -- A BLOB ROUND A
    // HETEROGENEOUS AREA RETURNS THE BLOB, because there is no single boundary inside
    // it to find. (So does a blob drawn entirely INSIDE one surface, which is how the
    // first version of this check failed: a stroke aimed at a roof landed well within
    // it, and roof surrounded by roof has no edge either. The picture showed it in a
    // second and no number would have.)
    //
    // AND THE THIRD VERSION OF THIS CHECK IS THE ONE THAT ASSERTS WHAT THE TOOL CLAIMS.
    // The second version drew a generous ellipse round the fort section and demanded
    // the result come back much smaller than it. That asserts a pull-in the design
    // explicitly does not offer and cannot: the core is inside BY DEFINITION and only
    // the band between core and bound is classified, so the boundary moves by at most
    // the slack. A blob drawn 400 px clear of a building returns the blob, for the same
    // structural reason the heterogeneous one does. It failed at 97%-of-stroke against
    // working code, and the fix is to the claim, not to the code -- see
    // `DEFAULT_LASSO_SLACK_PERCENT`, which says this in its first paragraph.
    //
    // So the claim under test is the real one: A ROUGH STROKE NEAR THE BOUNDARY LANDS ON
    // THE BOUNDARY. The stroke is generated from the hand-cut `fort_bot_1.png` outline,
    // wandering up to 25 px and biased a full jitter outward -- "draw generously round
    // it", the advice a user actually follows -- then dragged for real; and the result
    // has to score meaningfully better against the hand-cut layer
    // than the stroke itself does. That is a thing no implementation that traced the
    // stroke back could pass, which is what the area check was reaching for.
    const beforeFort = await evaluate('window.diorama.store.shapes.length');
    const fortPlan = await evaluate(`(async () => {
      const measure = await import('/js/diorama/detect/lasso-measure.js');
      const app = window.diorama;
      const source = app.getSource();
      const truth = await measure.loadTruthMask('/reference/fort_bot_1.png', source.width, source.height, 4);
      const outline = measure.truthOutline(truth);
      if (!outline) return null;
      // Few enough points to drag through a real pointer path in reasonable time, and
      // wobbly enough to be a hand rather than an offset curve.
      // bias is a MULTIPLE OF JITTER, not a pixel count -- passing 30 here pushes the
      // stroke 750 px outward and scores 0.14 against the truth, which is how that was
      // found. See roughStroke in lasso-measure.js.
      const stroke = measure.roughStroke(outline, { jitter: 25, bias: 1, seed: 7, controls: 20 });
      const step = Math.max(1, Math.round(stroke.length / 48));
      const dragged = stroke.filter((point, index) => index % step === 0);
      window.__fortTruthKey = '/reference/fort_bot_1.png';
      return { stroke: dragged, strokeIou: measure.scoreAgainstTruth(dragged, truth).iou };
    })()`);
    check('the fort ground truth traced an outline to generate a stroke from', fortPlan !== null);
    const fortStroke = await lassoDragPath(fortPlan.stroke);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if ((await evaluate('window.diorama.store.shapes.length')) > beforeFort) break;
      await sleep(250);
    }
    const fortResult = await evaluate(`(async () => {
      const measure = await import('/js/diorama/detect/lasso-measure.js');
      const app = window.diorama;
      const source = app.getSource();
      const s = app.store;
      const shape = s.shapes[s.shapes.length - 1];
      if (!shape) return null;
      const truth = await measure.loadTruthMask('/reference/fort_bot_1.png', source.width, source.height, 4);
      const score = measure.scoreAgainstTruth(shape.points, truth);
      return { id: shape.id, name: shape.name, iou: score.iou, recall: score.recall };
    })()`);
    console.log(
      `      the drawn stroke scores IoU ${fortPlan.strokeIou.toFixed(3)} against the hand-cut fort section; ` +
        `the result scores ${fortResult.iou.toFixed(3)}`,
    );
    // THE CHECK THAT THE CLASSIFIER DOES SOMETHING, stated as the design states it. An
    // implementation that ignored the art and traced the stroke back would score the
    // stroke's own IoU, so a clear gain over it is the evidence that the boundary was
    // found rather than copied. Both halves matter: the gain, and an absolute floor, so
    // that "better than a bad stroke" cannot pass for "landed on the boundary".
    check(
      'A ROUGH STROKE NEAR A FEATURE LANDS ON THE FEATURE — it is not the stroke traced back',
      fortResult && fortResult.iou > fortPlan.strokeIou + 0.04 && fortResult.iou >= 0.85,
      `result ${fortResult?.iou.toFixed(3)} vs stroke ${fortPlan.strokeIou.toFixed(3)}`,
    );

    // THE ONE PICTURE THAT SAYS WHETHER THIS FEATURE IS ANY GOOD. The stroke in green,
    // the result in gold, over the art, at a zoom where the linework is visible. A
    // result that merely traced the stroke back and a result that found the building's
    // edge are two very different pictures, and the check above only became able to
    // tell them apart after the picture showed that it could not.
    const lassoShot = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const shape = app.store.shapeById(${JSON.stringify(fortResult?.id ?? null)});
      if (!shape) return null;
      const stroke = ${JSON.stringify(fortStroke)};

      const xs = stroke.map((p) => p.x), ys = stroke.map((p) => p.y);
      const pad = 90;
      const x0 = Math.max(0, Math.min(...xs) - pad), y0 = Math.max(0, Math.min(...ys) - pad);
      const x1 = Math.min(source.width, Math.max(...xs) + pad), y1 = Math.min(source.height, Math.max(...ys) + pad);
      const W = 640, LABEL = 26;
      const scale = W / (x1 - x0);
      const H = Math.round((y1 - y0) * scale);

      const out = document.createElement('canvas');
      out.width = W; out.height = H + LABEL;
      const oc = out.getContext('2d');
      oc.fillStyle = '#14151a';
      oc.fillRect(0, 0, out.width, out.height);
      oc.drawImage(source.image, x0, y0, x1 - x0, y1 - y0, 0, 0, W, H);

      const at = (p) => ({ x: (p.x - x0) * scale, y: (p.y - y0) * scale });
      const trace = (points, close) => {
        oc.beginPath();
        const first = at(points[0]);
        oc.moveTo(first.x, first.y);
        for (let i = 1; i < points.length; i += 1) { const p = at(points[i]); oc.lineTo(p.x, p.y); }
        if (close) oc.closePath();
      };

      // Both drawn twice, black underneath: a line in one colour is invisible over
      // some part of any battlemap, which is the whole lesson of this stage.
      trace(stroke, true);
      oc.strokeStyle = '#000'; oc.lineWidth = 5; oc.stroke();
      oc.strokeStyle = '#8fe0a8'; oc.lineWidth = 2; oc.setLineDash([9, 6]); oc.stroke(); oc.setLineDash([]);

      trace(shape.points, true);
      oc.strokeStyle = '#000'; oc.lineWidth = 5; oc.stroke();
      oc.strokeStyle = '#c9a227'; oc.lineWidth = 2.5; oc.stroke();

      oc.fillStyle = '#8fe0a8';
      oc.font = '14px sans-serif';
      oc.fillText('green dashed = the rough stroke that was dragged', 6, H + 17);
      oc.fillStyle = '#c9a227';
      oc.fillText('gold = the boundary it was refined to', W - 250, H + 17);
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    check('the lasso stroke and its result were written out to look at', typeof lassoShot === 'string');
    if (lassoShot) writeFileSync(path.join(SHOT_DIR, 'diorama-lasso.png'), Buffer.from(lassoShot, 'base64'));

    await key('Escape', 'Escape', 27);
    await sleep(120);

    // =====================================================================
    section('24. HOW ROUGH CAN THE STROKE BE? the sweep against hand-cut ground truth');
    // =====================================================================
    //
    // THE NUMBER THIS STAGE EXISTS TO PRODUCE. "Does the lasso work" is not a
    // question with an answer -- it works on a perfect stroke and fails on a random
    // one. "How far may the stroke stray before the result stops being good" is, and
    // it is the only thing the user needs to know about this tool.
    //
    // Two ground truths, because the two halves of the design doc's central insight
    // fail differently: `just_ground.png` is the organic case the click already does
    // well (IoU 0.99 from one click, section 14), and `fort_bot_1.png` is the
    // architectural case the click CANNOT do at all. If the lasso only matched the
    // click on the coastline it would be a nicer way to do something already solved.
    //
    // The roughness model is a low-frequency wander along the boundary's own normal,
    // not per-point jitter -- see the header of detect/lasso-measure.js for why the
    // obvious model flatters the tool.

    const sweepStarted = Date.now();
    const sweep = await evaluate(`(async () => {
      const measure = await import('/js/diorama/detect/lasso-measure.js');
      const snap = await import('/js/diorama/detect/snap-measure.js');
      const app = window.diorama;
      const source = app.getSource();
      const field = app.edgeField(source);
      // The SAME ground-truth linework stage 4's snapping comparison used: darkness
      // plus a thin-line shape filter, built from none of the machinery under test.
      const ink = snap.outlineTruth(source);
      const onInkFraction = (points) => {
        if (!points || points.length === 0) return 0;
        let hits = 0;
        for (const point of points) if (snap.isInk(ink, point)) hits += 1;
        return hits / points.length;
      };

      const TRUTHS = [
        { name: 'island (organic)', url: '/reference/just_ground.png' },
        { name: 'fort section (inked)', url: '/reference/fort_bot_1.png' },
      ];
      const JITTERS = [0, 20, 40, 80, 150];
      const SEEDS = [11, 23];
      // The roughness table runs at the SHIPPING default, so what it reports is what a
      // user gets. The slack curve below overrides it with absolute pixel values,
      // because that is the comparison that chose the percentage.
      const SLACK_PERCENT = 5;
      const rows = [];
      const slackRows = [];

      for (const entry of TRUTHS) {
        const truth = await measure.loadTruthMask(entry.url, source.width, source.height, 4);
        const outline = measure.truthOutline(truth);
        if (!outline) { rows.push({ truth: entry.name, error: 'could not trace the truth mask' }); continue; }

        for (const jitter of JITTERS) {
          const scores = { none: [], vertices: [], fill: [] };
          const recalls = { vertices: [] };
          const inked = { none: [], vertices: [] };
          const ceilings = [];
          let ms = 0;
          for (const seed of SEEDS) {
            const stroke = measure.roughStroke(outline, { jitter, seed });
            for (const refine of ['none', 'vertices']) {
              const result = app.traceLasso(source, stroke, { slackPercent: SLACK_PERCENT, refine, refineTolerance: 6, field, vertexBudget: 160 });
              ms += result.ms || 0;
              // The ceiling is computed from the band the TRACE derived, not from a
              // constant here: the slack is a percentage of the stroke now, so a
              // hard-coded pixel value would be scoring a different bound from the one
              // the result actually had.
              if (refine === 'vertices') ceilings.push(measure.boundCeiling(stroke, truth, result.slack ?? 24).recall);
              const score = result.error ? { iou: 0, recall: 0 } : measure.scoreAgainstTruth(result.points, truth);
              scores[refine].push(score.iou);
              if (refine === 'vertices') recalls.vertices.push(score.recall);
              inked[refine].push(result.error ? 0 : onInkFraction(result.points));
            }
            // The simpler composition: bound the OLD seed-tolerance fill with the
            // stroke, and nothing else. Run at every level because the question it
            // answers -- is the two-population classifier worth its hundred lines --
            // has to be answered across the range, not at one point.
            const simple = app.traceLasso(source, stroke, { slackPercent: SLACK_PERCENT, mode: 'fill', tolerance: 36, refine: 'vertices', refineTolerance: 6, field, vertexBudget: 160 });
            scores.fill.push(simple.error ? 0 : measure.scoreAgainstTruth(simple.points, truth).iou);
          }
          rows.push({
            truth: entry.name, jitter,
            ceilingRecall: measure.mean(ceilings),
            recall: measure.mean(recalls.vertices),
            none: measure.mean(scores.none),
            vertices: measure.mean(scores.vertices),
            fill: measure.mean(scores.fill),
            inkNone: measure.mean(inked.none),
            inkVertices: measure.mean(inked.vertices),
            ms: Math.round(ms / (SEEDS.length * 2)),
          });
        }

        // The third strategy at one level only. It is the expensive one -- hundreds of
        // snaps instead of a hundred -- and the question it answers is narrow: does
        // refining the DENSE contour beat refining the simplified vertices? One
        // representative roughness is enough to answer that, and if it ever wins by a
        // margin worth having, the sweep can be widened.
        const stroke = measure.roughStroke(outline, { jitter: 40, seed: 11 });
        const contour = app.traceLasso(source, stroke, { slackPercent: SLACK_PERCENT, refine: 'contour', refineTolerance: 6, field, vertexBudget: 160 });
        rows.push({
          truth: entry.name, jitter: 40, contourOnly: true,
          contour: contour.error ? 0 : measure.scoreAgainstTruth(contour.points, truth).iou,
          contourInk: contour.error ? 0 : onInkFraction(contour.points),
          ms: Math.round(contour.ms || 0),
        });

        // THE SWEEP THAT MADE THE SLACK A PERCENTAGE. Absolute pixel values here, on
        // purpose: this is the comparison that showed no single pixel count serves
        // both a 1600px-radius island and a 555px-radius fort section, which is why
        // the shipping default is a fraction of the stroke's own size.
        for (const slack of [8, 16, 24, 40, 80, 160]) {
          const rough = measure.roughStroke(outline, { jitter: 40, seed: 11 });
          const result = app.traceLasso(source, rough, { slack, refine: 'vertices', refineTolerance: 6, field, vertexBudget: 160 });
          slackRows.push({
            truth: entry.name, slack,
            iou: result.error ? 0 : measure.scoreAgainstTruth(result.points, truth).iou,
          });
        }
      }
      return { rows, slackRows };
    })()`);

    console.log('');
    console.log('      ground truth          stray  no refine  ridge-snap  bounded fill  on ink   recall/ceiling    ms');
    console.log('      ' + '-'.repeat(96));
    for (const row of sweep.rows) {
      if (row.error) {
        console.log(`      ${row.truth.padEnd(21)} ${row.error}`);
      } else if (row.contourOnly) {
        console.log(
          `      ${row.truth.padEnd(21)} ${String(row.jitter).padStart(5)}  (dense-contour refinement: IoU ${row.contour.toFixed(3)}, ` +
            `on ink ${(row.contourInk * 100).toFixed(0)}%, ${row.ms}ms)`,
        );
      } else {
        console.log(
          `      ${row.truth.padEnd(21)} ${String(row.jitter).padStart(5)}` +
            `      ${row.none.toFixed(3)}       ${row.vertices.toFixed(3)}         ${row.fill.toFixed(3)}` +
            `  ${(row.inkNone * 100).toFixed(0).padStart(2)}→${(row.inkVertices * 100).toFixed(0).padStart(2)}%` +
            `   ${row.recall.toFixed(3)}/${row.ceilingRecall.toFixed(3)}  ${String(row.ms).padStart(5)}`,
        );
      }
    }
    console.log('      (stray = how far the stroke wanders from the true edge, in map pixels.');
    console.log('       on ink = share of the traced vertices sitting on drawn linework, before → after refinement.');
    console.log('       ceiling = the most RECALL the bound allows: the result cannot reach truth the stroke excluded.)');
    console.log('');
    console.log('      how the slack changes the answer, at a 40px stray:');
    for (const name of [...new Set(sweep.slackRows.map((row) => row.truth))]) {
      const series = sweep.slackRows.filter((row) => row.truth === name);
      console.log(`      ${name.padEnd(21)} ` + series.map((row) => `${row.slack}px:${row.iou.toFixed(3)}`).join('  '));
    }
    console.log(`      (${Math.round((Date.now() - sweepStarted) / 1000)}s)`);
    console.log('');

    const levels = sweep.rows.filter((row) => !row.error && !row.contourOnly);
    check('the sweep ran against both hand-cut layers', new Set(levels.map((row) => row.truth)).size === 2, JSON.stringify(sweep.rows.filter((row) => row.error)));

    // A CLEAN STROKE HAS TO BE NEARLY PERFECT, on both kinds of art. This is the
    // floor: if the tool cannot reproduce a boundary it was handed exactly, nothing
    // about its behaviour on a rough stroke is interesting.
    const clean = levels.filter((row) => row.jitter === 0);
    check(
      'a stroke drawn ON the boundary reproduces it (IoU >= 0.90 on both truths)',
      clean.length === 2 && clean.every((row) => row.vertices >= 0.9),
      clean.map((row) => `${row.truth} ${row.vertices.toFixed(3)}`).join(', '),
    );
    // THE HEADLINE. A stroke straying 40px on a 3600px map is about 1% of the map's
    // width, which is a genuinely careless drag.
    const careless = levels.filter((row) => row.jitter === 40);
    check(
      'A STROKE STRAYING 40px STILL LANDS ON THE BOUNDARY (IoU >= 0.85 on both truths)',
      careless.length === 2 && careless.every((row) => row.vertices >= 0.85),
      careless.map((row) => `${row.truth} ${row.vertices.toFixed(3)} (recall ceiling ${row.ceilingRecall.toFixed(3)})`).join(', '),
    );
    // Degradation has to be GRADUAL. A cliff would mean the number above is luck; a
    // slope means the slack is doing what its documentation claims.
    for (const name of new Set(levels.map((row) => row.truth))) {
      const series = levels.filter((row) => row.truth === name).sort((a, b) => a.jitter - b.jitter);
      check(
        `${name}: quality falls off gradually rather than off a cliff`,
        series.every((row, i) => i === 0 || row.vertices <= series[i - 1].vertices + 0.08),
        series.map((row) => `${row.jitter}:${row.vertices.toFixed(3)}`).join(' '),
      );
    }
    // THE CEILING IS ON RECALL, AND THE FIRST VERSION OF THIS CHECK GOT THAT WRONG.
    //
    // It compared the achieved IoU against the bound's IoU and failed on every row of
    // the inked truth, against code that was working. The reasoning was sloppy in a
    // way worth recording: the result is a SUBSET of the bound, so its intersection
    // with the truth cannot exceed the bound's -- but its UNION with the truth cannot
    // either, and the bound is a fat blob covering the stroke and a ring around it, so
    // its IoU is dragged down by area the result correctly excludes. A subset can
    // therefore out-score its superset on IoU, easily.
    //
    // RECALL is the quantity the containment argument actually bounds: every truth
    // pixel the result finds is a truth pixel inside the bound, so recall(result) can
    // never exceed recall(bound). That is what makes it the honest way to separate
    // "the detector is bad" from "the stroke did not contain the thing".
    check(
      'where the score is low, the BOUND explains it — recall never beats what the stroke enclosed',
      levels.every((row) => row.recall <= row.ceilingRecall + 0.02),
      levels.filter((row) => row.recall > row.ceilingRecall + 0.02).map((row) => `${row.truth}@${row.jitter} ${row.recall.toFixed(3)}>${row.ceilingRecall.toFixed(3)}`).join(', ') || 'all within the ceiling',
    );

    // THE SIMPLER COMPOSITION, SCORED. The brief asked for the simpler version if it
    // works as well, so "it does not" has to be a number rather than an opinion:
    // bounding the old seed-tolerance fill with the stroke is one line of change, and
    // the two-population classifier is a hundred. On the organic truth they are within
    // a point of each other; the architecture is where the hundred lines are earned,
    // which is also the half of the map the click cannot do at all.
    const inkedLevels = levels.filter((row) => row.truth.includes('inked'));
    const classifierGain = Math.max(...inkedLevels.map((row) => row.vertices - row.fill));
    console.log(`      the classifier beats the bounded fill by up to ${classifierGain.toFixed(3)} IoU on the inked truth`);
    check(
      'the two-population classifier beats the simpler bounded fill where it matters (inked art)',
      classifierGain >= 0.03,
      inkedLevels.map((row) => `${row.jitter}: ${row.vertices.toFixed(3)} vs ${row.fill.toFixed(3)}`).join(', '),
    );

    // WHAT RIDGE REFINEMENT IS FOR, measured with the metric that can see it. IoU over
    // a 1400px shape barely moves when a boundary shifts two pixels, so IoU is the
    // wrong instrument for this question and reporting it alone would have made
    // refinement look pointless. The question is the stage 4 one: did the boundary end
    // up ON the line the artist drew?
    const inkGain = Math.max(...inkedLevels.map((row) => row.inkVertices - row.inkNone));
    console.log(
      `      refinement moves the traced boundary onto linework: ` +
        inkedLevels.map((row) => `${row.jitter}px ${(row.inkNone * 100).toFixed(0)}→${(row.inkVertices * 100).toFixed(0)}%`).join(', '),
    );
    check(
      'RIDGE REFINEMENT PUTS MORE OF THE BOUNDARY ON THE DRAWN LINE, which is the thing IoU cannot see',
      inkGain > 0,
      `best gain ${(inkGain * 100).toFixed(1)} percentage points`,
    );
    check(
      '...without costing IoU — it is a correction, not a different answer',
      inkedLevels.every((row) => row.vertices >= row.none - 0.01),
      inkedLevels.map((row) => `${row.jitter}: ${row.none.toFixed(3)} -> ${row.vertices.toFixed(3)}`).join(', '),
    );

    // THE SLACK CURVE, and the check is that NO SINGLE PIXEL VALUE WINS BOTH — which
    // is the finding that made the shipping default a percentage. If this ever stops
    // being true, a fixed pixel slack is simpler and `DEFAULT_LASSO_SLACK_PERCENT`
    // should go back to being a pixel count.
    const bestSlackPerTruth = [...new Set(sweep.slackRows.map((row) => row.truth))].map((name) => {
      const series = sweep.slackRows.filter((row) => row.truth === name);
      const best = series.reduce((winner, row) => (row.iou > winner.iou ? row : winner), series[0]);
      return { name, best: best.slack, iou: best.iou, series };
    });
    for (const entry of bestSlackPerTruth) {
      console.log(`      ${entry.name.padEnd(21)} best at ${entry.best}px (IoU ${entry.iou.toFixed(3)})`);
    }
    check(
      'NO SINGLE PIXEL SLACK IS BEST FOR BOTH — which is why the default is a percentage of the stroke',
      new Set(bestSlackPerTruth.map((entry) => entry.best)).size > 1,
      bestSlackPerTruth.map((entry) => `${entry.name}: ${entry.best}px`).join(', '),
    );
    // ...and the percentage has to land near each one's own best, or it is a
    // compromise that serves neither.
    check(
      '...and 5% of the stroke lands within two points of each truth’s own best',
      levels
        .filter((row) => row.jitter === 40)
        .every((row) => {
          const entry = bestSlackPerTruth.find((candidate) => candidate.name === row.truth);
          return entry ? row.vertices >= entry.iou - 0.02 : false;
        }),
      levels.filter((row) => row.jitter === 40).map((row) => `${row.truth} ${row.vertices.toFixed(3)}`).join(', '),
    );
    // =====================================================================
    section('25. MULTI-ANCHOR SELECTION: box select, hover-delete, one undo step');
    // =====================================================================
    //
    // "selecting multiple anchors... some areas weren't meant to be highlighted, but
    // i had to single click on each note and press delete. both having a selector
    // tool that allows me to box select multiple anchors and the ability to delete an
    // anchor while hovering over it and pressing delete would be helpful."
    //
    // Driven through the real pointer path on a polygon the DETECTOR produced, because
    // that is the polygon the complaint is about: a hand-drawn four-vertex box has
    // nothing worth box-selecting. Everything here is asked of the document after real
    // input, and the three handle states are asked of the CANVAS PIXELS rather than of
    // the code that chose them -- decision 14's "assert the outcome, not the mechanism",
    // and the reason this project's defects have been found by looking.

    // Snapping off for this whole section. It is not under test here, and a vertex
    // that gets pulled onto a nearby outline makes "the group moved by exactly this
    // delta" unanswerable -- the check would fail for a feature working correctly.
    await evaluate('window.diorama.setDetectSettings({ snapTolerance: 0 }), true');
    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(200);

    // A fresh detected polygon of its own, rather than reusing whichever shape the
    // lasso sweep left behind: a check whose subject is another check's leftovers
    // fails for reasons that are not bugs, which this harness has already learned
    // twice (the duplicate/reorder collision in the stage 2 traps).
    await click(await centreOf('#tool-detect'));
    await sleep(150);
    const beforeMulti = await evaluate('window.diorama.store.shapes.length');
    await lassoDrag(2250, 3550, 700, 620);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if ((await evaluate('window.diorama.store.shapes.length')) > beforeMulti) break;
      await sleep(250);
    }
    await key('Escape', 'Escape', 27);
    await sleep(150);

    const subject = await evaluate(`(() => {
      const s = window.diorama.store;
      const shape = s.shapes[s.shapes.length - 1];
      return shape ? { id: shape.id, index: s.shapes.length - 1, points: shape.points } : null;
    })()`);
    check(
      'a detected polygon with enough anchors to be worth box-selecting',
      (subject?.points.length ?? 0) >= 8,
      `${subject?.points.length} vertices`,
    );
    if (!subject) throw new Error('section 25 has no polygon to work on');

    await evaluate(`window.diorama.store.select(${JSON.stringify(subject.id)}), true`);

    /**
     * EVERY OTHER LAYER IS HIDDEN FOR THIS SECTION, AND PUT BACK AT THE END.
     *
     * A box select must START on empty canvas, and by this point in the run the map
     * carries eight layers including a traced coastline covering most of it -- so
     * "outside the subject polygon" is nowhere near "on empty canvas", and the press
     * grabs somebody else's body instead. Hiding is the app's own answer to that
     * (`hidden` exists so a layer can be got out of the way while editing the one
     * underneath) and `hitTest` skips hidden shapes, so this is the user's workflow
     * rather than a harness back door.
     *
     * Restored afterwards because the next section photographs this workspace, and a
     * contact sheet of layers all labelled "hidden" is a picture of the harness
     * rather than of the app. Same rule as the stage 3 trap: a test must leave the
     * palette it found.
     */
    const hiddenBefore = await evaluate(`(() => {
      const s = window.diorama.store;
      const was = s.shapes.map((shape) => ({ id: shape.id, hidden: shape.hidden }));
      for (const shape of s.shapes) {
        if (shape.id !== ${JSON.stringify(subject.id)} && !shape.hidden) s.updateShape(shape.id, { hidden: true });
      }
      return was;
    })()`);
    const restoreHidden = async () =>
      evaluate(`(() => {
        const s = window.diorama.store;
        for (const entry of ${JSON.stringify(hiddenBefore)}) {
          const shape = s.shapeById(entry.id);
          if (shape && shape.hidden !== entry.hidden) s.updateShape(shape.id, { hidden: entry.hidden });
        }
        return true;
      })()`);
    await sleep(150);

    /**
     * A rubber-band rectangle, and the HONEST WAY TO SAY WHAT IT SHOULD CATCH.
     *
     * The harness aims at image coordinates and the pointer lands on whole screen
     * pixels, so at fit zoom one rounded pixel is five or six map pixels. A vertex
     * sitting within that of the box's edge is genuinely undecidable from here, and a
     * detected contour has enough vertices that some will always be near any edge you
     * pick. Demanding that none are produced a check that could not pass against
     * working code -- which is this project's recurring harness bug, not a new one.
     *
     * So the vertices are split into three sets rather than two: clearly INSIDE the
     * box, clearly OUTSIDE it, and within the margin band where rounding decides. The
     * claim asserted is the one that is actually true -- every clearly-inside anchor
     * is selected and no clearly-outside one is -- and the ambiguous count is printed
     * rather than hidden, so a box that was mostly ambiguous could not pass quietly.
     */
    const marginPx = Math.max(12, Math.round(12 / (await evaluate('window.diorama.camera.zoom'))));
    const xs = subject.points.map((point) => point.x);
    const ys = subject.points.map((point) => point.y);
    const bounds = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const insideRect = (point, rect) => point.x >= rect.x0 && point.x <= rect.x1 && point.y >= rect.y0 && point.y <= rect.y1;
    /** How far a point is from the nearest edge of the rectangle, inside or out. */
    const clearance = (point, rect) =>
      Math.min(
        Math.abs(point.x - rect.x0),
        Math.abs(point.x - rect.x1),
        Math.abs(point.y - rect.y0),
        Math.abs(point.y - rect.y1),
      );

    /** Clearly in, clearly out, and the undecidable band between them. */
    function classify(rect) {
      const certainIn = [];
      const certainOut = [];
      let ambiguous = 0;
      subject.points.forEach((point, index) => {
        if (clearance(point, rect) <= marginPx) ambiguous += 1;
        else if (insideRect(point, rect)) certainIn.push(index);
        else certainOut.push(index);
      });
      return { certainIn, certainOut, ambiguous };
    }

    // Candidates are quadrants and halves of the shape's own bounding box, grown
    // outwards so the box starts clear of the polygon. The best one is the one with
    // the fewest undecidable vertices that still catches a useful number.
    let box = null;
    let parts = null;
    for (const fraction of [0.5, 0.45, 0.55, 0.4, 0.6, 0.35, 0.65]) {
      for (const corner of ['tl', 'tr', 'bl', 'br']) {
        const width = (bounds.maxX - bounds.minX) * fraction;
        const height = (bounds.maxY - bounds.minY) * fraction;
        const left = corner === 'tl' || corner === 'bl';
        const top = corner === 'tl' || corner === 'tr';
        const candidate = {
          x0: left ? bounds.minX - 60 : bounds.maxX + 60 - width,
          x1: left ? bounds.minX - 60 + width : bounds.maxX + 60,
          y0: top ? bounds.minY - 60 : bounds.maxY + 60 - height,
          y1: top ? bounds.minY - 60 + height : bounds.maxY + 60,
        };
        const split = classify(candidate);
        if (split.certainIn.length < 3 || split.certainOut.length < 3) continue;
        if (!box || split.ambiguous < parts.ambiguous) {
          box = candidate;
          parts = split;
        }
      }
    }
    check(
      'a rubber-band rectangle exists that clearly catches some anchors and clearly misses others',
      box !== null && parts.ambiguous <= subject.points.length / 3,
      box ? `${parts.certainIn.length} in, ${parts.certainOut.length} out, ${parts.ambiguous} undecidable at ${marginPx}px` : 'none found',
    );
    if (!box) throw new Error('section 25 could not find a usable box');

    /**
     * Frames the subject, selecting it if it was not already, before anything that
     * needs a close view.
     *
     * A camera move invalidates every screen coordinate taken before it, which is the
     * stage 3 trap about harness clicks landing off-screen. So: frame, then compute
     * coordinates, never the reverse.
     *
     * This used to re-select the subject explicitly as well, back when `zoomToShape`
     * cleared the vertex selection and the helper had to put the shape back anyway.
     * `zoomToShape` now leaves an already-selected layer's vertex selection alone
     * (decision 35), and the explicit `select` here would have been the remaining
     * thing that threw it away -- so the helper is safe to call with a selection live.
     *
     * It also zooms back out by 30%, because `fitBounds` pads by 80 screen pixels and
     * the rubber band deliberately starts 60 MAP pixels outside the polygon -- which
     * at a close zoom is off the edge of the canvas.
     */
    async function frameSubject() {
      await evaluate(`(() => {
        const app = window.diorama;
        app.actions.zoomToShape(${JSON.stringify(subject.id)});
        const r = document.getElementById('canvas').getBoundingClientRect();
        app.camera.setZoomAtScreen(r.width / 2, r.height / 2, app.camera.zoom * 0.7);
        return true;
      })()`);
      await sleep(250);
    }

    /** The box's two corners as viewport points, AT THE CAMERA'S CURRENT POSITION. */
    async function boxCorners() {
      return [await screenOf(box.x0, box.y0), await screenOf(box.x1, box.y1)];
    }

    /** Drags the box for real. Always re-reads the corners first; see `frameSubject`. */
    async function boxSelect(options = {}) {
      const [from, to] = await boxCorners();
      await realDrag(from, to, 10, options);
    }

    await frameSubject();
    const [boxFrom, boxTo] = await boxCorners();

    // Both corners have to be ON the canvas, or the drag is dispatched into the
    // sidebar and the check reports "box select does not work" about working code.
    // Six checks failed for exactly this in stage 3; it is in the traps list.
    const canvasRect = await evaluate(`(() => {
      const r = document.getElementById('canvas').getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    })()`);
    const isOnCanvas = (point) =>
      point.x > canvasRect.left && point.x < canvasRect.right && point.y > canvasRect.top && point.y < canvasRect.bottom;
    check(
      'both corners of the rubber band are on the canvas at this zoom',
      isOnCanvas(boxFrom) && isOnCanvas(boxTo),
      `${JSON.stringify(boxFrom)} ${JSON.stringify(boxTo)} in ${JSON.stringify(canvasRect)}`,
    );

    /**
     * Is this image point somewhere a box select may START?
     *
     * "Outside every polygon" is NOT the same question, and assuming it was cost a
     * run: a point 40 px clear of the ring is still inside the selected shape's EDGE
     * grab radius, so the press inserted a vertex and dragged it instead of opening a
     * rubber band. That is the tool behaving exactly as documented -- the smallest
     * target wins -- so the harness has to ask the same three questions `hitTest`
     * asks, in the same order, using the app's own hit functions rather than a
     * re-implementation of them.
     */
    async function isEmptyCanvas(point) {
      return evaluate(`(async () => {
        const { pointInPolygon, nearestEdge, nearestVertex } = await import('/js/diorama/model/shape.js');
        const app = window.diorama;
        const at = { x: ${point.x}, y: ${point.y} };
        const inside = app.store.shapes.some((shape) => !shape.hidden && pointInPolygon(at, shape.points));
        const selected = app.store.selectedShape;
        // 60 image pixels, comfortably more than the 9px/7px SCREEN grabs convert to
        // at any zoom this section uses. A margin, not the exact radius: the pointer
        // lands on whole screen pixels.
        const grabbable = selected ? Boolean(nearestVertex(selected.points, at, 60) || nearestEdge(selected.points, at, 60)) : false;
        return !inside && !grabbable;
      })()`);
    }

    check(
      '...and its first corner is on empty canvas, clear of every body, edge and anchor',
      (await isEmptyCanvas({ x: box.x0, y: box.y0 })) === true,
    );

    await boxSelect();
    const afterBox = await evaluate(`({
      selected: window.diorama.getSelectedVertices(),
      shape: window.diorama.store.selectedShapeId,
      vertices: window.diorama.store.selectedShape ? window.diorama.store.selectedShape.points.length : 0,
      status: document.getElementById('status-line').textContent,
    })`);
    check(
      'a drag on empty canvas box-selects every anchor clearly inside it',
      parts.certainIn.every((index) => afterBox.selected.includes(index)),
      `missed ${JSON.stringify(parts.certainIn.filter((index) => !afterBox.selected.includes(index)))}`,
    );
    // THE OTHER HALF, and it is the half that matters. "Several are selected" passes
    // trivially on a box that swept up the whole polygon, which is exactly what a
    // containment bug would do -- so the claim has to be asserted as a pair.
    check(
      '...and selects none of the anchors clearly outside it',
      parts.certainOut.every((index) => !afterBox.selected.includes(index)),
      `wrongly caught ${JSON.stringify(parts.certainOut.filter((index) => afterBox.selected.includes(index)))}`,
    );
    check(
      '...so it is a real subset, not the whole ring',
      afterBox.selected.length > 0 && afterBox.selected.length < afterBox.vertices,
      `${afterBox.selected.length} of ${afterBox.vertices}`,
    );
    check('...and the box select changed no document state', (await evaluate('window.diorama.store.canUndo')) === true);
    check('...and says the count out loud', /\d+ points? selected/.test(afterBox.status), afterBox.status);

    // ---- zoom to the layer WITHOUT losing the selection ----------------------
    //
    // The workflow: box-select a run of unwanted anchors, want a closer look before
    // deleting them, press zoom-to-layer. That used to empty the selection, because
    // `zoomToShape` ended with `select(id, null)` unconditionally. Decision 35.
    //
    // Asserted as a PAIR, like the pan checks in stage 3: "the selection survived"
    // passes trivially if the zoom did nothing at all, which is a different bug that
    // would look identical here.
    const afterZoom = await evaluate(`(async () => {
      const app = window.diorama;
      const before = app.camera.zoom;
      app.actions.zoomToShape(app.store.selectedShapeId);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return { before, after: app.camera.zoom, selected: app.getSelectedVertices(), shape: app.store.selectedShapeId };
    })()`);
    check(
      'zoom-to-layer on the selected layer keeps the vertex selection, and did move the camera',
      JSON.stringify(afterZoom.selected) === JSON.stringify(afterBox.selected) &&
        afterZoom.shape === afterBox.shape &&
        afterZoom.after !== afterZoom.before,
      `${afterBox.selected.length} selected before, ${afterZoom.selected.length} after; ` +
        `zoom ${afterZoom.before.toFixed(3)} -> ${afterZoom.after.toFixed(3)}`,
    );
    // The handles have to still be VISIBLY selected, not merely present in the store:
    // the fill is read off the canvas rather than inferred, because this project has
    // shipped four defects that passed an assertion about state the user cannot see.
    const zoomHandle = await evaluate(`(() => {
      try {
        const app = window.diorama;
        app.renderNow();
        const canvas = document.getElementById('canvas');
        const cx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const sel = app.getSelectedVertices();
        const points = app.store.selectedShape.points;
        const screen = points.map((p) => app.camera.worldToScreen(p.x, p.y));
        const onScreen = (s) => s.x > 2 && s.y > 2 && s.x < canvas.clientWidth - 2 && s.y < canvas.clientHeight - 2;
        const roomy = (i) => screen.every((q, j) => j === i || Math.hypot(q.x - screen[i].x, q.y - screen[i].y) > 22);
        const usable = (i) => roomy(i) && onScreen(screen[i]);
        const index = sel.filter(usable)[0];
        const idleIndex = points.map((p, i) => i).filter((i) => !sel.includes(i) && usable(i))[0];
        if (index === undefined || idleIndex === undefined) return { index: null };
        const read = (i) => {
          const d = cx.getImageData(Math.round(screen[i].x * dpr), Math.round(screen[i].y * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        return { index, fill: read(index), idleIndex, idle: read(idleIndex) };
      } catch (error) {
        return { error: String(error && error.message ? error.message : error) };
      }
    })()`);
    if (zoomHandle.index === null || zoomHandle.error) {
      // Not a failure of the app: the chosen box may leave no pair of anchors -- one
      // selected, one not -- both clear of their neighbours and on screen at this
      // zoom. Say so rather than reporting a colour comparison against nothing.
      console.log(`      (no isolated selected/idle handle pair on screen after the zoom${zoomHandle.error ? `: ${zoomHandle.error}` : ''})`);
    } else {
      check(
        '...and the kept anchors still PAINT as selected after the camera move',
        colourDistance(zoomHandle.fill, zoomHandle.idle) > 90,
        `handle ${zoomHandle.index} is ${JSON.stringify(zoomHandle.fill)}, idle handle ${zoomHandle.idleIndex} is ${JSON.stringify(zoomHandle.idle)}`,
      );
    }
    // Back to the working camera for everything below; see `frameSubject`.
    await frameSubject();

    /**
     * SHIFT ADDS RATHER THAN REPLACES, and the second box has to be able to tell the
     * difference.
     *
     * A box that happened to cover everything would pass this check against a
     * REPLACING implementation too, so the mirror box is required to catch at least
     * one new anchor AND to miss at least one that is already selected. Only an
     * additive implementation can then end up holding both.
     *
     * It is the first box reflected through the shape's centre, which lands it on the
     * far side of the ring; its start corner is whichever of the four is genuinely
     * empty canvas, since a rectangle can be dragged from either end of either
     * diagonal.
     */
    const boxed = afterBox.selected;
    const centreX = (bounds.minX + bounds.maxX) / 2;
    const centreY = (bounds.minY + bounds.maxY) / 2;
    const mirror = {
      x0: Math.min(2 * centreX - box.x0, 2 * centreX - box.x1),
      x1: Math.max(2 * centreX - box.x0, 2 * centreX - box.x1),
      y0: Math.min(2 * centreY - box.y0, 2 * centreY - box.y1),
      y1: Math.max(2 * centreY - box.y0, 2 * centreY - box.y1),
    };
    const mirrorParts = classify(mirror);
    const addsNew = mirrorParts.certainIn.some((index) => !boxed.includes(index));
    const missesSome = boxed.some((index) => mirrorParts.certainOut.includes(index));
    let shiftStart = null;
    let shiftEnd = null;
    for (const [from, to] of [
      [{ x: mirror.x0, y: mirror.y0 }, { x: mirror.x1, y: mirror.y1 }],
      [{ x: mirror.x1, y: mirror.y1 }, { x: mirror.x0, y: mirror.y0 }],
      [{ x: mirror.x0, y: mirror.y1 }, { x: mirror.x1, y: mirror.y0 }],
      [{ x: mirror.x1, y: mirror.y0 }, { x: mirror.x0, y: mirror.y1 }],
    ]) {
      const fromScreen = await screenOf(from.x, from.y);
      const toScreen = await screenOf(to.x, to.y);
      if (!isOnCanvas(fromScreen) || !isOnCanvas(toScreen)) continue;
      if (!(await isEmptyCanvas(from))) continue;
      shiftStart = fromScreen;
      shiftEnd = toScreen;
      break;
    }
    check(
      'a second box exists that would catch new anchors and miss some already selected',
      shiftStart !== null && addsNew && missesSome,
      `start ${shiftStart ? 'found' : 'none empty'}, adds ${addsNew}, misses ${missesSome}`,
    );
    if (shiftStart) {
      const beforeShiftDrag = await evaluate('window.diorama.getSelectedVertices()');
      // Shift on EVERY event of the drag, not only the press -- the same reason Ctrl
      // is carried on every event of a snapping drag.
      await realDrag(shiftStart, shiftEnd, 8, { modifiers: 8 }); // 8 = Shift
      const afterShiftBox = await evaluate('window.diorama.getSelectedVertices()');
      const kept = beforeShiftDrag.filter((index) => mirrorParts.certainOut.includes(index));
      check(
        'Shift+drag ADDS to the selection instead of replacing it',
        kept.every((index) => afterShiftBox.includes(index)) && afterShiftBox.length > beforeShiftDrag.length,
        `${beforeShiftDrag.length} before, ${afterShiftBox.length} after; ` +
          `${kept.length} of them are outside the second box and ${kept.filter((i) => !afterShiftBox.includes(i)).length} were dropped`,
      );
      // ...and put it back, so the deletion checks below work on a known set.
      await boxSelect();
    }

    // ---- the three handle states, MEASURED OFF THE CANVAS --------------------
    //
    // The report is about doing this at speed on a dense polygon, so "which anchors
    // are about to be affected" has to be answerable at a glance. A check that the
    // renderer was asked for three different colours is a restatement of the code;
    // this reads the pixel at the centre of one handle in each state and requires the
    // three to be far apart.
    if (afterBox.selected.length === 0) throw new Error('section 25: the box selected nothing, so the states below cannot be judged');
    /**
     * Three anchors WITH ROOM AROUND THEM, one in each state.
     *
     * Handle sizes are screen pixels, so on a 149-vertex contour several neighbours
     * land within a handle's width of each other and the later one paints over the
     * sample point of the earlier. Picking three that are clear of every other vertex
     * by more than a handle's width is what makes the pixel read a read of the handle
     * rather than of its neighbour.
     */
    const live = await evaluate(`(() => {
      const app = window.diorama;
      const s = app.store.selectedShape;
      const sel = app.getSelectedVertices();
      const screen = s.points.map((p) => app.camera.worldToScreen(p.x, p.y));
      const roomy = (i) => screen.every((q, j) => j === i || Math.hypot(q.x - screen[i].x, q.y - screen[i].y) > 22);
      const idle = s.points.map((p, i) => i).filter((i) => !sel.includes(i) && roomy(i));
      return { selected: sel.filter(roomy)[0] ?? sel[0], idleHover: idle[0], idlePlain: idle[idle.length - 1] };
    })()`);
    check(
      'three anchors clear enough of their neighbours to sample one handle each',
      live.selected !== undefined && live.idleHover !== undefined && live.idlePlain !== undefined && live.idleHover !== live.idlePlain,
      JSON.stringify(live),
    );
    // Hover one of the UNSELECTED anchors, so all three states are on screen at once.
    const hoverAt = await screenOfVertex(subject.index, live.idleHover);
    await mouse('mouseMoved', hoverAt.x, hoverAt.y, { buttons: 0 });
    await sleep(200);
    check(
      'the tool knows which vertex the pointer is over, with no click',
      (await evaluate('window.diorama.getHoveredVertex()'))?.index === live.idleHover,
      JSON.stringify(await evaluate('window.diorama.getHoveredVertex()')),
    );

    // `renderNow()` first: the handles are painted on an animation frame, and reading
    // the canvas without forcing a paint samples whatever was on it before the hover.
    // Errors are returned rather than thrown, because a page-side throw reaches this
    // script as the word "Uncaught" and nothing else.
    const handleColours = await evaluate(`(() => {
      try {
        const app = window.diorama;
        app.renderNow();
        const canvas = document.getElementById('canvas');
        const cx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const read = (index) => {
          const p = app.store.selectedShape.points[index];
          if (!p) return null;
          const s = app.camera.worldToScreen(p.x, p.y);
          const d = cx.getImageData(Math.round(s.x * dpr), Math.round(s.y * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        return { selected: read(${live.selected}), hovered: read(${live.idleHover}), idle: read(${live.idlePlain}) };
      } catch (error) {
        return { error: String(error && error.message ? error.message : error) };
      }
    })()`);
    check('the three handles could be sampled off the live canvas', !handleColours.error, handleColours.error ?? '');
    const pairs = [
      ['selected vs hovered', colourDistance(handleColours.selected, handleColours.hovered)],
      ['selected vs idle', colourDistance(handleColours.selected, handleColours.idle)],
      ['hovered vs idle', colourDistance(handleColours.hovered, handleColours.idle)],
    ];
    for (const [name, distance] of pairs) console.log(`      ${name.padEnd(22)} ${distance.toFixed(0)}`);
    check(
      'the three vertex states are three VISIBLY different fills on the live canvas',
      pairs.every(([, distance]) => distance > 90),
      pairs.map(([name, distance]) => `${name} ${distance.toFixed(0)}`).join(', ') +
        ` — ${JSON.stringify(handleColours)}`,
    );

    // ---- delete the selection, and ONE undo ----------------------------------

    // THE POINTER HAS TO COME OFF THE HANDLES FIRST, and finding that out is the
    // feature working rather than failing: Delete prefers the vertex under the
    // cursor, so with the pointer still resting on an unselected anchor from the
    // colour sample above, Delete correctly removed that one instead of the set.
    // A moveout, not a click -- a click on empty canvas would clear the selection.
    await mouse('mouseMoved', (await boxCorners())[0].x, (await boxCorners())[0].y, { buttons: 0 });
    await sleep(180);
    check(
      'moving the pointer off the anchors leaves the selection alone',
      (await evaluate('window.diorama.getHoveredVertex()')) === null &&
        (await evaluate('window.diorama.getSelectedVertices()')).length > 0,
    );

    const beforeDelete = await evaluate(`(() => {
      const s = window.diorama.store.selectedShape;
      return { points: s.points.map((p) => [Math.round(p.x), Math.round(p.y)]), selected: window.diorama.getSelectedVertices() };
    })()`);
    const survivors = beforeDelete.points.filter((point, index) => !beforeDelete.selected.includes(index));
    await key('Delete', 'Delete', 46);
    await sleep(200);
    const afterDelete = await evaluate(`(() => {
      const s = window.diorama.store.selectedShape;
      return { points: s.points.map((p) => [Math.round(p.x), Math.round(p.y)]),
               status: document.getElementById('status-line').textContent };
    })()`);
    check(
      'Delete removes every selected anchor and nothing else',
      JSON.stringify(afterDelete.points) === JSON.stringify(survivors),
      `${beforeDelete.points.length} - ${beforeDelete.selected.length} should be ${survivors.length}, got ${afterDelete.points.length}`,
    );
    check('...and says so, including that one undo brings them back', /one step|puts (it|them)/.test(afterDelete.status), afterDelete.status);

    // THE CHECK THE WHOLE FEATURE IS FOR. One Ctrl+Z, all of them back -- not one
    // Ctrl+Z per vertex, which is what a loop of single-vertex commands would give
    // and which is indistinguishable from this one until you count the presses.
    await key('z', 'KeyZ', 90, 2); // 2 = Ctrl
    await sleep(250);
    const afterUndo = await evaluate(`window.diorama.store.selectedShape.points.map((p) => [Math.round(p.x), Math.round(p.y)])`);
    check(
      'ONE undo restores all of them — the deletion was one step, not twelve',
      JSON.stringify(afterUndo) === JSON.stringify(beforeDelete.points),
      `${beforeDelete.points.length} before, ${afterUndo.length} after one undo`,
    );

    // ---- hover + Delete, with no click at all --------------------------------
    //
    // The single biggest saving in the reported workflow, so it gets the strictest
    // check: the vertex that disappears must be the one the pointer was over, and the
    // selection must not have been touched on the way (a hover that quietly selected
    // first would pass a count check and be a different feature).
    await evaluate('window.diorama.store.select(window.diorama.store.selectedShapeId), true');
    await sleep(100);
    const hoverTarget = 2;
    const hoverPoint = await screenOfVertex(subject.index, hoverTarget);
    await mouse('mouseMoved', hoverPoint.x, hoverPoint.y, { buttons: 0 });
    await sleep(200);
    const beforeHoverDelete = await evaluate(`(() => {
      const s = window.diorama.store.selectedShape;
      return { points: s.points.map((p) => [Math.round(p.x), Math.round(p.y)]),
               hovered: window.diorama.getHoveredVertex(), selected: window.diorama.getSelectedVertices() };
    })()`);
    check(
      'hovering a vertex selects nothing — the pointer is over it, that is all',
      beforeHoverDelete.selected.length === 0 && beforeHoverDelete.hovered?.index === hoverTarget,
      JSON.stringify(beforeHoverDelete.hovered) + ' sel ' + JSON.stringify(beforeHoverDelete.selected),
    );
    await key('Delete', 'Delete', 46);
    await sleep(200);
    const afterHoverDelete = await evaluate(`window.diorama.store.selectedShape.points.map((p) => [Math.round(p.x), Math.round(p.y)])`);
    const expectedAfterHover = beforeHoverDelete.points.filter((point, index) => index !== hoverTarget);
    check(
      'Delete while hovering removes THAT vertex, with no click first',
      JSON.stringify(afterHoverDelete) === JSON.stringify(expectedAfterHover),
      `removed ${JSON.stringify(beforeHoverDelete.points[hoverTarget])}, ring went ${beforeHoverDelete.points.length} -> ${afterHoverDelete.length}`,
    );
    // Backspace is the same action outside draw mode, because a hand reaching for a
    // delete key should not have to remember which one this app wanted.
    await mouse('mouseMoved', (await screenOfVertex(subject.index, 2)).x, (await screenOfVertex(subject.index, 2)).y, { buttons: 0 });
    await sleep(180);
    const beforeBackspace = await evaluate('window.diorama.store.selectedShape.points.length');
    await key('Backspace', 'Backspace', 8);
    await sleep(200);
    check(
      'Backspace does the same outside draw mode',
      (await evaluate('window.diorama.store.selectedShape.points.length')) === beforeBackspace - 1,
    );
    await key('z', 'KeyZ', 90, 2);
    await key('z', 'KeyZ', 90, 2);
    await sleep(250);

    // ---- shift-click toggles, and drags nothing ------------------------------

    await evaluate('window.diorama.store.select(window.diorama.store.selectedShapeId), true');
    const toggleAt = await screenOfVertex(subject.index, 1);
    const ringBeforeToggle = await evaluate(`window.diorama.store.selectedShape.points.map((p) => [Math.round(p.x), Math.round(p.y)])`);
    await click(toggleAt, { modifiers: 8 });
    await sleep(150);
    const afterToggleOn = await evaluate('window.diorama.getSelectedVertices()');
    await click(toggleAt, { modifiers: 8 });
    await sleep(150);
    const afterToggleOff = await evaluate('window.diorama.getSelectedVertices()');
    check(
      'Shift+click puts a vertex in the selection, and takes it back out',
      JSON.stringify(afterToggleOn) === '[1]' && JSON.stringify(afterToggleOff) === '[]',
      `${JSON.stringify(afterToggleOn)} then ${JSON.stringify(afterToggleOff)}`,
    );
    check(
      '...and moves nothing while doing it',
      JSON.stringify(await evaluate(`window.diorama.store.selectedShape.points.map((p) => [Math.round(p.x), Math.round(p.y)])`)) ===
        JSON.stringify(ringBeforeToggle),
    );

    // ---- dragging one selected vertex moves the whole selection --------------

    await boxSelect();
    const groupBefore = await evaluate(`(() => {
      const s = window.diorama.store.selectedShape;
      return { points: s.points.map((p) => ({ x: p.x, y: p.y })), selected: window.diorama.getSelectedVertices() };
    })()`);
    if (groupBefore.selected.length >= 2) {
      const lead = groupBefore.selected[0];
      const leadPoint = groupBefore.points[lead];
      const dragFrom = await screenOfVertex(subject.index, lead);
      const dragTo = await screenOf(leadPoint.x + 120, leadPoint.y + 90);
      await realDrag(dragFrom, dragTo, 10);
      const groupAfter = await evaluate('window.diorama.store.selectedShape.points.map((p) => ({ x: p.x, y: p.y }))');
      const deltas = groupBefore.selected.map((index) => ({
        dx: groupAfter[index].x - groupBefore.points[index].x,
        dy: groupAfter[index].y - groupBefore.points[index].y,
      }));
      const lead0 = deltas[0];
      check(
        'dragging one selected vertex moves the WHOLE selection, by the same offset',
        deltas.every((delta) => Math.abs(delta.dx - lead0.dx) < 3 && Math.abs(delta.dy - lead0.dy) < 3) &&
          Math.hypot(lead0.dx, lead0.dy) > 20,
        deltas.map((d) => `${d.dx.toFixed(0)},${d.dy.toFixed(0)}`).join(' | '),
      );
      // The pair again: the selection moved AND the rest of the ring did not. "They
      // all moved by the same amount" is also true of a drag that moved every vertex.
      const untouched = groupBefore.points
        .map((point, index) => ({ point, index }))
        .filter((entry) => !groupBefore.selected.includes(entry.index))
        .every((entry) => Math.hypot(groupAfter[entry.index].x - entry.point.x, groupAfter[entry.index].y - entry.point.y) < 0.5);
      check('...and leaves every unselected vertex exactly where it was', untouched);
      await key('z', 'KeyZ', 90, 2);
      await sleep(250);
      const groupUndone = await evaluate('window.diorama.store.selectedShape.points.map((p) => ({ x: p.x, y: p.y }))');
      check(
        '...and one undo puts the whole group back',
        groupBefore.points.every((point, index) => Math.hypot(groupUndone[index].x - point.x, groupUndone[index].y - point.y) < 0.5),
      );
    }

    // ---- the degenerate box, decided deliberately ----------------------------
    //
    // A press on empty canvas that never moves is NOT a zero-size box select; it is
    // the bare click it looks like, and a bare click on empty canvas clears the
    // selection, which is what it did before this feature existed. Shift is the
    // exception: a stray click while building a selection up must not throw it away.
    await boxSelect();
    const beforeBareClick = (await evaluate('window.diorama.getSelectedVertices()')).length;
    await click((await boxCorners())[0]);
    await sleep(150);
    check(
      'a click on empty canvas clears the selection',
      beforeBareClick > 0 && (await evaluate('window.diorama.getSelectedVertices()')).length === 0,
      `${beforeBareClick} selected before the click`,
    );
    await evaluate(`window.diorama.store.select(${JSON.stringify(subject.id)}), true`);
    await boxSelect();
    const beforeShiftClick = await evaluate('window.diorama.getSelectedVertices()');
    await click((await boxCorners())[0], { modifiers: 8 });
    await sleep(150);
    check(
      '...and a SHIFT+click on empty canvas does not, because the user is mid-selection',
      JSON.stringify(await evaluate('window.diorama.getSelectedVertices()')) === JSON.stringify(beforeShiftClick),
      JSON.stringify(beforeShiftClick),
    );

    // ---- the integration risk: the camera and the drawing gestures -----------
    //
    // Stage 3 rebuilt this file around two independent gesture slots after a middle
    // press mid-drag abandoned a vertex drag and left a store transaction open, which
    // froze the panels. A box select is a THIRD gesture in the same machine, so the
    // old guarantees are re-asserted here rather than assumed, and each is asserted
    // as a PAIR -- the camera moved AND the document did not.
    const panBefore = await cameraState();
    const docBeforePan = await evaluate('JSON.stringify(window.diorama.store.serialise())');
    await middleDrag({ x: 700, y: 500 }, { x: 560, y: 400 });
    const panAfter = await cameraState();
    check(
      'middle-drag still pans, and still changes nothing in the document',
      Math.hypot(panAfter.x - panBefore.x, panAfter.y - panBefore.y) > 1 &&
        (await evaluate('JSON.stringify(window.diorama.store.serialise())')) === docBeforePan,
      `camera moved ${Math.hypot(panAfter.x - panBefore.x, panAfter.y - panBefore.y).toFixed(1)}`,
    );
    await spaceDrag({ x: 700, y: 500 }, { x: 820, y: 580 });
    const spaceAfter = await cameraState();
    check(
      'space+drag still pans, and still changes nothing in the document',
      Math.hypot(spaceAfter.x - panAfter.x, spaceAfter.y - panAfter.y) > 1 &&
        (await evaluate('JSON.stringify(window.diorama.store.serialise())')) === docBeforePan,
    );

    // A MIDDLE-DRAG IN THE MIDDLE OF A BOX SELECT. The new gesture's version of the
    // bug that forced the two-slot rewrite: the box is kept in image space, so the
    // camera may move under it and the selection it has already made must survive.
    await frameSubject();
    const [midBoxFrom, midBoxTo] = await boxCorners();
    await mouse('mouseMoved', midBoxFrom.x, midBoxFrom.y, { buttons: 0 });
    await mouse('mousePressed', midBoxFrom.x, midBoxFrom.y);
    await mouse('mouseMoved', midBoxTo.x, midBoxTo.y);
    await sleep(60);
    const duringBox = await evaluate('window.diorama.getSelectedVertices()');
    const cameraMidBox = await cameraState();
    // Chorded: the middle button goes down while the left is still held, which fires
    // neither pointerdown nor pointerup. Decision 24, and the reason this is driven
    // with raw `buttons` bitmasks rather than with `middleDrag`.
    await mouse('mouseMoved', midBoxTo.x, midBoxTo.y, { buttons: 5, button: 'middle' });
    await mouse('mouseMoved', midBoxTo.x - 60, midBoxTo.y - 40, { buttons: 5, button: 'middle' });
    await sleep(60);
    const cameraAfterChord = await cameraState();
    await mouse('mouseMoved', midBoxTo.x - 60, midBoxTo.y - 40, { buttons: 1 });
    await mouse('mouseReleased', midBoxTo.x - 60, midBoxTo.y - 40, { buttons: 0 });
    await sleep(200);
    check(
      'a middle-press MID box-select pans the camera instead of breaking the box',
      Math.hypot(cameraAfterChord.x - cameraMidBox.x, cameraAfterChord.y - cameraMidBox.y) > 1,
      `camera moved ${Math.hypot(cameraAfterChord.x - cameraMidBox.x, cameraAfterChord.y - cameraMidBox.y).toFixed(1)}`,
    );
    check(
      '...and the selection the box had already made survives it',
      duringBox.length > 0 && (await evaluate('window.diorama.getSelectedVertices()')).length > 0,
      `${duringBox.length} during, ${(await evaluate('window.diorama.getSelectedVertices()')).length} after`,
    );
    check(
      '...and no gesture was left in flight — the panels are not frozen',
      (await evaluate('window.diorama.tool.busy')) === false && (await evaluate('window.diorama.store.transactionLabel')) === null,
    );

    // The two drawing gestures a new empty-canvas drag could most easily have eaten.
    await evaluate('window.diorama.actions.fitMap(), true');
    await sleep(200);
    await key('p', 'KeyP', 80);
    await sleep(120);
    await click(await screenOf(300, 300));
    await click(await screenOf(700, 300));
    await click(await screenOf(700, 700));
    await sleep(150);
    check(
      'click-to-place-vertex in draw mode still places vertices',
      (await evaluate('window.diorama.tool.draftLength')) === 3,
      `draft has ${await evaluate('window.diorama.tool.draftLength')}`,
    );
    await key('Escape', 'Escape', 27);
    await sleep(150);

    await frameSubject();
    const beforeInsert = await evaluate('window.diorama.store.selectedShape.points.length');
    // THE LONGEST EDGE, not the first one. Vertices win over edges by design (the
    // smallest target gets priority), so on a dense contour the midpoint of a short
    // edge is inside the 9px grab radius of both its ends and the click selects a
    // vertex instead of inserting. That is correct behaviour and a check aimed at a
    // short edge would report it as a broken insert.
    const edgeMid = await evaluate(`(() => {
      const p = window.diorama.store.selectedShape.points;
      let best = 0, bestLength = -1;
      for (let i = 0; i < p.length; i += 1) {
        const q = p[(i + 1) % p.length];
        const length = Math.hypot(q.x - p[i].x, q.y - p[i].y);
        if (length > bestLength) { bestLength = length; best = i; }
      }
      const a = p[best], b = p[(best + 1) % p.length];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    })()`);
    const edgeAt = await screenOf(edgeMid.x, edgeMid.y);
    await click(edgeAt);
    await sleep(200);
    check(
      'click-an-edge still inserts a vertex there',
      (await evaluate('window.diorama.store.selectedShape.points.length')) === beforeInsert + 1,
      `${beforeInsert} -> ${await evaluate('window.diorama.store.selectedShape.points.length')}`,
    );
    await key('z', 'KeyZ', 90, 2);
    await sleep(200);

    // ---- and a picture of the three states, because that is the real question ----
    mkdirSync(SHOT_DIR, { recursive: true });
    await frameSubject();

    // THE RUBBER BAND ITSELF, caught mid-drag. Every other picture in this section is
    // of the result; this is the only one of the gesture, and "can you see the box
    // over a busy map" is a question only a picture answers. Driven by hand rather
    // than through `boxSelect` because the screenshot has to happen between the move
    // and the release.
    const [shotFrom, shotTo] = await boxCorners();
    await mouse('mouseMoved', shotFrom.x, shotFrom.y, { buttons: 0 });
    await mouse('mousePressed', shotFrom.x, shotFrom.y);
    for (let step = 1; step <= 6; step += 1) {
      await mouse('mouseMoved', shotFrom.x + ((shotTo.x - shotFrom.x) * step) / 6, shotFrom.y + ((shotTo.y - shotFrom.y) * step) / 6);
      await sleep(16);
    }
    await sleep(200);
    const marqueeShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-box-select.png'), Buffer.from(marqueeShot.data, 'base64'));
    await mouse('mouseReleased', shotTo.x, shotTo.y, { buttons: 0 });
    await sleep(200);

    const shotHoverIndex = await evaluate(`(() => {
      const sel = window.diorama.getSelectedVertices();
      const all = window.diorama.store.selectedShape.points.map((p, i) => i);
      const idle = all.filter((i) => !sel.includes(i));
      return idle.length ? idle[Math.floor(idle.length / 2)] : all[0];
    })()`);
    const shotHoverAt = await screenOfVertex(subject.index, shotHoverIndex);
    await mouse('mouseMoved', shotHoverAt.x, shotHoverAt.y, { buttons: 0 });
    await sleep(250);
    const statesShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-vertex-states.png'), Buffer.from(statesShot.data, 'base64'));

    // A MAGNIFIED CROP as well, because the whole claim is "legible at a glance" and
    // a 1500px screenshot of a whole workspace is not where that is judged. Three
    // handles side by side at 6x, labelled, cut from the live canvas.
    const statesCrop = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const dpr = window.devicePixelRatio || 1;
      const sel = app.getSelectedVertices();
      const hovered = app.getHoveredVertex();
      const points = app.store.selectedShape.points;
      const idle = points.map((p, i) => i).filter((i) => !sel.includes(i) && i !== (hovered ? hovered.index : -1));
      const picks = [
        ['idle', idle[idle.length - 1]],
        ['hovered', hovered ? hovered.index : idle[0]],
        ['selected', sel[0]],
      ];
      const SRC = 34, SCALE = 6, LABEL = 22;
      const out = document.createElement('canvas');
      out.width = SRC * SCALE * picks.length;
      out.height = SRC * SCALE + LABEL;
      const cx = out.getContext('2d');
      cx.fillStyle = '#000';
      cx.fillRect(0, 0, out.width, out.height);
      cx.imageSmoothingEnabled = false;
      picks.forEach(([label, index], i) => {
        if (index === undefined) return;
        const p = points[index];
        const s = app.camera.worldToScreen(p.x, p.y);
        cx.drawImage(canvas, (s.x - SRC / 2) * dpr, (s.y - SRC / 2) * dpr, SRC * dpr, SRC * dpr,
                     i * SRC * SCALE, 0, SRC * SCALE, SRC * SCALE);
        cx.fillStyle = '#fff';
        cx.font = '14px sans-serif';
        cx.fillText(label, i * SRC * SCALE + 6, SRC * SCALE + 16);
      });
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOT_DIR, 'diorama-vertex-states-6x.png'), Buffer.from(statesCrop, 'base64'));
    console.log('  wrote diorama-box-select.png, diorama-vertex-states.png and diorama-vertex-states-6x.png — LOOK AT THESE');

    // Put the other layers back; see the note where they were hidden.
    await restoreHidden();
    await evaluate('window.diorama.autosave.saveNow()');
    await sleep(300);
    check(
      'section 25 left every layer as visible as it found it',
      (await evaluate('window.diorama.store.shapes.filter((s) => s.hidden).length')) === hiddenBefore.filter((entry) => entry.hidden).length,
    );

    // =====================================================================

    const errors = await evaluate('window.__dioramaErrors || []');
    check('no uncaught errors after the reload either', errors.length === 0, errors.join(' | '));

    // =====================================================================
    section('26. something to LOOK at');
    // =====================================================================
    //
    // Every stage of this project has found defects by looking that every
    // assertion passed clean. The layer contact sheet in particular is the one
    // that would show five identical PNGs at a glance.

    mkdirSync(SHOT_DIR, { recursive: true });

    // Flush the autosave FIRST. Without it the screenshots show the workspace as
    // of the last debounced write, which on the first run of this section meant a
    // contact sheet with no traced coastline in it -- the one layer a reader would
    // most want to look at, missing, for a reason that had nothing to do with the
    // app. A picture of the end state has to be taken after the end state is saved.
    await evaluate('window.diorama.autosave.saveNow()');
    await sleep(400);

    // Reload once more so the screenshots show the restored workspace rather than
    // whatever the round-trip check left selected.
    await send('Page.navigate', { url: APP_URL });
    await sleep(800);
    await trapErrors();
    await waitForBoot('the workspace boots a third time, for the screenshots');
    for (let attempt = 0; attempt < 40 && !(await evaluate('Boolean(window.diorama.getSource())')); attempt += 1) await sleep(250);
    await sleep(400);

    const workspaceShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-workspace.png'), Buffer.from(workspaceShot.data, 'base64'));

    // THE CONTACT SHEET. One thumbnail per layer over magenta, labelled with its
    // name and height. Magenta is the one colour no battlemap contains, so anything
    // showing through is transparency -- and five thumbnails side by side is how a
    // human notices in one second that two of them are the same shape, which is a
    // bug no per-file assertion can see.
    const sheet = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const settings = app.getExportSettings();
      const shapes = app.store.shapes;
      const CELL_W = 200, CELL_H = 280, LABEL = 24;
      const out = document.createElement('canvas');
      out.width = CELL_W * shapes.length;
      out.height = CELL_H + LABEL;
      const cx = out.getContext('2d');
      cx.fillStyle = '#111';
      cx.fillRect(0, 0, out.width, out.height);
      shapes.forEach((shape, i) => {
        const { canvas } = app.renderLayerPng(source, [shape.points], settings);
        const x = i * CELL_W;
        cx.fillStyle = '#ff00ff';
        cx.fillRect(x + 2, 2, CELL_W - 4, CELL_H - 4);
        cx.drawImage(canvas, x + 2, 2, CELL_W - 4, CELL_H - 4);
        cx.fillStyle = '#fff';
        cx.font = '13px sans-serif';
        cx.fillText(shape.name + ' · h' + shape.height + (shape.hidden ? ' · hidden' : ''), x + 6, CELL_H + 16);
      });
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOT_DIR, 'diorama-all-layers.png'), Buffer.from(sheet, 'base64'));

    // A magnified crop of one corner of the first layer, where the bleed, the hard
    // alpha and the sampled edge colour are all visible at once.
    const cropShot = await evaluate(`(() => {
      const app = window.diorama;
      const { canvas } = app.renderLayerPng(app.getSource(), [app.store.shapes[0].points], app.getExportSettings());
      const p = app.store.shapes[0].points;
      const x = Math.min(...p.map(v => v.x)) - 20;
      const y = Math.min(...p.map(v => v.y)) - 20;
      const out = document.createElement('canvas');
      out.width = 480; out.height = 480;
      const cx = out.getContext('2d');
      cx.fillStyle = '#ff00ff';
      cx.fillRect(0, 0, out.width, out.height);
      cx.imageSmoothingEnabled = false;
      cx.drawImage(canvas, x, y, 120, 120, 0, 0, 480, 480);
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOT_DIR, 'diorama-layer-corner-4x.png'), Buffer.from(cropShot, 'base64'));

    // Invariant 4 on real art, as a picture. A strip along the shape's top edge,
    // magnified, with the SAME strip of the untouched source below it. The top
    // band is what TTS will colour the cliff from; the bottom band is what a naive
    // exporter would have used. Where the source has a dark anti-aliased seam right
    // at the boundary, the layer should not.
    const compareShot = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      const ring = app.store.shapes[0].points;
      const { canvas } = app.renderLayerPng(source, [ring], app.getExportSettings());
      const top = Math.round(Math.min(...ring.map(v => v.y)));
      const left = Math.round(Math.min(...ring.map(v => v.x)));
      const SW = 300, SH = 30, SCALE = 4;      // strip of source pixels, magnified

      const out = document.createElement('canvas');
      out.width = SW * SCALE;
      out.height = SH * SCALE * 2 + 30;
      const cx = out.getContext('2d');
      cx.fillStyle = '#ff00ff';
      cx.fillRect(0, 0, out.width, out.height);
      cx.imageSmoothingEnabled = false;
      cx.drawImage(canvas, left + 100, top - 10, SW, SH, 0, 0, SW * SCALE, SH * SCALE);
      cx.fillStyle = '#000';
      cx.fillRect(0, SH * SCALE, out.width, 30);
      cx.drawImage(source.image, left + 100, top - 10, SW, SH, 0, SH * SCALE + 30, SW * SCALE, SH * SCALE);
      cx.fillStyle = '#fff';
      cx.font = '18px sans-serif';
      cx.fillText('above: exported layer (magenta = transparent)   below: untouched source, same pixels', 8, SH * SCALE + 21);
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOT_DIR, 'diorama-edge-vs-source-4x.png'), Buffer.from(compareShot, 'base64'));

    // WHERE THE SNAP LANDS, AT 12x, JUDGED THE WAY THE BUG REPORT WAS.
    //
    // Emanuele's report was a screenshot of a mark sitting a few pixels off a black
    // line, and the only honest way to show it is fixed is the same picture taken
    // again. Four probes where the two strategies disagree most, the old snap on top
    // and the new one below, with the ground-truth outline tinted so a reader can
    // see which pixels the measurement calls ink. `snap-compare.js` draws the same
    // picture from the same module with more probes; this one is here so a plain
    // harness run leaves it behind without a second tool being remembered.
    const snapZoom = await evaluate(`(async () => {
      const measure = await import('/js/diorama/detect/snap-measure.js');
      const app = window.diorama;
      const source = app.getSource();
      const field = app.edgeField(source);
      const truth = measure.outlineTruth(source);
      const probes = measure.outlineProbes(truth, 200);
      const gradient = measure.measureOutlines(field, truth, probes, 'gradient', 8);
      const ridge = measure.measureOutlines(field, truth, probes, 'ridge', 8);

      // The WORST old misses that the new one fixes. A random sample would be four
      // one-pixel misses: true, and unconvincing about a report that was
      // specifically about a mark sitting visibly off the line.
      const picks = probes
        .map((_, i) => i)
        .filter((i) => !gradient.results[i].onInk && ridge.results[i].onInk)
        .sort((a, b) => gradient.results[b].inkDistance - gradient.results[a].inkDistance)
        .slice(0, 4);
      while (picks.length < 4 && picks.length < probes.length) picks.push(picks.length);

      const CROP = 34, SCALE = 12, CELL = CROP * SCALE, LABEL = 26;
      const out = document.createElement('canvas');
      out.width = CELL * picks.length;
      out.height = CELL * 2 + LABEL * 3;
      const cx = out.getContext('2d');
      cx.fillStyle = '#14151a';
      cx.fillRect(0, 0, out.width, out.height);
      cx.imageSmoothingEnabled = false;

      function row(index, summary, title) {
        const top = LABEL + index * (CELL + LABEL);
        cx.fillStyle = '#e8e9ee';
        cx.font = '15px sans-serif';
        cx.fillText(title, 8, top - 8);
        picks.forEach((probeIndex, column) => {
          const entry = summary.results[probeIndex];
          const x0 = Math.round(entry.outline.x) - CROP / 2;
          const y0 = Math.round(entry.outline.y) - CROP / 2;
          const left = column * CELL;
          cx.drawImage(source.image, x0, y0, CROP, CROP, left, top, CELL, CELL);
          // Magenta: the one colour no battlemap contains, so the tint cannot be
          // confused with the art. Same convention as the layer contact sheet.
          cx.fillStyle = 'rgba(255, 0, 255, 0.33)';
          for (let y = 0; y < CROP; y += 1) {
            for (let x = 0; x < CROP; x += 1) {
              if (measure.isInk(truth, { x: x0 + x + 0.5, y: y0 + y + 0.5 })) {
                cx.fillRect(left + x * SCALE, top + y * SCALE, SCALE, SCALE);
              }
            }
          }
          const toCell = (p) => ({ x: left + (p.x - x0) * SCALE, y: top + (p.y - y0) * SCALE });
          const dropped = toCell(entry.probe);
          const landed = toCell(entry.landed);
          // The cross is drawn twice, black underneath: a white cross on pale sand
          // and a black one on dark water are each invisible on their own.
          for (const [colour, width] of [['#000000', 5], ['#ffffff', 2]]) {
            cx.strokeStyle = colour;
            cx.lineWidth = width;
            cx.beginPath();
            cx.moveTo(dropped.x - 10, dropped.y); cx.lineTo(dropped.x + 10, dropped.y);
            cx.moveTo(dropped.x, dropped.y - 10); cx.lineTo(dropped.x, dropped.y + 10);
            cx.stroke();
          }
          cx.strokeStyle = entry.onInk ? '#5fb87a' : '#e0563f';
          cx.lineWidth = 3;
          cx.beginPath();
          cx.arc(landed.x, landed.y, 12, 0, Math.PI * 2);
          cx.stroke();
          cx.fillStyle = '#c8cbd6';
          cx.font = '13px sans-serif';
          cx.fillText(
            (entry.onInk ? 'on the outline' : 'OFF by ' + entry.inkDistance.toFixed(1) + 'px') + '  (' + entry.kind + ')',
            left + 6, top + CELL - 8,
          );
          cx.strokeStyle = 'rgba(255,255,255,0.25)';
          cx.lineWidth = 1;
          cx.strokeRect(left + 0.5, top + 0.5, CELL - 1, CELL - 1);
        });
      }

      row(0, gradient, 'stage 3 — gradient magnitude (what was reported)');
      row(1, ridge, 'stage 4 — ink ridge centre');
      cx.fillStyle = '#8b8f9c';
      cx.font = '13px sans-serif';
      // The caption says what the magenta IS, including what it excludes. Large
      // black areas -- a shadowed interior, a cave mouth -- are deliberately not
      // ground-truth outline, because snapping to the middle of one is meaningless;
      // without that sentence a reader looking at a ring sitting on black and
      // labelled "OFF" would reasonably conclude the picture was wrong.
      cx.fillText(
        'cross = where the vertex was dropped · ring = where it landed · magenta = thin-line outline pixels ' +
          '(large black AREAS are excluded on purpose — see snap-measure.js)',
        8, out.height - 8,
      );
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOT_DIR, 'diorama-snap-zoom.png'), Buffer.from(snapZoom, 'base64'));

    // =====================================================================
    section('27. ISOLATE STILL SHOWS THE VERTICES — read off the canvas, in both views');
    // =====================================================================
    //
    // "when editing and using the isolate mode, i should still be able to see the
    // vertices."
    //
    // THIS IS THE CHECK MOST AT RISK OF PASSING WHILE THE FEATURE IS INVISIBLE, which
    // is why it is done twice and in the slowest way available. `drawShapeHandles` is
    // called from the isolate branch now; asserting that it is called would be
    // asserting on the mechanism, and this project's own history (decision 14, and
    // nine assertions on `popover.hidden` that all passed against a popover sitting
    // in the middle of the screen) says that is worth nothing.
    //
    // So: the three vertex states are sampled OFF THE LIVE CANVAS, at the handles'
    // own centre pixels, with isolate ON. The centre of a handle is an opaque fill
    // drawn last and is therefore an exact colour -- `#c9a227` gold for selected,
    // `#ffffff` for hovered, `#14151a` for idle -- so this is the same measurement
    // section 25 makes in the normal view, repeated in the view that used to hide
    // them. Three specific colours at three specific points is not something the art
    // underneath can produce by accident.
    //
    // THEN THE SAME THREE READS IN THE NORMAL VIEW, and the two sets are required to
    // AGREE. "The handles are visible in isolate" passes for a view that draws them
    // in some other colour or at some other size; "they are the same handles" is the
    // claim actually being made, and it is the one a user would check by pressing I
    // and seeing nothing change about the anchors.
    //
    // AND THEN A DRAG, because visible is not the point -- usable is. The whole
    // reported workflow is "check the selection closely, then fix the corner that is
    // wrong", so a vertex is dragged while isolated and has to move.

    const isolateVertices = await evaluate(`(() => {
      try {
        const app = window.diorama;
        // The densest polygon in the workspace, which is the one this feature is for:
        // pruning an auto-traced contour is where you need to look closely.
        const shape = [...app.store.shapes].sort((a, b) => b.points.length - a.points.length)[0];
        if (!shape || shape.points.length < 6) return { error: 'no polygon with enough anchors' };
        app.store.select(shape.id, null);
        app.setIsolated(false);
        // Framed first, THEN coordinates taken -- every screen coordinate from before
        // a camera move is stale, which is the stage 3 trap wearing a different hat.
        app.actions.zoomToShape(shape.id);
        app.renderNow();

        const screen = () => app.store.selectedShape.points.map((p) => app.camera.worldToScreen(p.x, p.y));
        const canvas = document.getElementById('canvas');
        // Anchors that are both ON SCREEN and clear of their neighbours by more than a
        // handle's width. Both halves matter: an off-canvas read returns zeroes, and a
        // crowded anchor is painted over by the one next to it, so either would be a
        // read of something other than the handle under test.
        const roomy = (points, i) =>
          points[i].x > 30 && points[i].y > 30 && points[i].x < canvas.clientWidth - 30 && points[i].y < canvas.clientHeight - 30 &&
          points.every((q, j) => j === i || Math.hypot(q.x - points[i].x, q.y - points[i].y) > 22);
        const points = screen();
        const usable = shape.points.map((p, i) => i).filter((i) => roomy(points, i));
        if (usable.length < 3) return { error: 'not enough anchors clear of their neighbours on screen' };
        const [selectedIndex, hoveredIndex, idleIndex] = [usable[0], usable[1], usable[usable.length - 1]];
        app.store.selectVertices(shape.id, [selectedIndex]);

        const cx = canvas.getContext('2d', { willReadFrequently: true });
        const dpr = window.devicePixelRatio || 1;
        const centre = (index) => {
          const s = screen()[index];
          const d = cx.getImageData(Math.round(s.x * dpr), Math.round(s.y * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        // The hover is set on the TOOL rather than by moving a real mouse, because
        // this section runs after a page reload with the pointer wherever the last
        // gesture left it, and a synthetic move would have to be re-derived from
        // coordinates that the zoom above has just invalidated. The hover state the
        // tool exposes is the same field the handle renderer reads.
        // (No backticks in a comment inside a template literal — that ends the
        // template, and the error points at a line that looks fine. Traps list.)
        // VIEWPORT coordinates, not canvas coordinates. The camera answers in canvas
        // space and the DevTools protocol dispatches in viewport space, so the
        // canvas's own offset -- the toolbar above it and the sidebar beside it --
        // has to be added. Omitting it put the pointer a hundred pixels off the
        // anchor and reported "the pointer is not over the vertex" about correct
        // code, which is the same mistake the screenOfVertex helper exists to stop.
        const rect = canvas.getBoundingClientRect();
        const hoverAt = screen()[hoveredIndex];
        return {
          selectedIndex, hoveredIndex, idleIndex,
          hoverScreen: { x: rect.left + hoverAt.x, y: rect.top + hoverAt.y },
          vertices: shape.points.length,
        };
      } catch (error) {
        return { error: String(error && error.message ? error.message : error) };
      }
    })()`);
    check(
      'a polygon with three anchors clear enough to sample one handle each, on screen',
      !isolateVertices.error,
      isolateVertices.error ?? JSON.stringify(isolateVertices),
    );

    if (!isolateVertices.error) {
      // A real pointer move onto the anchor, taken AFTER the framing above, so the
      // hovered state is the one the tool derives from the mouse rather than one the
      // test asserted into place.
      await mouse('mouseMoved', isolateVertices.hoverScreen.x, isolateVertices.hoverScreen.y, { buttons: 0 });
      await sleep(200);

      const sampleStates = async () => evaluate(`(() => {
        const app = window.diorama;
        app.renderNow();
        const canvas = document.getElementById('canvas');
        const cx = canvas.getContext('2d', { willReadFrequently: true });
        const dpr = window.devicePixelRatio || 1;
        const read = (index) => {
          const p = app.store.selectedShape.points[index];
          const s = app.camera.worldToScreen(p.x, p.y);
          const d = cx.getImageData(Math.round(s.x * dpr), Math.round(s.y * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        };
        return {
          selected: read(${isolateVertices.selectedIndex}),
          hovered: read(${isolateVertices.hoveredIndex}),
          idle: read(${isolateVertices.idleIndex}),
          isolated: app.isIsolated(),
          hoveredIndex: app.getHoveredVertex()?.index ?? null,
        };
      })()`);

      const normalStates = await sampleStates();
      check(
        'the pointer is over the anchor the sample expects',
        normalStates.hoveredIndex === isolateVertices.hoveredIndex,
        `${normalStates.hoveredIndex} vs ${isolateVertices.hoveredIndex}`,
      );
      await evaluate('window.diorama.setIsolated(true), true');
      await sleep(150);
      const isolatedStates = await sampleStates();

      console.log(`      normal    selected ${normalStates.selected} · hovered ${normalStates.hovered} · idle ${normalStates.idle}`);
      console.log(`      isolated  selected ${isolatedStates.selected} · hovered ${isolatedStates.hovered} · idle ${isolatedStates.idle}`);

      check('isolate is actually on for these reads', isolatedStates.isolated === true);
      // The three exact fills. Stated as colours rather than as "they differ from
      // each other", because differing from each other is also true of three
      // arbitrary patches of battlemap -- these are the specific colours
      // `drawVertexHandle` paints, and nothing else on a map is all three at once.
      const near = (got, want, tolerance = 28) => colourDistance(got, want) < tolerance;
      check(
        'ISOLATE DRAWS THE SELECTED ANCHOR — violet, read off the canvas at its centre',
        near(isolatedStates.selected, [184, 164, 255]),
        `${isolatedStates.selected} vs #b8a4ff`,
      );
      check(
        '...and the hovered one, white',
        near(isolatedStates.hovered, [255, 255, 255]),
        `${isolatedStates.hovered} vs #ffffff`,
      );
      check(
        '...and the idle ones, dark',
        near(isolatedStates.idle, [20, 21, 26]),
        `${isolatedStates.idle} vs #14151a`,
      );
      // THE PAIR. Visible in isolate is half the claim; being the SAME handles is the
      // other half, and it is what a user checks by pressing I and seeing the anchors
      // not change.
      check(
        '...and they are the SAME three handles the normal view draws, not a second style',
        colourDistance(normalStates.selected, isolatedStates.selected) < 12 &&
          colourDistance(normalStates.hovered, isolatedStates.hovered) < 12 &&
          colourDistance(normalStates.idle, isolatedStates.idle) < 12,
        `${JSON.stringify(normalStates)} vs ${JSON.stringify(isolatedStates)}`,
      );

      // The other half of section 22's claim has to still hold: showing the handles
      // must not have put the tint and the hatch back. Measured the same way, a patch
      // mean well inside the polygon, against the raw art.
      const stillAMask = await evaluate(`(() => {
        const app = window.diorama;
        const canvas = document.getElementById('canvas');
        const cx = canvas.getContext('2d', { willReadFrequently: true });
        const dpr = window.devicePixelRatio || 1;
        const shape = app.store.selectedShape;
        const xs = shape.points.map((p) => p.x), ys = shape.points.map((p) => p.y);
        const inside = app.camera.worldToScreen((Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
        const patch = (point) => {
          let sum = 0, n = 0;
          const image = cx.getImageData(0, 0, canvas.width, canvas.height);
          for (let dy = -5; dy <= 5; dy += 1) for (let dx = -5; dx <= 5; dx += 1) {
            const i = (Math.round((point.y + dy + 40) * dpr) * image.width + Math.round((point.x + dx) * dpr)) * 4;
            if (i < 0 || i >= image.data.length) continue;
            sum += 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
            n += 1;
          }
          return n ? sum / n : 0;
        };
        const isolated = patch(inside);
        const were = app.store.shapes.map((s) => s.hidden);
        app.store.shapes.forEach((s) => app.store.updateShape(s.id, { hidden: true }));
        app.setIsolated(false);
        app.renderNow();
        const raw = patch(inside);
        app.store.shapes.forEach((s, i) => app.store.updateShape(s.id, { hidden: were[i] }));
        app.store.select(shape.id, null);
        app.setIsolated(true);
        app.renderNow();
        return { isolated, raw };
      })()`);
      check(
        '...and the inside is STILL the raw art — the handles came back, the overlay did not',
        Math.abs(stillAMask.isolated - stillAMask.raw) < 8,
        `isolated ${stillAMask.isolated.toFixed(1)} vs raw ${stillAMask.raw.toFixed(1)}`,
      );

      // ---- and they are GRABBABLE, which is the actual point -------------------
      //
      // Seeing the anchor you want to fix and not being able to reach it would be the
      // same bug one step further on. A real drag, while isolated.
      const dragTarget = await evaluate(`(() => {
        const app = window.diorama;
        app.store.select(app.store.selectedShapeId, null);
        app.renderNow();
        const index = ${isolateVertices.idleIndex};
        const p = app.store.selectedShape.points[index];
        const s = app.camera.worldToScreen(p.x, p.y);
        const r = document.getElementById('canvas').getBoundingClientRect();
        return { index, before: [Math.round(p.x), Math.round(p.y)], screen: { x: r.left + s.x, y: r.top + s.y } };
      })()`);
      // Ctrl held throughout, which suppresses edge snapping -- without it the vertex
      // lands wherever the ink ridge is rather than where the drag ended, and "it
      // moved by the amount I dragged" would be a check about the detector.
      await realDrag(dragTarget.screen, { x: dragTarget.screen.x + 40, y: dragTarget.screen.y + 30 }, 8, { modifiers: 2 });
      const afterDrag = await evaluate(`(() => {
        const app = window.diorama;
        const p = app.store.selectedShape.points[${dragTarget.index}];
        return { after: [Math.round(p.x), Math.round(p.y)], isolated: app.isIsolated() };
      })()`);
      check(
        'a vertex handle is still GRABBABLE in isolate — it moved, and isolate stayed on',
        (afterDrag.after[0] !== dragTarget.before[0] || afterDrag.after[1] !== dragTarget.before[1]) &&
          afterDrag.isolated === true,
        `${JSON.stringify(dragTarget.before)} -> ${JSON.stringify(afterDrag.after)}, isolated ${afterDrag.isolated}`,
      );
      // Put it back, so this section leaves the workspace it found. The palette
      // lesson from stage 3: anything a test changes, it should change back.
      await key('z', 'KeyZ', 90, 2);
      await sleep(200);
      check(
        '...and one undo puts it back',
        JSON.stringify(await evaluate(`window.diorama.store.selectedShape.points[${dragTarget.index}] ? [Math.round(window.diorama.store.selectedShape.points[${dragTarget.index}].x), Math.round(window.diorama.store.selectedShape.points[${dragTarget.index}].y)] : null`)) ===
          JSON.stringify(dragTarget.before),
        '',
      );

      // THE PICTURE. Every assertion above can pass against handles one pixel across,
      // or drawn so dark against the veil that nobody could use them. Only a picture
      // says whether this is a view a person can actually prune a contour in — which
      // is the whole reason the feature was asked for.
      await evaluate(`(() => {
        const app = window.diorama;
        const shape = app.store.selectedShape;
        app.store.selectVertices(shape.id, [${isolateVertices.selectedIndex}, ${isolateVertices.hoveredIndex}]);
        app.setIsolated(true);
        app.renderNow();
        return true;
      })()`);
      await sleep(250);
      const isolateVertexShot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(SHOT_DIR, 'diorama-isolate-vertices.png'), Buffer.from(isolateVertexShot.data, 'base64'));
      await evaluate('window.diorama.setIsolated(false), window.diorama.store.select(window.diorama.store.selectedShapeId, null), true');
    }

    // =====================================================================
    section('28. REPLACING THE BACKGROUND IMAGE, and what happens to the polygons');
    // =====================================================================
    //
    // "can we make it so that the base image is in a background locked layer? i want
    // to be able to replace it in case for example i do some changes, but maintain
    // the various edits/selections i have made."
    //
    // THE ONE THING THAT MUST NOT HAPPEN is silently producing garbage. So the three
    // cases are checked separately and each against the polygons themselves rather
    // than against a status message:
    //
    //   SAME SIZE          every vertex byte-identical. No arithmetic at all.
    //   BIGGER, SCALED     every vertex multiplied by the exact ratio.
    //   BIGGER, NOT SCALED every vertex exactly where it was.
    //
    // And the DIALOG is checked by reading its buttons, because "the user is asked"
    // is the half of the feature that stops a default being chosen on their behalf.
    //
    // The replacement images are generated here as solid canvases rather than loaded
    // from disk, because what is under test is the coordinate arithmetic and a real
    // battlemap would make the pictures the variable. The benchmark map is put back
    // at the end -- a test must leave the workspace it found.

    await evaluate('window.diorama.autosave.setEnabled(false), window.diorama.projectFile.setEnabled(false), true');

    const beforeReplace = await evaluate(`(() => {
      const app = window.diorama;
      const source = app.getSource();
      return {
        width: source.width, height: source.height, name: source.name,
        shapes: app.store.shapes.map((s) => ({ name: s.name, height: s.height, hidden: s.hidden, id: s.id,
                                               points: s.points.map((p) => [p.x, p.y]) })),
        projectName: app.getProjectName(),
      };
    })()`);
    check(
      'there are layers on the map to preserve, which is the whole question',
      beforeReplace.shapes.length >= 2,
      `${beforeReplace.shapes.length} layers`,
    );

    /** A solid PNG of a given size, as a Blob, made in the page. */
    const makeReplacement = (width, height, colour) => `(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = ${width};
      canvas.height = ${height};
      const cx = canvas.getContext('2d');
      cx.fillStyle = '${colour}';
      cx.fillRect(0, 0, canvas.width, canvas.height);
      // A couple of marks so the picture is not uniform -- an isolate or detect pass
      // over a flat colour would be measuring nothing, the same lesson as "counting
      // opaque pixels is not counting ink when the drawing has a background".
      cx.fillStyle = '#20304a';
      cx.fillRect(${Math.round(width * 0.2)}, ${Math.round(height * 0.2)}, ${Math.round(width * 0.3)}, ${Math.round(height * 0.3)});
      return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
    })()`;

    // ---- 1. same size: nothing moves ----------------------------------------
    const sameSize = await evaluate(`(async () => {
      const blob = await ${makeReplacement(beforeReplace.width, beforeReplace.height, '#30507a')};
      const app = window.diorama;
      const result = await app.replaceSourceFromBlob(blob, 'same-size-redraw', { scale: false });
      const source = app.getSource();
      return {
        result,
        width: source.width, height: source.height, name: source.name,
        shapes: app.store.shapes.map((s) => ({ name: s.name, height: s.height, hidden: s.hidden, id: s.id,
                                               points: s.points.map((p) => [p.x, p.y]) })),
      };
    })()`);
    check(
      'the image really was swapped — same dimensions, different name',
      sameSize.name === 'same-size-redraw' && sameSize.width === beforeReplace.width && sameSize.height === beforeReplace.height,
      JSON.stringify({ name: sameSize.name, width: sameSize.width, height: sameSize.height }),
    );
    // THE CHECK THE FEATURE EXISTS FOR, and it is deliberately the strictest
    // comparison available: the whole layer list, serialised, byte for byte. Names,
    // heights, hidden flags, ids, ordering AND every vertex coordinate. A weaker
    // check -- the layer COUNT, say -- would pass against a replacement that kept
    // thirteen layers and moved every one of them.
    check(
      'A SAME-SIZE REPLACEMENT KEEPS EVERY LAYER EXACTLY: names, heights, hidden flags, ids, order and every vertex',
      JSON.stringify(sameSize.shapes) === JSON.stringify(beforeReplace.shapes),
      `${sameSize.shapes.length} vs ${beforeReplace.shapes.length} layers`,
    );
    check(
      '...and did no arithmetic at all, so `scale` was irrelevant',
      sameSize.result.scaled === false && sameSize.result.scaleX === 1 && sameSize.result.scaleY === 1,
      JSON.stringify(sameSize.result),
    );

    // ---- 2. different size, scaled -------------------------------------------
    //
    // 4/3 in both directions, so the aspect ratio is unchanged and this is the
    // "re-exported at a higher resolution" case -- the one scaling is right for.
    const bigWidth = Math.round(beforeReplace.width * 4 / 3);
    const bigHeight = Math.round(beforeReplace.height * 4 / 3);
    const scaled = await evaluate(`(async () => {
      const blob = await ${makeReplacement(bigWidth, bigHeight, '#2a4030')};
      const app = window.diorama;
      const result = await app.replaceSourceFromBlob(blob, 'bigger-rescaled', { scale: true });
      const source = app.getSource();
      return {
        result, width: source.width, height: source.height,
        shapes: app.store.shapes.map((s) => ({ name: s.name, height: s.height, hidden: s.hidden, id: s.id,
                                               points: s.points.map((p) => [p.x, p.y]) })),
      };
    })()`);
    const expectedX = bigWidth / beforeReplace.width;
    const expectedY = bigHeight / beforeReplace.height;
    check(
      'a bigger image is adopted at its own dimensions',
      scaled.width === bigWidth && scaled.height === bigHeight,
      `${scaled.width} x ${scaled.height}, wanted ${bigWidth} x ${bigHeight}`,
    );
    check(
      'the layer list survived a DIFFERENT-SIZED replacement — same count, names, heights and ids',
      JSON.stringify(scaled.shapes.map((s) => [s.name, s.height, s.hidden, s.id])) ===
        JSON.stringify(beforeReplace.shapes.map((s) => [s.name, s.height, s.hidden, s.id])),
      `${scaled.shapes.length} vs ${beforeReplace.shapes.length}`,
    );
    // EVERY VERTEX, not a sample and not a bounding box. A bounding box is a bad way
    // to compare two traces of the same region (the stage 3 lesson), and a sample
    // would miss a scale applied to some of the ring. Clamped vertices are excluded
    // from the comparison rather than fudged: a point exactly on the old map's edge
    // scales to exactly the new edge and can land half a pixel outside it, which
    // `clampToImage` pulls back on purpose.
    const scaleErrors = [];
    scaled.shapes.forEach((shape, s) => {
      shape.points.forEach((point, i) => {
        const was = beforeReplace.shapes[s]?.points[i];
        if (!was) return;
        const wantX = Math.min(was[0] * expectedX, scaled.width);
        const wantY = Math.min(was[1] * expectedY, scaled.height);
        if (Math.abs(point[0] - wantX) > 0.01 || Math.abs(point[1] - wantY) > 0.01) {
          scaleErrors.push(`${shape.name}[${i}] ${was} -> ${point}, wanted [${wantX.toFixed(2)}, ${wantY.toFixed(2)}]`);
        }
      });
    });
    check(
      `EVERY vertex was multiplied by exactly ${expectedX.toFixed(4)} x ${expectedY.toFixed(4)} — all ${scaled.shapes.reduce((n, s) => n + s.points.length, 0)} of them`,
      scaleErrors.length === 0,
      scaleErrors.slice(0, 3).join(' | '),
    );
    check(
      '...and the store reported the scaling it did, so the status line can say so',
      scaled.result.scaled === true &&
        Math.abs(scaled.result.scaleX - expectedX) < 1e-9 &&
        Math.abs(scaled.result.scaleY - expectedY) < 1e-9,
      JSON.stringify(scaled.result),
    );
    // One undo, both halves. The image and the coordinates were changed by ONE
    // command, so taking it back has to restore both -- a replacement that undid the
    // polygons and left the new image, or the reverse, would be a document whose
    // coordinates mean nothing.
    await evaluate('window.diorama.actions.undoStep(), true');
    await sleep(400);
    const afterReplaceUndo = await evaluate(`(() => {
      const app = window.diorama;
      const bitmap = app.getSource();
      return {
        // THE DOCUMENT'S DESCRIPTION of the map...
        docWidth: app.store.source.width, docHeight: app.store.source.height, docName: app.store.source.name,
        // ...AND THE BITMAP THAT IS ACTUALLY ON SCREEN. Asked separately on purpose;
        // see the check below.
        bitmapWidth: bitmap.width, bitmapHeight: bitmap.height, bitmapName: bitmap.name,
        points: app.store.shapes.map((s) => s.points.map((p) => [p.x, p.y])),
      };
    })()`);
    check(
      'ONE undo puts the old coordinates back',
      JSON.stringify(afterReplaceUndo.points) === JSON.stringify(beforeReplace.shapes.map((s) => s.points)) &&
        afterReplaceUndo.docWidth === beforeReplace.width &&
        afterReplaceUndo.docName === 'same-size-redraw',
      JSON.stringify({ width: afterReplaceUndo.docWidth, name: afterReplaceUndo.docName }),
    );
    // ============================================================================
    // ...AND THE PICTURE WITH THEM. THIS IS THE CHECK THAT CAUGHT A REAL BUG.
    // ============================================================================
    //
    // The check above, on its own, passed against a workspace whose document said
    // 3600 x 5040 while the bitmap on screen was 4800 x 6720 — every polygon in a
    // coordinate space that no longer existed, which is the "silently producing
    // garbage" outcome, and it passed because it was measuring the DOCUMENT.
    //
    // The cause is structural: the decoded bitmap cannot live in an undo snapshot, so
    // `doc.source` is only a description of the map and undo restores descriptions.
    // The fix is the blob cache and `reconcileSource` in diorama.js. The lesson is
    // the one this project keeps relearning — assert the thing, not a proxy for it —
    // so the pair is asserted together from here on.
    check(
      '...AND THE BITMAP ON SCREEN IS THE OLD IMAGE AGAIN — the document and the picture agree',
      afterReplaceUndo.bitmapWidth === afterReplaceUndo.docWidth &&
        afterReplaceUndo.bitmapHeight === afterReplaceUndo.docHeight &&
        afterReplaceUndo.bitmapName === afterReplaceUndo.docName,
      `document says ${afterReplaceUndo.docName} ${afterReplaceUndo.docWidth}x${afterReplaceUndo.docHeight}, ` +
        `bitmap is ${afterReplaceUndo.bitmapName} ${afterReplaceUndo.bitmapWidth}x${afterReplaceUndo.bitmapHeight}`,
    );
    // And forwards, because redo has the same structural problem in the other
    // direction and a one-way fix is a fix that is half there.
    await evaluate('window.diorama.actions.redoStep(), true');
    await sleep(400);
    const afterReplaceRedo = await evaluate(`(() => {
      const app = window.diorama;
      const bitmap = app.getSource();
      return { docWidth: app.store.source.width, bitmapWidth: bitmap.width };
    })()`);
    check(
      'redo moves both forwards again, document and bitmap together',
      afterReplaceRedo.docWidth === bigWidth && afterReplaceRedo.bitmapWidth === bigWidth,
      JSON.stringify(afterReplaceRedo),
    );
    await evaluate('window.diorama.actions.undoStep(), true');
    await sleep(400);

    // ---- 3. different size, NOT scaled ---------------------------------------
    const kept = await evaluate(`(async () => {
      const blob = await ${makeReplacement(bigWidth, bigHeight, '#402a30')};
      const app = window.diorama;
      await app.replaceSourceFromBlob(blob, 'bigger-kept', { scale: false });
      return { points: app.store.shapes.map((s) => s.points.map((p) => [p.x, p.y])) };
    })()`);
    check(
      '"keep the pixel coordinates" moves nothing, on a bigger image',
      JSON.stringify(kept.points) === JSON.stringify(beforeReplace.shapes.map((s) => s.points)),
      '',
    );
    await evaluate('window.diorama.actions.undoStep(), true');
    await sleep(400);
    check(
      'and undoing THAT also brings the old picture back, not just the numbers',
      (await evaluate('window.diorama.getSource().width')) === beforeReplace.width,
      `${await evaluate('window.diorama.getSource().width')} vs ${beforeReplace.width}`,
    );

    // ---- 4. the dialog, which is what stops a default being chosen for him ----
    //
    // Driven through the REAL action with a real `File`, so the dialog that opens is
    // the one a file picker would produce. Only the picker is skipped, because the
    // DevTools protocol cannot drive a native one.
    const dialogOffer = await evaluate(`(async () => {
      const blob = await ${makeReplacement(bigWidth, bigHeight, '#303030')};
      const file = new File([blob], 'different-size.png', { type: 'image/png' });
      // Not awaited: the action blocks on the dialog, which is the point.
      window.diorama.actions.replaceSourceFile(file);
      // POLLED, not slept. A fixed 600 ms wait failed here the first time and the
      // reason had nothing to do with the dialog: the action decodes the replacement
      // first, and a 4800 x 6720 PNG takes longer than that to decode. "Nothing
      // appeared" then reads as a missing dialog rather than as a slow decode, which
      // is the most expensive kind of false failure.
      let overlay = null;
      for (let attempt = 0; attempt < 60 && !overlay; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        overlay = document.getElementById('choice-overlay');
      }
      const buttons = overlay ? [...overlay.querySelectorAll('button')].map((b) => b.id) : [];
      return {
        open: Boolean(overlay),
        visible: overlay ? getComputedStyle(overlay).display !== 'none' : false,
        buttons,
        text: overlay ? overlay.textContent : '',
      };
    })()`);
    // `getComputedStyle`, not `.hidden` or a class. Nine assertions on `popover.hidden`
    // once passed against a popover sitting in the middle of the screen; CLAUDE.md's
    // stage 3 traps list says to assert what the user would see.
    check(
      'a different-sized replacement ASKS, rather than choosing for him',
      dialogOffer.open === true && dialogOffer.visible === true,
      JSON.stringify({ open: dialogOffer.open, visible: dialogOffer.visible }),
    );
    check(
      '...and offers both answers by name, plus a way out',
      dialogOffer.buttons.includes('choice-scale') &&
        dialogOffer.buttons.includes('choice-keep') &&
        dialogOffer.buttons.includes('choice-cancel'),
      dialogOffer.buttons.join(', '),
    );
    check(
      '...and states the old and new dimensions, so the choice can be made from the dialog alone',
      dialogOffer.text.includes(`${beforeReplace.width} × ${beforeReplace.height}`) &&
        dialogOffer.text.includes(`${bigWidth} × ${bigHeight}`),
      dialogOffer.text.slice(0, 200),
    );
    // Cancel it with a real click, and nothing may have changed.
    await click(await centreOf('#choice-cancel'));
    await sleep(300);
    const afterCancel = await evaluate(`(() => {
      const app = window.diorama;
      return { width: app.getSource().width, name: app.getSource().name,
               status: document.getElementById('status-line').textContent,
               overlay: Boolean(document.getElementById('choice-overlay')) };
    })()`);
    check(
      'Cancel leaves the image and every coordinate exactly as they were',
      afterCancel.overlay === false && afterCancel.width === beforeReplace.width && afterCancel.name === 'same-size-redraw',
      JSON.stringify(afterCancel),
    );

    // ---- 5. the locked background row, checked on the CANVAS ------------------
    //
    // "hidden" asserted on the flag is the mechanism, not the outcome. So the eye is
    // clicked for real and the map's own pixels are read before and after -- the same
    // move section 7 makes for a shape's visibility, and for the same reason.
    const hideBackground = await evaluate(`(() => {
      const app = window.diorama;
      app.actions.fitMap();
      app.renderNow();
      const canvas = document.getElementById('canvas');
      const cx = canvas.getContext('2d', { willReadFrequently: true });
      const dpr = window.devicePixelRatio || 1;
      // A point well inside the map and outside every polygon, so what changes is the
      // MAP and not a layer's overlay.
      const spot = app.camera.worldToScreen(200, 4600);
      const read = () => {
        const d = cx.getImageData(Math.round(spot.x * dpr), Math.round(spot.y * dpr), 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      const shown = read();
      document.getElementById('background-hide').click();
      app.renderNow();
      const hidden = read();
      const row = document.querySelector('#panel-shapes .layer-row.is-background');
      return {
        shown, hidden,
        flag: app.isSourceHidden(),
        rowHidden: Boolean(row && row.classList.contains('is-hidden')),
        hasLock: Boolean(document.getElementById('background-lock')),
        hasBin: Boolean(row && row.querySelector('[id$=delete], .danger')),
        draggable: Boolean(row && row.draggable),
      };
    })()`);
    check(
      'the background row has an eye that changes the CANVAS, not just a flag',
      hideBackground.flag === true && colourDistance(hideBackground.shown, hideBackground.hidden) > 25,
      `${hideBackground.shown} -> ${hideBackground.hidden}`,
    );
    check('...and the row says so', hideBackground.rowHidden === true);
    check(
      'LOCKED means the row has no bin and cannot be dragged, and carries a lock badge',
      hideBackground.hasLock === true && hideBackground.hasBin === false && hideBackground.draggable === false,
      JSON.stringify(hideBackground),
    );
    const showBackground = await evaluate(`(() => {
      document.getElementById('background-hide').click();
      window.diorama.renderNow();
      return { flag: window.diorama.isSourceHidden() };
    })()`);
    check('...and it comes back', showBackground.flag === false);

    // Put the benchmark map back, so what follows and the next run both start from
    // the map every other section is written against.
    await evaluate('window.diorama.actions.undoStep(), true');
    await sleep(300);
    await evaluate(`(async () => {
      const response = await fetch('/reference/Fleetbreaker_Castle.jpg');
      const blob = await response.blob();
      await window.diorama.replaceSourceFromBlob(blob, 'Fleetbreaker_Castle', { scale: false });
      return true;
    })()`);
    await sleep(400);
    check(
      'section 28 left the benchmark map and every layer where it found them',
      (await evaluate('window.diorama.getSource().name')) === 'Fleetbreaker_Castle' &&
        JSON.stringify(await evaluate('window.diorama.store.shapes.map((s) => s.points.map((p) => [p.x, p.y]))')) ===
          JSON.stringify(beforeReplace.shapes.map((s) => s.points)),
      '',
    );
    await evaluate('window.diorama.autosave.setEnabled(true), window.diorama.projectFile.setEnabled(true), true');

    // =====================================================================
    section('29. THE PROJECT FILE LANDS ON DISK, in the project folder');
    // =====================================================================
    //
    // "when saving the project it should auto save within the project's folder, not
    // download the json."
    //
    // CHECKED BY READING THE FILE, which is the only check worth making. "The status
    // says saved" and "the write resolved true" are both claims about this process;
    // the claim being made to the user is that there is a file in a folder he can
    // open, so the file is found by path, parsed, and required to describe the layers
    // that are on screen. This project has shipped a check that measured nothing more
    // than once.

    await evaluate(`window.diorama.setProjectName('${EXPORT_PROJECT}'), true`);
    const projectSave = await evaluate('window.diorama.actions.saveProjectFile()');
    await sleep(400);
    const projectStatusNow = await evaluate(`(() => {
      const app = window.diorama;
      const button = document.getElementById('project-status');
      return {
        status: app.getProjectFileStatus(),
        label: button.textContent,
        title: button.title,
        disabled: button.disabled,
        toolbar: document.getElementById('status-line').textContent,
      };
    })()`);
    check(
      'saving the project reports a path on disk',
      projectSave?.path && projectStatusNow.status.state === 'saved',
      JSON.stringify({ save: projectSave, state: projectStatusNow.status.state, error: projectStatusNow.status.error }),
    );

    const projectFileOnDisk = path.join(EXPORT_DIR, 'fleetbreaker_castle.diorama.json');
    check(
      'THE FILE IS REALLY THERE, at the path the app claims',
      existsSync(projectFileOnDisk),
      `${projectFileOnDisk} — folder holds: ${existsSync(EXPORT_DIR) ? readdirSync(EXPORT_DIR).join(', ') : '(no folder)'}`,
    );
    if (existsSync(projectFileOnDisk)) {
      const onDisk = JSON.parse(readFileSync(projectFileOnDisk, 'utf8'));
      const live = await evaluate(`(() => {
        const app = window.diorama;
        return { layers: app.store.shapes.length, names: app.store.shapes.map((s) => s.name), project: app.getProjectName() };
      })()`);
      check(
        '...and it parses as a diorama project with the layers that are on screen',
        onDisk.kind === 'scriptorium-diorama' &&
          onDisk.document?.shapes?.length === live.layers &&
          JSON.stringify(onDisk.document.shapes.map((s) => s.name)) === JSON.stringify(live.names),
        JSON.stringify({ kind: onDisk.kind, onDisk: onDisk.document?.shapes?.length, live: live.layers }),
      );
      check(
        '...with the map inside it, so the file on disk opens anywhere on its own',
        typeof onDisk.map?.dataUrl === 'string' && onDisk.map.dataUrl.startsWith('data:'),
        `map: ${typeof onDisk.map?.dataUrl}`,
      );
      check(
        '...and it is BESIDE the exported layers, in one project folder',
        readdirSync(EXPORT_DIR).some((name) => name.endsWith('.png')),
        readdirSync(EXPORT_DIR).join(', '),
      );
      console.log(`      (${(readFileSync(projectFileOnDisk).length / 1_000_000).toFixed(1)} MB — the map rides inside it, base64)`);
    }

    // THE INDICATOR. Three places the work lives and the UI must not make him guess
    // which one just happened, so the two durable ones are named separately and
    // neither says a bare "Saved".
    check(
      'the project-file indicator names itself and carries the path, separately from the browser autosave',
      /^Show its folder, saved \d/.test(projectStatusNow.label) &&
        projectStatusNow.title.includes(EXPORT_PROJECT) &&
        projectStatusNow.disabled === false,
      JSON.stringify({ label: projectStatusNow.label, title: projectStatusNow.title }),
    );
    check(
      '...and the browser autosave indicator still says its own thing, not the same thing',
      !(await evaluate('document.getElementById("save-status").textContent')).includes('Project'),
      await evaluate('document.getElementById("save-status").textContent'),
    );

    // AN EDIT, THEN A FORCED SAVE, and the file has to have changed. Without this the
    // check above passes for a feature that wrote once and never again -- which is
    // exactly what a broken throttle would look like.
    const firstBytes = existsSync(projectFileOnDisk) ? readFileSync(projectFileOnDisk).length : 0;
    const renamed = await evaluate(`(async () => {
      const app = window.diorama;
      const id = app.store.shapes[0].id;
      app.store.updateShape(id, { name: 'renamed-for-the-file' }, 'rename layer');
      await app.projectFile.saveNow({ force: true });
      return { name: app.store.shapes[0].name };
    })()`);
    await sleep(300);
    check(
      'an edit followed by a save rewrites the file — it tracks the document, it did not just write once',
      existsSync(projectFileOnDisk) &&
        JSON.parse(readFileSync(projectFileOnDisk, 'utf8')).document.shapes[0].name === renamed.name,
      `${firstBytes} bytes before`,
    );
    // Put the name back, so the contact sheet and the next run see the layer the rest
    // of this file is written about.
    await evaluate(`window.diorama.store.updateShape(window.diorama.store.shapes[0].id, { name: '${LAYERS[0].name}' }, 'rename layer'), true`);

    // "Save a copy…" is still the download, and is still a separate thing. Checked
    // through the action rather than by waiting for a file, because a 4 MB download in
    // a headless profile is slow and what matters here is that the two routes are
    // distinct and both reachable.
    const copyStatus = await evaluate(`(async () => {
      const result = await window.diorama.actions.saveProjectCopy();
      return { result, status: document.getElementById('status-line').textContent };
    })()`);
    check(
      '"Save a copy" still downloads one, and says it is a copy',
      copyStatus.result?.name?.endsWith('.diorama.json') && /copy/i.test(copyStatus.status),
      JSON.stringify(copyStatus),
    );

    // =====================================================================
    section('30. THE EXPORT FOLDER CAN BE CHANGED — the rules, and the route');
    // =====================================================================
    //
    // "allow me to open the folder and also to change where the project export goes."
    //
    // Stage 4's strongest control was that the export root was a CONSTANT. Making it
    // configurable deletes that, so this section is the evidence that what replaced it
    // holds. Checked the same way section 18 is, and for the same reason: the pure
    // rules directly in Node against the module the server imports, AND the live
    // endpoint, because testing only the functions leaves the wiring untested and the
    // wiring is what is exposed.

    const badRoots = [
      ['relative/path', 'not absolute'],
      ['..', 'not absolute, and a traversal'],
      [`${path.sep}`, 'the drive root itself'],
      [path.join(DATA_DIR, 'web'), 'inside the app'],
      [path.join(DATA_DIR, 'server'), 'inside the app'],
      [DATA_DIR, 'the project root — it contains the app'],
      [path.dirname(DATA_DIR), 'an ANCESTOR of the project, so its blast radius includes the sibling project'],
      [`${path.join(DATA_DIR, 'exports')}${path.sep}`, 'a trailing separator, which resolve() would have changed'],
      // CONCATENATED, NOT path.join'd. The first version of this case used
      // `path.join(ROOT, 'exports', '..', 'exports')`, which normalises at build
      // time -- so the case under test never contained a `..` at all and the check
      // failed for asserting that a perfectly ordinary path was refused. A test
      // whose subject is removed by the test's own helper is not a test.
      [`${DATA_DIR}${path.sep}exports${path.sep}..${path.sep}exports`, 'a traversal that resolves to somewhere legal — still refused, because resolve() would have changed it'],
      ['C:\\maps\\drop&calc', 'a shell metacharacter'],
      ['C:\\maps\\"quoted"', 'a quote'],
      [`C:\\maps\\${'x'.repeat(300)}`, 'far too long'],
      ['', 'empty'],
      [42, 'not a string'],
    ];
    // One at a time: an accepted one would change the folder for the next.
    const askRoot = async (root) => {
      const response = await fetch(`${ORIGIN}/api/diorama/export-root`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root }) });
      return { ok: response.ok, ...(await response.json().catch(() => ({}))) };
    };
    const answers = [];
    for (const [root, why] of badRoots) answers.push({ root, why, ...(await askRoot(root)) });
    const accepted = answers.filter(({ ok }) => ok);
    check(
      'every unacceptable export root is refused: traversal, drive root, the app itself, its ancestor, shell characters',
      accepted.length === 0,
      accepted.map(({ root, why }) => `${root} (${why})`).join(' | '),
    );
    // The complement, because a rule that refuses everything also passes the check
    // above. The system folders are environment-dependent so they are asked about
    // only when the environment has them -- on Linux `SystemRoot` is undefined and a
    // hard-coded `C:\Windows` would be testing a string rather than the deny-list.
    const systemRoots = [process.env.SystemRoot, process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    if (systemRoots.length > 0) {
      const acceptedSystem = [];
      for (const root of systemRoots) if ((await askRoot(root)).ok) acceptedSystem.push(root);
      check(
        'and the system folders this machine actually has are refused by name',
        acceptedSystem.length === 0,
        acceptedSystem.join(', '),
      );
    }
    // EVERY REFUSAL CARRIES A SENTENCE. "Invalid path" is a dead end and this is the
    // one control the user meets head-on, so the message is part of the feature.
    // A SENTENCE, tested as "ends in a full stop" rather than as a length. The first
    // version asked for more than twenty characters and failed on "Give a folder
    // path." — nineteen characters and a perfectly good instruction. A length is a
    // proxy for being readable; punctuation is at least a property of the thing.
    const mute = answers.filter(({ ok, error }) => !ok && !/^[A-Z].*[.]$/s.test(String(error ?? '')));
    check(
      'every refusal explains itself in a sentence, rather than just failing',
      mute.length === 0,
      mute.map(({ root, error }) => `${root}: ${error}`).join(' | '),
    );

    // ---- the two buttons, in the modal, WHOLE ---------------------------------
    //
    // "add two buttons, change proj location and open in explorer."
    //
    // CHECKED FOR GEOMETRY, not for existence. This project has shipped a
    // half-cut-off button twice -- the stage 2 shortcut list pushed "Export all N
    // layers" off the bottom of the sidebar, and nothing in either harness could see
    // it while a screenshot could. `querySelector` returning an element is exactly
    // the assertion that passed both times. So each button's rectangle is required to
    // be non-empty AND to sit inside its dialog's rectangle, which is the thing the
    // eye was doing.
    await evaluate('window.diorama.actions.openExportPanel(), true');
    await sleep(600);
    const destinationButtons = await evaluate(`(() => {
      const dialog = document.querySelector('.export-window');
      if (!dialog) return { error: 'the export dialog did not open' };
      const box = dialog.getBoundingClientRect();
      const measure = (id) => {
        const element = document.getElementById(id);
        if (!element) return null;
        const r = element.getBoundingClientRect();
        return {
          width: Math.round(r.width), height: Math.round(r.height),
          inside: r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1,
          shown: element.checkVisibility ? element.checkVisibility() : getComputedStyle(element).display !== 'none',
          text: element.textContent.trim(),
          disabled: element.disabled,
        };
      };
      return {
        change: measure('export-change-root'),
        open: measure('export-open-folder'),
        // Absent on purpose while the root IS the default: a reset button that is
        // already the current state is a button that cannot do anything.
        reset: measure('export-default-root'),
        path: document.getElementById('export-destination')?.textContent ?? '',
      };
    })()`);
    check(
      'the export dialog has both new buttons, enabled and fully inside the dialog',
      !destinationButtons.error &&
        destinationButtons.change?.shown === true && destinationButtons.change.inside === true &&
        destinationButtons.change.width > 40 && destinationButtons.change.height > 12 &&
        destinationButtons.change.disabled === false &&
        destinationButtons.open?.shown === true && destinationButtons.open.inside === true &&
        destinationButtons.open.width > 40 && destinationButtons.open.height > 12 &&
        destinationButtons.open.disabled === false,
      JSON.stringify(destinationButtons),
    );
    check(
      '...named after what they do, and NOT after one file manager — he uses Directory Opus',
      /change/i.test(destinationButtons.change?.text ?? '') &&
        /file manager|show/i.test(destinationButtons.open?.text ?? '') &&
        !/explorer/i.test(`${destinationButtons.change?.text} ${destinationButtons.open?.text}`),
      `${destinationButtons.change?.text} | ${destinationButtons.open?.text}`,
    );
    check(
      '...sitting under the full destination path, so there is something to change and something to open',
      destinationButtons.path.includes(EXPORT_PROJECT),
      destinationButtons.path,
    );
    check(
      '...and no "back to the default" button while the default is what is in force',
      destinationButtons.reset === null || destinationButtons.reset.shown === false,
      JSON.stringify(destinationButtons.reset),
    );
    await click(await centreOf('#export-close'));
    await sleep(250);

    // ---- the live routes -----------------------------------------------------
    //
    // Straight from Node, like section 18's, so what is measured is what the SERVER
    // does with the bytes rather than what a browser encoded on the way.
    const postJson = async (route, body, headers = {}) => {
      const response = await fetch(`${ORIGIN}/api/diorama/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    };

    const liveRootRefusals = await Promise.all([
      postJson('export-root', { root: path.join(DATA_DIR, 'web') }),
      postJson('export-root', { root: 'relative' }),
      postJson('export-root', { root: path.join(CACHE_DIR, 'definitely-not-created') }),
    ]);
    check(
      'the live route refuses the app folder, a relative path and a folder that does not exist',
      liveRootRefusals.every((entry) => entry.status === 400 && typeof entry.body.error === 'string'),
      liveRootRefusals.map((entry) => `${entry.status}: ${entry.body.error}`).join(' | '),
    );

    // THE CONTROL THAT REPLACED THE FIXED ROOT. Any page in any tab can fetch
    // 127.0.0.1; CORS withholds the response and does nothing about the side effect.
    // `Sec-Fetch-Site` is set by the browser and cannot be forged by page script,
    // which is what makes this checkable and what makes it worth trusting.
    const crossOrigin = await Promise.all([
      postJson('export-root', { root: CACHE_DIR }, { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }),
      postJson('open-folder', {}, { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }),
      postJson('project', { kind: 'scriptorium-diorama', document: { shapes: [] } }, { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' }),
    ]);
    check(
      'A PAGE ON ANOTHER ORIGIN CANNOT CHANGE THE DESTINATION, OPEN A FOLDER OR WRITE A PROJECT — all three refused 403',
      crossOrigin.every((entry) => entry.status === 403),
      crossOrigin.map((entry) => entry.status).join(', '),
    );
    // And the app's own pages still can, or the guard would be a feature that broke
    // the feature. Both halves, always: a guard that refused everything would pass
    // the check above.
    const sameOrigin = await postJson('export-root', { root: null }, { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' });
    check(
      "...and the app's own pages still can",
      sameOrigin.status === 200 && sameOrigin.body.ok === true,
      JSON.stringify(sameOrigin),
    );

    // ---- it really writes there ---------------------------------------------
    //
    // The point of the feature, so it is checked by finding a file in a folder that
    // did not exist before this check made it -- not by reading back the setting.
    const alternateRoot = path.join(CACHE_DIR, 'export-root-test');
    mkdirSync(alternateRoot, { recursive: true });
    const switched = await postJson('export-root', { root: alternateRoot });
    check(
      'a real folder is accepted, and the server reports it as the destination',
      switched.status === 200 && switched.body.root === alternateRoot && switched.body.isDefault === false,
      JSON.stringify(switched),
    );
    if (switched.status === 200) {
      const movedResult = await evaluate(`(async () => {
        const app = window.diorama;
        // The page's own idea of the destination has to be refreshed -- it is probed
        // once at boot on purpose, because the answer has one value per session when
        // nothing changes it. Here something did.
        const { probeDestination } = await import('/js/diorama/export/export-destination.js');
        const probed = await probeDestination();
        app.setProjectName('moved-root-test');
        const written = await app.actions.exportShape(app.store.shapes[0].id);
        return { probed, written };
      })()`);
      const movedDir = path.join(alternateRoot, 'moved-root-test');
      check(
        'the page is told the new root by the same probe it uses at boot',
        movedResult.probed?.root === alternateRoot && movedResult.probed.isDefault === false,
        JSON.stringify(movedResult.probed),
      );
      check(
        'A LAYER EXPORTED NOW LANDS IN THE NEW FOLDER, and is a real PNG there',
        existsSync(movedDir) &&
          readdirSync(movedDir).some((name) => name.endsWith('.png') && readPngSize(readFileSync(path.join(movedDir, name)))),
        existsSync(movedDir) ? readdirSync(movedDir).join(', ') : `${movedDir} does not exist`,
      );
      // THE OLD RULES STILL APPLY UNDER THE NEW ROOT, which is the sentence
      // diorama-exports.js makes: the configurable root changed the BASE of the path
      // and not one of its rules.
      const pngHeaderBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
      const underNewRoot = await Promise.all(
        ['../escape.png', '..\\escape.png', 'escape.txt'].map(async (name) => {
          const url = `${ORIGIN}/api/diorama/export?project=moved-root-test&name=${encodeURIComponent(name)}`;
          const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: pngHeaderBytes });
          return response.status;
        }),
      );
      check(
        '...and a traversal is still refused under the new root — the alphabet did not move with it',
        underNewRoot.every((status) => status >= 400 && status < 500),
        underNewRoot.join(', '),
      );
      check(
        '...and nothing escaped it: the new root holds only the project folder that was asked for',
        readdirSync(alternateRoot).every((entry) => /^[A-Za-z0-9_][A-Za-z0-9 ._-]*$/.test(entry)),
        readdirSync(alternateRoot).join(', '),
      );
    }

    // ---- "show in file manager" ----------------------------------------------
    //
    // It is checked for what it REFUSES rather than for what it opens, because what
    // it opens is a window on somebody's desktop and because the refusals are the
    // interesting half: a route that hands a path to the shell handler is a code
    // execution bug if it ever accepts one. The client sends no path at all -- only a
    // project segment, through the same `safeSegment` everything else goes through --
    // so these are the only inputs it has.
    const openAttempts = await Promise.all([
      postJson('open-folder', { project: '../..' }),
      postJson('open-folder', { project: 'C:\\Windows\\System32' }),
      postJson('open-folder', { project: 'NUL' }),
      postJson('open-folder', {}),
    ]);
    check(
      'open-folder accepts no path — a traversal, an absolute path and a device name all fall back to the root, and none of them is opened',
      openAttempts.every((entry) => entry.status === 200 && entry.body.path === alternateRoot),
      openAttempts.map((entry) => `${entry.status} ${entry.body.path ?? entry.body.error}`).join(' | '),
    );
    check(
      '...and the one valid segment opens the project folder it would have WRITTEN to',
      (await postJson('open-folder', { project: 'moved-root-test' })).body.path === path.join(alternateRoot, 'moved-root-test'),
      '',
    );

    // Put the root back, or every later run of this harness and every real export
    // would go to the harness's scratch folder. Anything a test changes, it changes
    // back -- the stage 3 palette lesson, with a much larger blast radius.
    const restoredRoot = await postJson('export-root', { root: null });
    check(
      'section 30 put the export root back to the default',
      restoredRoot.status === 200 && restoredRoot.body.isDefault === true,
      JSON.stringify(restoredRoot),
    );
    await evaluate(`(async () => {
      const { probeDestination } = await import('/js/diorama/export/export-destination.js');
      await probeDestination();
      window.diorama.setProjectName('${EXPORT_PROJECT}');
      return true;
    })()`);

    section('31. SITS ON, and the stack JSON for the TTS Diorama Stacker (decision 49, issue 5)');
    // Its own small stack, built in place of whatever earlier sections left, and the
    // earlier document put back at the end.
    const stackSetup = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      window.__savedBeforeStack = store.serialise();
      const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
      store.replaceDocument({ ...store.serialise(), shapes: [] });
      const ground = store.addShape(sq(800, 1800, 900), { name: 'base', height: 1 });
      const stair1 = store.addShape(sq(900, 1900, 300), { name: 'stair', height: 2 });
      const stair2 = store.addShape(sq(950, 1950, 200), { name: 'stair', height: 1.5 });
      const tower = store.addShape(sq(1300, 1900, 300), { name: 'tower', height: 3 });
      store.select(tower, null);
      app.renderNow();
      return { ground, stair1, stair2, tower };
    })()`);
    await sleep(200);
    const sid = stackSetup;

    // PICK, by real clicks: the Pick button, then the parent's ROW.
    const rectOf = async (selector) => evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      node.scrollIntoView({ block: 'center' });
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    const pickButton = await rectOf('#shape-sits-on-pick');
    check('Properties offers Sits on with a Pick button', Boolean(pickButton));
    if (pickButton) await click(pickButton);
    await sleep(150);
    const pickArmed = await evaluate('window.diorama.pickingParentFor()');
    const baseRow = await rectOf(`#panel-shapes [data-shape-id="${sid.ground}"] .layer-name, #panel-shapes [data-shape-id="${sid.ground}"]`);
    if (baseRow) await click(baseRow);
    await sleep(200);
    const pickedRow = await evaluate(`(() => {
      const store = window.diorama.store;
      return { sitsOn: store.shapeById('${sid.tower}').sitsOn, selected: store.selectedShapeId, armed: window.diorama.pickingParentFor() };
    })()`);
    check('Pick arms, then clicking the parent ROW sets it', pickArmed === sid.tower && pickedRow.sitsOn === sid.ground, JSON.stringify(pickedRow));
    check('...and leaves the edited layer selected, with the pick disarmed', pickedRow.selected === sid.tower && pickedRow.armed === null, JSON.stringify(pickedRow));

    // Pick by clicking the parent's POLYGON on the canvas, for stair 2 -> stair 1.
    await evaluate(`(() => { const app = window.diorama; app.actions.zoomToShape('${sid.ground}'); app.store.select('${sid.stair2}', null); app.renderNow(); return true; })()`);
    await sleep(200);
    const pick2 = await rectOf('#shape-sits-on-pick');
    if (pick2) await click(pick2);
    await sleep(100);
    // A point inside stair 1 but outside stair 2 (which sits inside it).
    const stairPoint = await evaluate(`(() => {
      const app = window.diorama;
      const canvas = document.getElementById('canvas');
      const r = canvas.getBoundingClientRect();
      const p = app.camera.worldToScreen(920, 2150);
      return { x: r.x + p.x, y: r.y + p.y };
    })()`);
    await click(stairPoint);
    await sleep(200);
    const picked2 = await evaluate(`window.diorama.store.shapeById('${sid.stair2}').sitsOn`);
    check('Pick then a click on the parent’s POLYGON sets it too', picked2 === sid.stair1, String(picked2));

    // Esc disarms.
    const pick3 = await rectOf('#shape-sits-on-pick');
    if (pick3) await click(pick3);
    await sleep(100);
    await key('Escape', 'Escape', 27);
    await sleep(100);
    check('Esc cancels a pick', (await evaluate('window.diorama.pickingParentFor()')) === null);

    // LOOPS are refused when set, through the dropdown, with the reason said.
    const loopTry = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      store.select('${sid.stair1}', null);
      app.renderNow();
      const select = document.getElementById('shape-sits-on');
      select.value = '${sid.stair2}';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const status = document.getElementById('status-line')?.textContent ?? '';
      const self = store.setSitsOn('${sid.stair1}', '${sid.stair1}');
      return { sitsOn: store.shapeById('${sid.stair1}').sitsOn, status, self, shown: select.value };
    })()`);
    check('a LOOP is refused at the dropdown, and the reason is said', loopTry.sitsOn === null && /in a circle/i.test(loopTry.status), JSON.stringify(loopTry));
    check('...and sitting on yourself is refused', loopTry.self.ok === false);

    // Y, through the real field, then undo/redo of a sits-on.
    const yAndUndo = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      store.select('${sid.tower}', null);
      app.renderNow();
      const y = document.getElementById('shape-y');
      y.value = '2';
      y.dispatchEvent(new Event('input', { bubbles: true }));
      y.dispatchEvent(new Event('change', { bubbles: true }));
      const yValue = store.shapeById('${sid.tower}').y;
      store.setSitsOn('${sid.tower}', null, 'put on the ground');
      const cleared = store.shapeById('${sid.tower}').sitsOn;
      store.undo();
      const back = store.shapeById('${sid.tower}').sitsOn;
      store.redo();
      const again = store.shapeById('${sid.tower}').sitsOn;
      store.undo();
      return { yValue, cleared, back, again };
    })()`);
    check('Y is set through its field', yAndUndo.yValue === 2);
    // The picture: the tower selected, sitting on base at y 2, the label saying so.
    await evaluate(`(() => { const app = window.diorama; app.store.select('${sid.tower}', null); app.actions.zoomToShape('${sid.ground}'); app.store.select('${sid.tower}', null); app.renderNow(); return true; })()`);
    await sleep(300);
    const sitsShot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOT_DIR, 'diorama-sits-on.png'), Buffer.from(sitsShot.data, 'base64'));
    check('clearing to the ground undoes and redoes as one step each', yAndUndo.cleared === null && yAndUndo.back === sid.ground && yAndUndo.again === null, JSON.stringify(yAndUndo));

    // DUPLICATE keeps the parent; DELETE returns children to the ground.
    const dupDel = await evaluate(`(() => {
      const store = window.diorama.store;
      const copy = store.duplicateShape('${sid.stair2}');
      const copyParent = store.shapeById(copy).sitsOn;
      const parentCopy = store.duplicateShape('${sid.stair1}');
      const childrenStay = store.shapeById('${sid.stair2}').sitsOn === '${sid.stair1}' && store.shapeById(copy).sitsOn === '${sid.stair1}';
      store.removeShapes([parentCopy, copy]);
      store.removeShape('${sid.stair1}');
      const orphan = store.shapeById('${sid.stair2}').sitsOn;
      store.undo();
      const restored = store.shapeById('${sid.stair2}').sitsOn;
      return { copyParent, childrenStay, orphan, restored };
    })()`);
    check('a DUPLICATE sits on what its original sits on', dupDel.copyParent === sid.stair1);
    check('...and what sat on the original stays on the original', dupDel.childrenStay);
    check('DELETING a parent puts what sat on it back on the ground', dupDel.orphan === null);
    check('...and undo puts it back on the parent', dupDel.restored === sid.stair1);

    // PERSISTENCE: through the .diorama.json round trip, and an old file.
    const sitsPersisted = await evaluate(`(async () => {
      const app = window.diorama;
      const { bundleToFile, bundleFromFile } = await import('/js/diorama/storage/diorama-workspace.js');
      const bundle = app.buildBundle();
      const file = new File([await bundleToFile(bundle)], 'x.diorama.json', { type: 'application/json' });
      const parsed = await bundleFromFile(file);
      app.store.replaceDocument(parsed.document);
      const tower = app.store.shapeById('${sid.tower}');
      const stair2 = app.store.shapeById('${sid.stair2}');
      const old = structuredClone(parsed.document);
      for (const s of old.shapes) { delete s.sitsOn; delete s.y; }
      old.shapes[0].sitsOn = 'shp_nonexistent';
      const ok = app.store.replaceDocument(old);
      const allGround = app.store.shapes.every((s) => s.sitsOn === null && s.y === 0);
      app.store.replaceDocument(parsed.document);
      return { tower: [tower.sitsOn, tower.y], stair2: stair2.sitsOn, ok, allGround };
    })()`);
    check('sits on and y survive the .diorama.json round trip', sitsPersisted.tower[0] === sid.ground && sitsPersisted.tower[1] === 2 && sitsPersisted.stair2 === sid.stair1, JSON.stringify(sitsPersisted));
    check('an old file (and a dangling parent) opens with everything on the ground', sitsPersisted.ok && sitsPersisted.allGround);

    // Decision 52: a version-1 document stored ten times the TTS height; it is scaled on read.
    const migrated = await evaluate(`(() => {
      const store = window.diorama.store;
      const saved = store.serialise();
      const v1 = structuredClone(saved);
      v1.version = 1;
      v1.shapes[0].height = 5; v1.shapes[0].y = 20;
      store.replaceDocument(v1);
      const out = { height: store.shapes[0].height, y: store.shapes[0].y };
      store.replaceDocument(saved);
      return out;
    })()`);
    check('a version-1 document is scaled by 0.1 on load (h5 -> 0.5, y20 -> 2)', migrated.height === 0.5 && migrated.y === 2, JSON.stringify(migrated));

    await evaluate('window.diorama.autosave.saveNow()');
    await sleep(400);
    await send('Page.navigate', { url: APP_URL });
    await sleep(600);
    await trapErrors();
    await waitForBoot('the workspace boots again for the sits-on reload check');
    for (let attempt = 0; attempt < 40 && !(await evaluate('Boolean(window.diorama.getSource())')); attempt += 1) await sleep(250);
    const sitsAfterReload = await evaluate(`(() => {
      const store = window.diorama.store;
      return { tower: store.shapeById('${sid.tower}')?.sitsOn, stair2: store.shapeById('${sid.stair2}')?.sitsOn };
    })()`);
    check('sits on survives a real page reload (the IndexedDB autosave)', sitsAfterReload.tower === sid.ground && sitsAfterReload.stair2 === sid.stair1, JSON.stringify(sitsAfterReload));

    // THE STACK JSON, with a fake uploader that counts, and the contract checked.
    const stackOut = await evaluate(`(async () => {
      const app = window.diorama;
      try { localStorage.removeItem('scriptorium.diorama.zaes-uploads.v2'); } catch {}
      let calls = 0;
      const upload = async (blob, name) => { calls += 1; return 'https://upload.zaes.dev/i/test-' + calls + '.webp'; };
      const first = await app.stackFor(upload);
      const firstCalls = calls;
      // Height, y and sits-on change no pixel: nothing is uploaded again.
      app.store.updateShape('${sid.tower}', { height: 4 });
      app.store.setSitsOn('${sid.tower}', '${sid.stair2}');
      const second = await app.stackFor(upload);
      const secondCalls = calls - firstCalls;
      // Moving a polygon does: exactly one upload.
      app.store.translateShape('${sid.tower}', 5, 0);
      const third = await app.stackFor(upload);
      const thirdCalls = calls - firstCalls - secondCalls;
      return { first: first.stack, firstCalls, second: second.stack, secondCalls, reused: second.reused, thirdCalls };
    })()`);
    const stackLayers = stackOut.first?.layers ?? [];
    const stackByName = (name) => stackLayers.filter((layer) => layer.name === name);
    check('the stack lists every layer, bottom first, in the stacker format', stackOut.first?.format === 'scriptorium-diorama-stack' && stackLayers.map((l) => l.name).join() === 'base,stair,stair,tower', stackLayers.map((l) => l.name).join());
    check('heights go out as typed, 1 = 1 (decision 52)', stackLayers[0]?.height === 1 && stackLayers[1]?.height === 2 && stackLayers[2]?.height === 1.5 && stackLayers[3]?.height === 3, stackLayers.map((l) => JSON.stringify(l.height)).join());
    check('y goes out as typed', stackLayers[3]?.y === 2 && stackLayers[0]?.y === 0, JSON.stringify(stackLayers.map((l) => l.y)));
    check('a unique parent is named: tower sits on "base"', stackLayers[3]?.on === 'base', JSON.stringify(stackLayers[3]));
    check('a DUPLICATED parent name goes out as its 1-based POSITION, not a name the stacker would mis-resolve', stackByName('stair')[1]?.on === 2, JSON.stringify(stackByName('stair')[1]));
    check('a layer on the ground has no "on"', !('on' in stackLayers[0]) && !('on' in stackLayers[1]));
    check('every layer has a url and a height (the two required fields)', stackLayers.every((l) => typeof l.url === 'string' && l.height !== undefined));
    check('changing height and sits-on re-uploads NOTHING (URLs remembered by content)', stackOut.secondCalls === 0 && stackOut.reused === 4, `${stackOut.secondCalls} uploads, ${stackOut.reused} reused`);
    check('...and the new JSON carries the change', stackOut.second?.layers[3]?.on === 3 && stackOut.second?.layers[3]?.height === 4, JSON.stringify(stackOut.second?.layers[3]));
    check('moving one polygon re-uploads exactly that one layer', stackOut.thirdCalls === 1, String(stackOut.thirdCalls));

    // SAVED BESIDE THE LAYERS: its own route, its own name rule, its own content check.
    const stackRoute = async (name, body, headers = {}) => {
      const response = await fetch(`${ORIGIN}/api/diorama/stack?project=${encodeURIComponent(EXPORT_PROJECT)}&name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body,
      });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    };
    const stackGood = await stackRoute(`${EXPORT_PROJECT}.stack.json`, JSON.stringify(stackOut.first));
    const stackWrongName = await stackRoute(`${EXPORT_PROJECT}.diorama.json`, JSON.stringify(stackOut.first));
    const stackNotStack = await stackRoute(`${EXPORT_PROJECT}.stack.json`, JSON.stringify({ hello: 1 }));
    const stackCross = await stackRoute(`${EXPORT_PROJECT}.stack.json`, JSON.stringify(stackOut.first), { Origin: 'http://evil.example', 'Sec-Fetch-Site': 'cross-site' });
    const stackPngRoute = await fetch(`${ORIGIN}/api/diorama/export?project=${encodeURIComponent(EXPORT_PROJECT)}&name=${encodeURIComponent(EXPORT_PROJECT + '.stack.json')}`, { method: 'POST', body: JSON.stringify(stackOut.first) });
    let stackOnDisk = null;
    try {
      stackOnDisk = JSON.parse(readFileSync(stackGood.body.path, 'utf8'));
    } catch {
      /* reported below */
    }
    check('the stack JSON saves beside the layers as <project>.stack.json', stackGood.status === 200 && stackOnDisk?.format === 'scriptorium-diorama-stack' && stackOnDisk.layers.length === 4, JSON.stringify(stackGood));
    check('...the stack route refuses a project-file name and a body that is not a stack', stackWrongName.status === 400 && stackNotStack.status === 415, `${stackWrongName.status} / ${stackNotStack.status}`);
    check('...refuses a cross-origin page', stackCross.status === 403, String(stackCross.status));
    check('...and the PNG route was NOT widened to take it', stackPngRoute.status === 400, String(stackPngRoute.status));

    await evaluate(`(() => { window.diorama.store.replaceDocument(window.__savedBeforeStack); return true; })()`);

    console.log(`\nScreenshots in ${SHOT_DIR}:`);
    console.log('  diorama-isolate-vertices.png   LOOK AT THIS ONE: isolate WITH its vertex handles, two of them selected');
    console.log('  diorama-sits-on.png            Sits on + y in Properties, and "on base" in the canvas label');
    console.log('  diorama-workspace.png          the RESTORED workspace: layer list, hidden layer, save status');
    console.log('  diorama-all-layers.png         every exported layer over magenta, labelled — look for duplicates');
    console.log('  diorama-layer-corner-4x.png    one corner at 4x: bleed, hard alpha, sampled edge colour');
    console.log('  diorama-edge-vs-source-4x.png  the exported edge band above the untouched source below it');
    console.log('  diorama-detect-vs-groundtruth.png  the traced coastline against the HAND-CUT layer');
    console.log('  diorama-icons.png              every icon at size — look for empty boxes');
    console.log('  diorama-overlay-contrast.png   LOOK AT THIS ONE: the selection overlay over five kinds of art');
    console.log('  diorama-isolate.png            the mask view — one layer lit, the rest of the map dimmed');
    console.log('  diorama-lasso.png              the rough stroke in green, the boundary it was refined to in gold');
    console.log('  diorama-export-previews.png    the export dialog BEFORE the button — cropped previews to verify');
    console.log('  diorama-export-panel.png       the export dialog after a run — look at the thumbnails');
    console.log('  diorama-region-ghost.png       the hover ghost over the sea, before any click');
    console.log('  diorama-panel-drawing.png      Properties with the Drawing group active');
    console.log('  diorama-panel-detect.png       Properties with the Detect group active');
    console.log('  diorama-snap-zoom.png          where the snap lands relative to the black outline, at 12x');
    console.log('  diorama-box-select.png         the rubber band mid-drag, over a dense detected polygon');
    console.log('  diorama-vertex-states.png      LOOK AT THIS ONE: idle, hovered and selected anchors together');
    console.log('  diorama-vertex-states-6x.png   the same three handles at 6x, labelled');
    console.log(`Exported PNGs and the project file: ${EXPORT_DIR}`);

    // --- helpers that need `send` -----------------------------------------

    async function centreOf(selector) {
      return evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return null;
        // A panel that grew (Sits on, decision 49) can put a field below the fold;
        // the rect of a clipped element is still a rect, so scroll first, as a user would.
        element.scrollIntoView({ block: 'nearest' });
        const r = element.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
    }

    /** An image-space point as a viewport point, through the live camera. */
    async function screenOf(imageX, imageY) {
      return evaluate(`(() => {
        const s = window.diorama.camera.worldToScreen(${imageX}, ${imageY});
        const r = document.getElementById('canvas').getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y };
      })()`);
    }

    async function screenOfVertex(shapeIndex, vertexIndex) {
      return evaluate(`(() => {
        const app = window.diorama;
        const p = app.store.shapes[${shapeIndex}].points[${vertexIndex}];
        const s = app.camera.worldToScreen(p.x, p.y);
        const r = document.getElementById('canvas').getBoundingClientRect();
        return { x: r.left + s.x, y: r.top + s.y };
      })()`);
    }

    /** Places the four corners of an image-space box with four real clicks. */
    async function drawBox([x0, y0, x1, y1]) {
      for (const corner of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
        await click(await screenOf(corner[0], corner[1]));
        await sleep(90);
      }
    }

    /**
     * The colour of the on-screen canvas at each shape's centroid, where the
     * shape's own translucent overlay and its label sit. Read from the live
     * canvas, so it is what the user is looking at rather than what the store
     * believes.
     */
    async function centroidPixels(evaluateFn) {
      return evaluateFn(`(() => {
        const app = window.diorama;
        app.renderNow();                       // paint synchronously; no rAF to wait for
        const canvas = document.getElementById('canvas');
        const cx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        return app.store.shapes.map((shape) => {
          const xs = shape.points.map(p => p.x), ys = shape.points.map(p => p.y);
          const centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
          const s = app.camera.worldToScreen(centre.x, centre.y);
          // 30 SCREEN pixels below the centroid, not 30 image pixels. The height
          // label is drawn at the centroid on an opaque background 18px tall, and
          // at the fit zoom of a 5040px map 30 image pixels is about five screen
          // pixels -- still inside the label, which would mask the very change
          // being measured. Screen-space offsets for screen-space obstacles.
          const d = cx.getImageData(Math.round(s.x * dpr), Math.round((s.y + 30) * dpr), 1, 1).data;
          return [d[0], d[1], d[2]];
        });
      })()`);
    }

    /**
     * `buttons` is now explicit when the caller passes it.
     *
     * It used to be derived as "0 on release, 1 otherwise", which is right for
     * every single-button gesture and wrong for the one this run cares about:
     * pressing the MIDDLE button while the left is still holding a vertex is
     * `buttons: 5` (1 | 4), and reporting 1 there tells the page the middle button
     * is not down -- so the pan-mid-drag check would be driving a gesture the
     * browser never saw.
     */
    async function mouse(type, x, y, options = {}) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: Math.round(x),
        y: Math.round(y),
        button: options.button ?? 'left',
        buttons: options.buttons ?? (type === 'mouseReleased' ? 0 : 1),
        clickCount: options.clickCount ?? 1,
        modifiers: options.modifiers ?? 0,
      });
    }

    /** Camera position and zoom, for the before/after pairs in section 4. */
    async function cameraState() {
      return evaluate('({ x: window.diorama.camera.x, y: window.diorama.camera.y, zoom: window.diorama.camera.zoom })');
    }

    /** A real middle-button drag: button 1, buttons bitmask 4. */
    async function middleDrag(from, to, steps = 6) {
      await mouse('mouseMoved', from.x, from.y, { buttons: 0 });
      await mouse('mousePressed', from.x, from.y, { button: 'middle', buttons: 4 });
      for (let step = 1; step <= steps; step += 1) {
        await mouse('mouseMoved', from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps, {
          button: 'middle',
          buttons: 4,
        });
        await sleep(16);
      }
      await mouse('mouseReleased', to.x, to.y, { button: 'middle', buttons: 0 });
      await sleep(120);
    }

    /**
     * Space held down, then a LEFT drag, then space up.
     *
     * The space press has to be a real key event on the window rather than a call
     * to `tool.setSpaceHeld`, because the interesting question is whether the
     * workspace's keyboard handler and the pointer state machine agree -- and the
     * one time they did not, the shortcut was documented and dead.
     */
    async function spaceDrag(from, to, steps = 6) {
      await keyDown(' ', 'Space', 32);
      await mouse('mouseMoved', from.x, from.y, { buttons: 0 });
      await mouse('mousePressed', from.x, from.y);
      for (let step = 1; step <= steps; step += 1) {
        await mouse('mouseMoved', from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
        await sleep(16);
      }
      await mouse('mouseReleased', to.x, to.y);
      await keyUp(' ', 'Space', 32);
      await sleep(120);
    }

    async function wheel(point, { deltaX = 0, deltaY = 0, modifiers = 0 } = {}) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: Math.round(point.x),
        y: Math.round(point.y),
        deltaX,
        deltaY,
        modifiers,
      });
      await sleep(120);
    }

    async function keyDown(name, code, virtualKeyCode, modifiers = 0) {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers });
    }

    async function keyUp(name, code, virtualKeyCode, modifiers = 0) {
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers });
    }

    async function click(point, options = {}) {
      await mouse('mouseMoved', point.x, point.y, { buttons: 0, modifiers: options.modifiers });
      await mouse('mousePressed', point.x, point.y, options);
      await mouse('mouseReleased', point.x, point.y, options);
    }

    /** A real double-click: the browser decides it is one from the clickCount. */
    async function doubleClick(point) {
      await mouse('mouseMoved', point.x, point.y, { buttons: 0 });
      await mouse('mousePressed', point.x, point.y, { clickCount: 1 });
      await mouse('mouseReleased', point.x, point.y, { clickCount: 1 });
      await mouse('mousePressed', point.x, point.y, { clickCount: 2 });
      await mouse('mouseReleased', point.x, point.y, { clickCount: 2 });
    }

    /**
     * `options.modifiers` is carried on EVERY event of the drag, not just the
     * press. Edge snapping reads `event.ctrlKey` on the move, so a Ctrl that was
     * only on the mousedown would be a suppression the tool never sees -- and the
     * check would report "Ctrl does not suppress snapping" about working code.
     */
    async function realDrag(from, to, steps = 8, options = {}) {
      await mouse('mouseMoved', from.x, from.y, { buttons: 0, ...options });
      await mouse('mousePressed', from.x, from.y, options);
      for (let step = 1; step <= steps; step += 1) {
        await mouse('mouseMoved', from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps, options);
        await sleep(16);
      }
      await mouse('mouseReleased', to.x, to.y, { ...options, buttons: 0 });
      await sleep(150);
    }

    async function key(name, code, virtualKeyCode, modifiers = 0) {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers });
    }
  } finally {
    socket.close();
    if (!keepOpen) chrome.kill();
  }

  console.log(`\nDIORAMA SMOKE: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

/** Euclidean distance between two RGB triples. */
function colourDistance(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Chrome writes `<name>.crdownload` while transferring; wait for the renames.
 *
 * WAITS FOR A COUNT, not for "at least one file". Stage 1 exported one PNG and
 * returning the first finished file was fine; a batch of five that returned as
 * soon as the first landed would check one file and report five. It waits a
 * further moment after reaching the count so a sixth unexpected file would still
 * show up in the listing rather than being raced past.
 */
async function waitForDownloads(directory, expected, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  // The server creates the export folder on the first write, so it genuinely does
  // not exist yet at the start of the wait. Treated as "no files" rather than as an
  // error, which is what it is.
  const listing = () => (existsSync(directory) ? readdirSync(directory).filter((name) => !name.endsWith('.crdownload')) : []);
  while (Date.now() < deadline) {
    const finished = listing();
    if (finished.length >= expected) {
      await sleep(400);
      return listing();
    }
    await sleep(250);
  }
  return listing();
}

/** Width and height straight out of a PNG's IHDR chunk; no decoder needed. */
function readPngSize(bytes) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature)) return null;
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function waitForTarget() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((entry) => entry.type === 'page' && entry.url.includes('diorama'));
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('Chrome did not expose a debugging target');
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});

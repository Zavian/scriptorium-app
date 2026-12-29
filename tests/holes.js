/**
 * holes-smoke.js -- diorama stage 6: holes, and the hole-free pieces they are
 * exported as (CLAUDE.md decision 47), in a real Chrome.
 *
 * Tabletop Simulator cuts a Custom Token from its OUTER silhouette only, so a
 * layer with a hole must reach TTS as pieces with no holes that reassemble into
 * exactly the holed layer. Every claim in that sentence is checked here ON THE
 * PIXELS of the exported PNGs, not on the geometry that produced them:
 *
 *   - no piece has an enclosed transparent region (flood-filled from the border);
 *   - the pieces together cover every pixel the whole layer would have, and
 *     nothing it would not -- including leaving the courtyard empty;
 *   - neighbouring pieces OVERLAP across the seam, so no hairline of map shows;
 *   - the seam goes where the heuristic says: the shortest cut, and between two
 *     equally short ones, the one hidden under a higher layer -- with both
 *     orientations tried so the check can tell the heuristic from luck.
 *
 * Plus the gestures: cutting one selected layer out of another, drawing a hole
 * with real clicks, a click in a hole reaching the layer underneath, undo, a
 * reload, and the cut angle overridden and handed back to "automatic".
 *
 * No host fonts, so it runs in an agent sandbox.
 *
 *   node server/tools/holes-smoke.js --chrome=/path/to/chromium
 *   HOLES_CACHE=/tmp/hcache node server/tools/holes-smoke.js
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const DEBUG_PORT = 9338;
const CACHE_DIR = process.env.HOLES_CACHE ?? path.join(ROOT, '.cache');
const SHOTS_DIR = path.join(CACHE_DIR, 'shots');

const args = process.argv.slice(2);
const keepOpen = args.includes('--keep-open');
const chromeArg = args.find((arg) => arg.startsWith('--chrome='))?.slice('--chrome='.length);

const CHROME_CANDIDATES = [
  chromeArg,
  process.env.CHROME_PATH,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].filter(Boolean);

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
  console.log(`\n--- ${title} ${'-'.repeat(Math.max(0, 70 - title.length))}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- a very small DevTools protocol client ---------------------------------
// The same twenty lines as blend-smoke.js's, copied for the reason given there.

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

async function waitForTarget() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* Chrome is not listening yet. */
    }
    await sleep(250);
  }
  throw new Error(`Chrome never opened a debugging port on ${DEBUG_PORT}.`);
}

// --- the checks --------------------------------------------------------------
//
// Page-side code lives in template literals: comments in plain words, never
// backticks (CLAUDE.md traps).

/** Page-side pixel helpers for an exported layer canvas. */
const PIXELS = `(() => {
  window.__alpha = (canvas) => {
    const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    const a = new Uint8Array(canvas.width * canvas.height);
    for (let i = 0; i < a.length; i += 1) a[i] = d[i * 4 + 3] > 0 ? 1 : 0;
    return a;
  };
  // Transparent pixels NOT reachable from the image border through transparent
  // pixels: an enclosed hole, which TTS would fill in.
  window.__enclosed = (alpha, w, h) => {
    const seen = new Uint8Array(w * h);
    const stack = [];
    const push = (i) => { if (!alpha[i] && !seen[i]) { seen[i] = 1; stack.push(i); } };
    for (let x = 0; x < w; x += 1) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y += 1) { push(y * w); push(y * w + w - 1); }
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < w * (h - 1)) push(i + w);
    }
    let enclosed = 0;
    for (let i = 0; i < w * h; i += 1) if (!alpha[i] && !seen[i]) enclosed += 1;
    return enclosed;
  };
  return true;
})()`;

async function main() {
  const chromePath = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!chromePath) {
    console.error('No Chrome or Chromium found. Pass --chrome=/path/to/chromium.');
    process.exit(2);
  }
  mkdirSync(SHOTS_DIR, { recursive: true });
  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--force-prefers-reduced-motion', // every move is over at once, so a check never lands in the middle of one
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-sandbox',
      '--force-device-scale-factor=1',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(CACHE_DIR, 'chrome-profile-holes')}`,
      '--window-size=1500,950',
      `${ORIGIN}/diorama.html?fresh=1`,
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
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression: `Promise.resolve((() => (${expression}))()).then((value) => JSON.stringify(value ?? null))`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return JSON.parse(result.result.value);
  }
  async function waitFor(expression, tries = 80) {
    for (let i = 0; i < tries; i += 1) {
      if (await evaluate(expression)) return true;
      await sleep(250);
    }
    return false;
  }
  async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
  }
  async function shiftClick(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: 8 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers: 8 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers: 8 });
    await sleep(60);
  }
  async function rectOf(selector) {
    return evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return null;
      node.scrollIntoView({ block: 'nearest' });
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
  }
  async function click(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
  }

  try {
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });

    section('1. making holes');
    check('diorama booted', await waitFor('Boolean(window.diorama && window.diorama.booted)'));
    await evaluate('window.diorama.actions.loadBenchmarkMap()');
    check('the benchmark map loads', await waitFor('Boolean(window.diorama.getSource())'));
    await evaluate(PIXELS);

    const made = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
      const court = store.addShape(square(1300, 1300, 400), { name: 'court', height: 1 });
      const wall = store.addShape(square(1000, 1000, 1000), { name: 'wall', height: 3 });
      store.selectShapes([court, wall], wall);
      app.renderNow();
      const button = document.getElementById('hole-cut-layer');
      const offered = Boolean(button && button.checkVisibility());
      button?.click();
      app.renderNow();
      const holes = store.shapeById(wall).holes.length;
      const courtKept = Boolean(store.shapeById(court));
      // Refusals: a hole poking outside the layer, and one overlapping the first.
      const outside = store.addHole(wall, square(1900, 1400, 300));
      const overlapping = store.addHole(wall, square(1350, 1350, 100));
      const undoLabel = store.canUndo;
      return { court, wall, offered, holes, courtKept, outside, overlapping };
    })()`);
    check('with two nested layers selected, Properties offers to cut one out of the other', made.offered);
    check('...and doing it gives the outer layer a hole and KEEPS the inner layer', made.holes === 1 && made.courtKept);
    check('a hole poking outside its layer is refused, with a reason', made.outside.ok === false && /inside/i.test(made.outside.reason), made.outside.reason);
    check('a hole overlapping another is refused', made.overlapping.ok === false, made.overlapping.reason);

    section('2. where the cut goes');
    const seams = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      const wall = store.shapeById('${made.wall}');
      const info = app.holesInfo(wall);
      const seam = info.seams[0];
      // Two equally short cuts exist for a centred square hole: across (0 deg) and
      // down (90 deg), each 600 px. A tower ABOVE the wall over one of them must
      // decide it, both ways round, or the tie-break is luck.
      const square = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
      const towerRight = store.addShape(square(1650, 1440, 400, 120), { name: 'tower right', height: 5 });
      const withRight = app.holesInfo(store.shapeById('${made.wall}')).seams[0];
      store.removeShape(towerRight);
      const towerTop = store.addShape(square(1440, 950, 120, 400), { name: 'tower top', height: 5 });
      const withTop = app.holesInfo(store.shapeById('${made.wall}')).seams[0];
      store.removeShape(towerTop);
      return { angle: seam.angle, auto: seam.auto, length: seam.length, segments: seam.segments.length, pieces: info.pieces, right: withRight.angle, rightCovered: withRight.covered, top: withTop.angle, topCovered: withTop.covered };
    })()`);
    const near = (a, b) => Math.min(Math.abs(a - b), 180 - Math.abs(a - b)) <= 3;
    check('a centred hole is cut along one of the two shortest chords', near(seams.angle, 0) || near(seams.angle, 90), `${seams.angle} deg, ${seams.length.toFixed(0)} px`);
    check('...in two segments, one each side of the hole, 600 px in all', seams.segments === 2 && Math.abs(seams.length - 600) < 6, `${seams.segments} / ${seams.length.toFixed(1)}`);
    check('...and the layer becomes two pieces', seams.pieces === 2, String(seams.pieces));
    check('a higher layer over the RIGHT stretch pulls the cut horizontal, under it', near(seams.right, 0) && seams.rightCovered > 100, `${seams.right} deg, ${seams.rightCovered.toFixed(0)} px hidden`);
    check('...and one over the TOP stretch pulls it vertical: the tie is decided by cover, both ways', near(seams.top, 90) && seams.topCovered > 100, `${seams.top} deg, ${seams.topCovered.toFixed(0)} px hidden`);

    section('3. the exported pieces, on their pixels');
    const pieces = await evaluate(`(() => {
      const app = window.diorama;
      const units = app.exportUnits();
      const wallUnits = units.filter((u) => u.sourceShapeId === '${made.wall}');
      const source = app.getSource();
      const w = source.width, h = source.height;
      // The whole holed layer, unsplit, as the reference for what the pieces must add up to.
      const whole = app.renderUnit({ ...wallUnits[0], piece: null });
      const ref = window.__alpha(whole.canvas);
      const alphas = wallUnits.map((u) => window.__alpha(app.renderUnit(u).canvas));
      const enclosed = alphas.map((a) => window.__enclosed(a, w, h));
      const wholeEnclosed = window.__enclosed(ref, w, h);
      let missing = 0, extra = 0, overlap = 0;
      for (let i = 0; i < ref.length; i += 1) {
        let n = 0;
        for (const a of alphas) n += a[i];
        if (ref[i] && n === 0) missing += 1;
        if (!ref[i] && n > 0) extra += 1;
        if (n > 1) overlap += 1;
      }
      const court = 1500 * w + 1500;
      const names = wallUnits.map((u) => u.name);
      return { count: wallUnits.length, names, enclosed, wholeEnclosed, missing, extra, overlap, courtEmpty: alphas.every((a) => !a[court]), total: units.length };
    })()`);
    check('the unsplit layer DOES have an enclosed hole (the check below can fail)', pieces.wholeEnclosed > 10000, String(pieces.wholeEnclosed));
    check('the wall exports as two units, named in order', pieces.count === 2 && pieces.names[0] === 'wall piece 1 of 2', pieces.names.join(', '));
    check('NO piece has an enclosed hole -- TTS will cut each one exactly', pieces.enclosed.every((n) => n === 0), pieces.enclosed.join(', '));
    check('the pieces cover every pixel of the holed layer', pieces.missing === 0, `${pieces.missing} missing`);
    check('...and nothing it does not have, the courtyard included', pieces.extra === 0 && pieces.courtEmpty, `${pieces.extra} extra`);
    check('neighbouring pieces overlap across the seam, so no hairline shows', pieces.overlap > 400, `${pieces.overlap} px overlap`);
    check('the export list is units: the court, plus the wall as two pieces', pieces.total === 3, String(pieces.total));

    section('4. overriding the cut');
    const manual = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      store.select('${made.wall}', null);
      app.renderNow();
      const input = document.getElementById('hole-angle-0');
      input.value = '45';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      app.renderNow();
      const seam = app.holesInfo(store.shapeById('${made.wall}')).seams[0];
      const source = app.getSource();
      const units = app.exportUnits().filter((u) => u.sourceShapeId === '${made.wall}');
      const enclosed = units.map((u) => window.__enclosed(window.__alpha(app.renderUnit(u).canvas), source.width, source.height));
      const autoButton = Boolean(document.getElementById('hole-auto-0'));
      document.getElementById('hole-auto-0')?.click();
      app.renderNow();
      const back = app.holesInfo(store.shapeById('${made.wall}')).seams[0];
      return { angle: seam.angle, auto: seam.auto, enclosed, autoButton, backAuto: back.auto, backAngle: back.angle };
    })()`);
    check('typing an angle moves the cut there, and marks it as set by hand', near(manual.angle, 45) && manual.auto === false, `${manual.angle}`);
    check('a diagonal cut still exports hole-free pieces', manual.enclosed.length >= 2 && manual.enclosed.every((n) => n === 0), manual.enclosed.join(', '));
    check('"Auto" hands the cut back to the heuristic', manual.autoButton && manual.backAuto && (near(manual.backAngle, 0) || near(manual.backAngle, 90)), `${manual.backAngle}`);
    await evaluate(`(() => { window.diorama.camera.fitBounds({ x: 900, y: 900, width: 1200, height: 1200 }, { width: document.getElementById('canvas').getBoundingClientRect().width, height: document.getElementById('canvas').getBoundingClientRect().height }, { padding: 30 }); window.diorama.renderNow(); return true; })()`);
    await screenshot('holes-cut.png');

    section('5. a click in the hole, undo, moving, drawing a hole by hand, reload');
    const screenOf = (x, y) => evaluate(`(() => { const p = window.diorama.camera.worldToScreen(${x}, ${y}); const r = document.getElementById('canvas').getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; })()`);
    await evaluate(`(() => { window.diorama.store.select(null, null); window.diorama.renderNow(); return true; })()`);
    const inHole = await screenOf(1500, 1500);
    await click(inHole.x, inHole.y);
    const picked = await evaluate(`window.diorama.store.selectedShapeId`);
    check('a click inside the hole selects the layer underneath it, not the wall', picked === made.court, String(picked));

    const moved = await evaluate(`(() => {
      const store = window.diorama.store;
      const before = store.shapeById('${made.wall}').holes[0][0];
      store.translateShape('${made.wall}', 10, 20);
      const after = store.shapeById('${made.wall}').holes[0][0];
      store.undo();
      return { dx: after.x - before.x, dy: after.y - before.y };
    })()`);
    check('moving a layer moves its holes with it', moved.dx === 10 && moved.dy === 20, JSON.stringify(moved));

    // Draw a second layer and give it a hole through the real draw gesture.
    const drawn = await evaluate(`(() => {
      const app = window.diorama;
      const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
      const rim = app.store.addShape(square(2300, 1000, 600), { name: 'rim', height: 2 });
      app.store.select(rim, null);
      // Frame it first: every screen coordinate taken before a camera move is
      // stale, and the last section left the camera on the wall (CLAUDE.md traps).
      const r = document.getElementById('canvas').getBoundingClientRect();
      app.camera.fitBounds({ x: 2250, y: 950, width: 700, height: 700 }, { width: r.width, height: r.height }, { padding: 30 });
      app.renderNow();
      document.getElementById('hole-draw').click();
      return { rim, drawing: app.tool.drawingHoleFor === rim };
    })()`);
    check('"Draw a hole" arms the draw tool for that layer', drawn.drawing);
    await evaluate(`(() => { window.diorama.setDetectSettings({ snapTolerance: 0 }); return true; })()`);
    for (const [x, y] of [[2450, 1150], [2750, 1150], [2750, 1450], [2450, 1450]]) {
      const p = await screenOf(x, y);
      await click(p.x, p.y);
    }
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(100);
    const afterDraw = await evaluate(`(() => {
      const store = window.diorama.store;
      return { holes: store.shapeById('${drawn.rim}').holes.length, layers: store.shapes.length, mode: window.diorama.tool.mode };
    })()`);
    check('four real clicks and Enter cut the hole, and add no new layer', afterDraw.holes === 1 && afterDraw.layers === 3 && afterDraw.mode === 'edit', JSON.stringify(afterDraw));
    const undone = await evaluate(`(() => { const s = window.diorama.store; s.undo(); const n = s.shapeById('${drawn.rim}').holes.length; s.redo(); return n; })()`);
    check('one Ctrl+Z takes the drawn hole back', undone === 0);

    section('5b. editing a hole, with the mouse and keys (decision 58)');
    const rimNow = () => evaluate(`(() => { const s = window.diorama.store.shapeById('${drawn.rim}'); return { points: s.points, hole: s.holes[0], selected: window.diorama.store.selectedVertices }; })()`);
    const undo = () => evaluate('(() => { window.diorama.store.undo(); window.diorama.renderNow(); return true; })()');
    const key = async (name, code) => {
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: code });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
      await sleep(80);
    };
    /** Drags between two MAP points; returns the slowest gap between moves in ms. */
    async function dragMap(from, to, steps = 8) {
      const a = await screenOf(...from);
      const b = await screenOf(...to);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
      for (let i = 1; i <= steps; i += 1) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps, button: 'left', buttons: 1 });
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(80);
    }
    const at = (point, x, y) => Boolean(point) && Math.hypot(point.x - x, point.y - y) < 3;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    await evaluate(`(() => { window.diorama.store.select('${drawn.rim}', null); window.diorama.renderNow(); return true; })()`);
    const rim0 = await rimNow();

    await dragMap([2450, 1150], [2380, 1100]);
    const rim1 = await rimNow();
    check('dragging a hole point moves that point and nothing else', at(rim1.hole[0], 2380, 1100) && same(rim1.hole.slice(1), rim0.hole.slice(1)) && same(rim1.points, rim0.points), JSON.stringify(rim1.hole));
    const cut = await evaluate(`(() => {
      const app = window.diorama;
      const alphas = app.exportUnits().filter((u) => u.sourceShapeId === '${drawn.rim}').map((u) => window.__alpha(app.renderUnit(u).canvas));
      const solid = (x, y) => alphas.some((a) => a[y * app.getSource().width + x]);
      return { opened: !solid(2400, 1118), rim: solid(2340, 1060) };
    })()`);
    check('...and the export has the hole where the point went', cut.opened && cut.rim, JSON.stringify(cut));
    await screenshot('hole-edit.png');
    await undo();
    check('one undo puts it back', same((await rimNow()).hole, rim0.hole));

    await dragMap([2450, 1150], [2200, 900]);
    const stopped = await rimNow();
    const reason = await evaluate(`document.getElementById('status-line')?.textContent ?? document.body.innerText`);
    check('a hole point dragged out of the layer stops inside it', stopped.hole[0].x < 2450 && stopped.hole[0].x > 2300 && stopped.hole[0].y > 1000, JSON.stringify(stopped.hole[0]));
    check('...and the status line says why', /inside the layer/i.test(reason), reason.slice(0, 200));
    await undo();
    await dragMap([2300, 1000], [2600, 1300]);
    const squeezed = await rimNow();
    check('an outline point cannot be dragged into the hole either', squeezed.points[0].x > 2300 && squeezed.points[0].x < 2460 && same(squeezed.hole, rim0.hole), JSON.stringify(squeezed.points[0]));
    await undo();

    await dragMap([2750, 1300], [2800, 1300]);
    const added = await rimNow();
    check('pressing a hole edge adds a point there and drags it', added.hole.length === 5 && at(added.hole[2], 2800, 1300) && added.points.length === 4, JSON.stringify(added.hole));
    await dragMap([2450, 1300], [2400, 1300]);
    const last = await rimNow();
    check('...also on the edge that closes the ring', last.hole.length === 6 && at(last.hole[5], 2400, 1300) && last.points.length === 4, JSON.stringify(last.hole));
    await key('Delete', 46);
    await evaluate('(() => { window.diorama.store.select(window.diorama.store.selectedShapeId, null); return true; })()');
    const spot = await screenOf(2800, 1300);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x, y: spot.y });
    await key('Delete', 46);
    check('point at one and Delete removes it from the hole', same((await rimNow()).hole.map((p) => Math.round(p.x)), rim0.hole.map((p) => Math.round(p.x))), JSON.stringify((await rimNow()).hole));

    await dragMap([2262, 1100], [2780, 1480]);
    const boxed = await rimNow();
    check('a box dragged over the hole selects its four points', boxed.selected.join() === '4,5,6,7', boxed.selected.join());
    await evaluate('(() => { const s = window.diorama.store; s.select(s.selectedShapeId, null); return true; })()');
    const pick = await rectOf('#hole-select-0');
    if (pick) await click(pick.x, pick.y);
    check('...and so does Select on its row in Properties', (await rimNow()).selected.join() === '4,5,6,7');
    await dragMap([2450, 1150], [2490, 1170]);
    const shifted = await rimNow();
    check('...and dragging one moves the whole hole', shifted.hole.every((p, i) => at(p, rim0.hole[i].x + 40, rim0.hole[i].y + 20)) && same(shifted.points, rim0.points), JSON.stringify(shifted.hole));
    await key('ArrowRight', 39);
    const nudged = await rimNow();
    check('...and the arrow keys nudge it', Math.abs(nudged.hole[0].x - shifted.hole[0].x - 1) < 1e-6 && nudged.points[0].x === rim0.points[0].x);
    await key('Delete', 46);
    check('Delete on every point is refused, and the layer is still there', (await rimNow()).hole.length === 4);
    await undo();
    await undo();

    await dragMap([2350, 1250], [2380, 1290]);
    const body = await rimNow();
    check('dragging the layer takes its hole along', at(body.points[0], 2330, 1040) && at(body.hole[0], rim0.hole[0].x + 30, rim0.hole[0].y + 40), JSON.stringify([body.points[0], body.hole[0]]));
    await undo();
    check('everything undone, the layer is as it was drawn', same((await rimNow()).hole, rim0.hole) && same((await rimNow()).points, rim0.points));
    const moveMs = await evaluate(`(() => {
      const app = window.diorama;
      const p = app.store.shapeById('${drawn.rim}').holes[0][0];
      const times = [];
      for (let i = 1; i <= 7; i += 1) { const t = performance.now(); app.store.moveVertex('${drawn.rim}', 4, { x: p.x + i, y: p.y }); app.renderNow(); times.push(performance.now() - t); }
      for (let i = 0; i < 7; i += 1) app.store.undo();
      return times.sort((a, b) => a - b)[3];
    })()`);
    console.log(`      one step of a hole drag, drawn: ${moveMs.toFixed(1)} ms`);

    await evaluate(`(async () => { window.diorama.store.setSeamAngle('${made.wall}', 0, 30); await window.diorama.autosave.saveNow(); return true; })()`);
    await send('Page.navigate', { url: `${ORIGIN}/diorama.html` });
    await sleep(400);
    check('the workspace reloads', await waitFor('Boolean(window.diorama && window.diorama.booted && window.diorama.store.shapes.length >= 3)'));
    const reloaded = await evaluate(`(() => {
      const store = window.diorama.store;
      const wall = store.shapes.find((s) => s.name === 'wall');
      const rim = store.shapes.find((s) => s.name === 'rim');
      return { wallHoles: wall?.holes.length, angle: wall?.seamAngles?.[0], rimHoles: rim?.holes.length };
    })()`);
    check('holes and a hand-set cut survive a reload', reloaded.wallHoles === 1 && reloaded.rimHoles === 1 && reloaded.angle === 30, JSON.stringify(reloaded));
    const old = await evaluate(`(() => {
      const store = window.diorama.store;
      const saved = store.serialise();
      for (const shape of saved.shapes) { delete shape.holes; delete shape.seamAngles; }
      store.replaceDocument(saved);
      return store.shapes.every((s) => Array.isArray(s.holes) && s.holes.length === 0);
    })()`);
    check('a project saved before stage 6 opens with no holes', old);

    section('6. the side border (decision 48)');
    const border = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
      // Busy art on purpose: an edge whose colour changes every pixel is what
      // streaks the sides, and a check over flat art could not tell the modes apart.
      const id = store.addShape(square(2300, 3400, 500), { name: 'cliff', height: 2 });
      store.select(id, null);
      app.renderNow();
      const input = document.getElementById('shape-border-width');
      const offered = Boolean(input && input.checkVisibility());
      input.value = '6';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const stored = store.shapeById(id).border;
      const unit = () => app.exportUnits().find((u) => u.sourceShapeId === id);
      const read = (border) => {
        const c = app.renderUnit({ ...unit(), border }).canvas;
        return c.getContext('2d').getImageData(0, 0, c.width, c.height);
      };
      const off = read({ width: 0, colour: null });
      const smooth = read({ width: 6, colour: null });
      const solid = read({ width: 6, colour: '#ff00ff' });
      const w = off.width;
      const at = (img, x, y) => { const i = (y * w + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]]; };
      let top = 0;
      while (top < off.height && at(off, 2550, top)[3] === 0) top += 1;
      // How much the top edge changes from one pixel to the next: the streaks.
      const jitter = (img) => {
        let sum = 0, n = 0;
        for (let x = 2330; x < 2770; x += 1) {
          const a = at(img, x, top), b = at(img, x + 1, top);
          sum += Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
          n += 1;
        }
        return sum / n;
      };
      let alphaSame = true;
      for (let i = 3; i < off.data.length; i += 4) if (off.data[i] !== solid.data[i] || off.data[i] !== smooth.data[i]) { alphaSame = false; break; }
      const pink = (p) => p[0] === 255 && p[1] === 0 && p[2] === 255;
      const sameAsOff = (y) => at(solid, 2550, y).slice(0, 3).join() === at(off, 2550, y).slice(0, 3).join();
      store.undo();
      const undone = store.shapeById(id).border.width;
      store.redo();
      const saved = store.serialise();
      const kept = saved.shapes.find((s) => s.id === id).border;
      for (const shape of saved.shapes) delete shape.border;
      store.replaceDocument(saved);
      const oldFile = store.shapes.every((s) => s.border && s.border.width === 0 && s.border.colour === null);
      return { offered, stored, top, jitterOff: jitter(off), jitterSmooth: jitter(smooth), alphaSame,
               edgePink: pink(at(solid, 2550, top)), depth5Pink: pink(at(solid, 2550, top + 5)), depth8Same: sameAsOff(top + 8), farSame: sameAsOff(top + 40),
               undone, kept, oldFile };
    })()`);
    check('Properties offers a side border, and typing a width stores it', border.offered && border.stored.width === 6 && border.stored.colour === null, JSON.stringify(border.stored));
    check('the edge of this layer really is streaky without one (the next check can fail)', border.jitterOff > 12, border.jitterOff.toFixed(1));
    check('SMOOTHED: the edge changes far less from pixel to pixel', border.jitterSmooth < border.jitterOff / 4, `${border.jitterOff.toFixed(1)} -> ${border.jitterSmooth.toFixed(1)} per px`);
    check('SOLID: the edge is exactly the chosen colour, 6 px deep and no deeper', border.edgePink && border.depth5Pink && border.depth8Same, JSON.stringify(border));
    check('...the art inside the band is untouched', border.farSame);
    check('a border never changes the silhouette: alpha identical in every mode', border.alphaSame);
    check('the border is one undo step, and is saved with the layer', border.undone === 0 && border.kept.width === 6);
    check('a project saved before the border existed opens with it off', border.oldFile);
    // The picture: the cliff's top-left corner, off / smoothed / solid, at 4x.
    const sheet = await evaluate(`(() => {
      const app = window.diorama;
      const unit = app.exportUnits().find((u) => u.name === 'cliff');
      const modes = [{ width: 0, colour: null }, { width: 6, colour: null }, { width: 6, colour: '#ff00ff' }];
      const out = document.createElement('canvas');
      out.width = 3 * 330;
      out.height = 320;
      const ctx = out.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, out.width, out.height);
      modes.forEach((border, k) => {
        const c = app.renderUnit({ ...unit, border }).canvas;
        ctx.drawImage(c, 2280, 3380, 80, 80, k * 330, 0, 320, 320);
      });
      return out.toDataURL('image/png').split(',')[1];
    })()`);
    writeFileSync(path.join(SHOTS_DIR, 'side-border.png'), Buffer.from(sheet, 'base64'));

    section('7. the side border on SEVERAL layers: canvas shift-click, a group, the app colour picker (decision 50)');
    const many = await evaluate(`(() => {
      const app = window.diorama;
      const store = app.store;
      const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
      const a = store.addShape(sq(2300, 4000, 300), { name: 'rock a', height: 1 });
      const b = store.addShape(sq(2700, 4000, 300), { name: 'rock b', height: 1 });
      const c = store.addShape(sq(3100, 4000, 300), { name: 'rock c', height: 1 });
      // Frame all three: a click aimed at a layer off-screen is a click on nothing.
      const r = document.getElementById('canvas').getBoundingClientRect();
      app.camera.fitBounds({ x: 2250, y: 3950, width: 1200, height: 400 }, { width: r.width, height: r.height }, { padding: 40, maxZoom: 2 });
      store.select(a, null);
      app.renderNow();
      const canvas = document.getElementById('canvas').getBoundingClientRect();
      const at = (x, y) => { const p = app.camera.worldToScreen(x, y); return { x: canvas.x + p.x, y: canvas.y + p.y }; };
      return { a, b, c, pb: at(2780, 4080), pc: at(3180, 4080), pa: at(2380, 4080) };
    })()`);
    await shiftClick(many.pb.x, many.pb.y);
    await shiftClick(many.pc.x, many.pc.y);
    const afterShift = await evaluate('window.diorama.store.selectedShapeIds');
    check('SHIFT+CLICK on the canvas adds layers to the selection', afterShift.length === 3 && [many.a, many.b, many.c].every((id) => afterShift.includes(id)), JSON.stringify(afterShift));
    await shiftClick(many.pc.x, many.pc.y);
    const afterUnshift = await evaluate('window.diorama.store.selectedShapeIds');
    check('...and shift+click on a selected one takes it out again', afterShift.length === 3 && afterUnshift.length === 2 && !afterUnshift.includes(many.c), JSON.stringify(afterUnshift));

    const widthBox = await rectOf('#shape-border-width');
    check('the side border block says it applies to the selected layers', /2 layers/.test(await evaluate(`document.querySelector('#panel-inspector h2').textContent`)));
    await evaluate(`(() => { const w = document.getElementById('shape-border-width'); w.value = '5'; w.dispatchEvent(new Event('input', { bubbles: true })); w.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const widths = await evaluate(`[${JSON.stringify(many.a)}, ${JSON.stringify(many.b)}, ${JSON.stringify(many.c)}].map((id) => window.diorama.store.shapeById(id).border.width)`);
    check('a width typed once is set on EVERY selected layer, and not on the others', widths.join() === '5,5,0', widths.join());
    await evaluate('window.diorama.store.undo(), true');
    const borderUndone = await evaluate(`[${JSON.stringify(many.a)}, ${JSON.stringify(many.b)}].map((id) => window.diorama.store.shapeById(id).border.width)`);
    check('...in ONE undo step', borderUndone.join() === "0,0", borderUndone.join());

    // A GROUP: clicking its header selects its layers, and the border goes on all of them.
    const groupId = await evaluate(`window.diorama.store.createGroup([${JSON.stringify(many.b)}, ${JSON.stringify(many.c)}])`);
    await sleep(200);
    const header = await rectOf(`#panel-shapes [data-group-id="${groupId}"] .layer-name, #panel-shapes [data-group-id="${groupId}"]`);
    if (header) await click(header.x, header.y);
    await sleep(200);
    await evaluate(`(() => { const w = document.getElementById('shape-border-width'); w.value = '7'; w.dispatchEvent(new Event('input', { bubbles: true })); w.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    const groupWidths = await evaluate(`[${JSON.stringify(many.a)}, ${JSON.stringify(many.b)}, ${JSON.stringify(many.c)}].map((id) => window.diorama.store.shapeById(id).border.width)`);
    check('clicking a GROUP then setting the border sets it on every layer in the group', groupWidths.join() === '0,7,7', groupWidths.join());

    // THE COLOUR, through the app's own picker, by real input.
    await evaluate(`(() => { const m = document.getElementById('shape-border-mode'); m.value = 'solid'; m.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    await sleep(150);
    const swatch = await rectOf('#shape-border-colour');
    check('Solid shows the app colour field, not the OS colour input', Boolean(swatch) && (await evaluate(`document.getElementById('shape-border-colour')?.classList.contains('colour-field') && !document.querySelector('.side-border-block input[type=color]')`)));
    if (swatch) await click(swatch.x, swatch.y);
    await sleep(200);
    const popoverShown = await evaluate(`(() => { const p = document.querySelector('.colour-popover'); return Boolean(p) && getComputedStyle(p).display !== 'none' && p.checkVisibility(); })()`);
    check('clicking it opens the colour picker, visibly', popoverShown);
    const hex = await rectOf('.colour-popover .cp-hex');
    if (hex) {
      await click(hex.x, hex.y);
      await evaluate(`(() => { const h = document.querySelector('.colour-popover .cp-hex'); h.select(); return true; })()`);
      await send('Input.insertText', { text: '#2266aa' });
      await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await sleep(250);
    }
    const colours = await evaluate(`[${JSON.stringify(many.a)}, ${JSON.stringify(many.b)}, ${JSON.stringify(many.c)}].map((id) => window.diorama.store.shapeById(id).border.colour)`);
    check('a colour typed in the picker lands on every layer of the group', colours[1] === '#2266aa' && colours[2] === '#2266aa' && colours[0] === null, JSON.stringify(colours));
    const popoverGone = await evaluate(`(() => { const p = document.querySelector('.colour-popover'); return !p || getComputedStyle(p).display === 'none'; })()`);
    check('...and Enter closes the picker, as it does in the handout editor', popoverGone);
    const exported = await evaluate(`(() => {
      const app = window.diorama;
      const unit = app.exportUnits().find((u) => u.sourceShapeId === ${JSON.stringify(many.c)});
      const c = app.renderUnit(unit).canvas;
      const ctx = c.getContext('2d');
      let top = 0;
      while (top < c.height && ctx.getImageData(3250, top, 1, 1).data[3] === 0) top += 1;
      return Array.from(ctx.getImageData(3250, top + 2, 1, 1).data);
    })()`);
    check('...and the exported edge of the OTHER group member is that colour', exported[0] === 0x22 && exported[1] === 0x66 && exported[2] === 0xaa, exported.join());
    await screenshot('side-border-many.png');
  } finally {
    if (!keepOpen) chrome.kill();
    socket.close();
  }
}

main()
  .catch((error) => {
    console.error('\nThe run failed:', error.message);
    failed += 1;
  })
  .finally(() => {
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed === 0 ? 0 : 1);
  });

/**
 * blend-smoke.js -- proves the blend modes are wired up, and that the PNG
 * export is the same picture as the canvas.
 *
 * WHY A THIRD HARNESS. `run-selftest.js` and `ui-smoke.js` both exercise the
 * host font pipeline, so neither can pass anywhere but Windows -- Linux has no
 * `C:\Windows\Fonts` and the run dies twelve font checks in. Blend modes and
 * paper textures have nothing to do with fonts, and a check that cannot be run
 * from the machine doing the work is a check nobody runs. This one needs only a
 * Chromium and the app server, so it runs in an agent's sandbox as well as on
 * Emanuele's desktop.
 *
 * WHAT IT ACTUALLY ASKS, in the order the questions matter:
 *
 *   1. Does each mode do ANYTHING? Every mode's render is compared against
 *      Normal. A select full of options wired to nothing produces a perfectly
 *      good picture of the unblended layer.
 *   2. Does each mode do something DIFFERENT from every other mode? Two ids
 *      mapping to one composite operation -- a typo in the table, or a
 *      hand-rolled function that fell through to the native path -- is the
 *      failure that survives check 1 untouched. This is diorama stage 1's
 *      lesson in a new costume: an assertion that something changed passes
 *      trivially when everything changed the same way.
 *   3. Does the EXPORT match the CANVAS, pixel for pixel, for every mode? This
 *      is the one Emanuele called out: an export that does not match what he
 *      sees is worse than no feature. The two are read back as ImageData and
 *      compared channel by channel, not assumed from the fact that they share a
 *      code path. Decision 15 is the standing rule here -- export reads the
 *      file back, it does not trust the render.
 *   4. Does the paper picker's manifest load, and does a paper arrive as an
 *      ordinary, blendable, reorderable layer?
 *
 * And it leaves a CONTACT SHEET to look at: every mode over the same texture
 * and the same content, labelled. Blend modes are exactly the kind of thing that
 * can be wired up wrongly and still produce *a* result, and this project has
 * shipped a blank PNG, a tofu glyph and a half-cut-off button, every one of them
 * caught only by looking.
 *
 *   node server/tools/blend-smoke.js                 # needs the app server up
 *   node server/tools/blend-smoke.js --chrome=/path/to/chromium
 *   node server/tools/blend-smoke.js --keep-open
 *   BLEND_CACHE=/tmp/bcache node server/tools/blend-smoke.js
 *
 * `BLEND_CACHE` moves Chrome's profile off the project. In an agent sandbox the
 * bind mount back to Windows refuses `unlink`, which breaks a Chrome profile
 * outright -- the same trap the diorama harness documents. Point it at a path
 * inside the sandbox and copy `shots/` back afterwards.
 *
 * Requires Node 22+ for the global WebSocket, and no dependencies.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/** `?fresh=1` so the run never inherits whatever the last one autosaved. */
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:5180/editor.html?fresh=1';
const DEBUG_PORT = 9335;
const CACHE_DIR = process.env.BLEND_CACHE ?? path.join(ROOT, '.cache');
const SHOTS_DIR = path.join(CACHE_DIR, 'shots');

/**
 * The test sheet, small enough to sit inside the viewport whole.
 *
 * That is load-bearing rather than tidy: the comparison in check 3 reads the
 * page straight off the editor's canvas, which only holds the whole page when
 * the whole page is on screen. The editor composites only the VISIBLE part of a
 * sheet (render/compositor.js), so a page taller than the window would be
 * compared against an export of a page that is not.
 */
const PAGE_W = 520;
const PAGE_H = 660;

/**
 * The comparison skips the outermost pixel of the page, and that is not a
 * fudge factor -- it is the editor's own page outline.
 *
 * `render/scene.js` strokes a 1px rectangle round every sheet so you can see
 * where the paper ends against the void, and strokes it at `origin + 0.5` so it
 * lands on a whole pixel. That line is editor chrome: it is not part of the
 * page, the exporter has no business drawing it, and an export that did would
 * be the bug. So the comparison is of the page, inset by the line that is not
 * the page. The first run of this harness reported 8,076 differing bytes and
 * the difference picture showed them to be exactly this border and the
 * selection handles; the selection is cleared below for the same reason.
 *
 * Nothing else is excluded. A one-pixel inset cannot hide a wrong blend mode --
 * that is 518 x 658 pixels of page still being compared byte for byte.
 */
const INSET = 1;

/**
 * ...and, since 2026-10-08, the PAGE'S OWN RESIZE HANDLES (decision 42).
 *
 * With nothing selected -- which is how this harness keeps the LAYER handles
 * out of the picture -- the editor now draws eight small squares on the page's
 * corners and edge midpoints, so the sheet itself can be resized. Like the
 * outline they are editor chrome and the exporter must not draw them, so the
 * comparison skips a square of `HANDLE_MASK` px round each of the eight points:
 * about 1,600 pixels of 340,000, each at a known place. A blend mode wrong
 * anywhere else -- and a blend mode is never wrong only at eight points -- is
 * still caught byte for byte.
 */
const HANDLE_MASK = 7;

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- a very small DevTools protocol client ---------------------------------
// Same shape as ui-smoke.js's. Copied rather than shared: it is twenty lines,
// and a `tools/cdp.js` that both import is a third file to keep in step for no
// gain while there are two callers.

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

// --- what gets run inside the page -----------------------------------------
//
// These are strings because they are evaluated in the browser, not here. They
// are kept as whole functions rather than being spread through the test body so
// that the page-side code reads as page-side code, and so a failure points at
// one named step.

/**
 * Builds the test sheet.
 *
 * It is NOT the sample document. Blend modes need something with real colour
 * variety underneath or half the modes look alike, so this lays down a band of
 * flat colours, a white-to-black ramp and a line of text, and then drops a real
 * paper texture over the lot through the app's own `addPaperLayer`.
 *
 * Text is drawn in the fallback family on purpose: this harness must pass on a
 * machine with no Windows fonts, and a host face would make it a font test.
 */
const BUILD_SHEET = `(async () => {
  const app = window.scriptorium;
  const { store } = app;
  const assets = await import('/js/model/assets.js');
  const library = await import('/js/model/papers.js');

  // One sheet, known size, known background.
  for (const extra of store.handouts.slice(1)) store.removeHandout(extra.id);
  const handout = store.handouts[0];
  store.setActiveHandout(handout.id);
  store.updateHandout(handout.id, { size: { width: ${PAGE_W}, height: ${PAGE_H} } }, 'test size');
  store.setPageOverride(handout.id, { background: '#e8d9b5' });

  // Empty it, so the sample content cannot drift this test from under us.
  let scene = app.getScenes().find((entry) => entry.handout.id === handout.id);
  store.removeBlocks(handout.id, scene.resolved.layers.map((layer) => layer.id));

  // The colour chart the papers blend against.
  const chart = document.createElement('canvas');
  chart.width = ${PAGE_W};
  chart.height = ${PAGE_H};
  const ctx = chart.getContext('2d');
  const bars = ['#ffffff', '#c8352c', '#2f7d3a', '#2c4f9e', '#d8c23a', '#1a1a1a'];
  bars.forEach((colour, index) => {
    ctx.fillStyle = colour;
    ctx.fillRect(0, index * (${PAGE_H} / 2 / bars.length), ${PAGE_W}, ${PAGE_H} / 2 / bars.length);
  });
  const ramp = ctx.createLinearGradient(0, ${PAGE_H} / 2, ${PAGE_W}, ${PAGE_H});
  ramp.addColorStop(0, '#ffffff');
  ramp.addColorStop(1, '#000000');
  ctx.fillStyle = ramp;
  ctx.fillRect(0, ${PAGE_H} / 2, ${PAGE_W}, ${PAGE_H} / 2);
  const blob = await new Promise((resolve) => chart.toBlob(resolve, 'image/png'));
  const asset = await assets.addImageAsset(new File([blob], 'chart.png', { type: 'image/png' }));

  const chartBlock = store.addBlock(handout.id, { role: 'figure', type: 'image', value: { assetId: asset.id }, label: 'Chart' });
  store.setFrame(handout.id, chartBlock.id, { x: 0, y: 0, w: ${PAGE_W}, h: ${PAGE_H}, rotation: 0 }, 'test frame');
  store.setStyleOverride(handout.id, [chartBlock.id], { fit: 'fill' }, 'test fit');

  const textBlock = store.addBlock(handout.id, { role: 'title', type: 'text', value: 'Blend', label: 'Ink' });
  store.setFrame(handout.id, textBlock.id, { x: 24, y: ${PAGE_H} * 0.42, w: ${PAGE_W} - 48, h: 70, rotation: 0 }, 'test frame');
  store.setStyleOverride(handout.id, [textBlock.id], { size: 64, colour: '#8a1f6a', align: 'center' }, 'test style');

  // The paper, through the app's real insertion path, as an OVERLAY so it has
  // the chart and the ink underneath it to blend with.
  scene = app.getScenes().find((entry) => entry.handout.id === handout.id);
  const manifest = await library.loadLibrary();
  const paper = manifest.papers.find((entry) => entry.id === 'parchment') ?? manifest.papers[0];
  const added = await library.addPaperLayer({ store, scene, paper, placement: 'overlay' });

  // Full strength: a mode at 55% opacity is half a test of the mode.
  if (added.ok) store.setStyleOverride(handout.id, [added.blockId], { opacity: 1 }, 'test opacity');

  // Page origin pinned to screen (0, 0) at 1:1. The editor blits its page
  // surface at an integer device offset and folds any fractional position into
  // the surface's own transform, so at a fractional origin the canvas and the
  // export would differ by a sub-pixel of anti-aliasing everywhere -- a real
  // difference, but not the one this harness is asking about.
  app.camera.restore({ x: handout.position.x, y: handout.position.y, zoom: 1 });
  // Adding a layer selects it, and a selected layer wears a box and eight
  // handles drawn over the page. Those are chrome, like the page outline; the
  // export has none of them and should not.
  store.clearSelection();
  app.renderNow();

  return {
    ok: added.ok,
    reason: added.reason ?? null,
    paperId: paper?.id ?? null,
    paperCount: manifest.papers.length,
    manifestError: manifest.error,
    blockId: added.blockId ?? null,
    handoutId: handout.id,
    // Bottom-first. The overlay paper must be last; if it is not, "placement"
    // did nothing and every blend below is blending with nothing.
    order: app.getScenes().find((entry) => entry.handout.id === handout.id).resolved.layers.map((layer) => layer.role),
    devicePixelRatio: window.devicePixelRatio,
  };
})()`;

/**
 * Renders one blend mode and reads both pictures back.
 *
 * Returns a summary rather than the pixels: a 520x660 page is 1.4 MB of RGBA
 * and the comparison has no reason to happen in Node.
 */
const measureMode = (handoutId, blockId, mode) => `(() => {
  const app = window.scriptorium;
  const { store } = app;
  store.setStyleOverride('${handoutId}', ['${blockId}'], { blendMode: '${mode}' }, 'test blend');
  app.renderNow();

  const scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const screen = document.getElementById('canvas');
  const W = ${PAGE_W} - ${INSET} * 2;
  const H = ${PAGE_H} - ${INSET} * 2;
  const onCanvas = screen.getContext('2d').getImageData(${INSET}, ${INSET}, W, H);
  const exported = app.renderArtboard(scene, { scale: 1 });
  const fromExport = exported.getContext('2d').getImageData(${INSET}, ${INSET}, W, H);

  let differing = 0;
  let worst = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const handlePoints = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]].map(
    ([fx, fy]) => [fx * ${PAGE_W} - ${INSET}, fy * ${PAGE_H} - ${INSET}],
  );
  const onHandle = (x, y) => handlePoints.some(([hx, hy]) => Math.abs(x - hx) <= ${HANDLE_MASK} && Math.abs(y - hy) <= ${HANDLE_MASK});
  for (let index = 0; index < onCanvas.data.length; index += 1) {
    const at = index >> 2;
    if (onHandle(at % W, (at / W) | 0)) continue;
    const delta = Math.abs(onCanvas.data[index] - fromExport.data[index]);
    if (delta > 0) {
      differing += 1;
      const pixel = index >> 2;
      const px = pixel % W;
      const py = (pixel / W) | 0;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    if (delta > worst) worst = delta;
  }
  // Where the difference is matters more than how much of it there is: text
  // anti-aliasing is scattered over the glyphs, a transform bug is a band at one
  // edge, and a stale layer is a rectangle.
  const where = differing === 0 ? null : { minX, minY, maxX, maxY };

  // A cheap, order-sensitive fingerprint of the exported picture, so two modes
  // producing the same image can be spotted without shipping the pixels out.
  let hash = 2166136261;
  for (let index = 0; index < fromExport.data.length; index += 997) {
    hash = Math.imul(hash ^ fromExport.data[index], 16777619) >>> 0;
  }

  window.__blendShots = window.__blendShots || [];
  window.__blendShots.push({ mode: '${mode}', canvas: exported });

  return { mode: '${mode}', differing, worst, hash, where, bytes: fromExport.data.length };
})()`;

/**
 * Three panels for a failing comparison: the canvas, the export, and the
 * difference between them multiplied by 8 on a black field.
 */
const diffSheet = (handoutId, blockId, mode) => `(() => {
  const app = window.scriptorium;
  app.store.setStyleOverride('${handoutId}', ['${blockId}'], { blendMode: '${mode}' }, 'diff');
  app.renderNow();
  const scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const W = ${PAGE_W} - ${INSET} * 2;
  const H = ${PAGE_H} - ${INSET} * 2;
  const onCanvas = document.getElementById('canvas').getContext('2d').getImageData(${INSET}, ${INSET}, W, H);
  const exported = app.renderArtboard(scene, { scale: 1 });
  const fromExport = exported.getContext('2d').getImageData(${INSET}, ${INSET}, W, H);

  const diff = new ImageData(W, H);
  for (let index = 0; index < diff.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel += 1) {
      diff.data[index + channel] = Math.min(
        255,
        Math.abs(onCanvas.data[index + channel] - fromExport.data[index + channel]) * 8,
      );
    }
    diff.data[index + 3] = 255;
  }

  const sheet = document.createElement('canvas');
  sheet.width = W * 3 + 24;
  sheet.height = H + 26;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#14151a';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  const strip = document.createElement('canvas');
  strip.width = W;
  strip.height = H;
  const stripCtx = strip.getContext('2d');
  ['canvas (${mode})', 'export', 'difference x8'].forEach((title, index) => {
    stripCtx.putImageData([onCanvas, fromExport, diff][index], 0, 0);
    ctx.drawImage(strip, index * (W + 8) + 8, 8);
    ctx.fillStyle = '#c9a227';
    ctx.font = '13px system-ui, sans-serif';
    ctx.fillText(title, index * (W + 8) + 8, H + 22);
  });
  return sheet.toDataURL('image/png');
})()`;

/**
 * The contact sheet: every mode over the same texture and the same content.
 *
 * Built in the page because the page is where the canvases are, and because
 * this project has no image library on the Node side and is not about to grow
 * one for a test fixture.
 */
const CONTACT_SHEET = `(() => {
  const shots = window.__blendShots ?? [];
  const columns = 5;
  const cellW = 200;
  const cellH = Math.round(cellW * ${PAGE_H} / ${PAGE_W});
  const label = 22;
  const rows = Math.ceil(shots.length / columns);
  const sheet = document.createElement('canvas');
  sheet.width = columns * cellW + (columns + 1) * 8;
  sheet.height = rows * (cellH + label) + (rows + 1) * 8;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#14151a';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.font = '13px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  shots.forEach((shot, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = 8 + column * (cellW + 8);
    const y = 8 + row * (cellH + label + 8);
    ctx.drawImage(shot.canvas, x, y, cellW, cellH);
    ctx.fillStyle = '#c9a227';
    ctx.fillText(shot.mode, x + 2, y + cellH + label / 2);
  });
  return sheet.toDataURL('image/png');
})()`;

/**
 * The common case, on a sheet that looks like a handout: the sample document,
 * wool paper added underneath at the manifest's own defaults.
 *
 * It is the picture that says whether those defaults are any good, which is a
 * judgement no assertion can make.
 */
const EVERYDAY_SHEET = `(async () => {
  const app = window.scriptorium;
  const { store } = app;
  const library = await import('/js/model/papers.js');

  const handout = store.addHandout({ name: 'On paper', withSampleContent: true, presetId: 'aged-parchment' });
  store.setActiveHandout(handout.id);
  const scene = app.getScenes().find((entry) => entry.handout.id === handout.id);
  const manifest = await library.loadLibrary();
  const paper = manifest.papers.find((entry) => entry.id === 'wool-paper') ?? manifest.papers[0];
  const added = await library.addPaperLayer({ store, scene, paper, placement: 'background' });
  store.clearSelection();
  app.actions.zoomToHandout();
  app.renderNow();

  return {
    ok: added.ok,
    order: app.getScenes().find((entry) => entry.handout.id === handout.id).resolved.layers.map((layer) => layer.role),
  };
})()`;

/**
 * Scrolls the Blend dropdown and checks the two things that make it bearable:
 * the whole run is one undo step, and it clamps at the end of the list instead
 * of wrapping round to Normal — which is the one value that looks like the
 * gesture did nothing.
 */
const WHEEL_SCRUB = `(async () => {
  const app = window.scriptorium;
  const box = [...document.querySelectorAll('#layer-blend')].find((node) =>
    [...node.options].some((option) => option.value === 'soft-light'),
  );
  if (!box) return { walked: 0, undoneInOne: false, from: null, to: null, clamped: null };

  const notch = () => box.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 650)); // past the run's idle timeout

  const from = box.value;
  const seen = new Set([from]);
  for (let step = 0; step < 4; step += 1) {
    notch();
    seen.add(box.value);
  }
  const to = box.value;
  await settled();
  app.store.undo();
  const layer = app.getScenes()
    .flatMap((entry) => entry.resolved.layers)
    .find((candidate) => candidate.role === 'paper');

  // Past the end of the list, from wherever the undo left it.
  const live = [...document.querySelectorAll('#layer-blend')].find((node) =>
    [...node.options].some((option) => option.value === 'soft-light'),
  );
  for (let step = 0; step < 24; step += 1) live?.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
  const clamped = live?.value ?? null;
  await settled();

  return {
    walked: seen.size,
    from,
    to,
    afterUndo: layer?.style.blendMode ?? null,
    undoneInOne: layer?.style.blendMode === from,
    clamped,
  };
})()`;

async function screenshot(send, name) {
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(SHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
}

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
      '--no-sandbox', // an agent sandbox has no user namespaces to drop into
      '--force-device-scale-factor=1', // the canvas/export comparison is at 1:1
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(CACHE_DIR, 'chrome-profile-blend')}`,
      '--window-size=1400,900',
      APP_URL,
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
    // `--window-size` is the OUTER window, and in a container headless Chrome can
    // hand the page a viewport ~190px shorter than asked -- short enough that the
    // 660px test page no longer fits the canvas, and the canvas-vs-export check
    // fails on the rows that were simply off-screen. Pin the viewport itself.
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });

    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression: `Promise.resolve((() => (${expression}))()).then((value) => JSON.stringify(value ?? null))`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      }
      return JSON.parse(result.result.value);
    }

    let booted = false;
    for (let attempt = 0; attempt < 60 && !booted; attempt += 1) {
      booted = await evaluate('Boolean(window.scriptorium && window.scriptorium.booted)');
      if (!booted) await sleep(250);
    }
    check('editor booted', booted === true, 'window.scriptorium.booted never became true');
    if (!booted) return;

    // --- section 1: the paper picker ---------------------------------------

    const modes = await evaluate(
      `import('/js/render/blend-modes.js').then((module) => module.BLEND_MODES.map((mode) => mode.id))`,
    );
    check('the blend-mode table has Emanuele\'s whole list', requestedModesPresent(modes), modes.join(', '));

    const built = await evaluate(BUILD_SHEET);
    check('the paper manifest loads', built.manifestError === null, built.manifestError ?? '');
    check('three papers are on offer', built.paperCount >= 3, `${built.paperCount} found`);
    check('a paper arrives as a layer', built.ok === true, built.reason ?? '');
    check(
      'an overlay paper lands on TOP of the stack',
      built.order.at(-1) === 'paper',
      `bottom-first order: ${built.order.join(' < ')}`,
    );
    check('the test ran at 1 device pixel per CSS pixel', built.devicePixelRatio === 1, String(built.devicePixelRatio));
    if (!built.ok) return;

    // --- section 2: every mode, canvas against export ----------------------

    const results = [];
    for (const mode of modes) {
      results.push(await evaluate(measureMode(built.handoutId, built.blockId, mode)));
    }

    // THE CHECK EMANUELE ASKED FOR, for every mode rather than the two he
    // asked for, because the loop was already written.
    const mismatched = results.filter((result) => result.differing > 0);
    check(
      'the PNG export is pixel-identical to the canvas, in all ' + results.length + ' modes',
      mismatched.length === 0,
      mismatched
        .map(
          (result) =>
            `${result.mode}: ${result.differing} bytes differ, worst ${result.worst}, within ` +
            `x ${result.where.minX}..${result.where.maxX}, y ${result.where.minY}..${result.where.maxY}`,
        )
        .join('; '),
    );

    // Something was actually compared. An all-transparent canvas and an
    // all-transparent export match perfectly -- diorama decision 21's blank PNG,
    // which passed four checks phrased as absences.
    check(
      'there was a picture to compare',
      results.every((result) => result.bytes === (PAGE_W - INSET * 2) * (PAGE_H - INSET * 2) * 4),
      `expected ${(PAGE_W - INSET * 2) * (PAGE_H - INSET * 2) * 4} bytes per render`,
    );

    const normal = results.find((result) => result.mode === 'normal');
    const inert = results.filter((result) => result.mode !== 'normal' && result.hash === normal.hash);
    check(
      'every mode changes the picture',
      inert.length === 0,
      `${inert.map((result) => result.mode).join(', ')} rendered identically to Normal`,
    );

    const byHash = new Map();
    for (const result of results) {
      byHash.set(result.hash, [...(byHash.get(result.hash) ?? []), result.mode]);
    }
    const collisions = [...byHash.values()].filter((group) => group.length > 1);
    check(
      'no two modes render the same picture',
      collisions.length === 0,
      collisions.map((group) => group.join(' = ')).join('; '),
    );

    // A failure here is about to be argued over, so leave the evidence: the
    // canvas, the export, and the difference amplified enough to see. "0.6% of
    // bytes differ" is not a diagnosis; a picture showing the difference is all
    // over the glyphs, or in one band, or on the texture, is.
    if (mismatched.length > 0) {
      const diffUrl = await evaluate(diffSheet(built.handoutId, built.blockId, mismatched[0].mode));
      writeDataUrl(path.join(SHOTS_DIR, 'blend-export-diff.png'), diffUrl);
      console.log(`      see ${path.join(SHOTS_DIR, 'blend-export-diff.png')}`);
    }

    // --- section 3: the pictures -------------------------------------------

    const sheetUrl = await evaluate(CONTACT_SHEET);
    writeDataUrl(path.join(SHOTS_DIR, 'blend-modes.png'), sheetUrl);

    // And the app itself, because the contact sheet proves the maths and says
    // nothing about whether a person can reach it.
    await evaluate(measureMode(built.handoutId, built.blockId, 'multiply'));
    await evaluate('window.scriptorium.actions.addPaper()');
    await sleep(700);
    await screenshot(send, 'blend-picker.png');
    await evaluate('window.scriptorium.paperPicker.close()');

    // The paper layer selected, so the Blend field is on screen next to the
    // Opacity slider it belongs beside.
    await evaluate(`window.scriptorium.store.select(['${built.blockId}'])`);
    await sleep(400);
    await screenshot(send, 'blend-inspector.png');

    // Wheel-scrub over the Blend dropdown. Dispatched rather than driven through
    // `Input.dispatchMouseEvent` because this one is about the handler and the
    // panel hold, not about trusted input -- `ui-smoke.js` is where real events
    // live, and it cannot run without host fonts.
    const scrubbed = await evaluate(WHEEL_SCRUB);
    check(
      'the wheel steps the blend dropdown, in ONE undo step',
      scrubbed.walked >= 3 && scrubbed.undoneInOne,
      `walked ${scrubbed.walked} modes (${scrubbed.from} -> ${scrubbed.to}); one Ctrl+Z restored ${scrubbed.afterUndo}`,
    );
    check(
      'it stops at the end of the list rather than wrapping to Normal',
      scrubbed.clamped !== 'normal',
      `twelve notches past the end landed on ${scrubbed.clamped}`,
    );

    // The everyday case, which is not the one the contact sheet shows: a real
    // handout with a paper UNDER the ink at the manifest's own defaults. If the
    // defaults are wrong this is the picture that says so.
    const everyday = await evaluate(EVERYDAY_SHEET);
    check('a background paper lands at the BOTTOM of the stack', everyday.order[0] === 'paper', everyday.order.join(' < '));
    await sleep(400);
    await screenshot(send, 'blend-paper-default.png');

    console.log(`\nShots in ${SHOTS_DIR}:`);
    console.log('  blend-modes.png          every mode over the same texture and content');
    console.log('  blend-picker.png         the paper picker');
    console.log('  blend-inspector.png      the Blend field in the Properties panel');
    console.log('  blend-paper-default.png  a sample handout on wool paper, at the manifest defaults');
  } finally {
    socket.close();
    if (!keepOpen) chrome.kill();
  }
}

/** The ten Emanuele named, by the ids in render/blend-modes.js. */
function requestedModesPresent(ids) {
  return [
    'normal',
    'multiply',
    'screen',
    'overlay',
    'soft-light',
    'hard-light',
    'linear-light',
    'color-burn',
    'color-dodge',
    'divide',
  ].every((id) => ids.includes(id));
}

function writeDataUrl(file, dataUrl) {
  writeFileSync(file, Buffer.from(String(dataUrl).split(',')[1], 'base64'));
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

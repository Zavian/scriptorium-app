/**
 * texture-sheet.js -- looks at every paper and every overlay, and proves an
 * overlay is a layer like any other.
 *
 * WHY A FOURTH HARNESS rather than more checks in `blend-smoke.js`. That one
 * asks whether the fourteen blend modes work and whether the export matches the
 * canvas; it is about the COMPOSITOR, and it would ask the same questions if the
 * library held one texture. This one is about the LIBRARY: nineteen textures
 * that each either read as the thing they claim to be or do not. The two
 * failures look nothing alike and the fixes are in different files -- one is
 * `render/compositor.js`, the other is `server/tools/textures/`.
 *
 * AND BECAUSE A TEXTURE THAT IS SUBTLY WRONG STILL RENDERS. That is the whole
 * problem with this kind of work and the reason the pictures matter more than
 * the assertions here. No assertion distinguishes a convincing cup ring from a
 * brown blob, or laid paper from plain paper with noise on it. So the harness's
 * primary output is four contact sheets, and they exist to be LOOKED AT:
 *
 *   textures-papers.png      every paper at its manifest defaults, over the
 *                            same sample handout. Judges colour and weight.
 *   textures-papers-1to1.png a 1:1 crop of each. Judges the STRUCTURE -- laid
 *                            lines are 4.7 px apart and simply are not there in
 *                            a sheet scaled to fit a grid, so the overview
 *                            above cannot answer "does it show chain lines".
 *   textures-overlays.png     every overlay at its defaults over the same paper.
 *   textures-overlays-1to1.png  and the same crops, for the same reason.
 *
 * WHAT IT ASSERTS, which is the half a picture cannot settle:
 *
 *   1. Every manifest entry loads and arrives as a layer. A manifest line
 *      pointing at a missing file is the likeliest failure in a library that
 *      grows by adding files.
 *   2. An overlay gets a REAL FRAME, not a locked full-page one -- a written
 *      frame override, sized from the manifest, at the image's aspect ratio.
 *      This is the capability the paper/overlay split exists to buy, so it is
 *      checked as a property of the model rather than inferred from a picture.
 *   3. That frame can be moved, resized and rotated, and the PICTURE CHANGES
 *      when it is. Asserting the frame alone passes if the renderer ignores it,
 *      which is diorama decision 21's lesson: a check phrased about the model
 *      passes whatever the output does.
 *   4. The PNG export is pixel-identical to the canvas with overlays present,
 *      including a rotated one. Decision 36's structural claim has a new case
 *      to survive -- a rotated, partial-page, alpha-carrying layer -- and
 *      Emanuele's rule stands: an export that does not match what he sees is
 *      worse than no feature.
 *
 *   node server/tools/texture-sheet.js                 # needs the app server up
 *   node server/tools/texture-sheet.js --chrome=/path/to/chromium
 *   TEXTURE_CACHE=/tmp/tcache node server/tools/texture-sheet.js
 *
 * `TEXTURE_CACHE` moves Chrome's profile off the project, for the same reason
 * `BLEND_CACHE` does on `blend-smoke.js`: in an agent sandbox the bind mount
 * back to Windows refuses `unlink`, which breaks a Chrome profile outright.
 *
 * It needs no host fonts, so like `blend-smoke.js` it runs in a sandbox as well
 * as on Emanuele's desktop. Node 22+ for the global WebSocket; no dependencies.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:5180/editor.html?fresh=1';
const DEBUG_PORT = 9336;
const CACHE_DIR = process.env.TEXTURE_CACHE ?? path.join(ROOT, '.cache');
const SHOTS_DIR = path.join(CACHE_DIR, 'shots');

/**
 * The sample sheet. Small enough to sit inside the viewport whole, which is
 * load-bearing for the export comparison: the editor composites only the
 * VISIBLE part of a page (render/compositor.js), so a page taller than the
 * window would be compared against an export of a page that is not.
 */
const PAGE_W = 520;
const PAGE_H = 660;

/** The editor's own 1px page outline is chrome, not page. `blend-smoke.js` explains. */
const INSET = 1;

/** The page's own resize handles: chrome, masked. `blend-smoke.js` explains. */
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
// The same twenty lines as `blend-smoke.js`'s and `ui-smoke.js`'s, copied for
// the reason stated there: a shared `cdp.js` is a third file to keep in step
// for no gain while the clients are this small.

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

// --- page-side steps -------------------------------------------------------
//
// Strings, because they run in the browser. Kept as whole named functions so a
// failure points at one step rather than at a line of a long expression.
// Comments in here are in plain words: a backtick inside a template literal
// ends the template, which once took a whole harness out with a syntax error
// pointing at an innocent line (diorama stage 3's traps).

/**
 * One sample sheet with real content and nothing else on it.
 *
 * The SAMPLE content rather than a colour chart, which is what blend-smoke
 * uses. The question there was "does this blend mode do the right arithmetic",
 * and colour bars answer it better than a letter does. The question here is
 * "does this look like parchment under writing", and only writing on a page
 * answers that.
 */
const BUILD_SHEET = `(async () => {
  const app = window.scriptorium;
  const { store } = app;
  for (const extra of store.handouts.slice(1)) store.removeHandout(extra.id);
  const handout = store.handouts[0];
  store.setActiveHandout(handout.id);
  store.updateHandout(handout.id, { size: { width: ${PAGE_W}, height: ${PAGE_H} } }, 'sheet size');
  store.setPageOverride(handout.id, { background: '#efe2c4' });

  // Page origin pinned to screen 0,0 at 1:1. The editor blits its page surface
  // at an integer device offset and folds any fractional position into the
  // surface transform, so at a fractional origin the canvas and the export
  // differ by a sub-pixel of anti-aliasing everywhere -- a real difference, but
  // not the one this harness asks about.
  app.camera.restore({ x: handout.position.x, y: handout.position.y, zoom: 1 });
  store.clearSelection();
  app.renderNow();

  window.__sheets = { papers: [], overlays: [] };
  return { handoutId: handout.id, devicePixelRatio: window.devicePixelRatio };
})()`;

/** Strips every texture layer off the sheet, leaving the sample content. */
const clearTextures = (handoutId) => `(() => {
  const app = window.scriptorium;
  const scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const ids = scene.resolved.layers.filter((layer) => layer.role === 'paper' || layer.role === 'overlay').map((layer) => layer.id);
  if (ids.length > 0) app.store.removeBlocks('${handoutId}', ids);
  app.store.clearSelection();
  app.renderNow();
  return ids.length;
})()`;

/**
 * Adds one texture at its manifest defaults, renders the page, and keeps the
 * canvas for the contact sheet.
 *
 * It reports the FRAME it ended up with, which is what check 2 reads: a paper
 * must have no frame override at all (the role gives it the page), and an
 * overlay must have one, at its own aspect ratio and at the manifest's scale.
 */
const addTexture = (handoutId, kind, id, record = true) => `(async () => {
  const app = window.scriptorium;
  const { store } = app;
  const library = await import('/js/model/papers.js');
  const assets = await import('/js/model/assets.js');
  const loaded = await library.loadLibrary();
  const kind = '${kind}';
  const texture = (kind === 'paper' ? loaded.papers : loaded.overlays).find((entry) => entry.id === '${id}');
  if (!texture) return { ok: false, reason: 'no manifest entry for ${id}' };

  let scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const added = kind === 'paper'
    ? await library.addPaperLayer({ store, scene, paper: texture })
    : await library.addOverlayLayer({ store, scene, overlay: texture });
  if (!added.ok) return { ok: false, reason: added.reason };

  store.clearSelection();
  app.renderNow();
  scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const layer = scene.resolved.layers.find((candidate) => candidate.id === added.blockId);
  // Recording is off for the parchment laid down as the BACKDROP of an overlay
  // card: that insertion is scaffolding, and without the flag nine copies of
  // parchment would turn up in the papers contact sheet.
  if (${record}) {
    const page = app.renderArtboard(scene, { scale: 1 });
    window.__sheets[kind === 'paper' ? 'papers' : 'overlays'].push({ label: texture.label, canvas: page });
  }

  const asset = assets.getAsset(texture.kind === 'overlay' ? 'ast-overlay-' + texture.id : 'ast-paper-' + texture.id);
  return {
    ok: true,
    blockId: added.blockId,
    label: texture.label,
    scale: texture.scale ?? null,
    frameSource: layer.frameSource,
    frame: layer.frame,
    written: Object.prototype.hasOwnProperty.call(store.getHandout('${handoutId}').frames, added.blockId),
    assetAspect: asset ? asset.height / asset.width : null,
    z: scene.resolved.layers.map((candidate) => candidate.role),
  };
})()`;

/**
 * Moves, resizes and rotates an overlay, and reports whether the picture
 * changed each time.
 *
 * THE PICTURE IS THE POINT. "the frame is what I set" passes whether or not
 * anything draws it, and "freely placeable" is a claim about what the user sees
 * move. So each step re-renders the page and fingerprints it, and the check is
 * that all four fingerprints differ.
 */
const transformOverlay = (handoutId, blockId) => `(() => {
  const app = window.scriptorium;
  const { store } = app;
  const fingerprint = () => {
    const scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
    const data = app.renderArtboard(scene, { scale: 1 }).getContext('2d').getImageData(0, 0, ${PAGE_W}, ${PAGE_H}).data;
    let hash = 2166136261;
    let ink = 0;
    for (let index = 0; index < data.length; index += 4) {
      hash = Math.imul(hash ^ data[index], 16777619) >>> 0;
      if (data[index + 3] > 0) ink += 1;
    }
    return { hash, ink };
  };

  const steps = [];
  const start = store.getHandout('${handoutId}').frames['${blockId}'];
  steps.push({ step: 'as inserted', frame: { ...start }, ...fingerprint() });

  store.setFrame('${handoutId}', '${blockId}', { ...start, x: 12, y: 18 }, 'move');
  app.renderNow();
  steps.push({ step: 'moved', frame: { ...store.getHandout('${handoutId}').frames['${blockId}'] }, ...fingerprint() });

  store.setFrame('${handoutId}', '${blockId}', { ...start, x: 12, y: 18, w: start.w * 0.5, h: start.h * 0.5 }, 'scale');
  app.renderNow();
  steps.push({ step: 'scaled', frame: { ...store.getHandout('${handoutId}').frames['${blockId}'] }, ...fingerprint() });

  store.setFrame('${handoutId}', '${blockId}', { ...start, x: 12, y: 18, w: start.w * 0.5, h: start.h * 0.5, rotation: 37 }, 'rotate');
  app.renderNow();
  steps.push({ step: 'rotated', frame: { ...store.getHandout('${handoutId}').frames['${blockId}'] }, ...fingerprint() });

  return steps;
})()`;

/**
 * The hard case for the export: a paper underneath, two overlays on top, one of
 * them rotated and half-page, all with real alpha.
 *
 * A rotated partial-page layer is the case decision 36's page-surface design
 * had never met -- every paper before the split was axis-aligned and covered
 * the whole page, so nothing had yet depended on the surface and the exporter
 * agreeing about a transform.
 */
const EXPORT_CASE = (handoutId) => `(async () => {
  const app = window.scriptorium;
  const { store } = app;
  const library = await import('/js/model/papers.js');
  const loaded = await library.loadLibrary();

  let scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const paper = loaded.papers.find((entry) => entry.id === 'parchment') ?? loaded.papers[0];
  await library.addPaperLayer({ store, scene, paper });

  const chosen = ['fold-quarter', 'coffee-ring']
    .map((id) => loaded.overlays.find((entry) => entry.id === id))
    .filter(Boolean);
  const ids = [];
  for (const overlay of chosen) {
    scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
    const added = await library.addOverlayLayer({ store, scene, overlay });
    if (added.ok) ids.push(added.blockId);
  }
  // Nudge the second one off centre and off axis, so the comparison covers a
  // transform rather than an identity.
  if (ids[1]) {
    const frame = store.getHandout('${handoutId}').frames[ids[1]];
    store.setFrame('${handoutId}', ids[1], { ...frame, x: 40, y: 330, rotation: 23 }, 'place');
  }

  // Selected layers wear a box and eight handles drawn OVER the page. Those are
  // chrome; the export has none of them and should not.
  store.clearSelection();
  app.renderNow();

  scene = app.getScenes().find((entry) => entry.handout.id === '${handoutId}');
  const W = ${PAGE_W} - ${INSET} * 2;
  const H = ${PAGE_H} - ${INSET} * 2;
  const onCanvas = document.getElementById('canvas').getContext('2d').getImageData(${INSET}, ${INSET}, W, H);
  const exported = app.renderArtboard(scene, { scale: 1 });
  const fromExport = exported.getContext('2d').getImageData(${INSET}, ${INSET}, W, H);

  let differing = 0;
  let worst = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  // Nothing is selected, so the page shows its eight resize handles (decision
  // 42) -- chrome, like the outline the inset skips.
  const handlePoints = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]].map(
    ([fx, fy]) => [fx * ${PAGE_W} - ${INSET}, fy * ${PAGE_H} - ${INSET}],
  );
  const onHandle = (x, y) => handlePoints.some(([hx, hy]) => Math.abs(x - hx) <= ${HANDLE_MASK} && Math.abs(y - hy) <= ${HANDLE_MASK});
  for (let index = 0; index < onCanvas.data.length; index += 1) {
    if (onHandle((index >> 2) % W, ((index >> 2) / W) | 0)) continue;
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

  // There was something to compare. An all-transparent canvas matches an
  // all-transparent export perfectly, and four checks phrased as absences once
  // passed against a blank PNG (diorama decision 21).
  let opaque = 0;
  for (let index = 3; index < fromExport.data.length; index += 4) if (fromExport.data[index] > 0) opaque += 1;

  window.__exportCase = exported;
  return {
    layers: scene.resolved.layers.map((layer) => layer.role),
    overlays: ids.length,
    differing,
    worst,
    opaque,
    pixels: W * H,
    bytes: fromExport.data.length,
    where: differing === 0 ? null : { minX, minY, maxX, maxY },
  };
})()`;

/**
 * A labelled grid of whatever is in `window.__sheets[group]`.
 *
 * Built in the page because the page is where the canvases are, and because
 * this project has no image library on the Node side and is not about to grow
 * one for a test fixture.
 */
const contactSheet = (group, columns, cellW) => `(() => {
  const shots = (window.__sheets && window.__sheets['${group}']) || [];
  const cellH = Math.round(${cellW} * ${PAGE_H} / ${PAGE_W});
  const label = 24;
  const rows = Math.ceil(shots.length / ${columns});
  const sheet = document.createElement('canvas');
  sheet.width = ${columns} * ${cellW} + (${columns} + 1) * 10;
  sheet.height = rows * (cellH + label) + (rows + 1) * 10;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#14151a';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.font = '14px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  shots.forEach((shot, index) => {
    const column = index % ${columns};
    const row = Math.floor(index / ${columns});
    const x = 10 + column * (${cellW} + 10);
    const y = 10 + row * (cellH + label + 10);
    ctx.drawImage(shot.canvas, x, y, ${cellW}, cellH);
    ctx.fillStyle = '#c9a227';
    ctx.fillText(shot.label, x + 2, y + cellH + label / 2);
  });
  return sheet.toDataURL('image/png');
})()`;

/**
 * The same shots, cropped at 1:1 instead of scaled to fit.
 *
 * THIS IS THE SHEET THAT ANSWERS THE STRUCTURAL QUESTIONS. Laid lines are 4.7
 * px apart on a full-size texture; a page scaled into a 330 px cell throws away
 * three quarters of that and the lines either vanish or alias into a moire that
 * is not in the file. Anything about grain, weave, fibre or a crease's
 * highlight has to be judged here.
 *
 * The crop is off-centre on purpose: the middle of the sample sheet is where
 * the body text is, and a crop full of letters says nothing about the paper.
 */
const cropSheet = (group, columns, crop) => `(() => {
  const shots = (window.__sheets && window.__sheets['${group}']) || [];
  const label = 24;
  const rows = Math.ceil(shots.length / ${columns});
  const sheet = document.createElement('canvas');
  sheet.width = ${columns} * ${crop} + (${columns} + 1) * 10;
  sheet.height = rows * (${crop} + label) + (rows + 1) * 10;
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = '#14151a';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  ctx.font = '14px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const sx = Math.max(0, Math.round(${PAGE_W} * 0.52 - ${crop} / 2));
  const sy = Math.max(0, Math.round(${PAGE_H} * 0.22 - ${crop} / 2));
  shots.forEach((shot, index) => {
    const column = index % ${columns};
    const row = Math.floor(index / ${columns});
    const x = 10 + column * (${crop} + 10);
    const y = 10 + row * (${crop} + label + 10);
    ctx.drawImage(shot.canvas, sx, sy, ${crop}, ${crop}, x, y, ${crop}, ${crop});
    ctx.fillStyle = '#c9a227';
    ctx.fillText(shot.label + '  (1:1)', x + 2, y + ${crop} + label / 2);
  });
  return sheet.toDataURL('image/png');
})()`;

function writeDataUrl(file, dataUrl) {
  writeFileSync(file, Buffer.from(String(dataUrl).split(',')[1], 'base64'));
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
      `--user-data-dir=${path.join(CACHE_DIR, 'chrome-profile-textures')}`,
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
    // Pin the viewport so the whole test page fits the canvas; see blend-smoke.js.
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

    const library = await evaluate(
      `import('/js/model/papers.js').then((m) => m.loadLibrary()).then((l) => ({
        error: l.error,
        papers: l.papers.map((p) => p.id),
        overlays: l.overlays.map((o) => ({ id: o.id, scale: o.scale, blendMode: o.blendMode, opacity: o.opacity })),
      }))`,
    );
    check('the manifest loads and holds both kinds', library.error === null, library.error ?? '');
    check('there are papers', library.papers.length >= 1, `${library.papers.length} found`);
    check('there are overlays', library.overlays.length >= 1, `${library.overlays.length} found`);
    if (library.error) return;

    const sheet = await evaluate(BUILD_SHEET);
    check('the run is at 1 device pixel per CSS pixel', sheet.devicePixelRatio === 1, String(sheet.devicePixelRatio));

    // --- every paper -------------------------------------------------------

    const paperResults = [];
    for (const id of library.papers) {
      await evaluate(clearTextures(sheet.handoutId));
      paperResults.push({ id, ...(await evaluate(addTexture(sheet.handoutId, 'paper', id))) });
    }
    const paperFailures = paperResults.filter((result) => !result.ok);
    check(
      `all ${library.papers.length} papers load and arrive as a layer`,
      paperFailures.length === 0,
      paperFailures.map((result) => `${result.id}: ${result.reason}`).join('; '),
    );
    check(
      'a paper takes its full-page frame from its ROLE, not from a written override',
      paperResults.every((result) => !result.ok || (result.written === false && result.frame.w === PAGE_W && result.frame.h === PAGE_H)),
      paperResults
        .filter((result) => result.ok && (result.written || result.frame.w !== PAGE_W))
        .map((result) => `${result.id}: written=${result.written} ${result.frame.w}x${result.frame.h}`)
        .join('; '),
    );
    check(
      'a paper lands at the BOTTOM of the stack',
      paperResults.every((result) => !result.ok || result.z[0] === 'paper'),
      paperResults.filter((result) => result.ok && result.z[0] !== 'paper').map((result) => `${result.id}: ${result.z.join(' < ')}`).join('; '),
    );

    // --- every overlay -----------------------------------------------------

    const overlayResults = [];
    for (const overlay of library.overlays) {
      await evaluate(clearTextures(sheet.handoutId));
      // Parchment underneath, as the backdrop every overlay is judged against:
      // an overlay over the bare page background is not the case anybody will
      // use, and a crease needs something with its own tone to crease.
      // `record: false` keeps this scaffolding out of the papers sheet.
      await evaluate(addTexture(sheet.handoutId, 'paper', 'parchment', false));
      overlayResults.push({ ...overlay, ...(await evaluate(addTexture(sheet.handoutId, 'overlay', overlay.id))) });
    }
    const overlayFailures = overlayResults.filter((result) => !result.ok);
    check(
      `all ${library.overlays.length} overlays load and arrive as a layer`,
      overlayFailures.length === 0,
      overlayFailures.map((result) => `${result.id}: ${result.reason}`).join('; '),
    );

    // THE CHECK THE WHOLE RESTRUCTURE IS FOR. An overlay must not be locked to
    // the page: it carries a written frame override, sized from the manifest's
    // own scale at the texture's own aspect ratio.
    const wrongFrame = overlayResults.filter((result) => {
      if (!result.ok) return false;
      if (result.written !== true || result.frameSource !== 'override') return true;
      const expectedW = PAGE_W * result.scale;
      const expectedH = expectedW * result.assetAspect;
      return Math.abs(result.frame.w - expectedW) > 1 || Math.abs(result.frame.h - expectedH) > 1;
    });
    check(
      'every overlay gets a REAL frame, from the manifest, at the texture aspect ratio',
      wrongFrame.length === 0,
      wrongFrame
        .map((result) => `${result.id}: ${result.frame.w}x${result.frame.h} (source ${result.frameSource}, written ${result.written})`)
        .join('; '),
    );

    // And the sub-page ones are genuinely sub-page, which is the half of the
    // claim that a full-page default would hide.
    const local = overlayResults.filter((result) => result.ok && result.scale < 0.99);
    check(
      'a sub-page overlay really is smaller than the page',
      local.length > 0 && local.every((result) => result.frame.w < PAGE_W - 1),
      local.map((result) => `${result.id}: ${Math.round(result.frame.w)} of ${PAGE_W}`).join('; '),
    );
    check(
      'an overlay lands at the TOP of the stack',
      overlayResults.every((result) => !result.ok || result.z.at(-1) === 'overlay'),
      overlayResults.filter((result) => result.ok && result.z.at(-1) !== 'overlay').map((result) => `${result.id}: ${result.z.join(' < ')}`).join('; '),
    );

    // --- moved, scaled, rotated -------------------------------------------

    // Inserted fresh rather than reused from the loop above: each iteration
    // there clears the sheet, so every block id but the last one is gone by
    // now. A stale id reads back as "no frame", which looks exactly like the
    // overlay having no frame at all -- a failure message pointing at the wrong
    // feature, which is diorama stage 2's trap in a new place.
    const target = overlayResults.find((result) => result.ok && result.id === 'coffee-ring') ?? overlayResults.find((result) => result.ok);
    await evaluate(clearTextures(sheet.handoutId));
    await evaluate(addTexture(sheet.handoutId, 'paper', 'parchment', false));
    const movable = await evaluate(addTexture(sheet.handoutId, 'overlay', target.id, false));
    const steps = await evaluate(transformOverlay(sheet.handoutId, movable.blockId));
    const hashes = new Set(steps.map((step) => step.hash));
    check(
      'an overlay can be moved, scaled and rotated -- and the PICTURE changes each time',
      hashes.size === steps.length,
      steps.map((step) => `${step.step}: ${Math.round(step.frame.w)}x${Math.round(step.frame.h)} @${step.frame.rotation}deg hash ${step.hash}`).join('; '),
    );
    check(
      'and it was drawing something at every step',
      steps.every((step) => step.ink > 1000),
      steps.map((step) => `${step.step}: ${step.ink} opaque`).join('; '),
    );

    // --- export against canvas, with overlays present ----------------------

    await evaluate(clearTextures(sheet.handoutId));
    const exported = await evaluate(EXPORT_CASE(sheet.handoutId));
    check('the hard case has a paper and two overlays on it', exported.overlays === 2, `${exported.overlays} inserted`);
    check(
      'the PNG export is pixel-identical to the canvas with overlays present, one rotated',
      exported.differing === 0,
      exported.where
        ? `${exported.differing} bytes differ, worst ${exported.worst}, within x ${exported.where.minX}..${exported.where.maxX}, y ${exported.where.minY}..${exported.where.maxY}`
        : '',
    );
    check(
      'there was a picture to compare',
      exported.opaque > exported.pixels * 0.9 && exported.bytes === exported.pixels * 4,
      `${exported.opaque} of ${exported.pixels} pixels opaque`,
    );

    // --- the pictures ------------------------------------------------------

    writeDataUrl(path.join(SHOTS_DIR, 'textures-papers.png'), await evaluate(contactSheet('papers', 3, 330)));
    writeDataUrl(path.join(SHOTS_DIR, 'textures-papers-1to1.png'), await evaluate(cropSheet('papers', 3, 330)));
    writeDataUrl(path.join(SHOTS_DIR, 'textures-overlays.png'), await evaluate(contactSheet('overlays', 3, 330)));
    writeDataUrl(path.join(SHOTS_DIR, 'textures-overlays-1to1.png'), await evaluate(cropSheet('overlays', 3, 330)));

    // The picker itself, because the contact sheets prove the textures and say
    // nothing about whether the two groups read as two groups on screen.
    await evaluate('window.scriptorium.actions.addPaper()');
    await sleep(1200);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOTS_DIR, 'textures-picker.png'), Buffer.from(shot.data, 'base64'));
    await evaluate('window.scriptorium.paperPicker.close()');

    console.log(`\nShots in ${SHOTS_DIR}:`);
    console.log('  textures-papers.png        every paper at its defaults, whole sheet');
    console.log('  textures-papers-1to1.png   ...and a 1:1 crop of each, for the structure');
    console.log('  textures-overlays.png      every overlay at its defaults over parchment');
    console.log('  textures-overlays-1to1.png ...and a 1:1 crop of each');
    console.log('  textures-picker.png        the picker, with its two groups');
  } finally {
    socket.close();
    if (!keepOpen) chrome.kill();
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

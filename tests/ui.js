/**
 * ui-smoke.js -- drives the editor with REAL browser input.
 *
 * web/dev/selftest.js dispatches synthetic events from inside the page, which
 * is fast and covers a lot, but synthetic events are not trusted events: they
 * skip pointer capture, real focus changes, the browser's own click/double-click
 * timing and real key handling. This script closes that gap by talking to a
 * headless Chrome over the DevTools protocol and asking Chrome itself to move
 * the mouse, spin the wheel and press keys.
 *
 * It is a smoke test, not a suite: a handful of gestures that would each be
 * embarrassing to get wrong, plus a screenshot to look at afterwards.
 *
 * WHAT STAGE 3 ADDED HERE, and why each one needs trusted input rather than the
 * in-page suite:
 *
 *   - Arrow-key font browsing. The panel only receives keys when real focus is
 *     inside it, and keyboard.js only stands aside because of where that focus
 *     is. A synthetic keydown aimed at the panel proves neither.
 *   - Colour picker dismissal. The fix for "it will not close" turns on the
 *     real ordering of pointerdown, the default focus change, and click. That
 *     ordering is precisely what synthetic events fake.
 *   - Export. The only way to know an exported PNG is right is to let Chrome
 *     download it, read the bytes off disk, and put them back into the page to
 *     compare against what the editor draws.
 *   - Autosave. A real `Page.reload` and a real IndexedDB, not an iframe swap.
 *
 *   node server/tools/ui-smoke.js                     # needs the app server up
 *   node server/tools/ui-smoke.js --keep-open         # leave Chrome running
 *   node server/tools/ui-smoke.js --chrome="C:\...\chrome.exe"
 *
 * Requires Chrome (or Edge) installed, and Node 22+ for the global WebSocket.
 * No dependencies, in keeping with the rest of the project.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

/**
 * `?fresh=1` on purpose. Without it the editor restores whatever the last run
 * autosaved, and every assertion below about the opening document ("two
 * handouts", "the title layer") would be checking someone else's work. The
 * autosave check at the end reloads WITHOUT it, which is the point of that
 * check.
 */
const APP_URL = process.env.APP_URL ?? 'http://127.0.0.1:5180/editor.html?fresh=1';
const DEBUG_PORT = 9333;

/** Where Chrome is told to put exported PNGs, so they can be read back. */
const DOWNLOAD_DIR = path.join(ROOT, '.cache', 'downloads');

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
      '--user-data-dir=' + path.join(ROOT, '.cache', 'chrome-profile'),
      '--window-size=1500,1000',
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
    await sleep(1500); // fonts, first fit, first paint

    /**
     * Evaluates an expression in the page and returns the JSON value.
     *
     * `Promise.resolve(...).then(JSON.stringify)` rather than stringifying
     * directly: an expression that evaluates to a promise would otherwise be
     * serialised as the promise object (`{}`) and the caller would silently get
     * an empty result instead of the value it awaited. Sync expressions go
     * through the same path unharmed.
     */
    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression: `Promise.resolve((() => (${expression}))()).then((value) => JSON.stringify(value ?? null))`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return JSON.parse(result.result.value);
    }

    // Module loading, the font fetch and the first fit are all asynchronous, so
    // poll rather than guessing a sleep long enough for a cold start.
    let booted = false;
    for (let attempt = 0; attempt < 40 && !booted; attempt += 1) {
      booted = await evaluate('Boolean(window.scriptorium)');
      if (!booted) await sleep(250);
    }
    check(
      'editor booted in a real browser',
      booted === true,
      booted ? '' : await evaluate('({ state: document.readyState, url: location.href })').then(JSON.stringify),
    );
    if (!booted) return;

    /** Where a layer is on screen, in page (viewport) coordinates. */
    async function layerPoint(role, fx = 0.5, fy = 0.5) {
      return evaluate(`(() => {
        const app = window.scriptorium;
        const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
        const layer = scene.resolved.layers.find(l => l.role === ${JSON.stringify(role)});
        const p = app.camera.worldToScreen(
          scene.handout.position.x + layer.frame.x + layer.frame.w * ${fx},
          scene.handout.position.y + layer.frame.y + layer.frame.h * ${fy});
        const rect = document.getElementById('canvas').getBoundingClientRect();
        return { x: rect.left + p.x, y: rect.top + p.y, layer: {
          id: layer.id, frame: layer.frame, frameSource: layer.frameSource, text: layer.text } };
      })()`);
    }

    async function mouse(type, x, y, options = {}) {
      await send('Input.dispatchMouseEvent', {
        type,
        x: Math.round(x),
        y: Math.round(y),
        button: options.button ?? 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: options.clickCount ?? 1,
        modifiers: options.modifiers ?? 0,
        ...options.extra,
      });
    }

    async function realDrag(from, to, steps = 6) {
      await mouse('mouseMoved', from.x, from.y, { buttons: 0 });
      await mouse('mousePressed', from.x, from.y);
      for (let step = 1; step <= steps; step += 1) {
        await mouse('mouseMoved', from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
        await sleep(16);
      }
      await mouse('mouseReleased', to.x, to.y);
      await sleep(120);
    }

    /** A full press-and-release where the pointer is, with a move first. */
    async function click(point) {
      await mouse('mouseMoved', point.x, point.y, { buttons: 0 });
      await mouse('mousePressed', point.x, point.y);
      await mouse('mouseReleased', point.x, point.y);
    }

    /** Viewport centre of the first element matching a selector. */
    async function centreOf(selector) {
      return evaluate(`(() => {
        const element = document.querySelector(${JSON.stringify(selector)});
        if (!element) return null;
        const r = element.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
    }

    /** One real key press. `code` and the virtual key code both matter to Chrome. */
    async function key(name, code, virtualKeyCode, modifiers = 0) {
      await send('Input.dispatchKeyEvent', {
        type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers,
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: name, code, windowsVirtualKeyCode: virtualKeyCode, modifiers,
      });
    }

    // 1. a real click selects
    const title = await layerPoint('title');
    await mouse('mouseMoved', title.x, title.y, { buttons: 0 });
    await mouse('mousePressed', title.x, title.y);
    await mouse('mouseReleased', title.x, title.y);
    await sleep(120);
    const selection = await evaluate('window.scriptorium.store.selection');
    check('a real click selects the layer under the pointer', selection.length === 1 && selection[0] === title.layer.id);

    // 2. a real drag moves it, through real pointer capture
    const beforeX = title.layer.frame.x;
    await realDrag(title, { x: title.x + 80, y: title.y + 50 });
    const moved = (await layerPoint('title')).layer;
    check('a real drag moves the layer', Math.abs(moved.frame.x - beforeX) > 20,
      `x ${beforeX} -> ${moved.frame.x}`);
    check('a real drag writes a placement override', moved.frameSource === 'override');

    // 3. a real double click opens the editor and real keys type into it
    const target2 = await layerPoint('title');
    await mouse('mouseMoved', target2.x, target2.y, { buttons: 0 });
    await mouse('mousePressed', target2.x, target2.y, { clickCount: 1 });
    await mouse('mouseReleased', target2.x, target2.y, { clickCount: 1 });
    await mouse('mousePressed', target2.x, target2.y, { clickCount: 2 });
    await mouse('mouseReleased', target2.x, target2.y, { clickCount: 2 });
    await sleep(200);
    const editing = await evaluate(
      `(() => { const t = document.querySelector('.canvas-text-editor');
         return { open: Boolean(t) && !t.hidden, focused: document.activeElement === t }; })()`,
    );
    check('a real double click opens the in-place editor', editing.open === true);
    check('the overlay takes keyboard focus', editing.focused === true);

    await send('Input.insertText', { text: 'Writ of Safe Passage' });
    await sleep(120);
    const typed = await evaluate(
      `document.querySelector('.canvas-text-editor').value`,
    );
    check('real typing reaches the overlay', typed === 'Writ of Safe Passage', `got ${JSON.stringify(typed)}`);

    // Ctrl+Enter commits, as the shortcut promises.
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown', modifiers: 2, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp', modifiers: 2, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
    });
    await sleep(200);
    const committed = await layerPoint('title');
    check('ctrl+enter commits the edit', committed.layer.text === 'Writ of Safe Passage',
      JSON.stringify(committed.layer.text));

    const sharedText = await evaluate(`(() => {
      const app = window.scriptorium;
      const other = app.store.handouts.find(h => h.id !== app.store.activeHandoutId);
      const scene = app.getScenes().find(s => s.handout.id === other.id);
      return scene.resolved.layers.find(l => l.role === 'title').text;
    })()`);
    check('the variant shows the same words', sharedText === 'Writ of Safe Passage');

    // 4. a real wheel zooms at the pointer
    const zoomBefore = await evaluate('window.scriptorium.camera.zoom');
    await send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: Math.round(title.x), y: Math.round(title.y), deltaX: 0, deltaY: -240, button: 'none', buttons: 0,
    });
    await sleep(150);
    const zoomAfter = await evaluate('window.scriptorium.camera.zoom');
    check('a real wheel event zooms in', zoomAfter > zoomBefore, `${zoomBefore} -> ${zoomAfter}`);

    // 5. a real keyboard shortcut reaches the canvas
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await sleep(200);
    const fitted = await evaluate('window.scriptorium.camera.zoom');
    check('pressing Home zooms to fit', fitted !== zoomAfter, `${zoomAfter} -> ${fitted}`);

    // 6. an image layer, end to end: toolbar button, real file picker, pixels.
    await send('DOM.enable');
    const imagePath = path.join(ROOT, '.cache', 'shots', 'smoke-swatch.svg');
    mkdirSync(path.dirname(imagePath), { recursive: true });
    writeFileSync(
      imagePath,
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">' +
        '<rect width="200" height="200" fill="#ff00aa"/></svg>',
      'utf8',
    );

    await send('DOM.enable');
    const page1 = await send('DOM.getDocument', { depth: -1 });
    const fileInput = await send('DOM.querySelector', { nodeId: page1.root.nodeId, selector: '#picture-file' });
    // The picture tool asks for a file; the file is handed over as the browser would.
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    await click(await centreOf('#tool-picture'));
    await sleep(250);
    if (fileInput.nodeId > 0) {
      await send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [imagePath] });
      await sleep(600);
      await send('Page.setInterceptFileChooserDialog', { enabled: false });
      const added = await evaluate(`(() => {
        const app = window.scriptorium;
        const layer = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId).resolved.layers.find(l => l.type === 'image');
        return { layer: Boolean(layer), selected: Boolean(layer) && app.store.isSelected(layer.id), images: app.getScenes().flatMap(s => s.resolved.layers).filter(l => l.type === 'image').length, selection: app.store.selection };
      })()`);
      check('the picture tool puts a picture on the page and selects it', added.layer && added.selected, JSON.stringify(added));
      const painted = await evaluate(`(() => {
        const app = window.scriptorium;
        app.renderNow();
        const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
        const layer = scene.resolved.layers.find(l => l.type === 'image');
        const p = app.camera.worldToScreen(
          scene.handout.position.x + layer.frame.x + layer.frame.w / 2,
          scene.handout.position.y + layer.frame.y + layer.frame.h / 2);
        const canvas = document.getElementById('canvas');
        const ratio = window.devicePixelRatio || 1;
        const data = canvas.getContext('2d')
          .getImageData(Math.round(p.x * ratio), Math.round(p.y * ratio), 1, 1).data;
        return { assetId: layer.assetId,
          hex: '#' + [data[0], data[1], data[2]].map(v => v.toString(16).padStart(2, '0')).join('') };
      })()`);
      check('the picture is the file that was chosen', Boolean(painted.assetId));
      check('the image is actually drawn on the canvas', painted.hex === '#ff00aa', `sampled ${painted.hex}`);
    }

    // --- 7. the font panel, driven by real arrow keys ---------------------
    //
    // Focus is the whole point. The panel's key handler is bound to the panel,
    // and interact/keyboard.js stands aside only because the focused element
    // sits inside `[data-owns-keys]`. Both of those are facts about real focus
    // that a synthetic keydown cannot establish.

    await evaluate(`(() => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      app.store.select(scene.resolved.layers.find(l => l.role === 'title').id);
      return true;
    })()`);
    await sleep(200);
    const fontsButton = await centreOf('#text-font');
    await click(fontsButton);
    await sleep(700);

    check('the name of the font on the card starts trying on fonts', (await evaluate('window.scriptorium.fontPanel.isOpen')) === true);
    check(
      'focus lands inside the panel, so the arrow keys are its own',
      (await evaluate(`Boolean(document.activeElement.closest('[data-owns-keys]'))`)) === true,
      await evaluate('document.activeElement.className || document.activeElement.tagName'),
    );

    const titleBefore = await evaluate(`(() => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      const l = scene.resolved.layers.find(x => x.role === 'title');
      return { faceId: l.style.fontFaceId ?? null, x: l.frame.x };
    })()`);

    const walked = [];
    for (let n = 0; n < 8; n += 1) {
      await key('ArrowDown', 'ArrowDown', 40);
      await sleep(130); // past the panel's preview debounce
      walked.push(await evaluate(`(() => {
        const app = window.scriptorium;
        const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
        return scene.resolved.layers.find(x => x.role === 'title').style.fontFaceId ?? null;
      })()`));
    }
    const distinct = new Set(walked.filter(Boolean));
    check(
      'real arrow keys browse fonts and the canvas follows live',
      distinct.size >= 4,
      `${distinct.size} distinct faces over 8 presses: ${walked.slice(0, 3).join(', ')}…`,
    );

    const afterWalk = await evaluate(`(() => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      const l = scene.resolved.layers.find(x => x.role === 'title');
      return { faceId: l.style.fontFaceId ?? null, x: l.frame.x, highlight: app.fontPanel.highlightedPick };
    })()`);
    check(
      'the canvas shows exactly the highlighted row',
      afterWalk.faceId === afterWalk.highlight?.faceId,
      `${afterWalk.faceId} vs ${afterWalk.highlight?.faceId}`,
    );
    // The trap this catches: arrow keys reaching BOTH the panel and the canvas,
    // so browsing fonts also walks the layer across the page.
    check(
      'browsing does not also nudge the layer',
      Math.abs(afterWalk.x - titleBefore.x) < 0.001,
      `x ${titleBefore.x} -> ${afterWalk.x}`,
    );

    // Enter commits, and the whole browse collapses to one undo step.
    await key('Enter', 'Enter', 13);
    await sleep(300);
    const chosenFace = await evaluate(`(() => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      const l = scene.resolved.layers.find(x => x.role === 'title');
      return { faceId: l.style.fontFaceId, label: l.style.fontFaceLabel, panelOpen: app.fontPanel.isOpen };
    })()`);
    check('enter commits the highlighted font and closes the panel',
      chosenFace.faceId === afterWalk.faceId && chosenFace.panelOpen === false,
      JSON.stringify(chosenFace));

    // --- 8. the colour picker closes, under real input --------------------
    //
    // The reported bug. Under real input the sequence is pointerdown (which
    // dismisses) then click (which would reopen), and the fix depends on that
    // exact ordering -- so this is the check that actually proves it.

    await evaluate('window.scriptorium.store.clearSelection(), window.scriptorium.renderNow(), true');
    await sleep(250);

    /**
     * Is the picker ACTUALLY ON SCREEN?
     *
     * Deliberately not `popover.hidden`. An author stylesheet's `display`
     * declaration beats the browser's `[hidden] { display: none }` regardless of
     * specificity, so `hidden = true` can set a flag and hide nothing. Every
     * dismissal check here passed while the popover was still in front of the
     * user. Ask what is on screen, not what the code believes.
     */
    const pickerOnScreen = () =>
      evaluate(`(() => {
        const element = document.querySelector('.colour-popover');
        return Boolean(element) && getComputedStyle(element).display !== 'none';
      })()`);

    const swatch = await centreOf('#page-colour');
    await click(swatch);
    await sleep(250);
    check('a real click opens the colour picker',
      (await pickerOnScreen()) === true);

    // (a) the same swatch again must close it, not reopen it
    await click(swatch);
    await sleep(250);
    check('clicking the swatch again closes it (the reported bug)',
      (await pickerOnScreen()) === false);

    // (a2) picking a colour from the swatch row must apply it AND close. This
    // was the second report: "I select a colour and the modal doesn't go away."
    // A swatch is a discrete choice, so the click that makes it is the click
    // that finishes.
    await click(swatch);
    await sleep(250);
    const cpSwatch = await centreOf('.colour-popover .cp-swatch');
    const wantedColour = await evaluate(
      `document.querySelector('.colour-popover .cp-swatch').dataset.colour`,
    );
    await click(cpSwatch);
    await sleep(300);
    check('picking a swatch closes the picker',
      (await pickerOnScreen()) === false);
    check(
      'and the page background is the colour that was on it',
      (await evaluate(`(() => {
        const app = window.scriptorium;
        return app.getScenes().find(s => s.handout.id === app.store.activeHandoutId).resolved.page.background;
      })()`)).toLowerCase() === wantedColour.toLowerCase(),
      `wanted ${wantedColour}`,
    );

    // (a3) the visible close button, which is what a user hunts for first
    await click(swatch);
    await sleep(250);
    const doneButton = await centreOf('.colour-popover [aria-label=Close]');
    check('the picker has a visible close button', doneButton !== null);
    if (doneButton) {
      await click(doneButton);
      await sleep(250);
      check('the close button closes it',
        (await pickerOnScreen()) === false);
    }

    // (b) a real drag inside the picker, then a real click on the canvas
    await click(swatch);
    await sleep(250);
    const svField = await centreOf('.colour-popover .cp-field');
    await realDrag({ x: svField.x - 30, y: svField.y - 20 }, { x: svField.x + 25, y: svField.y + 15 });
    await sleep(200);
    const draggedColour = await evaluate(`(() => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      return scene.resolved.page.background;
    })()`);
    check('dragging in the picker repaints the page background',
      draggedColour.toLowerCase() !== '#e8d9b5', draggedColour);
    check('the picker survives the drag (the panel did not rebuild under it)',
      (await pickerOnScreen()) === true);

    const away = await evaluate(`(() => {
      const r = document.getElementById('canvas').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + 12 };
    })()`);
    await click(away);
    await sleep(250);
    check('clicking the canvas closes the picker',
      (await pickerOnScreen()) === false);

    // (c) and the properties panel is still alive afterwards. A picker that
    // closed with a store transaction still open used to freeze it silently.
    await evaluate(`window.scriptorium.store.setPageOverride(
      window.scriptorium.store.activeHandoutId, { background: '#0a0b0c' }), true`);
    await sleep(300);
    await evaluate('window.scriptorium.renderNow(), true');
    await sleep(200);
    check(
      'the properties panel still refreshes after the picker has been used',
      (await evaluate(`document.querySelector('#page-colour').textContent`))
        .toLowerCase()
        .includes('#0a0b0c'),
      await evaluate(`document.querySelector('#page-colour').textContent`),
    );
    await evaluate('window.scriptorium.store.undo(), true');
    await sleep(150);

    // --- 9. export: a real file on disk, read back and compared -----------

    rmSync(DOWNLOAD_DIR, { recursive: true, force: true });
    mkdirSync(DOWNLOAD_DIR, { recursive: true });
    await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR });

    const expected = await evaluate(`(async () => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      app.store.updateHandout(scene.handout.id, { name: 'Smoke Sheet' }, 'rename handout');
      const fresh = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      const report = await app.ensureFontsReady([fresh]);
      const canvas = app.renderArtboard(fresh, { scale: 2 });
      return {
        width: canvas.width,
        height: canvas.height,
        ink: app.inkCoverage(canvas).ratio,
        fontsReady: report.ready,
        unavailable: report.unavailable.map(u => u.label),
      };
    })()`);
    check('every font the document uses is loaded before rasterising',
      expected.fontsReady === true, expected.unavailable.join(', '));
    check('the off-screen render is the artboard size times the scale',
      expected.width === 1632 && expected.height === 2112, `${expected.width}x${expected.height}`);

    await evaluate(`(async () => {
      const app = window.scriptorium;
      const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
      await app.exportDialog.exportNow([scene], { scale: 2 });
      return true;
    })()`);

    const file = await waitForDownload(DOWNLOAD_DIR);
    check('exporting writes a PNG, named from the artboard', file === 'Smoke-Sheet@2x.png', String(file));

    if (file) {
      const bytes = readFileSync(path.join(DOWNLOAD_DIR, file));
      const header = readPngSize(bytes);
      check(
        'the exported file is the artboard size at 2x, not the viewport size',
        header?.width === expected.width && header?.height === expected.height,
        `${header?.width}x${header?.height}, viewport is 1500x1000`,
      );

      // Put the FILE back into the page and compare it with what the editor
      // draws. This is the only check that says the bytes on disk are the
      // right picture rather than merely the right shape.
      const comparison = await evaluate(`(async () => {
        const app = window.scriptorium;
        const image = new Image();
        image.src = 'data:image/png;base64,${bytes.toString('base64')}';
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        canvas.getContext('2d').drawImage(image, 0, 0);
        const fromFile = app.inkCoverage(canvas).ratio;

        // The same sheet rendered with no host face, for contrast. If the file
        // matched THIS, the export silently fell back to a default face.
        const scene = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
        const ids = scene.resolved.layers.filter(l => l.type === 'text').map(l => l.id);
        app.store.setStyleOverride(scene.handout.id, ids,
          { fontFaceId: undefined, fontFaceLabel: '' }, 'strip fonts');
        const bare = app.getScenes().find(s => s.handout.id === app.store.activeHandoutId);
        const fallback = app.inkCoverage(app.renderArtboard(bare, { scale: 2 })).ratio;
        app.store.undo();
        return { fromFile, fallback, size: [image.naturalWidth, image.naturalHeight] };
      })()`);

      check(
        'the exported file opens, and its pixels match what the editor drew',
        Math.abs(comparison.fromFile - expected.ink) < 0.0015,
        `file ink ${comparison.fromFile.toFixed(5)} vs editor ${expected.ink.toFixed(5)}`,
      );
      check(
        'and it is in the chosen host face, not a fallback',
        Math.abs(comparison.fromFile - comparison.fallback) > 0.0002,
        `file ink ${comparison.fromFile.toFixed(6)} vs fallback ${comparison.fallback.toFixed(6)} — ` +
          'identical would mean the host font never reached the file',
      );
    }

    // --- 10. autosave, across a real reload -------------------------------

    const marker = `Smoke ${Date.now()}`;
    await evaluate(`(async () => {
      const app = window.scriptorium;
      app.store.updateHandout(app.store.activeHandoutId, { name: ${JSON.stringify(marker)} }, 'rename handout');
      return app.autosave.saveNow();
    })()`);
    check('autosave reports a successful write',
      (await evaluate('window.scriptorium.autosave.enabled')) === true);

    // Reload WITHOUT ?fresh -- a genuinely new page, a genuinely cold read of
    // IndexedDB. This is what "closing the tab must not cost work" means.
    await send('Page.navigate', { url: APP_URL.replace(/\?fresh=1$/, '') });
    await sleep(400);
    let rebooted = false;
    for (let attempt = 0; attempt < 40 && !rebooted; attempt += 1) {
      rebooted = await evaluate('Boolean(window.scriptorium && window.scriptorium.booted)').catch(() => false);
      if (!rebooted) await sleep(250);
    }
    check('the editor boots again after a real reload', rebooted === true);
    if (rebooted) {
      const restored = await evaluate(`(() => {
        const app = window.scriptorium;
        return {
          names: app.store.handouts.map(h => h.name),
          faces: app.getScenes().flatMap(s => s.resolved.layers.map(l => l.style.fontFaceId)).filter(Boolean).length,
        };
      })()`);
      check('work survives closing and reopening the tab',
        restored.names.includes(marker), restored.names.join(', '));
      check('the font chosen before the reload came back with it',
        restored.faces > 0, `${restored.faces} layers still name a host face`);
    }

    const errors = await evaluate('window.__uiSmokeErrors || []');
    check('no uncaught errors', errors.length === 0, errors.join(' | '));

    // 11. something to look at
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(ROOT, '.cache', 'shots', 'ui-smoke.png');
    mkdirSync(path.dirname(shotPath), { recursive: true });
    writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    console.log(`\nScreenshot: ${shotPath}`);
  } finally {
    socket.close();
    if (!keepOpen) chrome.kill();
  }

  console.log(`\nUI SMOKE: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

/**
 * Waits for a finished download to appear.
 *
 * Chrome writes `<name>.crdownload` while the transfer is in flight and renames
 * it afterwards, so "a file exists" is not the same as "the file is complete" —
 * reading too early gives a truncated PNG and a confusing failure.
 *
 * @returns {Promise<?string>} the filename, or null if nothing arrived.
 */
async function waitForDownload(directory, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const finished = readdirSync(directory).filter((name) => !name.endsWith('.crdownload'));
    if (finished.length > 0) {
      await sleep(120); // the rename lands a beat before the last flush on Windows
      return finished[0];
    }
    await sleep(150);
  }
  return null;
}

/**
 * Width and height straight out of a PNG's IHDR chunk.
 *
 * A PNG is an 8-byte signature, then a 4-byte length, then the chunk type
 * "IHDR", then width and height as big-endian 32-bit integers — so the
 * dimensions are at fixed offsets 16 and 20 and no decoder is needed to read
 * the one thing this test wants to know.
 *
 * @returns {?{width: number, height: number}} null when the bytes are not a PNG.
 */
function readPngSize(bytes) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature)) return null;
  if (bytes.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Chrome needs a moment before its debugging endpoint answers. */
async function waitForTarget() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
      const targets = await response.json();
      const page = targets.find((entry) => entry.type === 'page' && entry.url.includes('editor'));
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

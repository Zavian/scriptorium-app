/**
 * shell.js -- what the tools share, in a real Chrome: the frame round the picture, groups,
 * projects, wear and shadows in Handouts, and the same frame and groups in Diorama.
 *
 *   node tests/shell.js            with a server up; APP_ORIGIN and SHELL_CACHE say where
 *
 * It asks what can be seen (`checkVisibility`, pixels), not what the code set. Its pictures
 * are in <cache>/shots.
 */

import { spawn } from 'node:child_process';
import { existsSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const DEBUG_PORT = 9337;
const CACHE_DIR = process.env.SHELL_CACHE ?? path.join(ROOT, '.cache');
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

// --- page-side checks, shared by both workspaces ---------------------------
//
// Page-side code lives in template literals: its comments are plain words,
// never backticks (CLAUDE.md, the stage 3 traps).

/** The frame round the picture, asked of whichever page is loaded. */
const FRAME_SHAPE = `(() => {
  const shown = (node) => Boolean(node) && node.checkVisibility();
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const wide = innerWidth, high = innerHeight;
  const floating = [...document.querySelectorAll('.floating')].filter(shown);
  const over = [];
  floating.forEach((one, i) => floating.slice(i + 1).forEach((other) => {
    const a = one.getBoundingClientRect(), b = other.getBoundingClientRect();
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) over.push((one.id || one.className) + ' / ' + (other.id || other.className));
  }));
  const out = floating.filter((node) => { const r = node.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.right > wide + 1 || r.bottom > high + 1; }).map((node) => node.id || node.className);
  const canvas = box('#canvas');
  return {
    canvasIsWindow: canvas.width === wide && canvas.height === high,
    nameLeft: box('.top-left').left < wide / 4,
    mainRight: box('.top-right').right > wide * 0.75,
    toolsMiddle: Math.abs((box('.tool-bar').left + box('.tool-bar').right) / 2 - wide / 2) < 3 && box('.tool-bar').top > high * 0.75,
    tools: [...document.querySelectorAll('.tool-bar .tool')].map((node) => node.id),
    named: [...document.querySelectorAll('.tool-bar .tool, .top-right button, .top-left button')].every((node) => (node.getAttribute('aria-label') || node.textContent).trim()),
    drawn: [...document.querySelectorAll('.tool-bar .tool')].every((node) => { const r = node.querySelector('svg')?.getBoundingClientRect(); return r && r.width > 8 && r.height > 8; }),
    sheets: [...document.styleSheets].map((sheet) => (sheet.href || '').replace(/^.*[/]css[/]/, '')).filter(Boolean),
    over, out,
  };
})()`;

/** Presses the tab of a panel at the right. */
const clickTab = (id) => `(document.getElementById('tab-${id}').click(), window.scriptorium?.renderNow(), true)`;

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
      '--no-sandbox', // an agent sandbox runs as root with no user namespaces to drop into
      '--force-device-scale-factor=1',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(CACHE_DIR, 'chrome-profile-shell')}`,
      '--window-size=1500,950',
      `${ORIGIN}/editor.html?fresh=1`,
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return JSON.parse(result.result.value);
  }

  async function waitFor(expression, { tries = 80, every = 250 } = {}) {
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (await evaluate(expression)) return true;
      await sleep(every);
    }
    return false;
  }

  async function screenshot(name) {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(SHOTS_DIR, name), Buffer.from(shot.data, 'base64'));
  }

  async function open(pathAndQuery, readyExpression) {
    await send('Page.navigate', { url: `${ORIGIN}${pathAndQuery}` });
    await sleep(300);
    return waitFor(readyExpression);
  }

  /** Real mouse input, for the things synthetic events cannot prove (pointer capture). */
  async function drag(from, to, { steps = 8, modifiers = 0 } = {}) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1, modifiers });
    for (let i = 1; i <= steps; i += 1) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, modifiers });
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1, modifiers });
  }

  try {
    await send('Runtime.enable');
    await send('Page.enable');
    // Pin the viewport: --window-size is the outer window and a container's
    // headless Chrome can hand the page a much shorter one (blend-smoke.js).
    await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });

    const context = { evaluate, waitFor, screenshot, open, drag, send, sleep, check, section, FRAME_SHAPE, clickTab };
    for (const run of SECTIONS) await run(context);
  } finally {
    if (!keepOpen) chrome.kill();
    socket.close();
  }
}

// --- the sections ------------------------------------------------------------
// Each is a function of the shared context, in the order they run. Later
// sections may rely on the page an earlier one left open, and say so.

const SECTIONS = [];

/** The frame, which both pages must pass alike. */
async function checkFrame({ evaluate, check }, tools) {
  const shape = await evaluate(FRAME_SHAPE);
  check('the picture is the whole window', shape.canvasIsWindow);
  check('name at the top left, main button at the top right, tools in the middle at the foot', shape.nameLeft && shape.mainRight && shape.toolsMiddle);
  check('the tools are the ones it should have', shape.tools.join() === tools.join(), shape.tools.join(', '));
  check('every button has a name and every tool a drawing', shape.named && shape.drawn);
  check('it is dressed by the shared ui.css', shape.sheets[0] === 'ui.css' && !shape.sheets.some((name) => /^(app|editor|panels|shell)[.]css/.test(name)), shape.sheets.join(', '));
  check('no panel lies over another or off the window', !shape.over.length && !shape.out.length, [...shape.over, ...shape.out].join(' ; '));
}

/** 1. Handouts sits in the shared frame. */
SECTIONS.push(async ({ evaluate, waitFor, screenshot, check, section, clickTab, drag }) => {
  section('1. Handouts is in the shared frame');
  const booted = await waitFor('Boolean(window.scriptorium && window.scriptorium.booted)');
  check('editor booted', booted);
  if (!booted) return;
  await evaluate('window.scriptorium.renderNow(), true');
  await checkFrame({ evaluate, check }, ['tool-select', 'tool-text', 'tool-picture', 'tool-paper', 'tool-wear', 'tool-newpage']);

  const seen = () => evaluate(`['page-shape', 'text-font', 'panel-fonts', 'characters', 'panel-layers', 'panel-pages', 'side-writing'].filter((id) => document.getElementById(id)?.checkVisibility()).join()`);
  check('with nothing selected the card is about the page, and the layers are there', (await seen()) === 'page-shape,panel-layers', await seen());
  await evaluate(`(() => { const app = window.scriptorium; app.store.select([app.getScenes()[0].resolved.layers.find((l) => l.role === 'title').id]); app.renderNow(); return true; })()`);
  check('with a text selected the card is about the text, and its fonts are there', (await seen()) === 'text-font,panel-fonts,panel-layers,side-writing', await seen());
  const shape = await evaluate(FRAME_SHAPE);
  check('...and still nothing lies over anything else', !shape.over.length && !shape.out.length, [...shape.over, ...shape.out].join(' ; '));
  await evaluate(clickTab('characters'));
  await evaluate(clickTab('pages'));
  check('the two panels at the right change tabs on their own', (await seen()) === 'text-font,characters,panel-pages,side-writing', await seen());
  await evaluate(clickTab('fonts'));
  await evaluate(clickTab('layers'));
  await screenshot('shell-editor.png');
});

/** 2. Strength and Blend. */
SECTIONS.push(async ({ evaluate, check, section, sleep }) => {
  section('2. Strength and Blend');
  const result = await evaluate(`(async () => {
    const app = window.scriptorium;
    const layer = app.getScenes()[0].resolved.layers.find((entry) => entry.type === 'text');
    app.store.select([layer.id]);
    app.renderNow();
    const blend = document.getElementById('layer-blend');
    const strength = document.getElementById('layer-opacity');
    const select = blend.querySelector('select') ?? blend;
    const range = strength.querySelector('input[type=range]') ?? strength;
    const shown = select.checkVisibility() && range.checkVisibility();
    select.value = 'multiply';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const before = app.store.undoLabel;
    for (const value of ['80', '60', '50']) { range.value = value; range.dispatchEvent(new Event('input', { bubbles: true })); }
    range.dispatchEvent(new Event('change', { bubbles: true }));
    app.renderNow();
    const now = () => app.getScenes()[0].resolved.layers.find((entry) => entry.id === layer.id).style;
    const after = { ...now() };
    app.store.undo();
    app.renderNow();
    const once = { ...now() };
    app.store.undo();
    app.renderNow();
    const twice = { ...now() };
    const sameNode = document.getElementById('layer-blend') === blend;
    app.store.clearSelection();
    app.renderNow();
    return { shown, sameNode, before, blend: after.blendMode, opacity: after.opacity, once: [once.blendMode, once.opacity], twice: [twice.blendMode, twice.opacity], goneWhenEmpty: !select.checkVisibility() };
  })()`);
  check('both are on the card', result.shown);
  check('choosing a blend sets it on the selected layer', result.blend === 'multiply', result.blend);
  check('the strength slider sets the strength', result.opacity === 0.5, String(result.opacity));
  check('the card is updated in place, not rebuilt (scrolling over the blends depends on it)', result.sameNode);
  check('a whole drag of the slider is one undo step, and so is the blend', result.once.join() === 'multiply,1' && result.twice.join() === 'normal,1', JSON.stringify(result));
  check('with nothing selected they are not in the way', result.goneWhenEmpty);
  await sleep(50);
});

/** 3. The inks on the card are the picker's saved colours. */
SECTIONS.push(async ({ evaluate, check, section }) => {
  section('3. the inks on the card');
  const result = await evaluate(`(async () => {
    const app = window.scriptorium;
    await app.loadPrefs();
    const text = app.getScenes()[0].resolved.layers.find((entry) => entry.type === 'text');
    app.store.select([text.id]);
    app.renderNow();
    const inks = () => [...document.querySelectorAll('.inks .cp-swatch')];
    const shown = inks().filter((node) => node.checkVisibility()).map((node) => node.dataset.colour);
    const wanted = inks().at(-1).dataset.colour;
    inks().at(-1).click();
    app.renderNow();
    const colour = app.getScenes()[0].resolved.layers.find((entry) => entry.id === text.id).style.colour;
    const marked = inks().filter((node) => node.classList.contains('is-on')).map((node) => node.dataset.colour);
    app.store.undo();
    app.store.clearSelection();
    app.renderNow();
    return { shown, saved: app.prefs().savedSwatches.slice(0, 4), wanted, colour, marked };
  })()`);
  check('they are the first four saved colours', result.shown.length === 4 && result.shown.join() === result.saved.join(), result.shown.join());
  check('clicking one colours the selected text, and marks it', result.colour === result.wanted && result.marked.join() === result.wanted, JSON.stringify(result));
});

/** 4. Groups in the handout editor. */
SECTIONS.push(async ({ evaluate, check, section, screenshot }) => {
  section('4. layer groups in the handout editor');
  const result = await evaluate(`(async () => {
    const app = window.scriptorium;
    const hid = app.store.activeHandoutId;
    const layers = app.getScenes().find((s) => s.handout.id === hid).resolved.layers; // bottom-first
    const [a, b] = [layers[0], layers[2]]; // deliberately NOT neighbours
    app.store.select([a.id, b.id]);
    const undoBefore = app.store.undoLabel;
    const group = app.actions.groupSelection();
    app.renderNow();
    const header = document.querySelector('#panel-layers .group-row[data-group-id="' + group.id + '"]');
    // Asked NOW: the undo/redo below rebuilds the panel and detaches this node.
    const headerShown = Boolean(header && header.checkVisibility());
    const rows = [...document.querySelectorAll('#panel-layers .layer-row')];
    const headerIndex = rows.indexOf(header);
    const memberRows = rows.slice(headerIndex + 1, headerIndex + 3).map((row) => row.dataset.blockId);
    const order = app.getScenes().find((s) => s.handout.id === hid).resolved.layers.map((l) => l.id);
    const contiguous = Math.abs(order.indexOf(a.id) - order.indexOf(b.id)) === 1;
    const oneStep = (() => { app.store.undo(); app.renderNow(); const gone = app.store.groupsOf(hid).length === 0; app.store.redo(); app.renderNow(); return gone; })();

    // Colour: from the closed palette only.
    const chip = document.querySelector('#panel-layers .group-row[data-group-id="' + group.id + '"] .group-chip');
    chip.click();
    const swatches = [...document.querySelectorAll('#panel-layers .group-colour')].map((b) => b.dataset.colour);
    const hasHexInput = Boolean(document.querySelector('#panel-layers .group-colour-row input'));
    document.querySelector('#panel-layers .group-colour[data-colour="green"]').click();
    app.renderNow();
    const colour = app.store.groupsOf(hid)[0].colour;
    const edge = getComputedStyle(document.querySelector('#panel-layers .group-row')).getPropertyValue('--group-colour').trim();
    app.store.updateGroup(hid, group.id, { colour: '#ff00ff' });
    const refusedHex = app.store.groupsOf(hid)[0].colour === 'green';

    // Collapse is not an undo step.
    const labelBefore = app.store.undoLabel;
    document.querySelector('#panel-layers .group-row .group-twisty').click();
    app.renderNow();
    const collapsedRows = document.querySelectorAll('#panel-layers .layer-row.in-group').length;
    const collapseNotUndoable = app.store.undoLabel === labelBefore;
    document.querySelector('#panel-layers .group-row .group-twisty').click();
    app.renderNow();

    // Isolate: a view. Non-members leave the canvas, the export does not change.
    app.actions.toggleIsolateGroup(group.id);
    app.renderNow();
    const view = app.viewScenes().find((s) => s.handout.id === hid).resolved.layers;
    const viewHidden = view.filter((l) => l.hidden).map((l) => l.id).sort();
    const raw = app.getScenes().find((s) => s.handout.id === hid).resolved.layers;
    const rawUntouched = raw.every((l) => !l.hidden);
    const banner = document.getElementById('isolate-banner').checkVisibility();
    const undoUnchanged = app.store.undoLabel === labelBefore;
    app.actions.dismiss();
    app.renderNow();
    const leftByEscape = !document.getElementById('isolate-banner').checkVisibility();

    return {
      group: Boolean(group), headerShown, memberRows, ids: [a.id, b.id], headerFound: Boolean(header),
      membersUnderHeader: memberRows.includes(a.id) && memberRows.includes(b.id),
      contiguous, oneStep, swatches, hasHexInput, colour, edge, refusedHex,
      collapsedRows, collapseNotUndoable,
      viewHidden, expectedHidden: raw.filter((l) => l.id !== a.id && l.id !== b.id).map((l) => l.id).sort(),
      rawUntouched, banner, undoUnchanged, leftByEscape,
    };
  })()`);
  check('Ctrl+G makes a group of the selection', result.group);
  check('its header is in the Layers tab, with its two layers under it', result.headerShown && result.membersUnderHeader, JSON.stringify([result.headerFound, result.headerShown, result.memberRows, result.ids]));
  check('two layers that were NOT neighbours are contiguous in the stack afterwards', result.contiguous);
  check('making a group is ONE undo step, stack order included', result.oneStep);
  check(
    'the colour row is the closed palette: none + seven named colours',
    result.swatches.join(',') === 'none,red,orange,yellow,green,blue,violet,grey',
    result.swatches.join(','),
  );
  check('and there is no hex field or picker on it', !result.hasHexInput);
  check('picking Green labels the group green', result.colour === 'green', result.colour);
  const channels = [1, 3, 5].map((at) => parseInt(result.edge.slice(at, at + 2), 16));
  check('the header is marked green', channels[1] > channels[0] && channels[1] > channels[2], result.edge);
  check('a colour off the palette is refused by the store, not just the UI', result.refusedHex);
  check('collapsing hides the member rows', result.collapsedRows === 0, String(result.collapsedRows));
  check('...and is not an undo step', result.collapseNotUndoable);
  check(
    'isolating takes exactly the non-members off the canvas',
    JSON.stringify(result.viewHidden) === JSON.stringify(result.expectedHidden),
    result.viewHidden.join(','),
  );
  check('...without touching the document the exporter reads', result.rawUntouched);
  check('...says so on the canvas', result.banner);
  check('...and is a view: no undo entry', result.undoUnchanged);
  check('Escape leaves isolate before it touches the selection', result.leftByEscape);
  await evaluate('window.scriptorium.renderNow(), true');
  await screenshot('shell-groups-editor.png');
});

/** 4b. Multi-select in the handout layer list, Photoshop's rules (decision 44). */
SECTIONS.push(async ({ evaluate, check, section }) => {
  section('4b. selecting several layers in the list: Ctrl toggles, Shift takes a range');
  const result = await evaluate(`(() => {
    const app = window.scriptorium;
    app.store.clearSelection();
    // Ungroup everything first so the rows are plain and in stack order.
    for (const group of [...app.store.groupsOf(app.store.activeHandoutId)]) app.store.ungroup(app.store.activeHandoutId, group.id);
    app.renderNow();
    const rows = () => [...document.querySelectorAll('#panel-layers .layer-row:not(.group-row)')];
    const click = (row, mods = {}) => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, ...mods })); app.renderNow(); };
    const ids = rows().map((r) => r.dataset.blockId);
    click(rows()[0]);
    const one = [...app.store.selection];
    click(rows()[2], { shiftKey: true });
    const range = [...app.store.selection].sort();
    click(rows()[1], { ctrlKey: true });
    const toggledOut = [...app.store.selection].sort();
    click(rows()[1], { ctrlKey: true });
    const toggledIn = app.store.selection.length;
    const shown = document.querySelectorAll('#panel-layers .layer-row.is-selected').length;
    const before = app.store.undoLabel;
    app.actions.groupSelection();
    app.renderNow();
    const groups = app.store.groupsOf(app.store.activeHandoutId);
    const grouped = groups.length === 1 ? groups[0].members.length : 0;
    app.store.undo();
    app.renderNow();
    return {
      one, ids, range, expectedRange: ids.slice(0, 3).sort(), toggledOut, toggledIn, shown, grouped,
      undoneTo: app.store.undoLabel === before,
    };
  })()`);
  check('a plain click selects one layer', result.one.length === 1 && result.one[0] === result.ids[0]);
  check('Shift+click selects everything between, inclusive', JSON.stringify(result.range) === JSON.stringify(result.expectedRange), result.range.join(','));
  check('Ctrl+click takes one out of the set...', result.toggledOut.length === 2);
  check('...and puts it back', result.toggledIn === 3);
  check('every selected row is drawn selected', result.shown === 3, String(result.shown));
  check('Ctrl+G then groups all three', result.grouped === 3, String(result.grouped));
  check('and one Ctrl+Z undoes the grouping', result.undoneTo);
});

/** 5. Resizing the page by its handles. */
SECTIONS.push(async ({ evaluate, drag, check, section, sleep, screenshot }) => {
  section('5. resizing a handout by its own handles');
  const setup = await evaluate(`(() => {
    const app = window.scriptorium;
    app.store.clearSelection();
    app.actions.zoomToHandout();
    app.renderNow();
    const scene = app.getScenes().find((s) => s.handout.id === app.store.activeHandoutId);
    const h = scene.handout;
    const rect = document.getElementById('canvas').getBoundingClientRect();
    const at = (fx, fy) => {
      const p = app.camera.worldToScreen(h.position.x + h.size.width * fx, h.position.y + h.size.height * fy);
      return { x: rect.left + p.x, y: rect.top + p.y, cx: p.x, cy: p.y };
    };
    const world = (s) => s.resolved.layers.map((l) => ({ id: l.id, x: s.handout.position.x + l.frame.x, y: s.handout.position.y + l.frame.y, w: l.frame.w }));
    // Is a page handle DRAWN? Read the pixel at the west handle's centre, with
    // nothing selected and then with a layer selected.
    const px = (pt) => { const d = document.getElementById('canvas').getContext('2d').getImageData(Math.round(pt.cx), Math.round(pt.cy) - 4, 1, 1).data; return d[0] + d[1] + d[2]; };
    const west = at(0, 0.5);
    const drawnEmpty = px(west);
    app.store.select([scene.resolved.layers[1].id]);
    app.renderNow();
    const drawnSelected = px(west);
    app.store.clearSelection();
    app.renderNow();
    return {
      zoom: app.camera.zoom, size: { ...h.size }, position: { ...h.position },
      west, east: at(1, 0.5), layers: world(scene), drawnEmpty, drawnSelected,
      undo: app.store.undoLabel,
    };
  })()`);
  check(
    'the page handles are drawn when nothing is selected, and not when a layer is',
    // The handle's dark fill over a pale page: a big difference either way round.
    Math.abs(setup.drawnEmpty - setup.drawnSelected) > 150,
    `${setup.drawnEmpty} vs ${setup.drawnSelected}`,
  );

  // Stay put: drag the WEST edge out by 80 screen px.
  await drag({ x: setup.west.x, y: setup.west.y }, { x: setup.west.x - 80, y: setup.west.y });
  await sleep(100);
  const afterWest = await evaluate(`(() => {
    const app = window.scriptorium;
    app.renderNow();
    const s = app.getScenes().find((e) => e.handout.id === app.store.activeHandoutId);
    return {
      size: { ...s.handout.size }, position: { ...s.handout.position },
      layers: s.resolved.layers.map((l) => ({ id: l.id, x: s.handout.position.x + l.frame.x, y: s.handout.position.y + l.frame.y, w: l.frame.w })),
      undo: app.store.undoLabel,
    };
  })()`);
  const grew = afterWest.size.width - setup.size.width;
  const expected = 80 / setup.zoom;
  check('dragging the west handle out widens the page by the drag', Math.abs(grew - expected) <= 2, `${grew} vs ${expected.toFixed(1)}`);
  check('...and moves its left edge, not its right', Math.abs(afterWest.position.x + afterWest.size.width - (setup.position.x + setup.size.width)) <= 1);
  const stayed = afterWest.layers.every((l) => {
    const before = setup.layers.find((b) => b.id === l.id);
    return Math.abs(l.x - before.x) <= 1 && Math.abs(l.y - before.y) <= 1 && Math.abs(l.w - before.w) <= 1;
  });
  check('every layer STAYS where it was on the canvas (the default)', stayed, JSON.stringify(afterWest.layers.slice(0, 2)));
  check('the drag is one undo step', afterWest.undo === 'resize handout', afterWest.undo);
  const undone = await evaluate(`(() => {
    const app = window.scriptorium;
    app.store.undo();
    app.renderNow();
    const h = app.store.activeHandout;
    return { size: { ...h.size }, frames: Object.keys(h.frames).length };
  })()`);
  check('one Ctrl+Z puts the page and every layer back', undone.size.width === setup.size.width, JSON.stringify(undone));

  // Alt: drag the EAST edge out by 100 screen px -- the layers scale with the page.
  await drag({ x: setup.east.x, y: setup.east.y }, { x: setup.east.x + 100, y: setup.east.y }, { modifiers: 1 });
  await sleep(100);
  const afterAlt = await evaluate(`(() => {
    const app = window.scriptorium;
    app.renderNow();
    const s = app.getScenes().find((e) => e.handout.id === app.store.activeHandoutId);
    return {
      size: { ...s.handout.size }, position: { ...s.handout.position },
      layers: s.resolved.layers.map((l) => ({ id: l.id, fx: l.frame.x, w: l.frame.w })),
    };
  })()`);
  const sx = afterAlt.size.width / setup.size.width;
  check('Alt + the east handle widens the page and does NOT move the sheet', sx > 1.05 && afterAlt.position.x === setup.position.x, `scale ${sx.toFixed(3)}`);
  const scaled = afterAlt.layers.every((l) => {
    const before = setup.layers.find((b) => b.id === l.id);
    const fx0 = before.x - setup.position.x;
    return Math.abs(l.fx - fx0 * sx) <= 2 && Math.abs(l.w - before.w * sx) <= 2;
  });
  check('...and with Alt every layer scales with it, position and width', scaled, JSON.stringify(afterAlt.layers.slice(0, 2)));
  await evaluate('window.scriptorium.store.undo(), window.scriptorium.renderNow(), true');
  await screenshot('shell-page-handles.png');
});

/** 6. Projects: the level above the handout, and the migration into it. */
SECTIONS.push(async ({ evaluate, open, check, section, screenshot }) => {
  section('6. projects: migration from the single autosave, then new / switch / rename / delete');
  const MARKER = 'Legacy project ' + Date.now();

  // Make this browser look like it did BEFORE projects existed: one bundle under
  // the old 'autosave' key and no index. The bundle is the editor's own, renamed.
  const seeded = await evaluate(`(async () => {
    const app = window.scriptorium;
    const idb = await import('/js/storage/idb.js');
    app.store.renameDocument(${JSON.stringify(MARKER)});
    const bundle = await app.buildProject();
    await idb.idbSet(idb.STORE_DOCUMENTS, 'autosave', bundle);
    await idb.idbDelete(idb.STORE_DOCUMENTS, 'projects.index');
    for (const key of await idb.idbKeys(idb.STORE_DOCUMENTS)) {
      if (String(key).startsWith('project:')) await idb.idbDelete(idb.STORE_DOCUMENTS, key);
    }
    return { id: bundle.document.id, handouts: bundle.document.handouts.length };
  })()`);

  const booted = await open('/editor.html', 'Boolean(window.scriptorium && window.scriptorium.booted)');
  check('the editor boots on a browser holding only the old single autosave', booted);
  const migrated = await evaluate(`(async () => {
    const app = window.scriptorium;
    const idb = await import('/js/storage/idb.js');
    const index = await app.readProjectIndex();
    const legacyKept = Boolean(await idb.idbGet(idb.STORE_DOCUMENTS, 'autosave', null));
    return {
      name: app.store.document.name, id: app.store.document.id,
      handouts: app.store.handouts.length, index, legacyKept,
      ...(await (async () => {
        document.getElementById('menu-projects').click();
        for (let i = 0; i < 40 && !document.querySelector('.project-row'); i += 1) await new Promise((r) => setTimeout(r, 50));
        const menu = [...document.querySelectorAll('.project-row')].filter((row) => row.checkVisibility()).map((row) => row.querySelector('.layer-name').textContent);
        document.querySelector('#projects-window [aria-label=Close]').click();
        return { menu, shown: document.getElementById('open-name').textContent };
      })()),
    };
  })()`);
  check('...and opens EXACTLY the work that was autosaved', migrated.name === MARKER && migrated.id === seeded.id && migrated.handouts === seeded.handouts, `${migrated.name} / ${migrated.handouts}`);
  check('the old document became the first project, and the active one', migrated.index.projects.length === 1 && migrated.index.activeId === seeded.id, JSON.stringify(migrated.index));
  check('the old key is left in place, so the migration destroyed nothing', migrated.legacyKept);
  check('Your projects lists it, and its name is at the top', migrated.menu.join() === MARKER && migrated.shown === MARKER, JSON.stringify([migrated.menu, migrated.shown]));

  const created = await evaluate(`(async () => {
    const app = window.scriptorium;
    await app.projectActions.create();
    app.renderNow();
    const index = await app.readProjectIndex();
    return { id: app.store.document.id, name: app.store.document.name, handouts: app.store.handouts.length, count: index.projects.length, active: index.activeId, canUndo: Boolean(app.store.undoLabel) };
  })()`);
  check('New project opens a separate canvas with its own first handout', created.id !== seeded.id && created.handouts === 1, JSON.stringify(created));
  check('...listed beside the first, and active', created.count === 2 && created.active === created.id);
  check('...with no undo history leading back into the other project', !created.canUndo);

  const switched = await evaluate(`(async () => {
    const app = window.scriptorium;
    app.store.addHandout({ name: 'Second sheet', withSampleContent: true });
    await app.projectActions.switchTo(${JSON.stringify(seeded.id)});
    app.renderNow();
    const back = { name: app.store.document.name, handouts: app.store.handouts.length };
    await app.projectActions.switchTo(${JSON.stringify(created.id)});
    app.renderNow();
    return { back, again: { name: app.store.document.name, handouts: app.store.handouts.length }, index: await app.readProjectIndex() };
  })()`);
  check('switching opens the other project as it was', switched.back.name === MARKER && switched.back.handouts === seeded.handouts, JSON.stringify(switched.back));
  check('...and switching back finds the edit made before leaving (it was saved on the way out)', switched.again.handouts === 2, JSON.stringify(switched.again));

  await evaluate(`window.scriptorium.projectActions.rename('Renamed project'), true`);
  await evaluate('window.scriptorium.autosave.saveNow()');
  const reloaded = await open('/editor.html', 'Boolean(window.scriptorium && window.scriptorium.booted)');
  const afterReload = await evaluate(`(async () => {
    const app = window.scriptorium;
    return { name: app.store.document.name, id: app.store.document.id, handouts: app.store.handouts.length };
  })()`);
  check('a reload reopens the ACTIVE project, renamed, with both its sheets', reloaded && afterReload.id === created.id && afterReload.name === 'Renamed project' && afterReload.handouts === 2, JSON.stringify(afterReload));
  await screenshot('shell-projects.png');

  const deleted = await evaluate(`(async () => {
    const app = window.scriptorium;
    const until = async (test) => { for (let i = 0; i < 60 && !test(); i += 1) await new Promise((r) => setTimeout(r, 50)); };
    const row = () => document.querySelector('.project-row[data-project-id=${JSON.stringify(created.id)}]');
    document.getElementById('menu-projects').click();
    await until(row);
    row().querySelector('[data-act=delete]').click();
    await until(() => document.getElementById('choice-delete'));
    const asked = document.getElementById('choice-delete').checkVisibility();
    const stillThere = app.store.document.id === ${JSON.stringify(created.id)};
    document.getElementById('choice-delete').click();
    await until(() => app.store.document.id !== ${JSON.stringify(created.id)} && !row());
    const index = await app.readProjectIndex();
    const listed = document.querySelectorAll('.project-row').length;
    document.querySelector('#projects-window [aria-label=Close]').click();
    return { asked, stillThere, listed, now: app.store.document.name, count: index.projects.length, gone: !index.projects.some((p) => p.id === ${JSON.stringify(created.id)}) };
  })()`);
  check('delete asks first', deleted.asked && deleted.stillThere);
  check('then deletes it and opens the remaining project', deleted.gone && deleted.listed === 1 && deleted.now === MARKER && deleted.count === 1, JSON.stringify(deleted));
});

/** 6b. Layer masks and the mask brush (decision 45), with real mouse strokes. */
SECTIONS.push(async ({ evaluate, waitFor, drag, check, section, screenshot, open, send, sleep }) => {
  section('6b. layer masks: the brush hides and reveals, one undo step each, and the export agrees');
  const booted = await open('/editor.html?fresh=1', 'Boolean(window.scriptorium && window.scriptorium.booted)');
  check('editor booted fresh for the mask checks', booted);

  // The page at full size with its corner at 340, 80: clear of the card, so the strokes
  // reach it, and on whole pixels, so the export can be compared byte for byte.
  const setup = await evaluate(`(() => {
    const app = window.scriptorium;
    const handout = app.store.activeHandout;
    app.camera.restore({ x: handout.position.x - 340, y: handout.position.y - 80, zoom: 1 });
    const body = app.getScenes().find((s) => s.handout.id === handout.id).resolved.layers.find((l) => l.role === 'body');
    app.store.select([body.id]);
    app.renderNow();
    const rect = document.getElementById('canvas').getBoundingClientRect();
    // Below 240 is ink and not the red line round what is selected.
    // Bands are in PAGE y; the canvas is read through the camera, so the check
    // does not depend on where the sheet happens to sit.
    window.__band = (y0, y1) => {
      const c = document.getElementById('canvas');
      const tl = app.camera.worldToScreen(handout.position.x + body.frame.x, handout.position.y + y0);
      const d = c.getContext('2d').getImageData(Math.round(tl.x), Math.round(tl.y), Math.round(body.frame.w), y1 - y0).data;
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 240) ink += 1;
      return ink;
    };
    const f = body.frame;
    // The inkiest line of the body: a stroke through the gap between paragraphs
    // would hide nothing and prove nothing.
    let best = f.y, bestInk = -1;
    for (let y = Math.round(f.y); y < f.y + f.h - 24; y += 4) {
      const ink = window.__band(y, y + 1);
      if (ink > bestInk) { bestInk = ink; best = y; }
    }
    const strokeY = best;
    // The control band: the inkiest OTHER line, well clear of the stroke. A band
    // in a paragraph gap would pass "left alone" without measuring anything.
    let belowY = null, belowInk = -1;
    for (let y = Math.round(f.y); y < f.y + f.h - 24; y += 4) {
      if (Math.abs(y - strokeY) < 44) continue;
      const ink = window.__band(y, y + 1);
      if (ink > belowInk) { belowInk = ink; belowY = y - 10; }
    }
    const screen = app.camera.worldToScreen(handout.position.x + f.x, handout.position.y + strokeY);
    const right = app.camera.worldToScreen(handout.position.x + f.x + f.w, handout.position.y + strokeY);
    return { id: body.id, frame: f, strokeY, belowY, from: { x: rect.left + screen.x - 10, y: rect.top + screen.y }, to: { x: rect.left + right.x + 10, y: rect.top + right.y }, handoutId: handout.id };
  })()`);
  const f = setup.frame;
  const strokeY = setup.strokeY;
  const belowY = setup.belowY;
  const before = await evaluate(`({ inBand: window.__band(${strokeY - 10}, ${strokeY + 10}), below: window.__band(${belowY}, ${belowY + 20}) })`);
  check('there is ink in the band to hide, and in the control band (both checks are decidable)', before.inBand > 200 && before.below > 100, `${before.inBand} / ${before.below}`);

  await evaluate(`(() => {
    const app = window.scriptorium;
    app.actions.setTool('brush');
    app.maskBrush.set({ size: 30, hardness: 1, opacity: 1, mode: 'hide' });
    return true;
  })()`);
  const barShown = await evaluate(`(window.scriptorium.renderNow(), document.getElementById('brush-size').checkVisibility())`);
  check('the card is about the brush while it is in hand', barShown);
  const from = setup.from;
  const to = setup.to;
  await drag(from, to, { steps: 24 });
  const committed = await waitFor(`window.scriptorium.store.undoLabel === 'add mask'`, { tries: 40, every: 100 });
  check('the first stroke gives the layer a mask, as ONE undo step', committed, await evaluate('window.scriptorium.store.undoLabel'));
  const after = await evaluate(`(() => {
    const app = window.scriptorium;
    app.renderNow();
    const layer = app.getScenes()[0].resolved.layers.find((l) => l.id === '${setup.id}');
    return { inBand: window.__band(${strokeY - 10}, ${strokeY + 10}), below: window.__band(${belowY}, ${belowY + 20}), mask: layer.mask,
      rowThumb: Boolean(document.querySelector('#panel-layers .layer-row[data-block-id="${setup.id}"] .row-mask-thumb')),
      headThumb: document.getElementById('mask-toggle').checkVisibility() };
  })()`);
  check('the stroke HID the text it crossed', after.inBand < before.inBand * 0.15, `${before.inBand} -> ${after.inBand}`);
  check('...and left the lines below it alone', Math.abs(after.below - before.below) <= 2, `${before.below} -> ${after.below}`);
  check('the mask is stored on the sheet as an asset, enabled', Boolean(after.mask?.assetId) && after.mask.enabled === true, JSON.stringify(after.mask));
  check('the layer row and the card both show the wear', after.rowThumb && after.headThumb);

  // Byte for byte: the export is the canvas. The page handles are not drawn
  // because a layer is selected; the brush cursor is cleared first.
  const match = await evaluate(`(async () => {
    const app = window.scriptorium;
    window.dispatchEvent(new PointerEvent('pointerleave'));
    document.getElementById('canvas').dispatchEvent(new PointerEvent('pointerleave'));
    app.store.clearSelection();
    app.renderNow();
    const scene = app.getScenes().find((s) => s.handout.id === '${setup.handoutId}');
    const W = scene.handout.size.width - 2, H = Math.min(scene.handout.size.height, document.getElementById('canvas').height - 80) - 2;
    const onCanvas = document.getElementById('canvas').getContext('2d').getImageData(341, 81, W, H).data;
    const exported = app.renderArtboard(scene, { scale: 1 }).getContext('2d').getImageData(1, 1, W, H).data;
    const pts = [[0,0],[.5,0],[1,0],[1,.5],[1,1],[.5,1],[0,1],[0,.5]].map(([a,b]) => [a * scene.handout.size.width - 1, b * scene.handout.size.height - 1]);
    let differ = 0;
    for (let i = 0; i < onCanvas.length; i += 1) {
      const p = i >> 2, x = p % W, y = (p / W) | 0;
      if (pts.some(([hx, hy]) => Math.abs(x - hx) <= 7 && Math.abs(y - hy) <= 7)) continue;
      if (onCanvas[i] !== exported[i]) differ += 1;
    }
    return differ;
  })()`);
  check('the PNG export of a masked layer is pixel-identical to the canvas', match === 0, `${match} bytes differ`);

  // Reveal paints it back; Ctrl+Z steps back one stroke at a time.
  await evaluate(`(() => { const app = window.scriptorium; app.store.select(['${setup.id}']); app.actions.swapBrush(); app.renderNow(); return app.maskBrush.settings.mode; })()`);
  const painted = await evaluate(`window.scriptorium.getScenes().flatMap((s) => s.resolved.layers).filter((l) => l.id === '${setup.id}').map((l) => l.mask?.assetId).join()`);
  await drag(from, to, { steps: 24 });
  await waitFor(`window.scriptorium.getScenes().flatMap((s) => s.resolved.layers).filter((l) => l.id === '${setup.id}').map((l) => l.mask?.assetId).join() !== ${JSON.stringify(painted)}`, { tries: 40, every: 100 });
  const revealed = await evaluate(`(() => { window.scriptorium.renderNow(); return window.__band(${strokeY - 10}, ${strokeY + 10}); })()`);
  check('Reveal (X) paints the text back', revealed > before.inBand * 0.9, `${after.inBand} -> ${revealed}`);
  const undone = await evaluate(`(() => { const app = window.scriptorium; app.store.undo(); app.renderNow(); return window.__band(${strokeY - 10}, ${strokeY + 10}); })()`);
  check('one Ctrl+Z takes back exactly the reveal stroke', undone < before.inBand * 0.15, String(undone));

  // Switch off, invert, delete -- from the card.
  const controls = await evaluate(`(async () => {
    const app = window.scriptorium;
    const band = () => { app.renderNow(); return window.__band(${strokeY - 10}, ${strokeY + 10}); };
    const mask = () => app.getScenes()[0].resolved.layers.find((l) => l.id === '${setup.id}').mask;
    app.renderNow();
    document.getElementById('mask-toggle').click();
    const off = band();
    app.renderNow();
    document.getElementById('mask-toggle').click();
    const on = band();
    app.renderNow();
    document.getElementById('mask-invert').click();
    for (let i = 0; i < 40 && app.store.undoLabel !== 'invert mask'; i += 1) await new Promise((r) => setTimeout(r, 50));
    const inverted = band();
    const below = window.__band(${belowY}, ${belowY + 20});
    app.store.undo();
    app.renderNow();
    document.getElementById('mask-delete').click();
    const deleted = { band: band(), mask: mask() };
    app.store.undo();
    app.renderNow();
    return { off, on, inverted, below, deleted, back: Boolean(mask()) };
  })()`);
  check('switching the mask off shows the whole layer again', controls.off > before.inBand * 0.9, String(controls.off));
  check('...and back on hides the stroke again', controls.on < before.inBand * 0.15, String(controls.on));
  check('Invert shows ONLY what was hidden: the band, and nothing below it', controls.inverted > before.inBand * 0.6 && controls.below <= 2, `${controls.inverted} / ${controls.below}`);
  check('Delete removes the mask and the text is whole', !controls.deleted.mask && controls.deleted.band > before.inBand * 0.9);
  check('...and Ctrl+Z brings the mask back', controls.back);

  // The mask survives a save and reload, and the save carries only USED assets.
  const saved = await evaluate(`(async () => {
    const app = window.scriptorium;
    const bundle = await app.buildProject();
    const maskId = app.getScenes()[0].resolved.layers.find((l) => l.id === '${setup.id}').mask.assetId;
    await app.autosave.saveNow();
    return { assets: bundle.assets.map((a) => a.id), maskId };
  })()`);
  check('a save carries the mask asset in use and none of the stale stroke assets', saved.assets.includes(saved.maskId) && saved.assets.filter((id) => id !== saved.maskId).length === 0, saved.assets.join(','));
  const reloaded = await open('/editor.html', 'Boolean(window.scriptorium && window.scriptorium.booted)');
  const persisted = await evaluate(`(async () => {
    const app = window.scriptorium;
    const handout = app.store.activeHandout;
    app.camera.restore({ x: handout.position.x - 340, y: handout.position.y - 80, zoom: 1 });
    await new Promise((r) => setTimeout(r, 300));
    app.renderNow();
    const c = document.getElementById('canvas');
    const layer = app.getScenes().find((s) => s.handout.id === handout.id).resolved.layers.find((l) => l.id === '${setup.id}');
    const tl = app.camera.worldToScreen(handout.position.x + layer.frame.x, handout.position.y + ${strokeY - 10});
    const d = c.getContext('2d').getImageData(Math.round(tl.x), Math.round(tl.y), Math.round(layer.frame.w), 20).data;
    let ink = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 240) ink += 1;
    return { mask: layer.mask, ink };
  })()`);
  check('after a reload the mask is still there and still hiding the text', reloaded && Boolean(persisted.mask) && persisted.ink < before.inBand * 0.15, JSON.stringify(persisted));
  // THE CASE THE REQUEST WAS ABOUT: fading worn text, not erasing it. A stroke at
  // 50% opacity over the line below must leave it lighter but still there --
  // measured as mean darkness, because "some ink pixels left" would pass for an
  // eraser with a ragged edge.
  const fade = await evaluate(`(async () => {
    const app = window.scriptorium;
    const handout = app.store.activeHandout;
    app.camera.restore({ x: handout.position.x - 340, y: handout.position.y - 80, zoom: 1 });
    const layer = app.getScenes().find((s) => s.handout.id === handout.id).resolved.layers.find((l) => l.id === '${setup.id}');
    app.store.select([layer.id]);
    app.actions.setTool('brush');
    app.maskBrush.set({ size: 30, hardness: 1, opacity: 0.5, mode: 'hide' });
    app.renderNow();
    const c = document.getElementById('canvas');
    const rect = c.getBoundingClientRect();
    const darkness = () => {
      app.store.clearSelection(); // the line round it is not paper
      app.renderNow();
      const tl = app.camera.worldToScreen(handout.position.x + layer.frame.x, handout.position.y + ${belowY});
      const d = c.getContext('2d').getImageData(Math.round(tl.x), Math.round(tl.y), Math.round(layer.frame.w), 24).data;
      // Paper is the BRIGHTEST pixel in the band; the first pixel can be a glyph.
      let paper = 0;
      for (let i = 0; i < d.length; i += 4) paper = Math.max(paper, d[i] + d[i + 1] + d[i + 2]);
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += paper - (d[i] + d[i + 1] + d[i + 2]);
      app.store.select([layer.id]);
      return sum;
    };
    const a = app.camera.worldToScreen(handout.position.x + layer.frame.x, handout.position.y + ${belowY} + 10);
    const b = app.camera.worldToScreen(handout.position.x + layer.frame.x + layer.frame.w, handout.position.y + ${belowY} + 10);
    return { before: darkness(), from: { x: rect.left + a.x - 10, y: rect.top + a.y }, to: { x: rect.left + b.x + 10, y: rect.top + b.y } };
  })()`);
  const unfaded = await evaluate(`window.scriptorium.getScenes().flatMap((s) => s.resolved.layers).filter((l) => l.id === '${setup.id}').map((l) => l.mask?.assetId).join() ?? null`);
  await drag(fade.from, fade.to, { steps: 24 });
  await waitFor(`(window.scriptorium.getScenes().flatMap((s) => s.resolved.layers).filter((l) => l.id === '${setup.id}').map((l) => l.mask?.assetId).join() ?? null) !== ${JSON.stringify(unfaded)}`, { tries: 40, every: 100 });
  const faded = await evaluate(`(() => {
    const app = window.scriptorium;
    // The brush cursor is drawn on the canvas; take it away before reading pixels.
    document.getElementById('canvas').dispatchEvent(new PointerEvent('pointerleave'));
    const handout = app.store.activeHandout;
    const layer = app.getScenes().find((s) => s.handout.id === handout.id).resolved.layers.find((l) => l.id === '${setup.id}');
    app.store.clearSelection();
    app.renderNow();
    const c = document.getElementById('canvas');
    const tl = app.camera.worldToScreen(handout.position.x + layer.frame.x, handout.position.y + ${belowY});
    const d = c.getContext('2d').getImageData(Math.round(tl.x), Math.round(tl.y), Math.round(layer.frame.w), 24).data;
    let paper = 0;
    for (let i = 0; i < d.length; i += 4) paper = Math.max(paper, d[i] + d[i + 1] + d[i + 2]);
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += paper - (d[i] + d[i + 1] + d[i + 2]);
    return sum;
  })()`);
  const ratio = faded / Math.max(1, fade.before);
  check('a 50% stroke FADES the text it crosses, roughly halfway, rather than erasing it', ratio > 0.35 && ratio < 0.65, `${ratio.toFixed(2)} (${fade.before} -> ${faded}, belowY ${belowY}, strokeY ${strokeY})`);

  await evaluate(`(() => { const app = window.scriptorium; app.store.select(['${setup.id}']); app.actions.setTool('brush'); app.maskBrush.set({ opacity: 1 }); app.renderNow(); return true; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + 120, y: from.y + 30 });
  await sleep(100);
  await evaluate('window.scriptorium.renderNow(), true');
  await screenshot('shell-mask-brush.png');
  await evaluate(`window.scriptorium.actions.setTool('move'), true`);
});

/** 6c. Layer effects: shadow, glow and Fill (decision 46). */
SECTIONS.push(async ({ evaluate, check, section, screenshot, open }) => {
  section('6c. layer effects: drop shadow, outer glow, Fill versus Opacity, and the export');
  const booted = await open('/editor.html?fresh=1', 'Boolean(window.scriptorium && window.scriptorium.booted)');
  check('editor booted fresh for the effects checks', booted);
  const result = await evaluate(`(async () => {
    const app = window.scriptorium;
    const handout = app.store.activeHandout;
    app.camera.restore({ x: handout.position.x, y: handout.position.y, zoom: 1 });
    const scene = () => app.getScenes().find((s) => s.handout.id === handout.id);
    const title = scene().resolved.layers.find((l) => l.role === 'title');
    app.store.clearSelection();
    const c = document.getElementById('canvas');
    // A region to the lower right of the title box: paper only, until a shadow
    // with angle 120 falls into it.
    const f = title.frame;
    const read = (x, y, w, h) => {
      app.renderNow();
      const tl = app.camera.worldToScreen(handout.position.x + x, handout.position.y + y);
      return c.getContext('2d').getImageData(Math.round(tl.x), Math.round(tl.y), w, h).data;
    };
    const sum = (d, ch) => { let t = 0; for (let i = ch; i < d.length; i += 4) t += d[i]; return t / (d.length / 4); };
    const set = (patch) => app.store.setStyleOverride(handout.id, [title.id], patch, 'test');
    const glyphBox = [f.x, f.y, Math.round(f.w), Math.round(f.h)];

    const plain = read(...glyphBox);
    set({ shadow: true, shadowColour: '#000000', shadowOpacity: 1, shadowAngle: 120, shadowDistance: 14, shadowSize: 4, shadowBlend: 'multiply' });
    const shadowed = read(...glyphBox);
    const darker = sum(plain, 0) - sum(shadowed, 0);

    // Fill 0: the words go, the shadow stays.
    set({ fill: 0 });
    const fillZero = read(...glyphBox);
    set({ fill: 1, opacity: 0 });
    const opacityZero = read(...glyphBox);
    set({ opacity: 1 });

    // The page is at the canvas origin at 1:1, so the export can be compared byte for byte.
    const compare = () => {
      app.renderNow();
      const sc = scene();
      const W = sc.handout.size.width - 2, H = Math.min(sc.handout.size.height, c.height) - 2;
      const on = c.getContext('2d').getImageData(1, 1, W, H).data;
      const ex = app.renderArtboard(sc, { scale: 1 }).getContext('2d').getImageData(1, 1, W, H).data;
      const pts = [[0,0],[.5,0],[1,0],[1,.5],[1,1],[.5,1],[0,1],[0,.5]].map(([a,b]) => [a * sc.handout.size.width - 1, b * sc.handout.size.height - 1]);
      let differ = 0;
      for (let i = 0; i < on.length; i += 1) {
        const p = i >> 2, x = p % W, y = (p / W) | 0;
        if (pts.some(([hx, hy]) => Math.abs(x - hx) <= 7 && Math.abs(y - hy) <= 7)) continue;
        if (on[i] !== ex[i]) differ += 1;
      }
      return differ;
    };
    const shadowExport = compare();

    set({ shadow: false, glow: true, glowColour: '#ff0000', glowOpacity: 1, glowSize: 10, glowBlend: 'normal' });
    const glowed = read(...glyphBox);
    const redder = (sum(glowed, 0) - sum(glowed, 1)) - (sum(plain, 0) - sum(plain, 1));
    const glowExport = compare();

    // THE WINDOW MARGIN: pan so the title's left part is off the canvas, with a
    // big soft shadow, and compare the visible strip by the left edge with the
    // export of the same page pixels. Without the margin the blur at the edge
    // would be missing the half of the words it cannot see.
    set({ glow: false, shadow: true, shadowSize: 30, shadowDistance: 20 });
    const cut = Math.round(f.x + f.w / 3);
    app.camera.restore({ x: handout.position.x + cut, y: handout.position.y, zoom: 1 });
    app.renderNow();
    const strip = c.getContext('2d').getImageData(0, Math.round(f.y), 40, Math.round(f.h)).data;
    const exported = app.renderArtboard(scene(), { scale: 1 }).getContext('2d').getImageData(cut, Math.round(f.y), 40, Math.round(f.h)).data;
    let edgeDiffer = 0;
    for (let i = 0; i < strip.length; i += 1) if (Math.abs(strip[i] - exported[i]) > 1) edgeDiffer += 1;
    app.camera.restore({ x: handout.position.x, y: handout.position.y, zoom: 1 });

    // The inspector shows the section, and the layer head has Fill.
    app.store.select([title.id]);
    app.renderNow();
    document.getElementById('open-shadow').click();
    const lit = (id) => { const node = document.getElementById(id); return node.checked ?? (node.getAttribute('aria-checked') ?? node.getAttribute('aria-pressed')) === 'true'; };
    const ui = {
      effects: document.getElementById('effect-shadow').checkVisibility() && document.getElementById('effect-glow').checkVisibility(),
      fill: document.getElementById('layer-fill').checkVisibility(),
      shadowChecked: lit('effect-shadow') && !lit('effect-glow'),
    };
    return {
      darker, plainInk: 765 - (sum(plain, 0) + sum(plain, 1) + sum(plain, 2)) / 1,
      fillZeroVsShadow: sum(fillZero, 0) - sum(shadowed, 0), fillZeroVsPlain: sum(plain, 0) - sum(fillZero, 0),
      opacityZeroVsPaper: Math.abs(sum(opacityZero, 0) - Math.max(...[...opacityZero].filter((_, i) => i % 4 === 0))),
      shadowExport, redder, glowExport, edgeDiffer, ui,
    };
  })()`);
  check('a drop shadow darkens the paper around the words', result.darker > 2, result.darker.toFixed(2));
  check('Fill 0 takes the words away and LEAVES the shadow', result.fillZeroVsShadow > 0.5 && result.fillZeroVsPlain > 1, `${result.fillZeroVsShadow.toFixed(2)} / ${result.fillZeroVsPlain.toFixed(2)}`);
  check('Opacity 0 takes the words AND the shadow', result.opacityZeroVsPaper < 1, result.opacityZeroVsPaper.toFixed(2));
  check('the PNG export with a shadow is pixel-identical to the canvas', result.shadowExport === 0, `${result.shadowExport} bytes differ`);
  check('an outer glow in red reddens the paper round the words', result.redder > 2, result.redder.toFixed(2));
  check('the PNG export with a glow is pixel-identical to the canvas', result.glowExport === 0, `${result.glowExport} bytes differ`);
  check('a shadow cast from words half off-screen matches the export at the canvas edge (the window margin)', result.edgeDiffer === 0, `${result.edgeDiffer} bytes differ`);
  check('Shadow and glow opens beside the card and shows how they are set', result.ui.effects && result.ui.fill && result.ui.shadowChecked, JSON.stringify(result.ui));
  await screenshot('shell-effects.png');
});

/** 7. The diorama workspace sits in the SAME shell. */
SECTIONS.push(async ({ evaluate, open, screenshot, check, section, FRAME_SHAPE, clickTab }) => {
  section('7. Diorama is in the same frame');
  const booted = await open('/diorama.html?fresh=1', 'Boolean(window.diorama && window.diorama.booted)');
  check('diorama booted', booted);
  if (!booted) return;
  await evaluate('window.diorama.actions.loadBenchmarkMap()');
  const loaded = await evaluate(`(async () => {
    for (let i = 0; i < 80 && !window.diorama.getSource(); i += 1) await new Promise((r) => setTimeout(r, 250));
    return Boolean(window.diorama.getSource());
  })()`);
  check('the benchmark map loads', loaded);
  await checkFrame({ evaluate, check }, ['tool-select', 'tool-draw', 'tool-detect', 'tool-isolate', 'tool-new-group', 'tool-preview-3d']);
  await screenshot('shell-diorama.png');
});

/**
 * Page-side: the mean colour of a small square of the live canvas at an image
 * point, plus the share of its pixels that are darker / lighter than a baseline.
 */
const SAMPLE = `(() => {
  window.__sample = (x, y, half = 6) => {
    const app = window.diorama;
    app.renderNow();
    const p = app.camera.worldToScreen(x, y);
    const canvas = document.getElementById('canvas');
    const dpr = canvas.width / canvas.getBoundingClientRect().width;
    const data = canvas.getContext('2d').getImageData(Math.round(p.x * dpr) - half, Math.round(p.y * dpr) - half, half * 2, half * 2).data;
    const px = [];
    for (let i = 0; i < data.length; i += 4) px.push([data[i], data[i + 1], data[i + 2]]);
    return px;
  };
  window.__mean = (px) => px.reduce((m, c) => [m[0] + c[0] / px.length, m[1] + c[1] / px.length, m[2] + c[2] / px.length], [0, 0, 0]);
  window.__luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return true;
})()`;

/** 8. Groups in the diorama workspace, and what their colour does to the canvas. */
SECTIONS.push(async ({ evaluate, check, section, screenshot, send, sleep }) => {
  section('8. layer groups in the diorama workspace, and the hatch they must not break');
  await evaluate(SAMPLE);
  const result = await evaluate(`(async () => {
    const app = window.diorama;
    const store = app.store;
    // Two squares over the same stretch of water, far enough apart to probe each.
    const square = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
    const a = store.addShape(square(300, 4200, 400), { name: 'A' });
    const b = store.addShape(square(900, 4200, 400), { name: 'B' });
    const outsider = store.addShape(square(1500, 4200, 300), { name: 'outsider' });
    app.camera.fitBounds({ x: 200, y: 4100, width: 1700, height: 600 }, { width: document.getElementById('canvas').getBoundingClientRect().width, height: document.getElementById('canvas').getBoundingClientRect().height }, { padding: 40 });

    store.select(a, null);
    const groupId = app.actions.groupSelection();
    app.renderNow();
    const header = document.querySelector('#panel-shapes .group-row[data-group-id="' + groupId + '"]');
    const headerShown = Boolean(header && header.checkVisibility());

    // A layer drawn while a member is selected is born into the group, and the
    // group stays contiguous in the stack.
    const c = store.addShape(square(300, 4650, 200), { name: 'C' });
    const order = store.shapes.map((sh) => sh.id);
    const cJoined = store.shapeById(c).groupId === groupId;
    const contiguous = Math.abs(order.indexOf(a) - order.indexOf(c)) === 1;

    // Drag B onto the group (below its header): the function the drop handler calls.
    app.shapesPanel.dropBeside(b, a, false);
    const bJoined = store.shapeById(b).groupId === groupId;

    // Baselines with the layers hidden, then the colour.
    // Off-centre: the height label is drawn at the centroid and would be what we measured.
    const probeA = { x: 390, y: 4290 };
    const probeB = { x: 990, y: 4290 };
    store.select(outsider, null);
    for (const id of [a, b, c, outsider]) store.updateShape(id, { hidden: true });
    const artA = window.__sample(probeA.x, probeA.y);
    const artB = window.__sample(probeB.x, probeB.y);
    for (const id of [a, b, c, outsider]) store.updateShape(id, { hidden: false });

    store.updateGroup(groupId, { colour: 'green' });
    // Unselected grouped layer B: its wash leans green.
    const washB = window.__mean(window.__sample(probeB.x, probeB.y));
    const artBMean = window.__mean(artB);
    const greenLean = (washB[1] - artBMean[1]) - (washB[0] - artBMean[0]);

    // SELECTED grouped layer A: the decision-31 property, both darker AND lighter.
    store.select(a, null);
    const selA = window.__sample(probeA.x, probeA.y);
    let darker = 0, lighter = 0;
    selA.forEach((px, i) => {
      const d = window.__luma(px) - window.__luma(artA[i]);
      if (d < -8) darker += 1;
      if (d > 8) lighter += 1;
    });

    // Isolate the group: the outsider is veiled, both members are not.
    const outsiderProbe = { x: 1650, y: 4350 };
    const outsiderLit = window.__luma(window.__mean(window.__sample(outsiderProbe.x, outsiderProbe.y)));
    app.actions.toggleIsolateGroup(groupId);
    const outsiderVeiled = window.__luma(window.__mean(window.__sample(outsiderProbe.x, outsiderProbe.y)));
    const insideA = window.__mean(window.__sample(probeA.x, probeA.y));
    const insideB = window.__mean(window.__sample(probeB.x, probeB.y));
    const artAMean = window.__mean(artA);
    const insideClean = Math.abs(window.__luma(insideA) - window.__luma(artAMean)) < 4 && Math.abs(window.__luma(insideB) - window.__luma(artBMean)) < 4;
    const undoLabelUnchanged = store.canUndo;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const afterEsc = window.__luma(window.__mean(window.__sample(outsiderProbe.x, outsiderProbe.y)));

    // Round trip: groups and membership survive a save/restore; a colour off the
    // palette is revived as none.
    const bundle = store.serialise();
    bundle.groups[0].colour = '#ff00ff';
    const fresh = JSON.parse(JSON.stringify(bundle));
    fresh.groups[0].colour = 'green';
    store.replaceDocument(fresh);
    const survived = store.groups.length === 1 && store.shapeById(a)?.groupId === groupId && store.shapeById(b)?.groupId === groupId;
    store.replaceDocument(bundle);
    const offPalette = store.groups[0].colour;
    const oldFile = JSON.parse(JSON.stringify(bundle));
    delete oldFile.groups;
    store.replaceDocument(oldFile);
    const oldOpens = store.groups.length === 0 && store.shapes.every((sh) => !sh.groupId);
    store.replaceDocument(fresh);
    store.select(a, null);
    app.renderNow();

    return {
      groupId: Boolean(groupId), headerShown, cJoined, contiguous, bJoined, greenLean,
      darker: darker / selA.length, lighter: lighter / selA.length,
      outsiderLit, outsiderVeiled, afterEsc, insideClean, survived, offPalette, oldOpens,
      ids: { a, b, c, outsider, groupId },
    };
  })()`);
  check('Ctrl+G makes a group of the selected layer', result.groupId);
  check('its header shows in the Layers tab', result.headerShown);
  check('a layer drawn while a member is selected is born into the group', result.cJoined);
  check('...directly beside it in the stack, so the group stays contiguous', result.contiguous);
  check('dropping a row beside a member moves it into the group', result.bJoined);
  check('an unselected layer in a green group is washed GREEN, not blue', result.greenLean > 2, result.greenLean.toFixed(1));
  check(
    'a SELECTED grouped layer still gets decision 31: some pixels darker AND some lighter',
    result.darker > 0.1 && result.lighter > 0.1,
    `${Math.round(result.darker * 100)}% darker, ${Math.round(result.lighter * 100)}% lighter`,
  );
  check('isolating the group veils a layer outside it', result.outsiderVeiled < result.outsiderLit - 20, `${result.outsiderLit.toFixed(0)} -> ${result.outsiderVeiled.toFixed(0)}`);
  check('...and leaves EVERY member unveiled and untinted (both, not just the selected one)', result.insideClean);
  check('Escape leaves the group isolate', Math.abs(result.afterEsc - result.outsiderLit) < 4, `${result.afterEsc.toFixed(0)} vs ${result.outsiderLit.toFixed(0)}`);
  check('groups and membership survive a save and restore', result.survived);
  check('a colour off the palette in a file is revived as none', result.offPalette === 'none', result.offPalette);
  check('a project saved before groups existed still opens, ungrouped', result.oldOpens);
  await screenshot('shell-groups-diorama.png');

  // MULTI-SELECT IN THE DIORAMA LIST (decision 44): the report was "add the
  // ability to multiselect the layers so that i can group them all together".
  const multi = await evaluate(`(() => {
    const app = window.diorama;
    const store = app.store;
    // Every step below is undone again, so the green group the ghost checks
    // need is still there afterwards.
    app.renderNow();
    const rows = () => [...document.querySelectorAll('#panel-shapes .layer-row:not(.group-row):not(.is-background)')];
    const click = (row, mods = {}) => { row.dispatchEvent(new MouseEvent('click', { bubbles: true, ...mods })); app.renderNow(); };
    click(rows()[0]);
    click(rows()[3], { shiftKey: true });
    const ranged = store.selectedShapeIds.length;
    const primary = store.selectedShapeId === rows()[3].dataset.shapeId;
    click(rows()[1], { ctrlKey: true });
    const afterToggle = store.selectedShapeIds.length;
    const shownSelected = document.querySelectorAll('#panel-shapes .layer-row.is-selected').length;
    const primaries = document.querySelectorAll('#panel-shapes .layer-row.is-primary').length;
    const set = store.selectedShapeIds;
    const groupId = app.actions.groupSelection();
    const allIn = set.every((id) => store.shapeById(id).groupId === groupId);
    // H hides the whole set in one step; Delete removes it in one step.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    const allHidden = set.every((id) => store.shapeById(id).hidden);
    store.undo();
    const count = store.shapes.length;
    store.selectShapes(set, set[0]);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    const deleted = count - store.shapes.length;
    store.undo();
    const restored = store.shapes.length === count;
    // Selecting one layer the ordinary way ends the multi-selection.
    store.select(set[0], null);
    const backToOne = store.selectedShapeIds.length === 1;
    store.undo(); // the grouping
    app.renderNow();
    return { ranged, primary, afterToggle, shownSelected, primaries, setSize: set.length, allIn, allHidden, deleted, restored, backToOne };
  })()`);
  check('diorama: Shift+click selects a range of layers', multi.ranged === 4, String(multi.ranged));
  check('...and the clicked layer becomes the one whose vertices are editable', multi.primary);
  check('...Ctrl+click takes one out', multi.afterToggle === 3, String(multi.afterToggle));
  check('every layer in the set is drawn selected, exactly one as primary', multi.shownSelected === 3 && multi.primaries === 1, `${multi.shownSelected} / ${multi.primaries}`);
  check('Ctrl+G groups ALL the selected layers, not only the primary', multi.allIn);
  check('H hides the whole set', multi.allHidden);
  check('Delete removes the whole set, and one Ctrl+Z brings it all back', multi.deleted === multi.setSize && multi.restored, `${multi.deleted} of ${multi.setSize}`);
  check('selecting one layer the ordinary way ends the multi-selection', multi.backToOne);

  // THE GHOST, which is what "change the selection ghost" asked for: a hover in
  // detect mode with a member selected wears the group's colour. Measured as the
  // change the ghost makes to the whole canvas, once with a grouped layer
  // selected (should lean green) and once with an ungrouped one (should not) --
  // the second run is what makes the first decidable.
  const SEA = { x: 800, y: 4300 };
  async function ghostLean(selectId) {
    const at = await evaluate(`(() => {
      const app = window.diorama;
      app.actions.fitMap();
      app.store.select(${JSON.stringify(selectId)}, null);
      app.tool.startDetecting();
      app.store.select(${JSON.stringify(selectId)}, null);
      app.renderNow();
      const p = app.camera.worldToScreen(${SEA.x}, ${SEA.y});
      const r = document.getElementById('canvas').getBoundingClientRect();
      window.__whole = () => {
        app.renderNow();
        const c = document.getElementById('canvas');
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        const m = [0, 0, 0];
        for (let i = 0; i < d.length; i += 16) { m[0] += d[i]; m[1] += d[i + 1]; m[2] += d[i + 2]; }
        return m;
      };
      window.__before = window.__whole();
      return { x: r.left + p.x, y: r.top + p.y, selected: app.store.selectedShapeId };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await sleep(120);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 2, y: at.y + 1 });
    const lean = await evaluate(`(async () => {
      for (let i = 0; i < 40 && !window.diorama.tool.interaction.ghost; i += 1) await new Promise((r) => setTimeout(r, 50));
      const had = Boolean(window.diorama.tool.interaction.ghost);
      const after = window.__whole();
      const d = [after[0] - window.__before[0], after[1] - window.__before[1], after[2] - window.__before[2]];
      const total = Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) || 1;
      window.diorama.tool.cancelDraft();
      return { had, lean: (d[1] - Math.max(d[0], d[2])) / total, selected: window.diorama.store.selectedShapeId };
    })()`);
    return { ...lean, selectedBefore: at.selected };
  }
  const grouped = await ghostLean(result.ids.a);
  const ungrouped = await ghostLean(result.ids.outsider);
  check('a detect ghost appears on hover (with a member selected)', grouped.had, JSON.stringify(grouped));
  check(
    'with a GROUPED layer selected the ghost leans green; with an ungrouped one it does not',
    grouped.lean > 0.05 && ungrouped.lean < grouped.lean - 0.05,
    `grouped ${grouped.lean.toFixed(3)}, ungrouped ${ungrouped.lean.toFixed(3)}`,
  );
});


/**
 * 9. WHAT CHANGES BY ITSELF MOVES NOTHING. The save line changes many times an hour, so it
 * may not push anything about, at any width of the window and any size of the interface.
 */
SECTIONS.push(async ({ evaluate, open, check, section, send }) => {
  section('9. a save moves nothing, and everything fits, at any width');
  const STATES = JSON.stringify(['Saves as you work', 'Saving…', 'Saved 12:32:54 PM', 'Saved 9:05:01']);
  for (const [name, page, ready] of [
    ['Diorama', '/diorama.html?fresh=1', 'Boolean(window.diorama && window.diorama.booted)'],
    ['Handouts', '/editor.html?fresh=1', 'Boolean(window.scriptorium && window.scriptorium.booted)'],
    ['Terrain', '/terrain.html?fresh=1', 'Boolean(window.terrain)'],
  ]) {
    await open(page, ready);
    const moved = [];
    const cut = [];
    const over = [];
    for (let width = 1000; width <= 2200; width += 40) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 950, deviceScaleFactor: 1, mobile: false });
      const result = await evaluate(`(() => {
        const save = document.getElementById('save-status');
        const before = save.textContent;
        const rows = ${STATES}.map((text) => {
          save.textContent = text;
          return { at: ['#canvas', '.top-left', '.top-right', '.tool-bar'].map((one) => { const r = document.querySelector(one).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(); }).join(' '), cut: save.scrollWidth > save.clientWidth + 1 };
        });
        save.textContent = before;
        return { places: [...new Set(rows.map((row) => row.at))], cut: rows.some((row) => row.cut) };
      })()`);
      if (result.places.length > 1) moved.push(`${width}px: ${result.places.join(' vs ')}`);
      if (result.cut) cut.push(width);
      const shape = await evaluate(FRAME_SHAPE);
      if (shape.over.length || shape.out.length) over.push(`${width}px: ${[...shape.over, ...shape.out].join(' ; ')}`);
    }
    check(`${name}: nothing moves through every save state, 1000 to 2200 px wide`, !moved.length, moved.slice(0, 3).join(' ; '));
    check(`${name}: the save line fits`, !cut.length, cut.join());
    check(`${name}: no panel lies over another or off the window`, !over.length, over.slice(0, 4).join(' | '));
  }
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
});

main()
  .catch((error) => {
    console.error('\nThe run failed:', error.message);
    failed += 1;
  })
  .finally(() => {
    console.log(`\n${passed} passed, ${failed} failed.`);
    process.exit(failed === 0 ? 0 : 1);
  });

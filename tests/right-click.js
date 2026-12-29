/**
 * right-click.js -- the right mouse button on every page: our own menu, never the browser's,
 * and that what it says is what it does. Real mouse, real Chrome.
 *
 *   node tests/right-click.js          APP_ORIGIN and RIGHT_CACHE say where
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchHeadless, sleep } from './lib/headless.js';

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const CACHE = path.resolve(process.env.RIGHT_CACHE ?? '.cache');
const SHOTS = path.join(CACHE, 'shots');
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};

mkdirSync(SHOTS, { recursive: true });
const page = await launchHeadless({ url: `${ORIGIN}/`, port: 9356, profileDir: path.join(CACHE, `chrome-${process.pid}`), match: ORIGIN, gpu: true });
const { send } = page;
const run = (code) => page.evaluate(`(async () => { ${code} })()`);
async function until(code) {
  for (let i = 0; i < 150; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}
const BUTTONS = { left: 1, right: 2, none: 0 };
const mouse = (type, { x, y }, button = 'none', buttons = 0) => send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
async function press(at, button = 'left', to = at) {
  await mouse('mouseMoved', at);
  await mouse('mousePressed', at, button, BUTTONS[button]);
  if (to !== at) for (const t of [0.3, 0.7, 1]) await mouse('mouseMoved', { x: at.x + (to.x - at.x) * t, y: at.y + (to.y - at.y) * t }, button, BUTTONS[button]);
  await mouse('mouseReleased', to, button, 0);
  await sleep(150);
}
const middle = (selector) => run(`const n = document.querySelector(${JSON.stringify(selector)}); n.scrollIntoView({ block: 'nearest' }); const r = n.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
const items = () => run(`return [...document.querySelectorAll('.press-item')].map((n) => n.dataset.item);`);
const right = async (at) => {
  await press(typeof at === 'string' ? await middle(at) : at, 'right');
  return items();
};
const pick = async (id) => press(await middle(`[data-item="${id}"]`));
async function key(name, code = name) {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode: { ArrowDown: 40, Enter: 13, Escape: 27, Delete: 46 }[name] });
  await sleep(120);
}
const go = async (to, ready) => {
  await send('Page.navigate', { url: `${ORIGIN}${to}` });
  await sleep(300);
  await until(ready);
  await run(`addEventListener('contextmenu', (event) => (window.browserMenu = !event.defaultPrevented)); window.wrong = []; for (const kind of ['error', 'unhandledrejection']) addEventListener(kind, (event) => wrong.push(String(event.message ?? event.reason)));`);
  await sleep(500);
};
const noErrors = async (where) => {
  const wrong = await run('return window.wrong;');
  check(`nothing went wrong in ${where}`, wrong.length === 0, wrong);
};
const quiet = () => run('return window.browserMenu === false;');
const shot = async (name) => writeFileSync(path.join(SHOTS, `right-${name}.png`), await page.screenshot());

try {
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Browser.grantPermissions', { origin: ORIGIN, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});

  // --- the start screen
  await go('/', `document.querySelectorAll('.start-card').length === 3`);
  check('the start screen has no menu at all', (await right('.start-card')).length === 0 && (await quiet()));

  // --- handouts
  await go('/editor.html?fresh=1', `window.scriptorium?.store.handouts.length`);
  const H = 'const { store } = scriptorium; const layers = () => [...document.querySelectorAll("[data-block-id]")];';
  const before = await run(`${H} return layers().length;`);
  const row = '[data-block-id]';
  const onRow = await right(row);
  check('a layer has its own menu', onRow.includes('duplicate') && onRow.includes('rename') && onRow.includes('delete') && (await quiet()), onRow);
  check('and is selected by it', await run(`${H} return store.selection.length === 1 && store.selection[0] === layers()[0].dataset.blockId;`));
  await shot('layer');
  await pick('duplicate');
  check('Duplicate makes one more, and the menu goes', (await run(`${H} return layers().length;`)) === before + 1 && (await items()).length === 0);
  await right(row);
  await key('Escape');
  check('Escape closes the menu and leaves what is selected', (await items()).length === 0 && (await run(`${H} return store.selection.length;`)) === 1);
  await right(row);
  const kept = await run(`${H} return layers().length;`);
  await press({ x: 420, y: 900 });
  check('a click beside it only closes it', (await items()).length === 0 && (await run(`${H} return store.selection.length === 1 && layers().length;`)) === kept);
  await right(row);
  await pick('rename');
  check('Rename lets you type', await run(`return document.activeElement.matches('.inline-input');`));
  const box = await right('.inline-input');
  check('a text box has cut, copy and paste, and stays open for them', box.includes('paste') && box.includes('copy') && (await run(`return Boolean(document.querySelector('.inline-input'));`)), box);
  await shot('text');
  await run(`await navigator.clipboard.writeText('Seal of the\\nkeep');`);
  await pick('paste');
  check('Paste puts in what was copied', (await run(`return document.querySelector('.inline-input')?.value;`)) === 'Seal of the keep', await run(`return document.querySelector('.inline-input')?.value;`));
  await right('.inline-input');
  await pick('all');
  await right('.inline-input');
  await pick('cut');
  check('Cut takes it out again', await run(`return document.querySelector('.inline-input').value === '' && (await navigator.clipboard.readText()) === 'Seal of the keep';`));
  await key('Escape');
  await right(row);
  await pick('back');
  check('Send to back puts it under the rest', await run(`${H} const all = layers(); return all.at(-1).dataset.blockId === store.selection[0];`));
  await right(`${row}.is-selected`);
  await pick('lock');
  await sleep(300);
  await right(`${row}.is-selected`);
  check('a lock is ticked in the menu', await run(`return document.querySelector('[data-item="lock"] .press-tick').textContent === '✓';`));
  await key('ArrowDown');
  await key('ArrowDown');
  await key('Enter');
  check('the arrow keys and Enter work in it', (await items()).length === 0);
  await key('Escape');
  await run(`${H} store.clearSelection();`);
  const plain = await run(`const c = document.querySelector('.stage canvas').getBoundingClientRect(); const { store, camera } = scriptorium; const h = store.handouts[0]; const p = camera.worldToScreen(h.position.x + 8, h.position.y + h.size.height - 8); return { x: p.x + c.left, y: p.y + c.top };`);
  const onPage = await right(plain);
  check('the page itself has things to add', onPage.includes('add-text') && onPage.includes('paper'), onPage);
  await shot('page');
  await key('Escape');

  await noErrors('Handouts');

  // --- diorama
  await go('/diorama.html?fresh=1', `window.diorama?.store || window.dioramaMaker`);
  const name = await run(`return Object.keys(window).find((k) => window[k]?.store?.addShape);`);
  const D = `const { store, camera, actions, tool } = window.${name};`;
  await run(`${D} const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#4a7a3a'; g.fillRect(0, 0, 900, 600); await actions.loadFile(new File([await new Promise((ok) => c.toBlob(ok))], 'Test map.png', { type: 'image/png' }));`);
  await sleep(600);
  await run(`${D} store.addShape([{ x: 200, y: 150 }, { x: 600, y: 150 }, { x: 600, y: 450 }, { x: 400, y: 500 }, { x: 200, y: 450 }]); actions.fitMap();`);
  await sleep(500);
  const at = (x, y) => run(`${D} const c = document.querySelector('.stage canvas').getBoundingClientRect(); const p = camera.worldToScreen(${x}, ${y}); return { x: p.x + c.left, y: p.y + c.top };`);
  const count = () => run(`${D} return store.shapes[0].points.length;`);
  const onPoint = await right(await at(400, 500));
  check('a point of a layer can be deleted', onPoint[0] === 'delete-point' && onPoint.includes('duplicate') && (await quiet()), onPoint);
  await shot('diorama');
  await pick('delete-point');
  check('and then it is gone', (await count()) === 4);
  await right(await at(400, 150));
  await pick('add-point');
  check('a side takes a new point where it was pressed', (await count()) === 5);
  const beside = await right(await at(40, 40));
  check('the map has its own', beside.includes('draw') && beside.includes('fit'), beside);
  await pick('draw');
  await press(await at(50, 50));
  const drawing = await right(await at(80, 80));
  check('while drawing it can be finished or stopped', drawing.join() === 'close-shape,back-point,stop', drawing);
  await pick('stop');
  await right('[data-shape-id]');
  await pick('delete');
  check('Delete takes the layer', (await run(`${D} return store.shapes.length;`)) === 0);

  await noErrors('Diorama');

  // --- terrain
  await go('/terrain.html?fresh=1', `window.terrain?.booted`);
  await run(`const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#4a7a3a'; g.fillRect(0, 0, 900, 600); await terrain.actions.loadMap(new File([await new Promise((ok) => c.toBlob(ok))], 'Test map.png', { type: 'image/png' }));`);
  await sleep(800);
  await run(`terrain.change({ tool: 'outline', preset: 'box', height: 2 });`);
  const hub = { x: 720, y: 480 };
  await press({ x: 600, y: 380 });
  const half = await right({ x: 820, y: 560 });
  check('an outline being drawn can be stopped', half.includes('finish') && half.includes('stop') && (await quiet()), half);
  await key('Escape');
  await press({ x: 840, y: 580 });
  check('and carried on with', (await run('return terrain.field.areas.length;')) === 1);
  await run(`terrain.change({ tool: 'raise' });`).catch(() => {});
  await run(`terrain.change({ tool: 'edit' });`);
  const outline = await right(hub);
  check('an outline has its own menu', outline.includes('duplicate') && outline.includes('crown') && outline.includes('delete'), outline);
  await shot('terrain');
  await pick('crown');
  check('Battlements puts them on', await run('return Boolean(terrain.field.areas[0].crown);'));
  const turned = await run('return terrain.view.camera.turn;');
  await press(hub, 'right', { x: 820, y: 520 });
  check('a right drag still turns the map, with no menu after it', (await items()).length === 0 && (await quiet()) && (await run('return terrain.view.camera.turn;')) !== turned);
  await right(hub);
  await pick('delete');
  check('Delete takes the outline', (await run('return terrain.field.areas.length;')) === 0);
  await noErrors('Terrain');
} catch (error) {
  failed += 1;
  console.log(`FAIL  it ran to the end -- ${error.stack}`);
  await shot('stopped').catch(() => {});
} finally {
  await page.close?.();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

/**
 * keys.js -- moving tools along the bar and changing their letters, in every tool, with a real
 * mouse and real keys. The most important part is Handouts: whatever letter a tool is given,
 * writing is writing.
 *
 *   node tests/keys.js      APP_ORIGIN=, KEYS_CACHE= for another server and folder
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchHeadless, sleep } from './lib/headless.js';

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const CACHE = process.env.KEYS_CACHE ?? '.cache/keys';
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};

mkdirSync(CACHE, { recursive: true });
const profileDir = path.join(CACHE, `chrome-${process.pid}`);
rmSync(profileDir, { recursive: true, force: true });
const page = await launchHeadless({ url: `${ORIGIN}/editor.html?fresh=1`, port: 9366, profileDir, match: 'html', gpu: true });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
const run = (code) => page.evaluate(`(async () => { const app = window.scriptorium; const $ = (one) => document.querySelector(one); const all = (one) => [...document.querySelectorAll(one)]; ${code} })()`);
async function until(code) {
  for (let i = 0; i < 100; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(60);
  }
  throw new Error(`Waited in vain for ${code}`);
}
async function open(address) {
  await page.send('Page.navigate', { url: `${ORIGIN}/${address}` });
  await sleep(400);
  await until(`$('.tool-bar .tool') && document.readyState === 'complete' && (window.scriptorium?.booted ?? window.terrain?.booted ?? window.diorama?.booted ?? true)`);
  await run(`window.__wrong = []; addEventListener('error', (e) => __wrong.push(e.message)); addEventListener('unhandledrejection', (e) => __wrong.push(String(e.reason)));`);
}
const middle = (selector) => run(`const node = $(${JSON.stringify(selector)}); node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
const mouse = (type, at, more = {}) => page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
async function click(selector, count = 1) {
  const at = await middle(selector);
  for (let n = 1; n <= count; n += 1) for (const type of ['mousePressed', 'mouseReleased']) await mouse(type, at, { clickCount: n });
  await sleep(90);
}
/** A key as a keyboard gives it: it writes when a box has the focus, and is a shortcut when not. */
async function key(name, modifiers = 0) {
  const code = /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : /^\d$/.test(name) ? `Digit${name}` : name === ' ' ? 'Space' : name;
  const windowsVirtualKeyCode = { Escape: 27, Enter: 13, Delete: 46, Tab: 9, Backspace: 8 }[name] ?? name.toUpperCase().charCodeAt(0);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode, modifiers, ...(name.length === 1 && [0, 8].includes(modifiers) ? { text: name } : {}) });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode, modifiers });
}
const write = async (text) => {
  for (const letter of text) await key(letter, /[A-Z]/.test(letter) ? 8 : 0);
  await sleep(90);
};
const bar = () => run(`return all('.tool-bar .tool').map((node) => node.id.slice(5)).join(' ');`);
/** Drags one tool to where another is. */
async function drag(from, to, { drop = true } = {}) {
  const [a, b] = [await middle(`#tool-${from}`), await middle(`#tool-${to}`)];
  await mouse('mousePressed', a);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y });
  if (drop) await mouse('mouseReleased', b);
  await sleep(90);
}
async function bind(id, letter) {
  await click(`[data-binds="${id}"]`);
  await key(letter);
  await sleep(40);
}
const closeWindow = () => click('#bindings-window .window-head .round-button');

try {
  // --- Handouts: writing comes first ------------------------------------------------------
  await until('app?.booted');
  await open('editor.html?fresh=1');
  console.log('\n1. Handouts');
  await click('#tool-bindings');
  for (const [id, letter] of [['newpage', 'n'], ['picture', 'u'], ['select', 's'], ['text', 'e'], ['paper', 'a'], ['wear', 'o'], ['fonts', 'r'], ['hide', 'i'], ['lock', 'd'], ['isolate', 'm'], ['swap', 'g'], ['full', 'c']]) await bind(id, letter);
  const set = await run(`return all('[data-binds]').map((node) => node.textContent).join('');`);
  check('every tool and every other key takes a letter of its own', set === 'SEUAONRIDMGC', set);
  await closeWindow();
  const state = () => run(`return { pages: app.store.handouts.length, layers: app.getScenes().map((s) => s.resolved.layers.length).join(), hidden: app.getScenes().flatMap((s) => s.resolved.layers).filter((l) => l.hidden || l.locked).length, windows: all('.modal-veil').length, tool: $('.tool.is-on').id, zoom: app.camera.zoom };`);
  const before = await state();
  const SENTENCE = 'Good mercenaries read songs, use 1234567890 coins and hide in a cold grim room';
  const title = await run(`const scene = app.getScenes().find((s) => s.handout.id === app.store.activeHandoutId); const layer = scene.resolved.layers.find((l) => l.type === 'text'); document.activeElement.blur(); app.store.select([layer.id]); app.renderNow(); return layer.id;`);
  await key('Enter');
  check('the words on the page are being written', await until(`document.activeElement?.tagName === 'TEXTAREA'`));
  await key('a', 2);
  await write(SENTENCE);
  const words = await run(`return document.activeElement.value;`);
  check('every letter and number lands in the text', words === SENTENCE, words);
  check('and none of them did anything else', JSON.stringify(await state()) === JSON.stringify(before), [before, await state()]);
  await key('Enter', 2);
  check('it is on the page when done', await until(`app.getScenes().flatMap((s) => s.resolved.layers).find((l) => l.id === '${title}').text === '${SENTENCE}'`));

  await run(`app.renderNow();`);
  const size = await run(`const node = all('input').find((one) => one.checkVisibility() && !['range', 'checkbox', 'file'].includes(one.type)); node.id ||= 'some-box'; return node.id;`);
  await click(`#${size}`);
  await write('neuasoridmgc');
  check('nor while a box in the card has the focus', JSON.stringify(await state()) === JSON.stringify(before), [size, await state()]);
  await key('Escape');
  await run(`document.activeElement.blur();`);
  if (await run(`return Boolean($('.layer-name'));`)) {
    await click('.layer-name', 2);
    const renaming = await run(`return document.activeElement.tagName === 'INPUT' || document.activeElement.isContentEditable;`);
    await write('neuaso');
    check('nor while something is renamed', renaming && JSON.stringify(await state()) === JSON.stringify(before), [renaming, await state()]);
    await key('Escape');
  }
  await run(`document.activeElement.blur(); app.store.clearSelection(); app.renderNow();`);
  await key('n');
  await sleep(150);
  check('done writing, the letter is a key again', (await state()).pages === before.pages + 1);
  await key('n', 2);
  await key('n', 1);
  await sleep(100);
  check('with Ctrl or Alt it is not', (await state()).pages === before.pages + 1);

  // --- Terrain: the bar --------------------------------------------------------------------
  await open('terrain.html?fresh=1');
  console.log('\n2. the bar, in Terrain');
  await run(`$('#menu-example').click();`);
  await until('window.terrain.field && !$("#view-trace").disabled');
  const first = await bar();
  check('it starts as it always was', first === 'edit outline walls brush erase slope smooth sides variables', first);
  await drag('erase', 'outline');
  const moved = await run(`return { on: $('.tool.is-on').id, two: $('.tool:nth-child(2)').querySelector('.tool-key').textContent, name: $('#tool-outline').title };`);
  check('number 5 becomes number 2, and the rest move up', (await bar()) === 'edit erase outline walls brush slope smooth sides variables' && moved.two === '2' && /3 or P/.test(moved.name), moved);
  check('moving one does not pick it', moved.on === 'tool-brush', moved);
  await run(`document.activeElement.blur?.();`);
  await drag('variables', 'edit', { drop: false });
  await key('Escape');
  await mouse('mouseReleased', await middle('#tool-edit'));
  check('Esc puts it back', (await bar()).startsWith('edit erase'), await bar());
  await click('#tool-slope');
  check('a click still picks', (await run(`return terrain.state.tool;`)) === 'slope');
  await run(`document.activeElement.blur?.();`);
  await key('2');
  check('the number goes by place', (await run(`return terrain.state.tool;`)) === 'erase');
  await key('p');
  check('the letter stays with its tool', (await run(`return terrain.state.tool;`)) === 'outline');

  await click('#tool-bindings');
  await bind('outline', 'b');
  const swapped = await run(`return { outline: $('[data-binds=outline]').textContent, brush: $('[data-binds=brush]').textContent, say: $('#bindings-say').textContent, title: $('#tool-outline').title };`);
  check('a letter that is taken is swapped, and it says so', swapped.outline === 'B' && swapped.brush === 'P' && /Brush had B/.test(swapped.say) && /or B\)/.test(swapped.title), swapped);
  await click('[data-binds="light"]');
  await key('5');
  check('a number is refused', await run(`return $('[data-binds=light]').classList.contains('is-waiting') && /Only letters/.test($('#bindings-say').textContent);`));
  await key('Escape');
  check('Esc stops the waiting, not the window', await run(`return Boolean($('#bindings-window')) && !$('.is-waiting') && $('[data-binds=light]').textContent === 'L';`));
  writeFileSync(path.join(CACHE, 'bindings.png'), await page.screenshot());
  await key('Escape');
  check('and then Esc closes it', await run(`return !$('#bindings-window');`));
  await run(`document.activeElement.blur?.();`);
  await key('b');
  check('the new letter works', (await run(`return terrain.state.tool;`)) === 'outline');
  await run(`$('#menu-keys').click();`);
  check('the list of keys has it too', await run(`return [...$('#keys-window').querySelectorAll('kbd')].some((node) => node.textContent === 'V X B S P R E C');`), await run(`return all('#keys-window kbd').slice(0, 3).map((node) => node.textContent);`));
  await key('Escape');
  await run('return terrain.autosave.saveNow();');
  await open('terrain.html');
  check('it is all kept', (await bar()).startsWith('edit erase outline') && /3 or B/.test(await run(`return $('#tool-outline').title;`)));
  await click('#tool-bindings');
  await click('#bindings-reset');
  check('and goes back to how it was', (await bar()) === first && (await run(`return $('[data-binds=outline]').textContent === 'P' && $('#bindings-reset').disabled && !localStorage.getItem('scriptorium.keys.terrain');`)));

  // Made with 0.2, when the round and the square brush were two tools and there was one to pick a height.
  await run(`localStorage.setItem('scriptorium.keys.terrain', JSON.stringify({ order: ['edit', 'square', 'round', 'pick', 'outline', 'erase', 'slope', 'smooth', 'sides', 'variables'], keys: { round: 'q', pick: 'u' } }));`);
  await open('terrain.html');
  const older = [await bar(), await run(`return [$('#tool-brush').title, $('#tool-walls').title];`)];
  check('a bar from before that keeps its order and letters', older[0] === 'edit brush walls outline erase slope smooth sides variables' && /or Q\)/.test(older[1][0]) && /or S\)/.test(older[1][1]), older);
  await run(`localStorage.removeItem('scriptorium.keys.terrain');`);

  // --- Diorama -----------------------------------------------------------------------------
  await open('diorama.html?fresh=1');
  console.log('\n3. Diorama');
  check('one tool does not change another', (await bar()) === 'select draw detect isolate new-group preview-3d', await bar());
  await drag('detect', 'select');
  check('its tools move before there is a map too', (await bar()).startsWith('detect select draw'), await bar());
  await run(`$('#menu-benchmark').click();`);
  await until(`!$('#tool-draw').disabled`);
  await click('#tool-bindings');
  await bind('draw', 'q');
  await closeWindow();
  await run(`document.activeElement.blur?.();`);
  await key('q');
  await sleep(150);
  check('and take another letter', await run(`return $('.tool.is-on').id === 'tool-draw';`));
  await key('1');
  await sleep(150);
  check('and go by place', await run(`return $('.tool.is-on').id === 'tool-detect';`));
  const wrong = await run('return window.__wrong;');
  check('nothing went wrong on the page', !wrong.length, wrong);
} catch (error) {
  check('the run went on to the end', false, error.message);
  writeFileSync(path.join(CACHE, 'stopped.png'), await page.screenshot());
} finally {
  await page.close();
}
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

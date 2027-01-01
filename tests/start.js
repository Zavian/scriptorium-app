/**
 * start.js -- the start screen: what each card offers, and that a file ends up in the tool it
 * is for. Real clicks, real Chrome.
 *
 *   node tests/start.js          APP_ORIGIN and START_CACHE say where
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchHeadless, sleep } from './lib/headless.js';

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const CACHE = path.resolve(process.env.START_CACHE ?? '.cache');
const SHOTS = path.join(CACHE, 'shots');
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};

mkdirSync(SHOTS, { recursive: true });
const page = await launchHeadless({ url: `${ORIGIN}/`, port: 9355, profileDir: path.join(CACHE, `chrome-${process.pid}`), match: ORIGIN, gpu: true });
const { send } = page;
const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const run = (code) => page.evaluate(`(async () => { ${code} })()`);
async function until(code) {
  for (let i = 0; i < 150; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}
const go = async (to) => {
  await send('Page.navigate', { url: `${ORIGIN}${to}` });
  await sleep(200);
};
const START = `document.querySelectorAll('.start-card').length === 3`;
async function click(selector) {
  if (!(await until(`document.querySelector('${selector}')?.checkVisibility()`))) throw new Error(`There is no ${selector}`);
  const at = await run(`const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
}
/** Presses something that asks for a file, and gives it one. */
async function give(selector, file) {
  await click(selector);
  await sleep(200);
  await sleep(200);
  const { root } = await send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#start-map' });
  await send('DOM.setFileInputFiles', { nodeId, files: [file] });
}

try {
  await size(1500, 950);
  check('it has the three tools', await until(START));
  const first = await run(`return { ways: [...document.querySelectorAll('.start-card')].map((card) => [...card.querySelectorAll('button, a')].map((node) => node.textContent)), focus: document.activeElement.id };`);
  check('with nothing made yet, each card has one way to begin', JSON.stringify(first.ways) === JSON.stringify([['Choose a map'], ['Choose a map'], ['Start a new one']]) && first.focus === 'new-terrain', first);
  writeFileSync(path.join(SHOTS, 'start-first.png'), await page.screenshot());

  await send('DOM.enable');
  await send('Page.setInterceptFileChooserDialog', { enabled: true });
  const map = path.join(CACHE, 'Harbour town.png');
  writeFileSync(map, Buffer.from(await run(`const c = document.createElement('canvas'); c.width = 600; c.height = 400; const g = c.getContext('2d'); g.fillStyle = '#4a7a3a'; g.fillRect(0, 0, 600, 400); return c.toDataURL('image/png').split(',')[1];`), 'base64'));
  await give('#new-terrain', map);
  const lookOf = (tool) => run(`return localStorage.getItem('scriptorium.look.${tool}');`);
  check('a map chosen for Terrain opens there', (await until(`location.pathname === '/terrain.html' && window.terrain?.booted && terrain.source`)) && (await run('return terrain.source.width;')) === 600);
  check('what opens gets its picture by itself', await until(`localStorage.getItem('scriptorium.look.terrain')`));
  const [flat, seenAt] = [await lookOf('terrain'), await run('return JSON.stringify(terrain.view.camera);')];
  await run(`terrain.field.addArea({ rings: [[{ x: 200, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }, { x: 200, y: 300 }]], height: 3, slope: 0, sides: 'rock' }); terrain.actions.undo(); terrain.actions.redo(); await terrain.autosave.saveNow();`);
  const raised = await lookOf('terrain');
  check('a save takes it again, and the view stays where it was', raised !== flat && (await run('return JSON.stringify(terrain.view.camera);')) === seenAt);
  writeFileSync(path.join(SHOTS, 'look-terrain.jpg'), Buffer.from(raised.split(',')[1], 'base64'));
  await go('/');
  await until(START);
  await give('#new-diorama', map);
  check('and one for Diorama there', await until(`location.pathname === '/diorama.html' && document.getElementById('open-name')?.textContent.includes('Harbour')`), await run('return location.href;'));
  await until(`localStorage.getItem('scriptorium.look.diorama')`);
  const bare = await lookOf('diorama');
  await run(`diorama.store.addShape([{ x: 200, y: 100 }, { x: 400, y: 100 }, { x: 400, y: 300 }, { x: 200, y: 300 }]); await diorama.autosave.saveNow();`);
  check('the picture of a diorama has its layers', (await lookOf('diorama')) !== bare);
  await go('/');
  await until(START);
  await click('#new-handouts');
  check('a new handout project opens', await until(`location.pathname === '/editor.html' && window.scriptorium?.booted && !location.search`));
  const projects = () => run('return scriptorium.readProjectIndex().then((index) => index.projects.map(({ name }) => name));');
  const one = await projects();
  await go('/');
  await until(START);
  await click('#new-handouts');
  await until(`location.pathname === '/editor.html' && window.scriptorium?.booted && !location.search`);
  const two = await projects();
  check('and another beside it, not over it', one.length === 1 && two.length === 2 && one.every((name) => two.includes(name)), [one, two]);
  await go('/editor.html');
  await until('window.scriptorium?.booted');
  check('a reload makes no more of them', (await projects()).length === 2);

  await go('/');
  await until(START);
  const again = await run(`return [...document.querySelectorAll('.start-card')].map((card) => [...card.querySelectorAll('button, a')].map((node) => node.innerText.replace(/\\s+/g, ' ').trim()));`);
  check('now every card carries on by name, or starts anew', again.length === 3 && again.every(([carryOn, anew]) => carryOn.startsWith('Continue ') && anew === 'Start a new one') && again[0][0].includes('Harbour town') && again[1][0].includes('Harbour'), again);
  for (const [width, height] of [[1920, 1080], [1000, 650]]) {
    await size(width, height);
    await sleep(150);
    writeFileSync(path.join(SHOTS, `start-${width}.png`), await page.screenshot());
    const fits = await run(`const main = document.querySelector('.start').getBoundingClientRect(); const cut = [...document.querySelectorAll('.start-card')].filter((card) => card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1).length; return { top: main.top, bottom: innerHeight - main.bottom, left: main.left, cut };`);
    check(`all of it fits in ${width} by ${height}`, fits.top >= 0 && fits.bottom >= 0 && fits.left >= 0 && fits.cut === 0, fits);
  }
  check('the tool worked in shows its picture, and the others their sign', await run(`return document.querySelector('.start-card[data-tool=terrain] .start-look > div')?.style.backgroundImage.startsWith('url("data:image/jpeg') && document.querySelectorAll('.start-look').length === [...document.querySelectorAll('.start-ways')].filter((ways) => ways.textContent.includes('Continue')).length;`));
  await click('#continue-terrain');
  check('Continue goes back to it', await until(`location.pathname === '/terrain.html' && window.terrain?.booted && terrain.source?.width === 600`));

  await go('/');
  await until(START);
  const drop = (name, type, text) => run(`const data = new DataTransfer(); data.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: '${type}' })); document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true })); const shown = document.body.classList.contains('is-dropping'); document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true })); return shown;`);
  check('something held over the window is welcomed', await drop('notes.txt', 'text/plain', 'hi'));
  check('a file of no use is turned down in words', await until(`document.querySelector('.modal')?.textContent.includes('notes.txt')`));
  await run(`document.querySelector('.modal .is-main').click();`);
  await drop('map.png', 'image/png', 'x');
  check('a dropped picture asks what it is for', await until(`document.getElementById('choice-terrain')?.checkVisibility() && document.getElementById('choice-diorama')`));
} catch (error) {
  check('the run went on to the end', false, error.stack);
}
await page.close();
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

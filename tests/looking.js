/**
 * looking.js -- the ways to look at a terrain: the ball of directions, the lock, and the
 * tracing view. With a real mouse and keys.
 *
 *   node tests/looking.js      TERRAIN_URL=, LOOKING_CACHE= for another server and folder
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchHeadless, sleep } from './lib/headless.js';

const URL_ = process.env.TERRAIN_URL ?? 'http://127.0.0.1:5180/terrain.html';
const CACHE = process.env.LOOKING_CACHE ?? '.cache/looking';
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};
mkdirSync(CACHE, { recursive: true });
const profileDir = path.join(CACHE, `chrome-${process.pid}`);
rmSync(profileDir, { recursive: true, force: true });
const page = await launchHeadless({ url: `${URL_}?fresh=1`, port: 9367, profileDir, match: 'terrain', gpu: true });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
const run = (code) => page.evaluate(`(async () => { const T = window.terrain; const $ = (one) => document.querySelector(one); const wait = (ms) => new Promise((done) => setTimeout(done, ms)); ${code} })()`);
const until = async (code) => {
  for (let i = 0; i < 100; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(60);
  }
  throw new Error(`Waited in vain for ${code}`);
};
const mouse = (type, at, more = {}) => page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
const middle = (selector) => run(`const r = $(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
async function click(selector) {
  const at = typeof selector === 'string' ? await middle(selector) : selector;
  await mouse('mousePressed', at);
  await mouse('mouseReleased', at);
  await sleep(650);
}
async function rightDrag() {
  const more = { button: 'right', buttons: 2 };
  await mouse('mousePressed', { x: 700, y: 400 }, more);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: 700 + i * 12, y: 400 + i * 6 }, more);
  await mouse('mouseReleased', { x: 796, y: 448 }, { button: 'right', buttons: 0 });
  await sleep(60);
}
const key = async (name) => {
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: `Key${name.toUpperCase()}`, windowsVirtualKeyCode: name.toUpperCase().charCodeAt(0) });
  await sleep(650);
};
const camera = () => run('const { x, y, tilt, turn } = T.view.camera; return { x: Math.round(x), y: Math.round(y), tilt: Math.round(tilt), turn: Math.round(turn) };');
const looks = async (tilt, turn) => {
  const now = await camera();
  return Math.abs(now.tilt - tilt) < 2 && Math.abs((((now.turn - turn) % 360) + 540) % 360 - 180) < 2;
};
const shot = async (name) => writeFileSync(path.join(CACHE, name), await page.screenshot());
/** The colour on screen at a place of the map, with the lines and handles left out. */
const seen = (x, y) => run(`T.renderNow(); const c = $('#canvas'); const p = T.view.project(${x}, ${y}); const k = c.width / c.clientWidth; const o = new OffscreenCanvas(9, 9).getContext('2d'); o.drawImage(c, p.x * k - 4, p.y * k - 4, 9, 9, 0, 0, 9, 9); const d = o.getImageData(0, 0, 9, 9).data; const s = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j += 1) s[j] += d[i + j] / 81; return s.map(Math.round);`);

try {
  await until('T?.booted');
  await run(`localStorage.clear(); window.__wrong = []; addEventListener('error', (e) => __wrong.push(e.message));`);
  check('without a map there is no ball', !(await run(`return $('#gizmo').checkVisibility();`)));
  await run(`$('#menu-example').click();`);
  await until(`T.field && $('#gizmo').checkVisibility()`);
  await run(`const box = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]; T.field.addArea({ rings: [box(1440, 800, 730, 930)], height: 5, slope: 0 }); T.field.addArea({ rings: [box(680, 2720, 620, 600)], height: 4, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.change({ tool: 'edit' }); T.relight?.();`);
  await sleep(500);

  console.log('\n1. the directions');
  for (const [way, tilt, turn] of [['south', 12, 0], ['top', 90, 0]]) {
    await run(`T.view.look({ tilt: 42, turn: -24 });`);
    await sleep(80);
    await click(`[data-way="${way}"] circle`);
    check(`a click on ${way} looks from there`, await looks(tilt, turn), await camera());
  }
  for (const [way, turn, from] of [['east', 90, 40], ['west', -90, -40], ['north', 180, 150]]) {
    await run(`T.view.look({ tilt: 42, turn: ${from} });`);
    await sleep(80);
    await click(`[data-way="${way}"] circle`);
    check(`and on ${way}`, await looks(12, turn), await camera());
  }
  await run(`T.view.look({ tilt: 42, turn: -24 });`);
  const ball = await middle('.gizmo-ball');
  await mouse('mousePressed', ball);
  for (let i = 1; i <= 6; i += 1) await mouse('mouseMoved', { x: ball.x + i * 5, y: ball.y });
  await mouse('mouseReleased', { x: ball.x + 30, y: ball.y });
  check('dragging the ball turns the map', (await camera()).turn === -54, await camera());
  await rightDrag();
  check('so does the right button', (await camera()).turn !== -54, await camera());

  console.log('\n2. the lock');
  await click('[data-way="top"] circle');
  await click('#view-lock');
  let was = await camera();
  await rightDrag();
  let now = await camera();
  check('locked, the right button slides and does not turn', now.tilt === 90 && now.turn === was.turn && (now.x !== was.x || now.y !== was.y), [was, now]);
  await mouse('mousePressed', ball);
  await mouse('mouseMoved', { x: ball.x + 25, y: ball.y + 25 });
  await mouse('mouseReleased', { x: ball.x + 25, y: ball.y + 25 });
  check('nor does dragging the ball', await looks(90, was.turn), await camera());
  await run(`T.view.look({ tilt: 42, turn: -24 });`);
  await sleep(80);
  await click('[data-way="south"] circle');
  check('choosing another direction still works, and is locked too', await looks(12, 0) && await run('return T.state.locked;'));
  await run('return T.autosave.saveNow();');
  await page.send('Page.navigate', { url: URL_ });
  await sleep(500);
  await until(`T?.booted && T.field`);
  check('it is still locked after closing', await run(`return T.state.locked && $('#view-lock').classList.contains('is-on');`));
  await key('k');
  check('K unlocks it', !(await run('return T.state.locked;')));
  await run(`window.__wrong = []; addEventListener('error', (e) => __wrong.push(e.message)); T.change({ tool: 'edit' }); T.view.fit({ tilt: 42, turn: -24 });`);
  await sleep(900);
  await shot('raised.png');

  console.log('\n3. the tracing view');
  // A cliff of the hall, which hides or bends the drawing in 3D.
  const spots = [[1500, 760], [1800, 1200], [1250, 2900], [2600, 3000]];
  await click('#view-trace');
  check('it is seen straight from above, and flat', await looks(90, 0) && !(await run('return T.view.raised;')) && !(await run(`return $('#gizmo').checkVisibility();`)), await camera());
  const drawn = [];
  for (const [x, y] of spots) {
    drawn.push([await seen(x, y), await run(`const k = 1 / T.view.scale() ; const n = 9 / k; const o = new OffscreenCanvas(9, 9).getContext('2d'); o.imageSmoothingQuality = 'high'; o.drawImage(T.source.image, ${x} - n / 2, ${y} - n / 2, n, n, 0, 0, 9, 9); const d = o.getImageData(0, 0, 9, 9).data; const s = [0, 0, 0]; for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j += 1) s[j] += d[i + j] / 81; return s.map(Math.round);`)]);
  }
  check('the drawing has its own colours, with no shadow or cliff on it', drawn.every(([a, b]) => a.every((v, i) => Math.abs(v - b[i]) < 14)), drawn);
  await click(await run('return T.view.project(1800, 1200);'));
  const labels = await run(`T.renderNow(); const c = $('#overlay') ?? document.querySelectorAll('canvas')[1]; const p = T.view.project(1805, 1265); const k = c.width / c.clientWidth; const d = c.getContext('2d').getImageData(p.x * k - 30, p.y * k - 12, 60, 24).data; return d.some((v, i) => i % 4 === 3 && v > 0);`);
  check('a selected outline has nothing in the middle of it', !labels && (await run(`return T.actions.selectedArea()?.height;`)) === 5);
  await shot('tracing.png');
  const corner = await run('return T.view.project(1440, 800);');
  await mouse('mouseMoved', corner, { button: 'none', buttons: 0 });
  await mouse('mousePressed', corner);
  for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', { x: corner.x - i * 5, y: corner.y - i * 3 }, { modifiers: 2 });
  await mouse('mouseReleased', { x: corner.x - 40, y: corner.y - 24 }, { modifiers: 2 });
  await sleep(100);
  const point = await run(`const p = T.field.areas.find((a) => a.height === 5).rings[0][0]; const at = T.view.project(p.x, p.y, 5); return { x: at.x, y: at.y };`);
  check('its points are dragged to exactly where the pointer is', Math.hypot(point.x - corner.x + 40, point.y - corner.y + 24) < 2, [corner, point]);
  was = await camera();
  await rightDrag();
  now = await camera();
  check('the right button slides here too', now.tilt === 90 && now.turn === 0 && now.x !== was.x, [was, now]);
  await run(`T.change({ tool: 'round' });`);
  const lines = await run(`T.renderNow(); const c = $('#overlay') ?? document.querySelectorAll('canvas')[1]; const p = T.view.project(1800, 1730); const k = c.width / c.clientWidth; return c.getContext('2d').getImageData(p.x * k - 1, p.y * k - 5, 2, 10).data.some((v, i) => i % 4 === 3 && v > 0);`);
  check('the outlines are there with a brush as well', lines);
  await key('w');
  check('W goes back to how it was turned, raised again', await looks(42, -24) && await run('return T.view.raised && !T.state.trace;'), await camera());
  await key('w');
  await run('return T.autosave.saveNow();');
  await page.send('Page.navigate', { url: URL_ });
  await sleep(500);
  await until(`T?.booted && T.field`);
  check('closed while tracing, it opens raised and turned as before', await run('return !T.state.trace && T.view.raised;') && await looks(42, -24), await camera());
  const room = await run(`T.change({ sideView: true }); $('#light-toggle').click(); await wait(400); const ball = $('#gizmo').getBoundingClientRect(); return [...document.querySelectorAll('.floating')].filter((node) => { const r = node.getBoundingClientRect(); return node.checkVisibility() && r.left < ball.right && r.right > ball.left && r.top < ball.bottom && r.bottom > ball.top; }).map((node) => node.id || node.className);`);
  await shot('all-open.png');
  check('no panel is over the ball', !room.length, room);
  const wrong = await run('return window.__wrong ?? [];');
  check('nothing went wrong on the page', !wrong.length, wrong);
} catch (error) {
  check('the run went on to the end', false, error.message);
  await shot('stopped.png');
} finally {
  await page.close();
}
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

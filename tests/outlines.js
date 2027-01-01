/**
 * outlines.js -- editing outlines in Terrain by real mouse and keys: points, lines and
 * guides, keeping things straight, and walls with rooms.
 *
 *   node tests/outlines.js [early|late|moves]
 *
 * Needs `scriptorium-serve <folder> 5195`; TERRAIN_URL points it elsewhere, OUTLINES_CACHE
 * moves its browser profile. No host fonts.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadless, sleep } from './lib/headless.js';
import { insertPoint, planOf, readWalls, removePoints, stretchedWalls, wallBetween } from '../web/js/terrain/rooms.js';
import { pullStraight, straightened } from '../web/js/terrain/straight.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_URL = process.env.TERRAIN_URL ?? 'http://127.0.0.1:5195/terrain.html';
const CACHE_DIR = process.env.OUTLINES_CACHE ?? path.join(ROOT, '.cache');
// The parts of it can run beside each other.
const DEBUG_PORT = { late: 9362, moves: 9364 }[process.argv[2]] ?? 9361;
const inPart = (name) => [undefined, name].includes(process.argv[2]);

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || detail === '' ? '' : ` -- ${JSON.stringify(detail)}`}`);
}
const section = (title) => console.log(`\n--- ${title}`);
const near = (a, b, by = 0.05) => Math.abs(a - b) <= by;

section('1. the shapes, without a page');
{
  const box = [{ x: 0, y: 0 }, { x: 100, y: 0, own: [{ from: 0, to: 1, gone: true }] }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const more = insertPoint(box, 1, { x: 100, y: 50 });
  check('a side cut in two gives both halves what it had', more.length === 5 && more[1].own[0].gone && more[2].own[0].gone && more[2].own[0].to === 1, more);
  const back = removePoints(more, new Set([2]));
  check('and two that become one are again what they were', back.length === 4 && back[1].own.length === 2 && back[1].own[0].to === 0.5 && back[1].own[1].from === 0.5, back);
  const walls = { on: true, side: 'inside', thick: 10, inner: [], floors: [] };
  const ring = [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }];
  const add = (a, b) => walls.inner.push(wallBetween({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, { rings: [ring], inner: walls.inner, slack: 15 }));
  add([100, 4], [104, 297]);
  check('a wall drawn nearly upright is, and reaches both sides', walls.inner[0].d.x === 0 && walls.inner[0].ends.join() === 'sides,sides', walls.inner[0]);
  add([100, 150], [296, 150]);
  check('one that starts at it leans on it', walls.inner[1].ends[0] === walls.inner[0].id && walls.inner[1].ends[1] === 'sides', walls.inner[1]);
  add([4, 220], [298, 220]);
  check('one drawn right across it goes on to the far side', walls.inner[2].ends.join() === 'sides,sides', walls.inner[2]);
  const plan = planOf({ rings: [ring], walls, height: 3 }, 1);
  check('and all of them are cut where they meet', plan.pieces.filter((piece) => piece.key === walls.inner[0].id).length === 3 && plan.pieces.filter((piece) => piece.key === walls.inner[2].id).length === 2 && plan.pieces.filter((piece) => piece.key === '0.1').length === 3, plan.pieces.map((piece) => piece.key));
  const wide = planOf({ rings: [ring.map((p) => ({ ...p, x: p.x * 2 }))], walls, height: 3 }, 1);
  check('a wall that reached a side still does when the side moves', wide.laid[1].b.x === 600 && wide.laid[1].a.x === 100, wide.laid[1]);
  check('walls survive a file, and nonsense does not', JSON.stringify(readWalls(JSON.parse(JSON.stringify(walls)))) === JSON.stringify(walls) && readWalls({ thick: 'x' }) === null && readWalls({ thick: 9, inner: [{}, 4], floors: 'no', side: 'up' }).side === 'inside');
  const twice = stretchedWalls(walls, 2, 2);
  check('a map of another size stretches them along', twice.thick === 20 && twice.inner[0].at.x === walls.inner[0].at.x * 2);
  const bent = [[{ x: 0, y: 4 }, { x: 200, y: 0 }, { x: 205, y: 100 }, { x: 0, y: 100 }]];
  const [fixed] = straightened(bent);
  check('Make straight levels what is nearly level', fixed[0].y === 2 && fixed[1].y === 2 && fixed[1].x === 202.5 && fixed[2].x === 202.5 && fixed[3].x === 0, fixed);
  const pulled = pullStraight([ring], new Set(['0.2']), -20, 4, { guides: [], reach: 9 });
  check('a point close to level with its neighbour is pulled there', pulled.dy === 0 && pulled.dx === -20 && pulled.marks.length === 1, pulled);
  const guided = pullStraight([ring], new Set(['0.2']), -20, -40, { guides: [{ x: 283, y: 0, d: { x: 0, y: 1 } }], reach: 9 });
  check('and one close to a guide onto that', guided.dx === -17 && guided.dy === -40, guided);
}

mkdirSync(path.join(CACHE_DIR, 'shots'), { recursive: true });
const browser = await launchHeadless({ url: `${APP_URL}?fresh=1`, port: DEBUG_PORT, profileDir: path.join(CACHE_DIR, 'chrome-profile-outlines'), match: 'terrain', gpu: true });
const { evaluate, send } = browser;
const run = (body) => evaluate(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const T = window.terrain; ${body} })()`);
const KEYS = { Escape: ['Escape', 27], Delete: ['Delete', 46], Control: ['ControlLeft', 17], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40] };
const keyEvent = (type, key, modifiers = 0) => {
  const [code, windowsVirtualKeyCode] = KEYS[key] ?? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
  return send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
};
const press = async (key, modifiers = 0) => {
  await keyEvent('keyDown', key, modifiers);
  await keyEvent('keyUp', key, modifiers);
};
const [CTRL, SHIFT] = [2, 8];
const mouse = (type, [x, y], options = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...options });
/** Where a map pixel is on the page, at the height of the selected outline unless another is said. */
const screenAt = ([x, y], level = null) => run(`const a = T.actions.selectedArea(); const p = T.view.project(${x}, ${y}, ${level ?? '(a?.height ?? 0) + (a?.walls?.on ? a.walls.high : 0)'}); const b = document.getElementById('canvas').getBoundingClientRect(); return [p.x + b.left, p.y + b.top];`);
async function drag(points, { hold = false, level = null, ...options } = {}) {
  const at = [];
  for (const point of points) at.push(await screenAt(point, level));
  await mouse('mouseMoved', at[0], { button: 'none', buttons: 0, ...options });
  await mouse('mousePressed', at[0], options);
  for (let i = 1; i < at.length; i += 1) for (let step = 1; step <= 6; step += 1) await mouse('mouseMoved', at[i].map((v, axis) => at[i - 1][axis] + ((v - at[i - 1][axis]) * step) / 6), options);
  if (!hold) await mouse('mouseReleased', at.at(-1), options);
  return at.at(-1);
}
const click = (point, options = {}) => drag([point], options);
const button = async (selector) => {
  const at = await run(`const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({ block: 'nearest' }); await wait(30); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2];`);
  await mouse('mousePressed', at);
  await mouse('mouseReleased', at);
};
/** A chip in the panel. The walls and the outline itself are two tools, each with its letter. */
const chip = async (id, value) => {
  if (id === 'area-part') return press(value === 'walls' ? 's' : 'v');
  if (value === 'outline') return press('v');
  if (/^area-(kind|part)$/.test(id) && (await run('return T.state.tool;')) !== 'walls') await press('s');
  return button(`#${id} [data-value="${value}"]`);
};
const slide = (id, value) => run(`const e = document.getElementById('${id}-number'); e.focus(); e.value = '${value}'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); await wait(30);`);
/** Walls of 3 with the floor on the ground. */
const walled = async () => {
  await chip('area-kind', 'walls');
  await slide('terrain-height', 0);
};
const heightAt = (x, y) => run(`return T.field.at(${x}, ${y});`);
const ring = () => run(`return T.actions.selectedArea().rings[0].map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);`);
const area = () => run(`const { height, form, walls, rings } = T.actions.selectedArea(); return { height, form, walls, rings };`);
/** Puts all dividing walls in the middle of their lines, for what is measured from there. */
const centred = () => run(`const { setLean } = await import('/js/terrain/rooms.js'); const { id, walls } = T.actions.selectedArea(); T.field.editArea(id, { walls: setLean(walls, new Set(walls.inner.map((wall) => wall.id)), 0) }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); await wait(30);`);
const says = (id) => run(`const e = document.getElementById('${id}'); return e.checkVisibility() ? e.textContent : null;`);
const shot = async (name) => {
  await run('await wait(120); T.renderNow();');
  const { result, data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(CACHE_DIR, 'shots', `${name}.png`), Buffer.from((result?.data ?? data), 'base64'));
};
const boot = async () => {
  for (let i = 0; i < 100 && !(await evaluate('Boolean(window.terrain && window.terrain.booted)')); i += 1) await sleep(100);
};
/** One outline on an empty map, selected, seen from above. */
const start = (rings, more = '') => run(`T.field.clear(); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.change({ tool: 'edit', part: 'points', magnet: 'any', inset: 0, height: 3 });
  const { id } = T.field.addArea({ rings: ${JSON.stringify(rings.map((one) => one.map(([x, y]) => ({ x, y }))))}, height: 3, slope: 0 }); ${more}
  T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.view.fit(); T.relight(); await wait(60);`);
const HALL = [[200, 100], [900, 100], [900, 700], [200, 700]];

try {
  await boot();
  await run(`window.thrown = []; addEventListener('error', (e) => thrown.push(e.message)); addEventListener('unhandledrejection', (e) => thrown.push(String(e.reason)));
    const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const g = c.getContext('2d'); g.fillStyle = 'rgb(150,142,130)'; g.fillRect(0, 0, 1200, 900);
    const data = new DataTransfer(); data.items.add(new File([await new Promise((r) => c.toBlob(r))], 'outlines-smoke.png', { type: 'image/png' }));
    document.getElementById('canvas').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    for (let i = 0; i < 60 && !T.source; i += 1) await wait(50);`);

  section('2. points and lines');
  await start([HALL]);
  await click([550, 400]);
  await sleep(80);
  check('an outline opens with its points to work on', (await run(`return document.querySelector('#area-pick .is-on')?.textContent;`)) === 'Points' && (await says('snap-pill')) === 'CtrlHold to move without snapping', [await says('snap-pill')]);
  await drag([[850, 60], [940, 740]]);
  await drag([[900, 100], [960, 103]]);
  check('a box takes several points, and dragging one takes them all', (await ring()).join(' ') === '200,100 960,100 960,700 200,700', await ring());
  await press('z', CTRL);
  check('as one step to undo', (await ring()).join(' ') === '200,100 900,100 900,700 200,700', await ring());
  await click([900, 100]);
  await click([900, 700], { modifiers: SHIFT });
  await press('ArrowRight');
  await press('ArrowRight', SHIFT);
  check('Shift adds a point, and the arrows move both, ten at a time with Shift', (await ring()).join(' ') === '200,100 911,100 911,700 200,700', await ring());
  await press('Escape');
  check('Escape lets go of the points first', (await run('return Boolean(T.actions.selectedArea());')));
  await chip('area-pick', 'lines');
  await drag([[911, 400], [850, 430]]);
  check('a line is dragged as a whole, and stays level at both ends', (await ring()).join(' ') === '200,100 850,130 850,730 200,700' || (await ring()).join(' ') === '200,100 850,100 850,700 200,700', await ring());
  const [left, right] = await ring();
  await drag([[left, right].reduce((sum, p) => sum.map((v, i) => v + p[i] / 2), [0, 0]), [555, 60]], { hold: true });
  await mouse('mouseMoved', await screenAt([560, 40]), { modifiers: SHIFT });
  const straightUp = await ring();
  await mouse('mouseReleased', await screenAt([600, 40]), { modifiers: SHIFT });
  check('with Shift it only goes along one axis', straightUp[0][0] === 200 && straightUp[0][1] < 60, straightUp);
  await press('Delete');
  check('Delete with a line chosen deletes nothing', (await run('return T.field.areas.length;')) === 1 && /Choose Points/.test(await says('status-line')));

  section('3. straight');
  await start([HALL]);
  await click([550, 400]);
  await chip('area-pick', 'points');
  await drag([[900, 100], [960, 106]], { hold: true });
  const held = await run(`return document.getElementById('snap-pill').textContent;`);
  await shot('outlines-straight');
  const level = await ring();
  await keyEvent('keyDown', 'Control', CTRL);
  await sleep(60);
  const free = [await ring(), await says('snap-pill'), await run(`return document.getElementById('snap-pill').classList.contains('is-on');`)];
  await shot('outlines-ctrl');
  await keyEvent('keyUp', 'Control');
  await sleep(60);
  const again = await ring();
  await mouse('mouseReleased', await screenAt([960, 106]));
  check('a point is pulled level with the one beside it, and it says so', level[1][1] === 100 && near(level[1][0], 960, 2) && /Snapped/.test(held), [level, held]);
  check('Ctrl lets it go at once, with the mouse still, and the line lights up', near(free[0][1][1], 106, 1.5) && free[0][1][1] !== 100 && /off while/.test(free[1]) && free[2], free);
  check('and letting go of Ctrl brings it back', again[1][1] === 100, again);
  await start([[[200, 104], [900, 100], [905, 700], [200, 700]]]);
  await click([550, 400]);
  await button('#area-straight');
  check('Make straight does all sides at once', (await ring()).join(' ') === '200,102 902.5,102 902.5,700 200,700', await ring());
  await chip('area-pick', 'guide');
  await drag([[1000, 200], [1004, 600]]);
  check('a guide drawn nearly upright is upright', JSON.stringify(await run('return T.field.guides.map(({ d }) => d);')) === '[{"x":0,"y":1}]', await run('return T.field.guides;'));
  await chip('area-pick', 'lines');
  const guideX = await run('return T.field.guides[0].x;');
  await drag([[902.5, 400], [guideX - 6, 402]]);
  check('a line snaps to it', near((await ring())[1][0], guideX, 0.06) && near((await ring())[2][0], guideX, 0.06), [await ring(), guideX]);
  check('and it is not in the ground', near(await heightAt(guideX + 5, 850), 0));
  await shot('outlines-guide');
  await chip('area-pick', 'guide');
  await click([guideX, 800]);
  await press('Delete');
  check('a click and Delete take it away, and not the outline', (await run('return [T.field.guides.length, T.field.areas.length];')).join() === '0,1');
  await press('z', CTRL);
  check('undo brings it back', (await run('return T.field.guides.length;')) === 1);
  await run('T.field.setGuides([]);');

  if (inPart('early')) {
  section('4. walls');
  await start([HALL]);
  await click([550, 400]);
  await chip('area-kind', 'walls');
  check('its height is the floor, and the walls go up from there', near(await heightAt(202, 400), 6) && near(await heightAt(550, 400), 3), [await heightAt(202, 400), await heightAt(550, 400)]);
  await slide('walls-high', 1.5);
  check('how high they are is a number of its own', near(await heightAt(202, 400), 4.5) && near(await heightAt(550, 400), 3), [await heightAt(202, 400), await heightAt(550, 400)]);
  await slide('walls-high', 3);
  await slide('terrain-height', 0);
  await slide('walls-thick', 30);
  check('one click makes walls of a solid outline', near(await heightAt(215, 400), 3) && near(await heightAt(550, 400), 0) && near(await heightAt(885, 400), 3) && near(await heightAt(190, 400), 0), [await heightAt(215, 400), await heightAt(550, 400)]);
  check('thickness is where it was set', near(await heightAt(226, 400), 3) && near(await heightAt(235, 400), 0), [await heightAt(226, 400), await heightAt(235, 400)]);
  await chip('walls-side', 'outside');
  const outside = [await heightAt(180, 400), await heightAt(210, 400), await heightAt(180, 80)];
  await chip('walls-side', 'middle');
  const middle = [await heightAt(190, 400), await heightAt(210, 400), await heightAt(220, 400), await heightAt(190, 90)];
  await chip('walls-side', 'inside');
  check('outside of the line, or on it, corners too', near(outside[0], 3) && near(outside[1], 0) && near(outside[2], 3) && near(middle[0], 3) && near(middle[1], 3) && near(middle[2], 0) && near(middle[3], 3), { outside, middle });
  await drag([[500, 104], [508, 690]]);
  await centred();
  const wall = await area();
  check('a drag from wall to wall is a new wall, straight, and reaches both', wall.walls.inner.length === 1 && wall.walls.inner[0].d.x === 0 && wall.walls.inner[0].ends.join() === 'sides,sides' && near(await heightAt(504, 400), 3), wall.walls);
  await click([504, 350]);
  await mouse('mouseMoved', await screenAt([700, 380]), { button: 'none', buttons: 0 });
  await sleep(40);
  const hanging = [await run('return T.actions.selectedArea().walls.inner.length;'), await run('return T.canUndo?.() ?? null;')];
  await press('Escape');
  check('a click starts one that follows the pointer, and Escape stops it', hanging[0] === 2 && (await area()).walls.inner.length === 1, hanging);
  await click([504, 350]);
  await mouse('mouseMoved', await screenAt([700, 380]), { button: 'none', buttons: 0 });
  await click([880, 356]);
  await centred();
  check('another one from that to the other side', (await area()).walls.inner[1].ends.join() === `${wall.walls.inner[0].id},sides` && near(await heightAt(700, 350), 3), (await area()).walls.inner);
  await shot('outlines-walls');
  const rooms = () => run('return T.actions.selectedArea().plan.rooms().list.map(({ size, floor }) => ({ size, floor }));');
  check('and that makes three rooms', (await rooms()).length === 3, await rooms());

  await press('v');
  check('Select has the outline, and how thick its walls are', (await run(`return document.getElementById('area-pick').checkVisibility() && document.getElementById('area-kind').checkVisibility() && document.getElementById('walls-thick').checkVisibility();`)));
  await run('T.field.addArea({ rings: [[{ x: 1000, y: 200 }, { x: 1100, y: 200 }, { x: 1100, y: 300 }, { x: 1000, y: 300 }]], height: 2, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 });');
  await press('s');
  await click([1050, 250], { level: 2 });
  await shot('outlines-solid');
  await drag([[1050, 250], [1050, 400]]);
  await press('Delete');
  check('in Walls a solid outline waits to be given walls, and is not dragged off or deleted', (await ring()).join(' ') === '1000,200 1100,200 1100,300 1000,300' && (await run('return T.actions.isWalled();')) === false && (await says('area-kind')) !== null && (await says('walls-side')) === null, await ring());
  await run('T.actions.deleteArea();');
  section('5. a single piece');
  await press('v');
  await click([504, 60]);
  await click([504, 500]);
  check('a click on a wall of an outline that is not selected takes that piece at once', (await says('wall-which')) === 'This piece of wall');
  await press('Escape');
  await click([504, 500]);
  check('a click with Select takes the piece between two walls', (await says('wall-which')) === 'This piece of wall' && (await run('return T.actions.pieces().first.from;')) > 0.3, [await says('wall-which')]);
  await slide('wall-thick', 90);
  await slide('wall-high', 5);
  check('it gets a thickness and height of its own, the rest does not', near(await heightAt(465, 550), 5) && near(await heightAt(504, 550), 5) && near(await heightAt(504, 200), 3) && near(await heightAt(465, 200), 0), [await heightAt(465, 550), await heightAt(504, 200)]);
  await shot('outlines-piece');
  await click([700, 350], { modifiers: SHIFT });
  check('Shift adds another, and says what differs', (await says('wall-which')) === 'These 2 pieces of wall' && (await run('return T.actions.pieces().thick;')) === null);
  await press('Escape');
  await click([504, 500], { level: 5 });
  await button('#wall-same');
  check('Like the rest takes it all away again', near(await heightAt(465, 550), 0) && near(await heightAt(504, 550), 3));
  await press('Delete');
  check('Delete leaves an opening, and one room less', near(await heightAt(504, 550), 0) && (await rooms()).length === 2 && (await run('return T.field.areas.length;')) === 1, await rooms());
  await shot('outlines-opening');
  await press('Delete');
  check('and puts it back', near(await heightAt(504, 550), 3) && (await rooms()).length === 3);
  await click([880, 500]);
  await press('Delete');
  check('a piece of the outside wall can go as well', near(await heightAt(885, 550), 0) && near(await heightAt(885, 200), 3), [await heightAt(885, 550), await heightAt(885, 200)]);
  await press('z', CTRL);
  await click([504, 200]);
  await drag([[504, 200], [600, 210]]);
  check('a chosen wall is dragged across, and the wall on it follows', near(await heightAt(600, 550), 3) && near(await heightAt(504, 550), 0) && near(await heightAt(550, 350), 0) && near(await heightAt(700, 350), 3), [await heightAt(600, 550), await heightAt(550, 350)]);
  await press('z', CTRL);
  await click([700, 350]);
  const end = await run('const l = T.actions.selectedArea().plan.laid[1]; return [l.b.x, l.b.y];');
  await drag([end, [750, end[1]]]);
  check('its round end makes it shorter, which leaves a doorway', near(await heightAt(850, 350), 0) && near(await heightAt(700, 350), 3) && (await rooms()).length === 2, [await heightAt(850, 350), await rooms()]);
  await press('z', CTRL);
  await drag([end, [750, end[1]]]);
  check('and that needs no click on the wall first', near(await heightAt(850, 350), 0) && near(await heightAt(700, 350), 3), await heightAt(850, 350));
  await press('z', CTRL);
  await drag([[900, 400], [940, 400]]);
  check('pulling at the line of a side still makes a point', (await ring()).length === 5, await ring());
  await press('z', CTRL);
  await click([900, 400]);
  check('and a click there only takes the wall', (await ring()).length === 4 && (await says('wall-which')) === 'This piece of wall', await ring());
  await press('Escape');
  await shot('outlines-select');

  section('6. rooms');
  await chip('area-part', 'rooms');
  await click([350, 400], { level: 0 });
  await slide('room-floor', 1.5);
  check('the card says it is about the room, and has nothing about walls', (await says('wall-which')) === 'This room' && (await says('walls-side')) === null && (await run(`return !document.getElementById('terrain-height').checkVisibility();`)));
  check('a room gets a floor, the others keep the ground', near(await heightAt(350, 400), 1.5) && near(await heightAt(700, 200), 0) && near(await heightAt(215, 400), 4.5) && near(await heightAt(885, 200), 3), [await heightAt(350, 400), await heightAt(215, 400), await heightAt(885, 200)]);
  check('a wall counts from the floor beside it, and between two rooms from the higher one', near(await heightAt(504, 400), 4.5) && near(await heightAt(700, 350), 3), [await heightAt(504, 400), await heightAt(700, 350)]);
  check('the foot of its walls has no gap', (await run('let least = 9; for (let x = 212; x < 480; x += 0.5) least = Math.min(least, T.field.at(x, 300)); return least;')) > 1.45);
  await shot('outlines-rooms');
  await chip('area-part', 'walls');
  await drag([[215, 400], [500, 400]]);
  await centred();
  check('a wall through it leaves both halves that floor', near(await heightAt(350, 250), 1.5) && near(await heightAt(350, 550), 1.5) && (await rooms()).length === 4, await rooms());
  await run('T.view.fit({ tilt: 42, turn: -24 });');
  await shot('outlines-tilted');
  await chip('area-part', 'rooms');
  await click([800, 145], { level: 0 });
  await shot('outlines-room-tilted');
  await slide('room-floor', 2);
  check('it works on a tilted map too', near(await heightAt(700, 200), 2), await heightAt(700, 200));
  await run('T.view.fit();');

  section('7. walls with the rest');
  await chip('area-part', 'outline');
  await chip('area-pick', 'lines');
  await drag([[900, 500], [1000, 500]]);
  check('a bigger outline takes its walls along, attached ones too', near(await heightAt(985, 500), 3) && near(await heightAt(950, 350), 5) && near(await heightAt(885, 500), 0), [await heightAt(985, 500), await heightAt(950, 350)]);
  const before = await run('return [...T.field.heights].reduce((a, b) => a + b, 0);');
  const kept = await area();
  await run(`T.autosave.saveNow ? await T.autosave.saveNow() : await wait(2500);`);
  const saved = await run(`return JSON.parse(JSON.stringify(T.field.save()));`);
  const read = await run(`const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js'); const { createField } = await import('/js/terrain/field.js');
    const file = await terrainToFile({ source: T.source, items: T.field.save(), settings: {} }); const back = await terrainFromFile(new File([file], 'a.terrain.json'));
    const field = createField(T.source, back.itemsFor(T.source)); return [...field.heights].reduce((a, b) => a + b, 0);`);
  check('a file gives exactly the same ground back', near(read, before, 1e-3) && saved[0].walls.inner.length === 3, [before, read]);
  await chip('area-kind', 'solid');
  const solid = await heightAt(350, 550);
  await chip('area-kind', 'walls');
  check('solid again and back keeps the rooms', near(solid, 0) && JSON.stringify((await area()).walls) === JSON.stringify(kept.walls), [solid]);
  await chip('area-part', 'outline');
  await slide('terrain-height', 1);
  check('a higher floor leaves the rooms that have their own', near(await heightAt(215, 550), 4.5) && near(await heightAt(350, 550), 1.5) && near(await heightAt(700, 550), 1) && near(await heightAt(985, 550), 4), [await heightAt(215, 550), await heightAt(700, 550), await heightAt(985, 550)]);
  await slide('terrain-height', 0);
  await slide('walls-high', 4);
  check('Wall height raises the walls and leaves the floors', near(await heightAt(215, 550), 5.5) && near(await heightAt(350, 550), 1.5), [await heightAt(215, 550), await heightAt(350, 550)]);
  await button('#terrain-crown');
  check('battlements stand on the walls and not on the floor', (await run(`let most = 0; for (let y = 120; y < 680; y += 2) most = Math.max(most, T.field.at(206, y)); return most;`)) > 5.8 && near(await heightAt(350, 550), 1.5));
  await run('T.view.fit({ tilt: 42, turn: -24 });');
  await shot('outlines-done');
  await run('T.view.fit(); T.change({ part: "points", crown: null });');
  await drag([[400, 250], [450, 280]], { level: 4 });
  check('dragged as a whole, rooms and floors go along', near(await heightAt(265, 580), 5.5) && near(await heightAt(400, 580), 1.5) && near(await heightAt(215, 550), 0), [await heightAt(265, 580), await heightAt(400, 580)]);
  await press('d', CTRL);
  check('a copy one higher has its floors one higher', near(await heightAt(265, 580), 6.5) && near(await heightAt(400, 580), 2.5), [await heightAt(400, 580)]);

  }
  if (inPart('late')) {
  section('8. variables in rooms and pieces of wall');
  await start([HALL]);
  await click([550, 400]);
  await walled();
  await chip('walls-side', 'inside');
  await slide('walls-thick', 30);
  await drag([[504, 104], [504, 690]]);
  await centred();
  await chip('area-part', 'rooms');
  await click([350, 400], { level: 0 });
  await slide('room-floor', 1.25);
  /** Saves the number of a setting as a variable, or picks one, by the button beside it. */
  const byList = async (key, { save = null, pick = null, offset = null }) => {
    await button(`#link-${key}`);
    await run(`for (let i = 0; i < 40 && !document.getElementById('variable-save') && !document.querySelector('.variable-pick'); i += 1) await wait(50);`);
    if (offset !== null) await run(`const e = document.getElementById('variable-offset'); e.focus(); e.value = '${offset}'; e.dispatchEvent(new Event('input', { bubbles: true })); await wait(20);`);
    if (save) await run(`document.getElementById('variable-name').value = ${JSON.stringify(save)};`);
    if (save) check('a text box has no list of the browser under it', (await run(`return [...document.querySelectorAll('input')].filter((e) => e.type !== 'file' && e.autocomplete !== 'off').map((e) => e.id);`)).length === 0);
    if (save) await button('#variable-save');
    else await run(`[...document.querySelectorAll('.variable-pick')].find((e) => e.querySelector('strong').textContent === ${JSON.stringify(pick)}).click(); await wait(30);`);
  };
  const shown = () => run(`return [...document.querySelectorAll('#terrain-panel .linked')].filter((e) => e.checkVisibility()).map((e) => e.textContent);`);
  const setVar = (name, value) => run(`T.actions.setVariable(T.field.variables.find((one) => one.name === ${JSON.stringify(name)}).id, { value: ${value} }); await wait(30);`);
  await byList('floor', { save: 'Cellar' });
  check('a floor is saved as a variable, and shows it', (await shown()).join() === 'Cellar' && (await run('return T.actions.usesOf(T.field.variables[0].id);')) === 1, await shown());
  await shot('outlines-floor-variable');
  await click([700, 400], { level: 0 });
  check('another room does not have it', (await shown()).length === 0);
  await byList('floor', { pick: 'Cellar', offset: 0.5 });
  check('it can have it with a little more', near(await heightAt(700, 400), 1.75) && (await shown()).join() === 'Cellar +0.5', [await heightAt(700, 400), await shown()]);
  await setVar('Cellar', 2);
  check('change the variable and both floors follow, with the walls on them', near(await heightAt(350, 400), 2) && near(await heightAt(700, 400), 2.5) && near(await heightAt(215, 400), 5) && near(await heightAt(885, 400), 5.5), [await heightAt(350, 400), await heightAt(700, 400)]);
  await press('z', CTRL);
  check('and that is one step back', near(await heightAt(350, 400), 1.25) && near(await heightAt(700, 400), 1.75));
  await press('v');
  await click([504, 250]);
  await slide('wall-thick', 60);
  await byList('pieceThick', { save: 'Thick wall' });
  await byList('pieceHigh', { pick: 'Cellar', offset: 3 });
  await shot('outlines-piece-variable');
  await setVar('Thick wall', 100);
  await setVar('Cellar', 1);
  check('a piece of wall follows two of them', near(await heightAt(460, 400), 5.5) && near(await heightAt(504, 400), 5.5) && near(await heightAt(215, 400), 4) && (await shown()).join() === 'Cellar +3,Thick wall', [await heightAt(460, 400), await shown()]);
  const again8 = await run(`const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js'); const { linkedIn } = await import('/js/terrain/rooms.js');
    const file = await terrainToFile({ source: T.source, items: T.field.save(), settings: {} }); const back = await terrainFromFile(new File([file], 'a.terrain.json'));
    const links = (items) => JSON.stringify(linkedIn(items.find((one) => one.kind === 'area'))); return [links(T.field.save()) === links(back.itemsFor(T.source)), linkedIn(back.itemsFor(T.source)[0]).length];`);
  check('a file keeps all four', again8[0] && again8[1] === 4, again8);
  await run(`T.field.addArea({ rings: [[{ x: 300, y: 300 }, { x: 380, y: 300 }, { x: 380, y: 360 }, { x: 300, y: 360 }]], height: 2, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 });`);
  await slide('wall-high', 5);
  check('set by hand, it is its own number again', (await shown()).join() === 'Thick wall', await shown());
  await press('s');
  await drag([[215, 450], [490, 450]]);
  await setVar('Cellar', 0.5);
  check('a room cut in two follows with both halves', near(await heightAt(350, 200), 0.5) && near(await heightAt(350, 600), 0.5), [await heightAt(350, 200), await heightAt(350, 600)]);

  section('8b. one floor for all rooms');
  {
    const floors = () => run(`return T.actions.selectedArea().plan.rooms().list.filter((r) => r.size > 4).map((r) => r.floor + (r.link ? 'v' : '')).join();`);
    await start([HALL]);
    await click([550, 400]);
    await walled();
    await slide('walls-thick', 30);
    await drag([[504, 104], [504, 690]]);
    await chip('area-part', 'rooms');
    await click([350, 400], { level: 0 });
    check('there is no button for it while all floors are the same', (await says('room-all')) === null, await says('room-all'));
    await slide('room-floor', 1.5);
    check('it is there once they differ', (await says('room-all')) === 'Same in all rooms');
    await shot('outlines-room-all');
    await byList('floor', { save: 'Ground floor' });
    await button('#room-all');
    check('one press gives all rooms that floor, with its variable, and it is gone again', (await floors()) === '1.5v,1.5v' && near(await heightAt(700, 400), 1.5) && (await says('room-all')) === null, await floors());
    await setVar('Ground floor', 2);
    check('so they all follow the variable', near(await heightAt(350, 400), 2) && near(await heightAt(700, 400), 2));
    await press('z', CTRL);
    await press('z', CTRL);
    check('and it is one step to undo', (await floors()).split(',').sort().join() === '1.5v,null', await floors());
  }

  section('8c. variables in an order, in groups, starred, locked and off');
  {
    const vars = () => run(`return T.actions.variables().map((v) => (v.group ? v.group + '/' : '') + v.name).join();`);
    const at = (name) => `[...document.querySelectorAll('.variable-row')].find((e) => e.querySelector('[aria-label=Name]').value === '${name}')`;
    const point = (code, part = 0.5) => run(`const e = ${code}; e.scrollIntoView({ block: 'nearest' }); await wait(30); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height * ${part}];`);
    const tapOn = async (code) => { const p = await point(code); await mouse('mousePressed', p); await mouse('mouseReleased', p); await sleep(40); };
    const pull = async (code, to, part, stop = null) => {
      const from = await point(`${code}.querySelector('.grip')`);
      const end = await point(to, part);
      await mouse('mousePressed', from);
      for (let i = 1; i <= 5; i += 1) await mouse('mouseMoved', from.map((v, n) => v + ((end[n] - v) * i) / 5));
      if (stop) await stop();
      await mouse('mouseReleased', end);
      await sleep(40);
    };
    const item = async (text) => { const p = await point(`[...document.querySelectorAll('.press-item')].find((e) => e.textContent.endsWith('${text}'))`); await mouse('mouseMoved', p, { button: 'none', buttons: 0 }); await mouse('mousePressed', p); await mouse('mouseReleased', p); await sleep(60); };
    await start([HALL]);
    await click([550, 400]);
    await run(`T.field.setVariables([]); const ids = ['Wall', 'Tower', 'Roof', 'Pit'].map((name, i) => { const id = T.actions.addVariable(); T.actions.setVariable(id, { name, value: i + 1 }); return id; }); T.actions.setVariable(ids[2], { from: ids[1] }); T.actions.link('height', ids[1]); await wait(50);`);
    const before = await vars();
    await button('#tool-variables');
    await pull(at('Pit'), at('Wall'), 0.1, () => shot('outlines-variables-drag'));
    check('dragging the grip puts a variable somewhere else', before === 'Wall,Tower,Roof,Pit' && (await vars()) === 'Pit,Wall,Tower,Roof', await vars());
    await pull(at('Pit'), at('Roof'), 0.9, () => press('Escape'));
    check('Escape lets go of it, and the window stays', (await vars()) === 'Pit,Wall,Tower,Roof' && (await run(`return Boolean(document.getElementById('variable-window'));`)), await vars());
    await run(`${at('Pit')}.querySelector('.grip').focus();`);
    await press('ArrowDown');
    check('the arrow keys move it too, and it keeps the focus', (await vars()) === 'Wall,Pit,Tower,Roof' && (await run(`return document.activeElement === ${at('Pit')}.querySelector('.grip');`)), await vars());
    await tapOn(`${at('Tower')}.querySelector('[aria-label=Group]')`);
    await item('New group');
    check('a new group is ready to be named', (await vars()) === 'Wall,Pit,Group/Tower,Roof' && (await run(`return document.activeElement.getAttribute('aria-label') + document.activeElement.value;`)) === 'Name of the groupGroup', await vars());
    await send('Input.insertText', { text: 'Castle' });
    await run('document.activeElement.blur(); await wait(40);');
    await tapOn(`${at('Wall')}.querySelector('[aria-label=Group]')`);
    await item('Castle');
    check('another one joins it from the menu', (await vars()) === 'Pit,Castle/Tower,Castle/Wall,Roof', await vars());
    await pull(at('Roof'), at('Tower'), 0.1);
    check('or by being dragged in', (await vars()) === 'Pit,Castle/Roof,Castle/Tower,Castle/Wall', await vars());
    await pull(`document.querySelector('.variable-group')`, at('Pit'), 0.1);
    check('the head of a group takes all of it along', (await vars()) === 'Castle/Roof,Castle/Tower,Castle/Wall,Pit', await vars());
    await tapOn(`${at('Tower')}.querySelector('[aria-label=Star]')`);
    await tapOn(`${at('Wall')}.querySelector('[aria-label=Lock]')`);
    const locked = await run(`T.actions.setVariable(T.actions.variables().find((v) => v.name === 'Wall').id, { value: 9 }); T.actions.removeVariable(T.actions.variables().find((v) => v.name === 'Wall').id); const e = ${at('Wall')}; return { value: T.actions.variables().find((v) => v.name === 'Wall')?.value, off: [...e.querySelectorAll('input, select, [aria-label=Delete]')].every((n) => n.disabled) };`);
    check('a locked one cannot be changed or deleted', locked.value === 1 && locked.off, locked);
    await tapOn(`${at('Tower')}.querySelector('.switch input')`);
    const typed = `const e = ${at('Tower')}.querySelector('[inputmode]'); e.focus(); e.value = '5'; e.dispatchEvent(new Event('input', { bubbles: true })); e.blur(); await wait(60);`;
    await run(typed);
    const says_ = await run(`return ${at('Tower')}.querySelector('.note').textContent + '|' + ${at('Tower')}.querySelector('[inputmode]').value;`);
    check('one that is off can be changed, and nothing follows yet', near(await heightAt(550, 400), 2) && (await run(`return T.actions.linkOf('height') !== null && T.actions.variables().find((v) => v.name === 'Roof').value;`)) === 3 && says_ === 'Used by 1 outline and 1 variable, which stay at 2|5', says_);
    await shot('outlines-variables');
    const file = await run(`const { readVariables } = await import('/js/terrain/variables.js'); const flat = (all) => JSON.stringify(all.map((v) => Object.entries(v).sort())); return flat(readVariables(JSON.parse(JSON.stringify(T.actions.variables())))) === flat(T.actions.variables());`);
    check('all of it is kept in the file', file);
    await tapOn(`${at('Tower')}.querySelector('.switch input')`);
    check('switched on again, everything follows', near(await heightAt(550, 400), 5) && (await run(`return T.actions.variables().find((v) => v.name === 'Roof').value;`)) === 6, await heightAt(550, 400));
    await tapOn(`document.querySelector('.variable-group .switch input')`);
    const grouped = await run(`return T.actions.variables().map((v) => Number(Boolean(v.off))).join('');`);
    check('a group is switched off at once, but for what is locked', grouped === '1100', grouped);
    await tapOn(`document.querySelector('.variable-group [aria-label=Fold]')`);
    check('and folds', (await run(`return [...document.querySelectorAll('.variable-row')].filter((e) => e.checkVisibility()).length;`)) === 1);
    await tapOn(`document.querySelector('.variable-group [aria-label=Fold]')`);
    await button('#variable-window-size');
    await shot('outlines-variables-small');
    const out = await run(`return [...document.querySelectorAll('.variable-row, .variable-group')].flatMap((row) => { const b = row.getBoundingClientRect(); return [...row.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < b.left - 1 || r.right > b.right + 1); }).map((e) => e.outerHTML.slice(0, 60)); });`);
    const wide = await run(`const b = document.querySelector('#variable-window .block').parentElement; return b.scrollWidth - b.clientWidth;`);
    check('in the small window everything stays inside its row, and nothing makes it wider', out.length === 0 && wide <= 0, [out, wide]);
    await button('#variable-window [aria-label=Close]');
    await run(`document.getElementById('link-height').click(); await wait(80);`);
    await shot('outlines-variables-pick');
    await run(`document.querySelector('#variable-popover .round-button').click();`);
    await button('#tool-variables');
    await tapOn(`document.querySelector('.variable-group [aria-label="Take apart"]')`);
    check('taken apart, the variables stay', (await vars()) === 'Roof,Tower,Wall,Pit', await vars());
    await button('#variable-window-size');
    await button('#variable-window [aria-label=Close]');
  }

  section('9. ends that meet share a point');
  const move = async (point, options = {}) => {
    await mouse('mouseMoved', await screenAt(point), { button: 'none', buttons: 0, ...options });
    await sleep(40);
  };
  /** What a small part of the map around a point looks like. */
  const bright = (point) => run(`T.renderNow(); const p = T.view.project(${point[0]}, ${point[1]}, 3); let most = 0; for (const c of document.querySelectorAll('canvas')) { if (c.id !== 'overlay' && !c.matches('#canvas ~ canvas')) continue; const g = c.getContext('2d'); if (!g) continue; const d = g.getImageData(p.x * devicePixelRatio, p.y * devicePixelRatio, 1, 1).data; if (d[3]) most = Math.max(most, d[0] + d[1] + d[2]); } return most;`);
  /** Beside the line and still in a dot, so that the lit line of the wall does not count. */
  const dotAt = ([x, y]) => bright([x, y + 4]);
  const TURNED = [[250, 120], [900, 160], [865, 720], [215, 680]];
  await start([TURNED]);
  await click([550, 400]);
  await walled();
  await slide('walls-thick', 30);
  const lines = () => run('return T.actions.selectedArea().plan.laid.map(({ a, b, wall }) => ({ a: [a.x, a.y], b: [b.x, b.y], ends: wall.ends }));');
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.01;
  await move([600, 155]);
  const onWall = [600, 120 + (350 / 650) * 40];
  check('a dot shows where a wall would start, on the wall and not at the pointer', (await dotAt(onWall)) > 700, await dotAt(onWall));
  await shot('outlines-dot');
  await keyEvent('keyDown', 'Control', CTRL);
  await sleep(60);
  const loose = [await dotAt(onWall), await says('snap-pill')];
  await shot('outlines-dot-free');
  await keyEvent('keyUp', 'Control');
  await sleep(60);
  check('with Ctrl it is at the pointer, at once, and comes back', loose[0] < 700 && /off while/.test(loose[1]) && (await dotAt(onWall)) > 700, loose);
  await drag([[256, 128], [858, 712]]);
  const corner = (await lines())[0];
  check('near two corners a wall is on exactly those', same(corner.a, TURNED[0]) && same(corner.b, TURNED[2]) && corner.ends.every((end) => end.corner), corner);
  await chip('area-part', 'outline');
  await chip('area-pick', 'points');
  await drag([TURNED[0], [180, 60]], { modifiers: CTRL });
  const pulled9 = [(await ring())[0], (await lines())[0].a];
  check('pull the corner away and the wall comes along', Math.hypot(pulled9[0][0] - 180, pulled9[0][1] - 60) < 2 && Math.hypot(pulled9[0][0] - pulled9[1][0], pulled9[0][1] - pulled9[1][1]) < 0.1, pulled9);
  await shot('outlines-corner');
  await press('Delete');
  const without = await lines();
  check('without that corner the wall is still a wall', (await ring()).length === 3 && without.length === 1 && without[0].ends[0] === 'sides' && without[0].ends[1].corner, without);
  await start([TURNED]);
  await click([550, 400]);
  await walled();
  await slide('walls-thick', 30);
  await drag([[600, 142], [580, 420]], { modifiers: CTRL });
  await drag([[232, 400], [586, 428]]);
  const two = await lines();
  check('a wall to the open end of another is on that end, not a little past it', two.length === 2 && same(two[0].b, two[1].b) && two[1].ends[1].wall && two[1].ends[1].n === 1, two);
  await drag([[886, 440], [576, 414]]);
  const three = await lines();
  check('and a third one too', same(three[0].b, three[2].b), three);
  await press('v');
  await drag([three[0].b, [560, 500]], { modifiers: CTRL });
  const after9 = await lines();
  check('drag that end and all three go', Math.hypot(after9.find(({ b }) => Math.hypot(b[0] - 560, b[1] - 500) < 3)?.b[0] - 560) < 3 && after9.every(({ b }) => same(b, after9[0].b)), after9);
  await shot('outlines-joined');
  const glued = await run(`const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js'); const { createField } = await import('/js/terrain/field.js');
    const file = await terrainToFile({ source: T.source, items: T.field.save(), settings: {} }); const back = await terrainFromFile(new File([file], 'a.terrain.json')); const field = createField(T.source, back.itemsFor(T.source));
    const of = (one) => one.areas[0].plan.laid.flatMap(({ a, b }) => [a.x, a.y, b.x, b.y]); const [was, now] = [of(T.field), of(field)]; return { off: Math.max(...now.map((x, i) => Math.abs(x - was[i]))), ends: field.areas[0].walls.inner.map(({ ends }) => ends) };`);
  check('a file keeps them together', glued.off < 0.01 && glued.ends.length === 3 && glued.ends[2].some((end) => end?.wall), glued);
  await start([TURNED]);
  await click([550, 400]);
  await walled();
  await click([600, 142]);
  await move([580, 420], { modifiers: CTRL });
  await click([580, 420], { modifiers: CTRL });
  await click([590, 430]);
  await move([700, 600]);
  await mouse('mouseWheel', await screenAt([700, 600]), { button: 'none', buttons: 0, deltaX: 0, deltaY: -240 });
  await sleep(300);
  await move([858, 712]);
  await click([858, 712]);
  const clicked = await lines();
  check('drawn with clicks it starts on the end of another wall too, also when the map is zoomed meanwhile', clicked.length === 2 && same(clicked[0].b, clicked[1].a) && same(clicked[1].b, TURNED[2]) && clicked[1].ends.every((end) => typeof end === 'object'), clicked);
  await press('z', CTRL);
  check('and is one step to undo', (await lines()).length === 1);
  await start([TURNED], `T.field.editArea(id, { height: 0, walls: { on: true, side: 'inside', high: 3, thick: 30, floors: [], inner: [{ id: 'old', at: { x: 560, y: 430 }, d: { x: 0.7071, y: 0.7071 }, ends: ['sides', 'sides'], own: [] }] } });`);
  await click([232, 400]);
  await chip('area-part', 'outline');
  const was9 = (await lines())[0].a;
  await run(`const { rings } = T.actions.selectedArea(); T.field.editArea(T.actions.selectedArea().id, { rings: [rings[0].toSpliced(1, 0, { x: ${was9[0]} + 6, y: ${was9[1]} + 0.4 })] }); await wait(30);`);
  await drag([[was9[0] + 6, was9[1] + 0.4], [was9[0] + 6, was9[1] - 40]], { modifiers: CTRL });
  const mended = [(await ring())[1], (await lines())[0].a];
  check('an end from before that is as good as on a corner is held by it too', Math.hypot(mended[0][0] - mended[1][0], mended[0][1] - mended[1][1]) < 0.1, [was9, mended]);

  // A bend in the open, as in a drawn dungeon: both walls stop at one point.
  const cornerOf = async (to, lean = false) => {
    await start([HALL]);
    await click([550, 400]);
    await walled();
    await slide('walls-thick', 40);
    await drag([[210, 400], [500, 400]]);
    await drag([[500, 400], to]);
    if (!lean) await centred();
    return (await area()).walls.inner;
  };
  const square = await cornerOf([500, 250]);
  check('a square bend is filled right to its corner, and no further', square.length === 2 && near(await heightAt(516, 416), 3, 0.4) && near(await heightAt(486, 414), 3, 0.2) && near(await heightAt(526, 426), 0, 0.4) && near(await heightAt(526, 400), 0, 0.4), [await heightAt(516, 416), await heightAt(526, 426)]);
  await run('T.view.fit({ tilt: 42, turn: -24 });');
  await shot('outlines-bend');
  await run('T.view.fit();');
  await cornerOf([600, 500]);
  check('a slanted one too, on its outside', near(await heightAt(503, 383), 3, 0.5) && near(await heightAt(512, 372), 0, 0.5), [await heightAt(503, 383), await heightAt(512, 372)]);
  await shot('outlines-slant');

  // The same, on one side of the line. From the left and then up it is the outside of the bend, then the inside.
  await cornerOf([500, 250], true);
  const outer = [await heightAt(350, 420), await heightAt(350, 385), await heightAt(520, 420), await heightAt(520, 300), await heightAt(480, 300), await heightAt(550, 420)];
  await shot('outlines-lean');
  check('a wall is on one side of its line, the next one goes on along the same side, and their bend is whole', outer.map((h) => Math.round(h)).join() === '3,0,3,3,0,0', outer);
  await press('v');
  await click([350, 420]);
  check('its side is there to choose', (await run(`return document.querySelector('#wall-lean .is-on')?.textContent;`)) === 'One side');
  await press('o');
  const flipped = [await heightAt(350, 420), await heightAt(350, 385), await run(`return document.querySelector('#wall-lean .is-on')?.textContent;`)];
  await chip('wall-lean', '0');
  check('O puts it on the other side, and Middle in the middle', near(flipped[0], 0) && near(flipped[1], 3) && flipped[2] === 'Other side' && near(await heightAt(350, 415), 3) && near(await heightAt(350, 385), 3) && near(await heightAt(350, 430), 0), flipped);
  const kept9 = await run(`const { readWalls } = await import('/js/terrain/rooms.js'); const { walls } = T.actions.selectedArea(); return JSON.stringify(readWalls(JSON.parse(JSON.stringify(walls))).inner.map(({ lean, side }) => [lean, side])) === JSON.stringify(walls.inner.map(({ lean, side }) => [lean, side]));`);
  check('a file keeps the sides', kept9);
  await press('s');
  await click([700, 104]);
  await move([700, 500]);
  const before9 = await area();
  await press('o');
  const after = await area();
  const pills = [];
  for (let i = 0; i < 3; i += 1) {
    await sleep(100); // it changes with the next picture on the screen
    pills.push(await says('side-pill'));
    await shot(`ghost-side-${i}`);
    await press('o');
  }
  check('it says on which side of the line that is, and the third is centred on it', pills.map((text) => text?.replace(/^O|\. .*/g, '')).sort().join() === 'Centred on the line,Left of the line,Right of the line' && pills[1].includes('Centred'), pills);
  await click([700, 690]);
  check('which is gone with the wall done', (await says('side-pill')) === null);
  check('O works while a wall is drawn, too', before9.walls.inner.length === 3 && before9.walls.inner[2].lean === -after.walls.inner[2].lean && (await area()).walls.inner[2].lean === after.walls.inner[2].lean, [before9.walls.inner[2], after.walls.inner[2]]);
  // The corner of a map with a room cut out of it: the new wall goes on from the side below it.
  await start([[[200, 100], [1100, 100], [1100, 450], [800, 450], [800, 700], [200, 700]]]);
  await click([500, 400]);
  await walled();
  await slide('walls-thick', 40);
  await drag([[800, 450], [800, 104]]);
  const along9 = [await heightAt(780, 600), await heightAt(780, 300), await heightAt(820, 300), await heightAt(780, 450)];
  await shot('outlines-go-on');
  check('from a corner it goes on in one line with the side of the outline', along9.every((h, i) => near(h, [3, 3, 0, 3][i])), along9);

  // Stopping beside a corner that sticks in, where the next wall straight on is far away.
  await start([[[200, 100], [1150, 100], [1150, 700], [700, 700], [700, 420], [400, 420], [400, 700], [200, 700]]]);
  await click([800, 300]);
  await walled();
  await slide('walls-thick', 40);
  const stops = [];
  for (const by of [6, 22, 40]) {
    await drag([[204, 420 - by], [400, 420 - by]]);
    stops.push(Math.round((await lines()).at(-1)?.b[0]));
    await press('z', CTRL);
    await press('Escape');
    await click([800, 300]);
  }
  check('a wall that stops near a corner stops there, and does not run on across the map', stops.every((x) => Math.abs(x - 400) < 12), stops);

  section('10. a hole, and things in a room');
  await start([HALL, [[500, 350], [600, 350], [600, 450], [500, 450]]]);
  await click([300, 200]);
  await walled();
  await chip('walls-side', 'inside');
  await slide('walls-thick', 30);
  check('a hole gets a wall round it, on the side of the outline', near(await heightAt(485, 400), 3) && near(await heightAt(550, 400), 0) && near(await heightAt(400, 400), 0), [await heightAt(485, 400), await heightAt(550, 400)]);
  await run(`T.field.addArea({ rings: [[{ x: 260, y: 500 }, { x: 330, y: 500 }, { x: 330, y: 560 }, { x: 260, y: 560 }]], height: 1, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 });`);
  await press('v');
  await click([295, 530], { level: 1 });
  check('a table in a room is one click away from the walls', (await run('return T.actions.selectedArea().height;')) === 1);
  await chip('area-pick', 'outline');
  await press('n');
  await click([700, 550], { level: 0 });
  const onGround = await heightAt(295, 530);
  await run(`const hall = T.field.areas[0]; T.field.editArea(hall.id, { walls: { ...hall.walls, floors: [{ x: 700, y: 550, height: 1.6 }] } }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 });`);
  await press('n');
  await click([700, 550], { level: 1.6 });
  const onFloor = await run('return T.actions.selectedArea().height;');
  await press('n');
  await click([212, 300], { level: 3 });
  check('Same height takes the floor that is clicked, and the walls when those are', near(onGround, 0) && onFloor === 1.6 && (await run('return T.actions.selectedArea().height;')) === 4.6, [onGround, onFloor, await run('return T.actions.selectedArea().height;')]);
  await run('T.preview.close?.();');
  const model = await run('const m = T.buildModel(); return { points: m.report.vertices, tall: T.field.tallest() };');
  check('and the 3D model is made of it', model.points > 100 && near(model.tall, 4.6), model);
  await run(`T.actions.selectArea?.(T.field.areas[0].id);`);
  await press('v');
  await press('Escape');
  await click([300, 104]);
  await start([HALL]);
  await run(`T.field.addArea({ rings: [[{ x: 600, y: 200 }, { x: 800, y: 200 }, { x: 800, y: 400 }, { x: 600, y: 400 }]], height: 1.2, slope: 0 }); T.field.raiseArea(T.field.areas[0].id); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 });`);
  await click([300, 104], { level: 3 });
  await walled();
  await press('v');
  await click([700, 550], { level: 0 });
  await slide('room-floor', 2);
  const buried = await heightAt(700, 300);
  await button('#room-ground');
  const opened = [await heightAt(700, 300), await heightAt(700, 550), await heightAt(204, 300)];
  const buttons = [await says('room-ground'), await says('room-own')];
  await button('#room-own');
  check('a room can show the ground that is there, and have a floor again', near(buried, 2) && near(opened[0], 1.2) && near(opened[1], 0) && near(opened[2], 3) && near(await heightAt(700, 300), 0) && buttons[0] === null && buttons[1] !== null, [buried, opened, buttons]);

  await press('Escape');
  await run(`T.actions.saveVariable('wallHigh', 'High walls'); await wait(30);`);
  await setVar('High walls', 2);
  check('Wall height can come from a variable', near(await heightAt(204, 300), 2) && (await run(`return T.actions.selectedArea().walls.high;`)) === 2, await heightAt(204, 300));
  await run(`document.getElementById('side-button')?.click(); T.change({ sideView: true }); await wait(80);`);
  await shot('outlines-side');
  await run('T.change({ sideView: false });');

  section('10b. walls from before they had a height of their own');
  {
    /** The same hall as it was saved then, opened now. `ground` is an outline under the right half. */
    const old = (height, walls, { more = {}, ground = false } = {}) => run(`const { createField } = await import('/js/terrain/field.js');
      const ring = ${JSON.stringify(HALL.map(([x, y]) => ({ x, y })))};
      const inner = [{ id: 'w', at: { x: 550, y: 400 }, d: { x: 0, y: 1 }, ends: ['sides', 'sides'], own: [{ from: 0, to: 1, high: 5, highLink: { id: 'var_w', offset: 1 } }] }];
      const under = { kind: 'area', rings: [[{ x: 600, y: 50 }, { x: 1000, y: 50 }, { x: 1000, y: 800 }, { x: 600, y: 800 }]], height: 1, slope: 0 };
      const hall = { kind: 'area', rings: [ring], height: ${height}, slope: 0, ...${JSON.stringify(more)}, walls: { on: true, side: 'inside', thick: 30, inner, floors: [], ...${JSON.stringify(walls)} } };
      const field = createField(T.field.map, [...(${ground} ? [under] : []), hall]); const area = field.areas.at(-1);
      const again = createField(T.field.map, JSON.parse(JSON.stringify(field.save()))); const at = (one) => [[350, 400], [700, 400], [212, 300], [888, 300], [550, 400]].map(([x, y]) => Math.round(one.at(x, y) * 100) / 100);
      return { at: at(field), again: at(again), height: area.height, high: area.walls.high, links: area.links, own: area.walls.inner[0].own[0], base: 'base' in area.walls };`);
    const same = (got, wanted) => [got.at, got.again].every((all) => all.every((height, i) => near(height, wanted[i])));
    let got = await old(3, { base: 0, floors: [{ x: 350, y: 400, height: 1.5 }] });
    check('one room with a floor, and one without', same(got, [1.5, 0, 4.5, 3, 6.5]) && got.height === 1.5 && got.high === 3 && !got.base, got);
    got = await old(3, { base: 0, floors: [{ x: 350, y: 400, height: 1.5 }] }, { ground: true });
    check('the one without still shows what is under it', same(got, [1.5, 1, 4.5, 3, 6.5]), got);
    got = await old(3, { base: 0 });
    check('none with a floor', same(got, [0, 0, 3, 3, 5]) && got.height === 0 && got.high === 3, got);
    got = await old(4, { floors: [{ x: 350, y: 400, height: 2 }, { x: 700, y: 400, height: 2 }] });
    check('walls that counted from the bottom of the map', same(got, [2, 2, 4, 4, 5]) && got.height === 2 && got.high === 2 && got.own.high === 3 && got.own.highLink.offset === -1, got);
    got = await old(3, { base: 0, floors: [350, 700].map((x) => ({ x, y: 400, height: 2, link: { id: 'var_f', offset: 0 } })) }, { more: { links: { height: { id: 'var_w', offset: 0 } } } });
    check('their variables go to the right numbers', same(got, [2, 2, 5, 5, 7]) && got.links.height.id === 'var_f' && got.links.wallHigh.id === 'var_w' && got.links.wallHigh.offset === 0, got);
  }

  section('8d. sized by the tiles on the map');
  {
    // Tiles of 90 pixels, turned six degrees, with a picture of other things over them.
    const tiled = (side, turn) => run(`const c = Object.assign(document.createElement('canvas'), { width: 2000, height: 1500 }); const g = c.getContext('2d');
      let seed = 7; const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      g.fillStyle = '#8d8478'; g.fillRect(0, 0, 2000, 1500);
      for (let i = 0; i < 9000; i += 1) { g.fillStyle = 'rgba(' + (chance() > 0.5 ? '0,0,0' : '255,240,220') + ',0.05)'; g.beginPath(); g.arc(chance() * 2000, chance() * 1500, 4 + chance() * 40, 0, 7); g.fill(); }
      g.save(); g.translate(37, 21); g.rotate(${turn} * Math.PI / 180); g.strokeStyle = 'rgba(30,25,20,0.55)'; g.lineWidth = 3; g.beginPath();
      if (${side}) for (let n = -60; n < 60; n += 1) { g.moveTo(n * ${side}, -4000); g.lineTo(n * ${side}, 4000); g.moveTo(-4000, n * ${side}); g.lineTo(4000, n * ${side}); } g.stroke(); g.restore();
      for (let i = 0; i < 60; i += 1) { g.strokeStyle = '#181410'; g.lineWidth = 5; g.beginPath(); g.arc(chance() * 2000, chance() * 1500, 20 + chance() * 60, 0, 7); g.stroke(); }
      const data = new DataTransfer(); data.items.add(new File([await new Promise((r) => c.toBlob(r))], 'outlines-tiles.png', { type: 'image/png' })); const old = T.source; document.getElementById('canvas').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data })); for (let i = 0; i < 100 && T.source === old; i += 1) { await wait(50); document.querySelector('#choice-overlay .answer')?.click(); } await wait(200); T.view.fit();`);
    const set = () => run(`const { tiles, tileUnit } = T.state; return tiles && { size: tiles.size, deg: tiles.angle * 57.29578, unit: tileUnit };`);
    const ready = () => run(`for (let i = 0; i < 100 && /Looking/.test(document.getElementById('tiles-says').textContent); i += 1) await wait(50); await wait(50); return document.getElementById('tiles-says').textContent;`);
    const byMenu = async () => { await button('#tool-send'); const p = await run(`const b = document.querySelector('[data-item=send-tiles]').getBoundingClientRect(); return [b.left + 40, b.top + b.height / 2];`); await mouse('mouseMoved', p, { button: 'none', buttons: 0 }); await mouse('mousePressed', p); await mouse('mouseReleased', p); await sleep(100); };
    await tiled(90, 6);
    await byMenu();
    const found = await ready();
    await shot('outlines-tiles');
    await button('#tiles-use');
    const one = await set();
    check('the tiles are found, though they lie at an angle', found.startsWith('Found them') && near(one.size, 90, 0.3) && near(one.deg, 6, 0.3) && one.unit === null, [found, one]);
    await run('T.actions.sizeByTiles(); await wait(80);');
    const corner = (across, down) => { const a = (6 * Math.PI) / 180; return [37 + (across * Math.cos(a) - down * Math.sin(a)) * 90, 21 + (across * Math.sin(a) + down * Math.cos(a)) * 90]; };
    await drag([corner(3, 2).map((v) => v + 5), corner(9, 6).map((v) => v - 4)], { level: 0 });
    const counts = () => run(`return ['across', 'down'].map((key) => document.getElementById('tiles-' + key).value).join();`);
    await shot('outlines-tiles-drag');
    check('a drag over some of them counts them by itself', (await counts()) === '6,4', await counts());
    await run(`const e = document.getElementById('tiles-across'); e.focus(); e.value = '3'; e.dispatchEvent(new Event('change', { bubbles: true })); const f = document.getElementById('tiles-down'); f.focus(); f.value = '2'; f.dispatchEvent(new Event('change', { bubbles: true })); f.blur(); const s = document.getElementById('tiles-as'); s.value = 'own'; s.dispatchEvent(new Event('change', { bubbles: true })); await wait(20); const u = document.getElementById('tiles-unit'); u.focus(); u.value = '1.7'; u.dispatchEvent(new Event('change', { bubbles: true })); u.blur();`);
    const total = await says('tiles-total');
    await button('#tiles-use');
    const two = await set();
    check('another number of tiles gives them another size', near(two.size, 180, 3) && two.unit === 1.7 && total.endsWith('wide in TTS.'), [two, total]);
    const sent = await run(`const real = window.fetch; const asked = []; window.fetch = (url, options) => (String(url).startsWith('/api/tts/send') ? (asked.push(String(url)), Promise.resolve(new Response(JSON.stringify({ ok: true, heard: true, replaced: false, wide: 18.9, deep: 14.2, tile: 1.7 })))) : String(url).startsWith('/api/diorama/model') ? Promise.resolve(new Response(JSON.stringify({ path: 'x', relative: 'x', bytes: 1 }))) : real(url, options));
      await T.actions.pressSend('here'); window.fetch = real; const q = new URLSearchParams(asked[0].split('?')[1]); return { tiles: Number(q.get('tiles')), tile: q.get('tile'), says: document.getElementById('status-line').textContent };`);
    check('and that goes along to TTS', near(sent.tiles, 2000 / two.size, 0.001) && sent.tile === '1.7' && sent.says.includes('one tile is 1.7'), sent);
    const kept = await run(`const { readTiles } = await import('/js/terrain/tiles.js'); return JSON.stringify(readTiles(JSON.parse(JSON.stringify(T.state.tiles)))) === JSON.stringify(T.state.tiles) && readTiles({ size: 'x' }) === null && readTiles(null) === null;`);
    check('it is kept, and nonsense is not', kept);
    await run('T.actions.sizeByTiles(); await wait(50);');
    await press('Escape');
    const closed = await run(`return !document.getElementById('tiles-panel').checkVisibility();`);
    await tiled(0, 0);
    check('Escape closes it, and another map starts without a size', closed && (await set()) === null);
    await run('T.actions.sizeByTiles();');
    const guess = await ready();
    check('without tiles it does not say that it found them', !guess.startsWith('Found them'), guess);
    await button('#tiles-panel .round-button');
    check('closing it changes nothing', (await set()) === null);
  }

  section('11. platforms inside walls');
  {
    const hall = `const box = (x, y, w, h) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
      const { newWalls } = await import('/js/terrain/rooms.js');
      const show = () => { T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.sync?.update?.(); };
      const put = (rings, height, more = {}) => T.field.addArea({ rings, height, slope: 0, ...more }).id;`;
    /** The hall with a floor at 2, a wall down its middle, and `more` on it. */
    const inHall = (more = '') => run(`${hall} T.field.clear(); T.change({ tool: 'edit', magnet: 'off', inset: 0 });
      const id = put(box(200, 100, 700, 600), 0);
      T.field.editArea(id, { walls: { ...newWalls(24, 2), floors: [{ x: 300, y: 300, height: 2 }] } });
      const { wallBetween } = await import('/js/terrain/rooms.js'); const now = T.field.area(id);
      const wall = wallBetween({ x: 550, y: 104 }, { x: 550, y: 696 }, { rings: now.rings, inner: [], slack: 30 });
      T.field.editArea(id, { walls: { ...now.walls, inner: [wall], floors: [{ x: 300, y: 300, height: 2 }, { x: 800, y: 300, height: 2 }] } });
      ${more} show(); T.view.fit(); T.relight(); await wait(60);`);
    const at = (...points) => run(`return ${JSON.stringify(points)}.map(([x, y]) => Math.round(T.field.at(x, y) * 100) / 100);`);
    const same = (got, wanted) => got.every((height, i) => near(height, wanted[i]));

    await inHall(`put(box(450, 200, 200, 150), 1); put(box(450, 450, 200, 150), 3);`);
    let got = await at([500, 275], [550, 275], [600, 275], [500, 525], [550, 525], [300, 275]);
    check('a pit and a stage across a wall leave it standing', same(got, [1, 4, 1, 3, 4, 2]), got);
    await shot('platforms-over-wall');
    await inHall(`put(box(450, 200, 200, 150), 5);`);
    got = await at([500, 275], [550, 275], [550, 500]);
    check('one that is higher than the wall covers it', same(got, [5, 5, 4]), got);

    await inHall(`put(box(450, 200, 200, 150), 1);`);
    await press('v');
    await click([500, 275], { level: 1 });
    check('it says how far under the floor it is', (await run(`return document.getElementById('terrain-step-number').value;`)) === '-1');
    await run(`document.getElementById('terrain-cut').click(); await wait(50);`);
    got = await at([500, 275], [550, 275], [550, 500]);
    check('Cuts through walls opens the wall there', same(got, [1, 1, 4]), got);
    await press('z', CTRL);
    got = await at([550, 275]);
    check('and one undo closes it', same(got, [4]), got);
    await slide('terrain-step', 1.5);
    got = await at([500, 275], [550, 275]);
    check('its height can be counted from the floor', same(got, [3.5, 4]) && (await run('return T.actions.selectedArea().height;')) === 3.5, got);

    // Steps of a stair, one on the other, by hand and all in one room.
    await inHall(`[0, 1, 2, 3].forEach((n) => put(box(260 + n * 40, 500, 200 - n * 40, 100), 2.4 + n * 0.4)); put(box(250, 150, 100, 100), 1);`);
    const stairs = [[270, 550], [310, 550], [350, 550], [420, 550], [300, 200], [550, 550]];
    got = await at(...stairs);
    check('stacked outlines are stairs, as they were', same(got, [2.4, 2.8, 3.2, 3.6, 1, 4]), got);
    await shot('platforms-stairs');
    await press('s');
    await click([204, 400], { level: 4 });
    await chip('area-part', 'rooms');
    await click([400, 350], { level: 2 });
    await slide('room-floor', 0.5);
    got = await at(...stairs, [400, 350]);
    check('a lower floor takes them all along', same(got, [0.9, 1.3, 1.7, 2.1, 0, 4, 0.5]), got);
    await press('z', CTRL);
    got = await at(...stairs, [400, 350]);
    check('as one step to undo', same(got, [2.4, 2.8, 3.2, 3.6, 1, 4, 2]), got);
    const pulled = await run(`const [one] = T.field.areas; const mine = {}; const set = (height) => T.field.editArea(one.id, { walls: { ...one.walls, floors: one.walls.floors.map((floor) => ({ ...floor, height })) } }, mine);
      set(1); set(0); set(2.5); return T.field.areas.slice(1).map((area) => area.height);`);
    check('a floor pulled down to 0 and up again leaves every step as high as it was', JSON.stringify(pulled) === '[2.9,3.3,3.7,4.1,1.5]', pulled);
    await press('z', CTRL);

    // The hall dragged by its edge, with sculpting across a wall.
    await inHall(`put(box(300, 200, 100, 100), 3); put([[{ x: 820, y: 400 }, { x: 910, y: 400 }, { x: 910, y: 600 }, { x: 820, y: 600 }]], 3);`);
    await press('v');
    await click([700, 250], { level: 4 });
    const before = await run('return T.field.areas.map((area) => [area.rings[0][0].x, area.rings[0][0].y]);');
    await drag([[700, 250], [760, 300]], { level: 4 });
    const after = await run('return T.field.areas.map((area) => [area.rings[0][0].x, area.rings[0][0].y]);');
    const gone = after.map(([x, y], i) => [x - before[i][0], y - before[i][1]]);
    check('what stands in the hall moves along with it', gone[0][0] > 30 && near(gone[1][0], gone[0][0], 0.01) && near(gone[1][1], gone[0][1], 0.01), gone);
    await press('z', CTRL);
    check('and back in one step', JSON.stringify(await run('return T.field.areas.map((area) => [area.rings[0][0].x, area.rings[0][0].y]);')) === JSON.stringify(before));

    await inHall(`put(box(700, 300, 204, 150), 3);`);
    got = await at([850, 375], [890, 375], [902, 375], [910, 375]);
    check('a little over the edge, it stops at the walls', same(got.slice(0, 2), [3, 4]) && near(got[3], 0) , got);
    await inHall(`put(box(850, 300, 150, 100), 1);`);
    got = await at([870, 350], [890, 350], [960, 350]);
    check('one that is mostly outside is no platform, and leaves the wall as well', same(got, [1, 4, 1]) && (await run('return T.field.hallOf(T.field.areas[1].id);')) === null, got);

    await inHall();
    await press('b');
    await run(`T.change({ height: 1, size: 80, fade: 0 });`);
    await drag([[450, 300], [650, 300]], { level: 2 });
    const cutBy = await at([500, 300], [550, 300], [600, 300]);
    await run(`${hall} put(box(400, 230, 300, 140), 0.5); show();`);
    const over = await at([500, 300], [550, 300], [550, 360]);
    check('sculpting still goes through walls, and a later floor leaves what it made of them', same(cutBy, [1, 1, 1]) && same(over, [0.5, 1, 4]), [cutBy, over]);
    await press('z', CTRL);
    await run(`T.change({ tool: 'erase', size: 120, fade: 0 });`);
    await drag([[430, 300], [670, 300]], { level: 2 });
    got = await at([500, 300], [550, 300], [600, 300]);
    check('and the eraser brings the wall and the floor back', same(got, [2, 4, 2]), got);

    const kept = await run(`${hall} put(box(450, 200, 200, 150), 1, { cut: true }); put(box(450, 450, 200, 150), 1); const { createField } = await import('/js/terrain/field.js');
      const { readForm } = await import('/js/terrain/shapes.js');
      const again = createField(T.field.map, JSON.parse(JSON.stringify(T.field.save().filter((item) => item.kind === 'area'))));
      return [again.at(550, 275), again.at(550, 525), readForm({}).cut, readForm({ cut: true }).cut];`);
    check('it is kept in a file, and one without it opens as before', near(kept[0], 1) && near(kept[1], 4) && kept[2] === false && kept[3] === true, kept);
  }

  }
  if (inPart('moves')) {
    section('a wall moved where others come together, and names of rooms');
    // Three walls in one point: the one across leans on the first, and the third on that one.
    const three = `const { newWalls } = await import('/js/terrain/rooms.js'); const wall = (id, a, b, ends) => { const long = Math.hypot(b[0] - a[0], b[1] - a[1]); return { id, at: { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 }, d: { x: (b[0] - a[0]) / long, y: (b[1] - a[1]) / long }, ends: ends.map((end) => end ?? long / 2), own: [] }; };
      const show = (inner) => { T.field.editArea(id, { height: 0, walls: { ...newWalls(30), inner } }); };`;
    const lines = () => run(`return Object.fromEntries(T.actions.selectedArea().plan.laid.map((one) => [one.key, [one.a.x, one.a.y, one.b.x, one.b.y].map(Math.round).join()]));`);
    const pick = () => click([350, 200], { level: 0 });
    await start([HALL], `${three} show([wall('down', [600, 100], [600, 300], ['sides', null]), wall('across', [200, 300], [600, 300], ['sides', { wall: 'down', n: 1 }]), wall('on', [600, 300], [600, 700], [{ wall: 'across', n: 1 }, 'sides'])]);`);
    await pick();
    await drag([[400, 300], [400, 380]]);
    let now = await lines();
    check('the wall slides along the other two, and they stay', now.down === '600,100,600,300' && now.on === '600,300,600,700' && now.across === '200,380,600,380', now);
    await press('z', CTRL);
    await pick();
    await drag([[400, 300], [400, 220]]);
    now = await lines();
    check('the other way as well', now.down === '600,100,600,300' && now.on === '600,300,600,700' && now.across === '200,220,600,220', now);
    await start([HALL], `${three} show([wall('down', [600, 100], [600, 300], ['sides', null]), wall('across', [200, 300], [600, 300], ['sides', { wall: 'down', n: 1 }])]);`);
    await pick();
    await drag([[400, 300], [400, 380]]);
    now = await lines();
    check('a bend of two walls goes along', now.down === '600,100,600,380' && now.across === '200,380,600,380', now);

    // The ghost: how much is drawn over the map at a place, at the height of the walls or the floor.
    const over = (x, y, level) => run(`T.renderNow(); const p = T.view.project(${x}, ${y}, ${level}); return document.getElementById('overlay').getContext('2d').getImageData(Math.round(p.x * devicePixelRatio), Math.round(p.y * devicePixelRatio), 1, 1).data[3];`);
    const ghost = [await over(216, 600, 3), Math.min(await over(590, 200, 3), await over(610, 200, 3)) + Math.max(await over(590, 200, 3), await over(610, 200, 3)), await over(212, 112, 3), await over(450, 600, 0)];
    check('all the ground that walls stand on is marked, as strongly where two meet, and the rooms are not', ghost[0] > 60 && ghost[0] < 120 && ghost[2] === ghost[0] && ghost[1] > 60 && ghost[3] === 0, ghost);
    check('and nothing past the corners of the outline', (await over(185, 115, 3)) === 0 && (await over(215, 85, 3)) === 0);
    await shot('ghost-above');
    await press('s');
    await drag([[750, 104], [750, 500]], { hold: true });
    await shot('ghost-drawing');
    check('a wall in hand has it too', (await over(744, 300, 3)) > 60 || (await over(756, 300, 3)) > 60);
    await run('T.view.fit({ tilt: 42, turn: -24 });');
    await shot('ghost-tilted');
    await press('Escape');
    await mouse('mouseReleased', [900, 500]);
    await run('T.view.fit(); T.change({ trace: true });');
    check('tracing it is only an edge', (await over(216, 600, 3)) === 0, await over(216, 600, 3));
    await shot('ghost-trace');
    await run('T.change({ trace: false }); await wait(50);');
    section('portals');
    {
    await start([HALL]);
    await click([550, 400]);
    await walled();
    await slide('walls-thick', 30);
    await drag([[550, 104], [550, 690]]);
    await centred();
    const rooms = () => run('return T.actions.selectedArea().plan.rooms().list.length;');
    const move = async (point) => { await mouse('mouseMoved', await screenAt(point), { button: 'none', buttons: 0 }); await sleep(40); };
    check('the portal stands over the Walls button while that is picked', (await run(`const [a, b] = ['tool-portal', 'tool-walls'].map((id) => document.getElementById(id).getBoundingClientRect()); return a.width > 0 && a.bottom <= b.top + 1 && Math.abs(a.left - b.left) < 2;`)));
    await button('#tool-portal');
    await move([550, 300]);
    await shot('portal-first');
    await click([550, 300]);
    await move([550, 420]);
    await shot('portal-drawing');
    await click([550, 420]);
    const through = [await heightAt(550, 360), await heightAt(550, 280), await heightAt(550, 440), await rooms()];
    check('two clicks on a wall open it there, and it stays two rooms', near(through[0], 0) && near(through[1], 3) && near(through[2], 3) && through[3] === 2, through);
    await shot('portal-done');
    await drag([[888, 300], [888, 400]]);
    check('one in an outside wall too', near(await heightAt(888, 350), 0) && near(await heightAt(888, 280), 3) && (await rooms()) === 2, await heightAt(888, 350));
    await press('v');
    check('with another tool its button is gone', !(await run(`return document.getElementById('tool-portal').checkVisibility();`)));
    await click([350, 250], { level: 0 });
    await slide('room-floor', 1);
    const halves = [await heightAt(545, 360), await heightAt(555, 360), await heightAt(350, 250), await heightAt(700, 250)];
    check('the floors on both sides come up to the middle of it', near(halves[0], 1, 0.3) && near(halves[1], 0, 0.3) && near(halves[2], 1) && near(halves[3], 0), halves);
    await press('z', CTRL);
    await click([550, 360]);
    check('Select takes it', (await says('wall-which')) === 'This portal' && near(Number(await run(`return document.getElementById('portal-wide-number').value;`)), 120, 2), await says('wall-which'));
    await shot('portal-chosen');
    await drag([[550, 360], [550, 460]]);
    check('a drag slides it along its wall', near(await heightAt(550, 320), 3) && near(await heightAt(550, 500), 0), [await heightAt(550, 320), await heightAt(550, 500)]);
    await drag([[550, 520], [550, 600]]);
    check('and one at its edge makes it wider', near(await heightAt(550, 580), 0) && near(await heightAt(550, 420), 0), [await heightAt(550, 580), await heightAt(550, 420)]);
    await slide('portal-wide', 100);
    check('or by its number', near(await heightAt(550, 440), 3) && near(await heightAt(550, 500), 0) && near(await heightAt(550, 580), 3), [await heightAt(550, 440), await heightAt(550, 500)]);
    await click([550, 250]);
    await slide('wall-high', 5);
    check('the wall it is in can change without it', near(await heightAt(550, 250), 5) && near(await heightAt(550, 500), 0), [await heightAt(550, 250), await heightAt(550, 500)]);
    const filed = await run(`const { readWalls } = await import('/js/terrain/rooms.js'); const { walls } = T.actions.selectedArea(); return JSON.stringify(readWalls(JSON.parse(JSON.stringify(walls))).inner[0].own.map((one) => Object.keys(one).sort())) === JSON.stringify(walls.inner[0].own.map((one) => Object.keys(one).sort()));`);
    check('a file keeps it', filed);
    await press('Escape');
    await chip('area-pick', 'lines');
    await drag([[700, 700], [700, 850]], { modifiers: CTRL });
    check('a longer wall leaves it where it is', near(await heightAt(550, 500), 0) && near(await heightAt(550, 440), 5) && near(await heightAt(550, 800), 5) && near(await heightAt(888, 350), 0), [await heightAt(550, 500), await heightAt(550, 440), await heightAt(550, 800), await heightAt(888, 350)]);
    await chip('area-pick', 'points');
    await click([550, 500]);
    await press('Delete');
    check('Delete closes it, and the outline stays', near(await heightAt(550, 500), 5) && (await run('return T.field.areas.length;')) === 1, await heightAt(550, 500));
    await run('T.view.fit({ tilt: 42, turn: -24 });');
    await shot('portal-tilted');
    await run('T.view.fit();');

    }
    section('names');
    await start([HALL], `${three} show([wall('down', [600, 100], [600, 300], ['sides', null]), wall('across', [200, 300], [600, 300], ['sides', { wall: 'down', n: 1 }])]);`);
    await pick();
    await drag([[400, 300], [400, 380]]);
    await press('v');
    await click([350, 250], { level: 0 });
    check('a room can get a name', (await run(`const box = document.getElementById('room-name'); box.focus(); return box.checkVisibility() && box.value === '';`)));
    await send('Input.insertText', { text: 'Barracks' });
    await press('Enter');
    const name = () => run(`return T.actions.room()?.name;`);
    check('it has it', (await name()) === 'Barracks', await name());
    await shot('outlines-names');
    await click([750, 550], { level: 0 });
    check('the other room does not', (await name()) === '', await name());
    await click([350, 250], { level: 0 });
    await slide('room-floor', 1);
    check('a floor leaves the name', (await name()) === 'Barracks');
    const kept = await run(`const { readWalls, movedWalls } = await import('/js/terrain/rooms.js'); const { walls } = T.actions.selectedArea(); const again = readWalls(JSON.parse(JSON.stringify(walls))); const old = { ...walls }; delete old.names; return [again.names[0].name, movedWalls(again, 10, 0).names[0].x - again.names[0].x, 'names' in readWalls(old)];`);
    check('it is kept in a file and moves along', kept.join() === 'Barracks,10,false', kept);
    await run(`T.actions.nameRoom('');`);
    check('and an empty name takes it away', (await name()) === '');
  }
  const thrown = await run('return window.thrown;');
  check('nothing went wrong behind the screen', thrown.length === 0, thrown);
} catch (error) {
  await shot('outlines-stopped').catch(() => {});
  check(`it ran to the end: ${error.message}`, false, String(error.stack).split('\n').slice(0, 4));
} finally {
  await browser.close?.();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

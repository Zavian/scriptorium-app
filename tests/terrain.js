/**
 * terrain.js -- the Terrain tab (CLAUDE.md decision 60): brushes by real mouse and
 * keys, undo, areas, light, saving, and the model file read back.
 *
 *   node tests/terrain.js
 *
 * Needs `scriptorium-serve <folder> 5195`; TERRAIN_URL points it elsewhere,
 * TERRAIN_CACHE moves its browser profile. Saving the model writes a small
 * project called `terrain-smoke` into that server's export folder. No host fonts.
 *
 * The map is one flat grey with a blue square in it, made in the page, so "lighter",
 * "darker" and "which patch" have one right answer.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadless, sleep } from './lib/headless.js';
import { simplify } from '../web/js/terrain/simplify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_URL = process.env.TERRAIN_URL ?? 'http://127.0.0.1:5195/terrain.html';
const CACHE_DIR = process.env.TERRAIN_CACHE ?? path.join(ROOT, '.cache');
const DEBUG_PORT = 9347;

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : ` -- ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
}
let began = Date.now();
const section = (title) => {
  console.log(`(${((Date.now() - began) / 1000).toFixed(1)}s)\n--- ${title}`);
  began = Date.now();
};
const near = (a, b, by = 0.05) => Math.abs(a - b) <= by;

section('1. a height map as few triangles');
{
  // A dungeon at a slant: walls that cross the grid in small steps, all the way.
  const [cols, rows, turn] = [600, 480, 0.23];
  const heights = Float32Array.from({ length: cols * rows }, (_, i) => {
    const [x, y] = [(i % cols) - cols / 2, Math.floor(i / cols) - rows / 2];
    const beside = (v) => Math.abs(v - Math.round(v / 70) * 70);
    const off = Math.min(beside(x * Math.cos(turn) + y * Math.sin(turn)), beside(y * Math.cos(turn) - x * Math.sin(turn)));
    return 4 * Math.min(1, Math.max(0, (5 - off) / 2));
  });
  const { points, error } = simplify({ heights, cols, rows }, { limit: 20000, tolerance: 0.015 });
  check('walls at a slant do not use up the points', error <= 0.015 && points.length / 2 < 10000, { points: points.length / 2, error });
}
{
  const [cols, rows] = [200, 150];
  const heights = Float32Array.from({ length: cols * rows }, (_, i) => {
    const d = Math.hypot((i % cols) / cols - 0.5, Math.floor(i / cols) / rows - 0.5);
    return d < 0.2 ? 5 : d < 0.35 ? 3 : Math.max(0, (i % cols) / cols - 0.8) * 9;
  });
  const { points, triangles } = simplify({ heights, cols, rows }, { limit: 5000, tolerance: 0.02 });
  let [area, worst] = [0, 0];
  const edges = new Set();
  const seen = new Uint8Array(cols * rows);
  for (let t = 0; t < triangles.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((i) => [points[triangles[t + i] * 2], points[triangles[t + i] * 2 + 1]]);
    for (let i = 0; i < 3; i += 1) edges.add(`${triangles[t + i]}_${triangles[t + ((i + 1) % 3)]}`);
    const whole = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    area += Math.abs(whole) / 2;
    const z = ([x, y]) => heights[y * cols + x];
    for (let y = Math.min(a[1], b[1], c[1]); y <= Math.max(a[1], b[1], c[1]); y += 1) {
      for (let x = Math.min(a[0], b[0], c[0]); x <= Math.max(a[0], b[0], c[0]); x += 1) {
        const u = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / whole;
        const v = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / whole;
        if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
        seen[y * cols + x] = 1;
        // An edge may lie one point beside its place.
        const near = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => z([Math.min(cols - 1, Math.max(0, x + dx)), Math.min(rows - 1, Math.max(0, y + dy))])));
        const here = z(a) * (1 - u - v) + z(b) * u + z(c) * v;
        worst = Math.max(worst, Math.min(...near) - here, here - Math.max(...near));
      }
    }
  }
  const open = [...edges].filter((edge) => !edges.has(edge.split('_').reverse().join('_'))).length;
  const rim = points.filter((_, i) => i % 2 === 0 && [0, cols - 1].includes(points[i])).length + points.filter((_, i) => i % 2 === 1 && [0, rows - 1].includes(points[i])).length - 4;
  check('it covers the map once, with no gaps', area === (cols - 1) * (rows - 1) && seen.every(Boolean) && edges.size === triangles.length, { area });
  check('its only open edges are the rim', open === rim, { open, rim });
  check('no spot is off by more than asked', worst <= 0.0201, String(worst));
  check('and it needs a fraction of the points', points.length / 2 < (cols * rows) / 5, String(points.length / 2));
}

mkdirSync(CACHE_DIR, { recursive: true });
const browser = await launchHeadless({ url: `${APP_URL}?fresh=1`, port: DEBUG_PORT, profileDir: path.join(CACHE_DIR, 'chrome-profile-terrain'), match: 'terrain', gpu: true });
const { evaluate, send } = browser;
const run = (body) => evaluate(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); const T = window.terrain; ${body} })()`);
const KEYS = { ' ': ['Space', 32], Enter: ['Enter', 13], Escape: ['Escape', 27], Alt: ['AltLeft', 18], Delete: ['Delete', 46], '[': ['BracketLeft', 219], ']': ['BracketRight', 221] };
const keyEvent = (type, key, modifiers = 0) => {
  const [code, windowsVirtualKeyCode] = KEYS[key] ?? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
  return send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
};
const press = async (key, modifiers = 0) => {
  await keyEvent('keyDown', key, modifiers);
  await keyEvent('keyUp', key, modifiers);
};
const CTRL = 2;
const SHIFT = 8;
const ALT = 1;
const screenAt = ([x, y]) => run(`const p = T.view.project(${x}, ${y}); const b = document.getElementById('canvas').getBoundingClientRect(); return [p.x + b.left, p.y + b.top];`);
const mouse = (type, [x, y], options = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...options });
/** A drag through map pixels, all worked out before the first one moves the ground. */
async function drag(points, options = {}) {
  const at = [];
  for (const point of points) at.push(await screenAt(point));
  await mouse('mouseMoved', at[0], { button: 'none', buttons: 0 });
  await mouse('mousePressed', at[0], options);
  for (let i = 1; i < at.length; i += 1) for (let step = 1; step <= 8; step += 1) await mouse('mouseMoved', at[i].map((v, axis) => at[i - 1][axis] + ((v - at[i - 1][axis]) * step) / 8), options);
  if (options.hold) return;
  await mouse('mouseReleased', at.at(-1), options);
}
const click = async (point, options = {}) => drag([point], options);
const button = async (id) => {
  const at = await run(`const e = document.getElementById(${JSON.stringify(id)}); e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2];`);
  await mouse('mousePressed', at);
  await mouse('mouseReleased', at);
};
/** A click on whatever a selector finds. */
const tap = async (selector) => {
  await run(`const e = document.querySelector(${JSON.stringify(selector)}); e.id ||= 'tap-me'; if (e.id === 'tap-me') { window.tapped = e; }`);
  const id = await run(`return document.querySelector(${JSON.stringify(selector)}).id;`);
  await button(id);
  if (id === 'tap-me') await run(`window.tapped.removeAttribute('id');`);
};
const heightAt = (x, y) => run(`return T.field.at(${x}, ${y});`);
const pixel = ([x, y]) => run(`T.relight(); T.renderNow(); const c = document.getElementById('canvas'); const p = T.view.project(${x}, ${y}); const k = document.createElement('canvas'); k.width = c.width; k.height = c.height; const g = k.getContext('2d'); g.drawImage(c, 0, 0); return [...g.getImageData(p.x * devicePixelRatio, p.y * devicePixelRatio, 1, 1).data].slice(0, 3);`);
const change = (patch) => run(`T.change(${JSON.stringify(patch)});`);
/** Every error the page throws from here on, kept until it is asked for. */
const errors = [];
const listen = () => run(`window.thrown = []; addEventListener('error', (e) => thrown.push(e.message)); addEventListener('unhandledrejection', (e) => thrown.push(String(e.reason)));`);
const collect = async () => errors.push(...(await run('return window.thrown.splice(0);')));
const boot = async () => {
  for (let i = 0; i < 100 && !(await evaluate('Boolean(window.terrain && window.terrain.booted)')); i += 1) await sleep(100);
};

try {
  await boot();
  await listen();
  section('2. starting');
  check('an empty tab shows how to begin, without the panel', await run(`return document.getElementById('canvas-empty').checkVisibility() && !document.getElementById('terrain-panel').checkVisibility();`));
  const pages = {};
  for (const page of ['editor', 'diorama', 'terrain']) {
    await send('Page.navigate', { url: new URL(`${page}.html?fresh=1`, APP_URL).href });
    for (let i = 0; i < 60 && !(await evaluate(`location.pathname === '/${page}.html' && document.readyState === 'complete' && Boolean(document.getElementById('app-button'))`)); i += 1) await sleep(100);
    // The page can still be starting: press until it hears it.
    for (let i = 0; i < 20 && !(await evaluate(`Boolean(document.querySelector('.switcher'))`)); i += 1) {
      await button('app-button');
      await sleep(100);
    }
    pages[page] = await evaluate(`(() => { const list = document.querySelector('.switcher'); return { open: list.checkVisibility(), names: [...list.querySelectorAll('.switcher-row strong')].map((e) => e.textContent).join(), here: list.querySelector('[aria-current]')?.getAttribute('href'), accent: getComputedStyle(document.body).accentColor, icons: new Set([...list.querySelectorAll('.logo')].map((e) => getComputedStyle(e).getPropertyValue('--logo-a'))).size }; })()`);
    await press('Escape');
    pages[page].shut = await evaluate(`!document.querySelector('.switcher')`);
  }
  await boot();
  await listen();
  const each = Object.entries(pages);
  check('the top left icon opens the same three tools on every page, and Escape shuts it', each.every(([page, seen]) => seen.open && seen.shut && seen.names === 'Terrain,Diorama,Handouts' && seen.here === `/${page}.html`), pages);
  check('each tool has a colour of its own', new Set(each.map(([, seen]) => seen.accent)).size === 3 && each.every(([, seen]) => seen.icons === 3), pages);
  await run(`
    window.makeMap = async (width, height, name) => {
      const c = Object.assign(document.createElement('canvas'), { width, height });
      const g = c.getContext('2d'); g.fillStyle = 'rgb(140,140,140)'; g.fillRect(0, 0, width, height);
      g.fillStyle = 'rgb(40,90,200)'; g.fillRect(width * 0.75, height * 0.1, width * 0.15, width * 0.15);
      return new File([await new Promise((r) => c.toBlob(r))], name, { type: 'image/png' });
    };
    const data = new DataTransfer(); data.items.add(await makeMap(1200, 900, 'terrain-smoke.png'));
    document.getElementById('canvas').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    for (let i = 0; i < 60 && !T.source; i += 1) await wait(50);
    T.change({ overlay: 'off' });`);
  check('a dropped picture opens, flat, with the panel', await run(`return T.source?.width === 1200 && T.field.tallest() === 0 && document.getElementById('terrain-panel').checkVisibility() && !document.getElementById('canvas-empty').checkVisibility();`));
  check('from straight above, a map pixel is where it should be', await run(`const p = T.view.project(300, 200); const at = T.view.pick(p.x, p.y); return Math.hypot(at.x - 300, at.y - 200) < 0.5;`));

  section('3. brushes, by hand');
  await change({ height: 4, size: 200, fade: 0 });
  await drag([[300, 300], [500, 300]]);
  check('a stroke paints its height', near(await heightAt(300, 300), 4) && near(await heightAt(400, 300), 4) && near(await heightAt(500, 300), 4));
  check('and nothing outside its size', near(await heightAt(400, 420), 0) && near(await heightAt(630, 300), 0));
  await change({ fade: 100, height: 2 });
  await drag([[300, 700], [420, 700], [300, 700], [420, 700]]);
  const soft = await heightAt(360, 750);
  check('a soft edge slopes, and going over it again adds nothing', soft > 0.5 && soft < 1.5 && near(await heightAt(360, 700), 2), String(soft));
  await press('b');
  await run(`document.querySelector('#terrain-tip [data-value=square]').click();`);
  writeFileSync(path.join(CACHE_DIR, 'brush.png'), await browser.screenshot());
  await change({ fade: 0, height: 3, size: 100 });
  await click([800, 700]);
  check('the square brush reaches its corners', near(await heightAt(844, 744), 3, 0.2) && near(await heightAt(860, 700), 0));
  await change({ tool: 'brush', tip: 'round', height: 5 });
  await click([800, 700], { modifiers: SHIFT });
  check('Shift paints 0', near(await heightAt(800, 700), 0));
  await drag([[700, 450], [760, 450]], { hold: true });
  const during = await heightAt(730, 450);
  await press('Escape');
  await mouse('mouseReleased', [5, 5]);
  check('Escape drops a stroke half way', near(during, 5) && near(await heightAt(730, 450), 0), String(during));

  section('4. undo');
  const before = await run(`return [...T.field.heights].reduce((a, b) => a + b, 0);`);
  await press('z', CTRL);
  check('Ctrl+Z takes back one stroke', near(await heightAt(800, 700), 3));
  await press('z', CTRL);
  check('and the next one', near(await heightAt(800, 700), 0) && near(await heightAt(400, 300), 4));
  await press('y', CTRL);
  await press('z', CTRL | SHIFT);
  check('Ctrl+Y and Ctrl+Shift+Z bring them back exactly', before === (await run(`return [...T.field.heights].reduce((a, b) => a + b, 0);`)));
  await run(`document.getElementById('terrain-reset').click();`);
  const flat = await run('return T.field.tallest();');
  await button('tool-undo');
  check('Flatten all is one step, and Undo in the panel brings it back', flat === 0 && near(await heightAt(400, 300), 4));

  section('5. areas, slopes, smoothing, picking');
  await press('p');
  check('a key picks a tool, and the panel follows', await run(`return T.state.tool === 'outline' && document.getElementById('tool-outline').getAttribute('aria-pressed') === 'true' && document.getElementById('terrain-inset').checkVisibility() && !document.getElementById('terrain-size').checkVisibility();`));
  await change({ height: 6, inset: 0 });
  for (const point of [[600, 500], [700, 500], [700, 600], [600, 600]]) await click(point, { modifiers: CTRL });
  await press('Enter');
  check('an outline fills', near(await heightAt(650, 550), 6) && near(await heightAt(604, 504), 6, 0.3) && near(await heightAt(720, 550), 0));
  await press('b');
  await press('p');
  await change({ height: 1, inset: 60 });
  for (const point of [[910, 100], [1070, 100], [1070, 260], [910, 260]]) await click(point, { modifiers: CTRL });
  await press('Enter');
  const [middle, edge] = [await heightAt(990, 180), await heightAt(912, 180)];
  check('an outline with a slope rises from its edge', near(middle, 1) && edge < 0.4 && near(await heightAt(880, 180), 0), { middle, edge });
  await change({ tool: 'slope', size: 80, fade: 0 });
  await drag([[850, 550], [690, 550]]);
  check('a slope joins the ground at both ends', near(await heightAt(692, 550), 6, 0.3) && near(await heightAt(770, 550), 3, 0.3) && near(await heightAt(846, 550), 0.1, 0.3), await run('return [692,740,770,810,846].map((x) => T.field.at(x, 550));'));
  await change({ tool: 'smooth', size: 120, fade: 40 });
  const wall = `(() => { let max = 0; for (let y = 470; y < 520; y += 1) max = Math.max(max, Math.abs(T.field.at(650, y + 1) - T.field.at(650, y))); return max; })()`;
  const sharp = await run(`return ${wall};`);
  await drag([[620, 495], [680, 495], [620, 495], [680, 495]]);
  const softer = await run(`return ${wall};`);
  check('Smooth softens a cliff', softer < sharp / 2, { sharp, softer });
  await press('b');
  const size = await run('return T.state.size;');
  await press(']');
  check('] makes the brush bigger', (await run('return T.state.size;')) > size);

  section('5b. changing an outline afterwards');
  const areaNow = () => run(`const a = T.actions.selectedArea(); return a && { count: a.rings[0].length, height: a.height, slope: a.slope, xs: a.rings[0].map((p) => Math.round(p.x)), ys: a.rings[0].map((p) => Math.round(p.y)) };`);
  const sum = () => run('return [...T.field.heights].reduce((a, b) => a + b, 0);');
  const start = await sum();
  // Painting right across the outline made before, to see that it lives through all of this.
  await change({ tool: 'brush', height: 9, size: 60, fade: 0 });
  await click([640, 560]);
  await press('v');
  check('V picks Edit outlines, which asks for a click before it shows any sliders', await run(`return T.state.tool === 'edit' && document.getElementById('terrain-area').checkVisibility() && !document.getElementById('terrain-height').checkVisibility() && !document.getElementById('area-delete').checkVisibility();`));
  await click([680, 580]);
  const first = await areaNow();
  check('a click selects the outline under it, and changes nothing', first?.count === 4 && first.height === 6 && near(await heightAt(620, 590), 6) && (await run(`return document.getElementById('terrain-height').checkVisibility() && T.state.height;`)) === 6, first);
  // The level view is on for this: with perspective, a raised corner is not over its map pixel.
  const levelAt = ([x, y]) => run(`const a = T.actions.selectedArea(); const p = T.view.project(${x}, ${y}, a.height); const b = document.getElementById('canvas').getBoundingClientRect(); return [p.x + b.left, p.y + b.top];`);
  const pull = async (a, b, options = { modifiers: CTRL }) => {
    const [p, q] = [await levelAt(a), await levelAt(b)];
    await mouse('mouseMoved', p, { button: 'none', buttons: 0 });
    await mouse('mousePressed', p, options);
    for (let i = 1; i <= 8; i += 1) await mouse('mouseMoved', p.map((v, axis) => v + ((q[axis] - v) * i) / 8), options);
    if (!options.hold) await mouse('mouseReleased', q, options);
  };
  await pull([700, 600], [780, 680]);
  const pulled = await areaNow();
  check('dragging a corner reshapes it, and the ground follows', near(pulled.xs[2], 780, 2) && near(pulled.ys[2], 680, 2) && near(await heightAt(740, 640), 6), pulled);
  check('what was painted over it stays as it was', near(await heightAt(640, 560), 9));
  await press('z', CTRL);
  check('one Ctrl+Z puts the whole drag back', near(await heightAt(740, 640), 0, 0.4) && (await areaNow()).xs[2] === 700);
  await pull([600, 550], [560, 550]);
  const added = await areaNow();
  check('dragging a line adds a point there', added.count === 5 && near(Math.min(...added.xs), 560, 2) && near(await heightAt(580, 550), 6), added);
  await press('Delete');
  check('Delete takes out the point under the pointer', (await areaNow()).count === 4 && near(await heightAt(570, 550), 0));
  await pull([650, 590], [650, 690]);
  check('dragging the inside moves all of it', near((await areaNow()).ys[0], 600, 2) && near(await heightAt(690, 690), 6) && near(await heightAt(640, 560), 9));
  await pull([650, 690], [900, 690], { modifiers: CTRL, hold: true });
  await press('Escape');
  await mouse('mouseReleased', [5, 5]);
  check('Escape drops a drag half way', near((await areaNow()).xs[0], 600, 2));
  await press('z', CTRL);
  await run(`const e = document.querySelector('#terrain-height'); for (const v of [5, 4, 3, 2]) { e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } await wait(50);`);
  const slid = await heightAt(620, 590);
  await press('z', CTRL);
  check('the height slider changes the selected outline, one pull being one undo', near(slid, 2) && near(await heightAt(620, 590), 6), { slid });
  await run(`const e = document.querySelector('#terrain-inset'); e.value = 40; e.dispatchEvent(new Event('input', { bubbles: true })); await wait(800);`);
  const sloped = await heightAt(620, 592);
  await press('z', CTRL);
  check('and so does its slope', sloped > 0.2 && sloped < 3, String(sloped));
  await button('area-raise');
  const raised = await heightAt(640, 560);
  await press('z', CTRL);
  check('Bring to top lifts it over the painting', near(raised, 6) && near(await heightAt(640, 560), 9), String(raised));
  await mouse('mouseMoved', await screenAt([200, 850]), { button: 'none', buttons: 0 });
  await press('Delete');
  const gone = await run(`return [T.actions.areas(), T.actions.selectedArea(), T.field.at(620, 590), T.field.at(640, 560)];`);
  await press('z', CTRL);
  check('Delete elsewhere removes the outline and leaves the painting', gone[0] === 1 && gone[1] === null && near(gone[2], 0) && near(gone[3], 9), gone);
  await click([200, 850]);
  const shotAreas = await (async () => { await click([680, 580]); return send('Page.captureScreenshot', { format: 'png' }); })();
  mkdirSync(path.join(CACHE_DIR, 'shots'), { recursive: true });
  writeFileSync(path.join(CACHE_DIR, 'shots', 'terrain-areas.png'), Buffer.from((shotAreas.result ?? shotAreas).data, 'base64'));
  await change({ tool: 'brush' });
  for (let i = 0; i < 3; i += 1) await press('z', CTRL);
  check('and after all that undo is back where it began', near((await sum()) / start, 1, 1e-6), { start, now: await sum() });

  section('5d. snapping to a ledge');
  const reachOf = await run('return 14 * T.view.scale();');
  const asItWas = await sum();
  // On flat ground, or the strokes from before have ledges here too.
  await run(`T.field.clear(); const box = (x, y, w, h) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
    T.field.addArea({ rings: box(100, 100, 200, 100), height: 2, slope: 0 }); window.mine = T.field.addArea({ rings: box(400, 100, 100, 100), height: 1, slope: 0 }).id; T.view.updateHeights(null); T.change({ tool: 'edit' });`);
  await click([450, 150]);
  const corners = async () => { const a = await areaNow(); return a.xs.map((x, i) => [x, a.ys[i]]); };
  await pull([400, 100], [300 + reachOf * 0.6, 150], {});
  const [side] = await corners();
  check('a point dragged near another outline lands on its edge', near(side[0], 300, 0.6) && near(side[1], 150, 2), side);
  await press('z', CTRL);
  await pull([400, 200], [300 + reachOf * 0.3, 200 + reachOf * 0.3], {});
  const corner = (await corners())[3];
  check('and exactly on its corner when that is near', corner[0] === 300 && corner[1] === 200, corner);
  await press('z', CTRL);
  await pull([400, 100], [300 + reachOf * 0.6, 150]);
  const [free] = await corners();
  check('Ctrl leaves it where it is put', near(free[0], 300 + reachOf * 0.6, 1.5), free);
  await press('z', CTRL);
  await pull([450, 150], [350 + reachOf * 0.4, 150], {});
  const whole = await corners();
  check('a whole outline is pulled to the ledge without changing shape', whole[0][0] === 300 && whole[1][0] === 400 && whole[3][0] === 300 && whole[2][1] - whole[1][1] === 100, whole);
  await press('z', CTRL);
  await pull([450, 150], [600, 150], {});
  check('and moves freely away from one', near((await corners())[0][0], 550, 1.5));
  await press('z', CTRL);
  // A painted ledge at 5 a little nearer than the outline's at 2, then the magnet set to each.
  await run(`T.field.begin(); T.field.brush({ x: 320, y: 320 }, { x: 321, y: 320 }, { height: 5, size: 160, fade: 0, square: true }); T.field.end(); T.view.updateHeights(null); T.change({ height: T.state.height });`);
  await change({ tool: 'brush' });
  await change({ tool: 'edit' });
  await click([450, 150]);
  await pull([400, 200], [400 + reachOf * 0.6, 340], {});
  const painted = (await corners())[3];
  check('a painted ledge pulls as well', near(painted[0], 400, 2) && near(painted[1], 340, 3), painted);
  await press('z', CTRL);
  const offered = await run(`return [...document.querySelectorAll('#terrain-magnet option')].map((o) => o.value);`);
  check('the magnet offers the heights there are', offered[0] === 'any' && offered.at(-1) === 'off' && ['2', '5'].every((h) => offered.includes(h)), offered);
  const setMagnet = (value) => run(`const e = document.getElementById('terrain-magnet'); e.value = '${value}'; e.dispatchEvent(new Event('change', { bubbles: true }));`);
  const between = [300 + reachOf * 0.3, 200 + reachOf * 0.8];
  const landed = {};
  for (const height of ['2', '5', 'off']) {
    await setMagnet(height);
    await pull([400, 200], between, {});
    landed[height] = (await corners())[3];
    await press('z', CTRL);
  }
  check('set to 2 it takes the ledge at 2, and set to 5 it leaves that one alone', near(landed[2][1], 200, 0.6) && near(landed[5][1], between[1], 1.5), landed);
  check('set to nothing it does not snap', near(landed.off[0], between[0], 1.5) && near(landed.off[1], between[1], 1.5), landed);
  await press('m');
  check('M switches it back on', (await run('return T.state.magnet;')) === 'any');
  await press('z', CTRL);
  await change({ tool: 'outline' });
  await click([300 + reachOf * 0.5, 160]);
  await click([500, 60], { modifiers: CTRL });
  await click([500, 260], { modifiers: CTRL });
  check('nothing is left of it after undo', (await run('return T.actions.areas();')) === 2, String(await run('return T.actions.areas();')));
  await press('Enter');
  check('a new outline starts on the ledge too', near((await corners())[0][0], 300, 0.6), await corners());
  for (let i = 0; i < 5; i += 1) await press('z', CTRL);
  check('and undo goes all the way back', near((await sum()) / asItWas, 1, 1e-6), { asItWas, now: await sum() });
  await change({ tool: 'brush' });

  section('5e. the next level of a cliff');
  const wasThere = await sum();
  // An island, a building on it, then the island's next level.
  await run(`T.field.clear(); const box = (x, y, w, h) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
    window.isle = T.field.addArea({ rings: box(100, 100, 400, 300), height: 1.5, slope: 0 }).id; T.field.addArea({ rings: box(250, 200, 60, 60), height: 6, slope: 0 }); T.view.updateHeights(null); T.change({ tool: 'edit' });`);
  await click([450, 350]);
  await press('d', CTRL);
  const copy = await run(`const a = T.actions.selectedArea(); return { id: a.id !== window.isle, height: a.height, points: a.rings[0].length, slider: T.state.height, areas: T.actions.areas() };`);
  check('Ctrl+D makes the same outline again, 1 higher, and selects it', copy.id && copy.height === 2.5 && copy.points === 4 && copy.slider === 2.5 && copy.areas === 3, copy);
  check('under the building that stood on the first', near(await heightAt(280, 230), 6) && near(await heightAt(450, 350), 2.5));
  const unit = await run('return T.source.width / T.state.model.width;');
  await change({ inward: 1 });
  const [ledgeAt, innerAt, stepped] = [await heightAt(100 + unit / 2, 250), await heightAt(100 + unit * 1.6, 250), await areaNow()];
  check('Step in leaves a ledge at the first height, 1 unit wide', near(ledgeAt, 1.5) && near(innerAt, 2.5) && near(Math.min(...stepped.xs), 100 + unit, unit * 0.12) && near(Math.max(...stepped.ys), 400 - unit, unit * 0.12), { ledgeAt, innerAt, stepped, unit });
  await press('z', CTRL);
  check('one Ctrl+Z takes back the step', near(await heightAt(100 + unit / 2, 250), 2.5));
  await press('z', CTRL);
  check('and one more the copy', near(await heightAt(450, 350), 1.5) && (await run('return T.actions.areas();')) === 2);
  for (let i = 0; i < 3; i += 1) await press('z', CTRL);
  check('with everything from before still there', near((await sum()) / wasThere, 1, 1e-6), { wasThere, now: await sum() });
  await change({ tool: 'brush' });

  section('5f. what cliffs are made of');
  const wasBefore = await sum();
  await run(`T.field.clear(); const box = (x, y, w, h) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
    T.field.addArea({ rings: box(100, 100, 400, 300), height: 3, slope: 0 }); T.field.addArea({ rings: box(200, 180, 120, 120), height: 0, slope: 0 }); T.view.updateHeights(null); T.change({ tool: 'edit' });`);
  // The kind of ground two points in from a cliff, which is where the cliff takes it from.
  const madeOf = (x, y) => run(`const f = T.field; return f.kinds[Math.round(${y} / f.cell) * f.cols + Math.round(${x} / f.cell)];`);
  const setSides = (value) => tap(`#terrain-sides [data-value=${value}]`);
  await click([450, 350]);
  await setSides('blocks');
  check('Sides changes what the selected outline is made of', (await madeOf(494, 250)) === 1 && (await run('return T.actions.selectedArea().sides;')) === 'blocks' && (await madeOf(560, 250)) === 0);
  await press('z', CTRL);
  check('and one Ctrl+Z puts it back', (await madeOf(494, 250)) === 0 && near(await heightAt(450, 350), 3));
  await click([220, 200]);
  check('with one selected, a click on another inside it picks that one', (await run('return T.actions.selectedArea().height;')) === 0);
  await setSides('blocks');
  const cell = await run('return T.field.cell;');
  check('a pit gets its own walls, and the ground round it does not', (await madeOf(200 - cell * 2, 240)) === 1 && (await madeOf(494, 250)) === 0 && near(await heightAt(260, 240), 0));
  await press('d', CTRL);
  check('a duplicate keeps them', (await run('return T.actions.selectedArea().sides;')) === 'blocks');
  await press('z', CTRL);
  const sided = await run(`const m = T.buildModel(); const { data } = m.walls.getContext('2d').getImageData(0, 0, m.walls.width, 512); const across = new Set(); for (let x = 0; x < 200; x += 1) across.add(data[x * 4]);
    const { mesh } = m; const rows = m.walls.height / 512; const used = new Set(mesh.wallIndices.map((i) => Math.floor(mesh.uvs[i * 2 + 1] * rows)));
    return { kinds: [...new Set(mesh.rows.map((r) => r.kind))].sort().join(), rows: mesh.rows.length, height: m.walls.height, shades: across.size, blocksUsed: [...used].some((row) => mesh.rows[row]?.kind === 1), inside: [...used].every((row) => row < mesh.rows.length) };`);
  check('the model has both kinds, painted, and uses them', sided.kinds === '0,1' && sided.shades > 20 && sided.blocksUsed && sided.inside, sided);
  await run('T.field.begin(); T.field.brush({ x: 480, y: 250 }, { x: 481, y: 250 }, { height: 5, size: 60, fade: 0 }); T.field.end();');
  const undone = await run(`T.field.undo(); const one = Array.from(T.field.kinds); T.field.undo(); T.field.redo(); return one.every((v, i) => v === T.field.kinds[i]);`);
  check('undo and redo leave the same ground', undone);
  const same = await run(`const { createField } = await import('/js/terrain/field.js'); const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
    const back = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: {} })], 'a.json'));
    const plainer = createField(T.source, T.field.save().map(({ sides, ...item }) => item));
    return { saved: createField(T.source, back.itemsFor(T.source)).kinds.every((v, i) => v === T.field.kinds[i]), old: plainer.kinds.every((v) => v === 0) };`);
  check('a saved copy keeps the sides, and one from before opens as rock', same.saved && same.old, same);
  for (let i = 0; i < 4; i += 1) await press('z', CTRL);
  check('with everything from before still there after undo', near((await sum()) / wasBefore, 1, 1e-6), { wasBefore, now: await sum() });
  await change({ tool: 'brush', sides: 'rock' });

  section('5g. the sides of painted ground');
  const sumBefore = await sum();
  await run('T.field.clear(); T.view.updateHeights(null);');
  await change({ tool: 'brush', height: 4, size: 200, fade: 0, sides: 'rock' });
  await click([400, 400]);
  await click([800, 400]);
  check('a tower painted with the brush is rock', (await madeOf(400, 400)) === 0 && near(await heightAt(400, 400), 4));
  await press('c');
  check('C picks Change sides, with a size and no height', await run(`return T.state.tool === 'sides' && document.getElementById('terrain-size').checkVisibility() && document.getElementById('terrain-sides').checkVisibility() && !document.getElementById('terrain-height').checkVisibility();`));
  await setSides('blocks');
  await change({ size: 260 });
  const painted4 = await sum();
  await click([400, 400]);
  check('rubbing over it makes it stone, and changes no height or neighbour', (await madeOf(310, 400)) === 1 && (await madeOf(800, 400)) === 0 && (await sum()) === painted4);
  const kept5 = await run(`const { createField } = await import('/js/terrain/field.js'); const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
    const back = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: {} })], 'a.json'));
    const same = (f) => f.kinds.every((v, i) => v === T.field.kinds[i]);
    const old = createField(T.source, T.field.save().map(({ sides, ...item }) => item));
    return { file: same(createField(T.source, back.itemsFor(T.source))), old: old.kinds.every((v) => v === 0), heights: old.heights.every((v, i) => v === T.field.heights[i]), model: T.buildModel().mesh.rows.some((r) => r.kind === 1) };`);
  check('it is kept in a saved copy and in the model, and older terrains still open as rock', kept5.file && kept5.old && kept5.heights && kept5.model, kept5);
  await press('z', CTRL);
  check('one Ctrl+Z makes it rock again', (await madeOf(310, 400)) === 0 && (await sum()) === painted4);
  await change({ tool: 'brush', height: 6, size: 100 });
  await click([600, 650]);
  check('the brush paints with the sides that are set', (await madeOf(600, 650)) === 1 && near(await heightAt(600, 650), 6));
  for (let i = 0; i < 4; i += 1) await press('z', CTRL);
  check('and undo goes back to before all of it', near((await sum()) / sumBefore, 1, 1e-6), { sumBefore, now: await sum() });
  await change({ sides: 'rock', size: 200, fade: 0 });

  section('5h. the colour of built walls');
  // A grey roof and a red one on bright grass: what each wall should and should not pick up.
  const walls = await run(`const { createField } = await import('/js/terrain/field.js'); const { wallColours } = await import('/js/terrain/walls.js'); const { buildTerrainModel } = await import('/js/terrain/model.js');
    const image = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 }); const g = image.getContext('2d');
    for (const [colour, ...box] of [['#40c020', 0, 0, 1200, 900], ['#808080', 200, 200, 300, 300], ['#b04030', 700, 200, 300, 300]]) { g.fillStyle = colour; g.fillRect(...box); }
    const source = { image, width: 1200, height: 900 }; const f = createField(source);
    const box = (x, y, w, h) => [[{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]];
    f.addArea({ rings: box(0, 0, 1200, 900), height: 1, slope: 0, sides: 'plain' });
    f.addArea({ rings: box(200, 200, 300, 300), height: 4, slope: 0, sides: 'plain' });
    f.begin('plain'); f.brush({ x: 850, y: 350 }, { x: 851, y: 350 }, { height: 4, size: 260, fade: 0 }); f.end();
    const w = wallColours(f, source); const at = (x, y) => [...w.data.slice((Math.round(y / f.cell / 2) * w.cols + Math.round(x / f.cell / 2)) * 4).subarray(0, 4)];
    const { mesh } = buildTerrainModel({ field: f, source, model: {}, light: T.state.light });
    return { grey: at(206, 350), red: at(850, 350), grass: at(100, 100), tints: mesh.rows.map((r) => r.tint.map(Math.round)) };`);
  const like = (colour, [r, g, b], by = 12) => Math.hypot(colour[0] - r, colour[1] - g, colour[2] - b) < by;
  check('a wall has the colour of its own top, not of the grass at its foot', like(walls.grey, [128, 128, 128]) && like(walls.red, [176, 64, 48]) && like(walls.grass, [64, 192, 32], 20), walls);
  check('the model paints each in its own colour, not in an average of them', walls.tints.some((t) => like(t, [128, 128, 128], 6)) && walls.tints.some((t) => like(t, [156, 72, 60], 12)), walls);

  const sumThen = await sum();
  await run('T.field.clear(); T.view.updateHeights(null);');
  await change({ tool: 'brush', height: 4, size: 200, fade: 0, sides: 'blocks', tint: null });
  check('Colour starts as Automatic, with no picker', await run(`return document.getElementById('terrain-tint').value === 'auto' && !document.getElementById('terrain-tint-own').checkVisibility();`));
  await run(`const e = document.getElementById('terrain-tint'); e.value = 'own'; e.dispatchEvent(new Event('change', { bubbles: true }));`);
  await button('terrain-tint-own');
  check('My own opens the colour picker', await run(`return document.querySelector('.colour-popover')?.checkVisibility() === true;`));
  await run(`const hex = document.querySelector('.colour-popover input[type=text], .colour-popover input:not([type])'); hex.value = '#c03020'; hex.dispatchEvent(new Event('input', { bubbles: true })); hex.dispatchEvent(new Event('change', { bubbles: true })); hex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));`);
  check('a colour typed there is the one that is set', (await run('return T.state.tint;'))?.toLowerCase() === '#c03020', await run('return T.state.tint;'));
  await run(`(await import('/js/ui/colour-picker.js')).closePicker();`);
  await click([400, 400]);
  const tinted = `const { wallColours } = await import('/js/terrain/walls.js'); const colourOf = (f, x, y) => { const w = wallColours(f, T.source); return [...w.data.slice((Math.round(y / f.cell / 2) * w.cols + Math.round(x / f.cell / 2)) * 4).subarray(0, 4)]; };`;
  const own = await run(`${tinted} const { createField } = await import('/js/terrain/field.js'); const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
    T.field.addArea({ rings: [[{ x: 700, y: 300 }, { x: 900, y: 300 }, { x: 900, y: 500 }, { x: 700, y: 500 }]], height: 3, slope: 0, sides: 'rock', tint: '#2050a0' });
    const back = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: {} })], 'a.json'));
    const again = createField(T.source, back.itemsFor(T.source));
    return { here: [colourOf(T.field, 400, 400), colourOf(T.field, 800, 400)], saved: [colourOf(again, 400, 400), colourOf(again, 800, 400)], tints: T.buildModel().mesh.rows.map((r) => r.tint.map(Math.round).join()) };`);
  check('a tower and an outline keep the colours they were given, in a saved copy too', own.here.join('/') === '192,48,32,128/32,80,160,128' && own.saved.join('/') === own.here.join('/'), own);
  check('and so does the model', own.tints.includes('192,48,32') && own.tints.includes('32,80,160'), own);
  // Dragging through the picker tries far more colours than one byte has room for.
  const dragged = await run(`${tinted} const id = T.field.areas[0].id; for (let i = 0; i < 200; i += 1) T.field.editArea(id, { tint: '#' + (i * 80000 + 4096).toString(16).padStart(6, '0') }, 'drag'); T.field.editArea(id, { tint: '#0a0b0c' }, 'drag');
    const out = { area: colourOf(T.field, 800, 400), paint: colourOf(T.field, 400, 400), room: T.field.tints.length <= 64 }; T.field.undo(); out.back = colourOf(T.field, 800, 400); return out;`);
  check('dragging through 200 colours ends on the last, and one undo goes back', dragged.area.join() === '10,11,12,128' && dragged.paint.join() === '192,48,32,128' && dragged.room && dragged.back.join() === '32,80,160,128', dragged);
  for (let i = 0; i < 3; i += 1) await press('z', CTRL);
  check('undo goes back to before all of it again', near((await sum()) / sumThen, 1, 1e-6), { sumThen, now: await sum() });
  await change({ sides: 'rock', tint: null, size: 200, fade: 0 });

  section('5i. ramps, stairs, roofs and battlements');
  {
    const flat5i = await sum();
    const selectedNow = () => run(`const a = T.actions.selectedArea(); return a && { ...a, mask: null, lift: null, merlon: null };`);
    const drawRing = async (points) => {
      for (const point of points) await click(point);
      await press('Enter');
    };
    await run(`T.field.clear(); T.field.addArea({ rings: [[{ x: 500, y: 100 }, { x: 800, y: 100 }, { x: 800, y: 500 }, { x: 500, y: 500 }]], height: 3, slope: 0 }); T.view.updateHeights(null); T.view.fit(); T.change({ magnet: 'off', overlay: 'off' });`);
    await change({ height: 1, preset: 'free' });
    await press('p');
    await drawRing([[300, 200], [496, 200], [496, 300], [300, 300]]);
    await press('v');
    await tap('#terrain-form [data-value=ramp]');
    const ramp = await selectedNow();
    check('an outline up to a ledge, made a ramp, climbs to its height by itself', ramp?.form === 'ramp' && near(ramp.height, 0) && near(ramp.rise, 3, 0.1) && near(await heightAt(400, 250), 1.5, 0.12) && near(await heightAt(330, 250), 0.45, 0.15), ramp);
    check('and its panel says so', await run(`return document.querySelector('#terrain-form [data-value=ramp]').getAttribute('aria-pressed') === 'true' && near(T.state.rise) && !document.getElementById('terrain-inset').checkVisibility(); function near(v) { return Math.abs(v - 3) < 0.1; }`));
    await button('terrain-aim');
    await drag([[400, 220], [400, 285]]);
    const across = await selectedNow();
    check('Draw which way is up takes the next drag across it', near(across.turn, Math.PI / 2, 0.01) && (await heightAt(400, 290)) - (await heightAt(400, 210)) > 2, { turn: across.turn });
    await press('z', CTRL);
    check('in one undo step', near(Math.cos((await selectedNow()).turn), 1, 0.01));
    await tap('#terrain-form [data-value=stairs]');
    await change({ tread: 40 });
    const levels = await run(`const out = new Set(); for (let x = 303; x < 494; x += 1) out.add(Math.round(T.field.heights[Math.round(250 / T.field.cell) * T.field.cols + Math.round(x / T.field.cell)] * 100) / 100); return [...out];`);
    check('stairs have level steps, each as high as the next', levels.length === 5 && levels.every((v, i) => near(v, (ramp.rise * (i + 1)) / 6, 0.06)), levels);
    check('and the panel counts them', (await run(`return document.getElementById('terrain-steps').textContent;`)).startsWith('5 steps'), await run(`return document.getElementById('terrain-steps').textContent;`));
    await press('v');
    await click([700, 400]);
    await press('p');
    await drawRing([[550, 150], [750, 150], [750, 450], [550, 450]]);
    await press('v');
    await tap('#terrain-form [data-value=hip]');
    await change({ rise: 2 });
    const [eave, ridge, along, hipEnd] = [await heightAt(554, 300), await heightAt(650, 300), await heightAt(650, 270), await heightAt(650, 200)];
    check('a roof goes on top of the building, with a level ridge and sloped ends', near(eave, 3.08, 0.12) && near(ridge, 5, 0.08) && near(along, 5, 0.08) && near(hipEnd, 4, 0.12), { eave, ridge, along, hipEnd });
    check('and shows the map, not rock', (await run(`const f = T.field; return f.roofs[Math.round(200 / f.cell) * f.cols + Math.round(600 / f.cell)];`)) === 1);
    await tap('#terrain-form [data-value=gable]');
    check('two slopes keep the ridge to both ends', near(await heightAt(650, 160), 5, 0.08) && near(await heightAt(600, 300), 4, 0.12), [await heightAt(650, 160), await heightAt(600, 300)]);
    await tap('#terrain-form [data-value=flat]');
    await press('v');
    await click([520, 480]);
    await button('terrain-crown');
    await run(`T.actions.changeCrown({ height: 1, thick: 20, gap: 30 });`);
    const rim = await run(`const out = []; for (let x = 503; x < 797; x += 1) out.push(T.field.at(x, 492) > 3.5 ? 1 : 0); return { gaps: out.filter((v, i) => i && !v && out[i - 1]).length, ends: [out[2], out.at(-3)], inside: T.field.at(700, 470), up: T.field.at(504, 496) };`);
    check('battlements stand on the edge, with even gaps and a merlon at each corner', rim.gaps === 5 && rim.ends.join() === '1,1' && near(rim.inside, 3) && near(rim.up, 4), rim);
    const kept = await run(`const { createField } = await import('/js/terrain/field.js'); const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
      const back = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: {} })], 'a.json')); const again = createField(T.source, back.itemsFor(T.source));
      let worst = 0; again.heights.forEach((h, i) => (worst = Math.max(worst, Math.abs(h - T.field.heights[i])))); return { worst, forms: again.areas.map((a) => a.form + (a.crown ? '+' : '')).join() };`);
    check('all of it is the same in a saved copy', kept.worst < 0.001 && kept.forms === 'flat+,stairs,flat', kept);
    check('and the model is one piece without a hole', await run(`const m = T.buildModel().mesh; return m.positions.length > 0 && m.positions.every(Number.isFinite);`));
    await run(`T.actions.selectedArea() && T.change({ inward: 0.5 });`);
    const early = await selectedNow();
    await change({ inward: 1.5 });
    await change({ inward: 0 });
    const backAgain = await selectedNow();
    check('Step in back to 0 is the outline as it was drawn', early.inward > 0 && early.rings[0].every((p) => p.x > 500) && backAgain.outer === null && backAgain.rings[0].map((p) => [p.x, p.y].join()).join(' ') === '500,100 800,100 800,500 500,500', backAgain.rings);
    const bad = await run(`const { readForm } = await import('/js/terrain/shapes.js'); return [readForm({}), readForm({ form: 'x', rise: 1e9, turn: 'a', tread: -4, crown: { height: 1 } })];`);
    check('an older or a broken file reads as flat', bad.every((f) => f.form === 'flat' && f.crown === null && f.turn === null) && bad[1].rise === 10 && bad[1].tread === 10, bad);
    for (let i = 0; i < 40 && !near((await sum()) / flat5i, 1, 1e-6); i += 1) await press('z', CTRL);
    check('and undo takes every bit of it back', near((await sum()) / flat5i, 1, 1e-6));
    await change({ tool: 'brush', sides: 'rock', tint: null, size: 200, fade: 0, magnet: 'any' });
  }

  section('5i2. no tool of its own for ramps');
  {
    await press('v');
    await press('o');
    check('there is no ramp tool, and Outline and fill does not ask for a shape', await run(`T.change({ tool: 'outline' }); return !document.getElementById('tool-ramp') && !document.getElementById('terrain-form').checkVisibility() && document.querySelectorAll('.tool-bar button').length === 9;`));
    const back = await run(`T.field.clear(); const { id } = T.field.addArea({ rings: [[{ x: 500, y: 100 }, { x: 800, y: 100 }, { x: 800, y: 300 }, { x: 500, y: 300 }]], height: 3, slope: 0 }); T.change({ tool: 'edit' }); return id;`);
    await click([650, 200]);
    await run(`T.change({ form: 'ramp' });`);
    const up = await run(`const a = T.actions.selectedArea(); return [a.id, a.height, a.rise];`);
    await run(`T.change({ form: 'flat' });`);
    check('on open ground a ramp goes up to where the outline was, and flat again it is that high', up[0] === back && near(up[1], 0) && near(up[2], 3) && near(await heightAt(650, 200), 3), up);
    for (let i = 0; i < 4; i += 1) await press('z', CTRL);
    await change({ tool: 'brush' });
  }

  section('5j. variables');
  {
    const flat5j = await sum();
    const box = (x, y, w, h) => `[[{ x: ${x}, y: ${y} }, { x: ${x + w}, y: ${y} }, { x: ${x + w}, y: ${y + h} }, { x: ${x}, y: ${y + h} }]]`;
    const chosen = () => run(`const a = T.actions.selectedArea(); return a && { height: a.height, rise: a.rise, inward: a.inward, links: Object.keys(a.links).sort().join(), shown: Object.keys(T.state.links).join() };`);
    const valueIs = (value) => run(`const e = document.querySelector('.variable-row input[inputmode]'); e.focus(); e.value = '${value}'; e.dispatchEvent(new Event('input', { bubbles: true })); e.blur();`);
    await run(`T.field.clear(); for (const rings of [${box(100, 100, 200, 200)}, ${box(400, 100, 200, 200)}]) T.field.addArea({ rings, height: 4, slope: 0 }); T.view.updateHeights(null); T.view.fit(); T.change({ magnet: 'off', tool: 'edit', links: { height: null } });`);
    await click([200, 200]);
    await button('link-height');
    check('the button in a number box opens the list of variables', await run(`return document.getElementById('variable-popover').checkVisibility() && document.activeElement.id === 'variable-name';`));
    await send('Input.insertText', { text: 'Castle tower' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    const made = await run(`return { list: T.actions.variables().map((v) => v.name + '=' + v.value).join(), shut: !document.getElementById('variable-popover').checkVisibility(), under: document.querySelector('#link-height').closest('.slider').querySelector('.linked').textContent };`);
    check('a name saves the number and links the outline to it', made.list === 'Castle tower=4' && made.shut && made.under === 'Castle tower' && (await chosen()).links === 'height', { made, now: await chosen() });
    await click([500, 200]);
    await change({ height: 2 });
    await button('link-height');
    await run(`document.querySelector('.variable-pick').click();`);
    check('picking it on another outline puts the number in and links that too', (await chosen()).links === 'height' && near(await heightAt(500, 200), 4), await chosen());
    // A roof on a tower goes along with it by itself.
    await press('p');
    for (const p of [[430, 130], [570, 130], [570, 270], [430, 270]]) await click(p);
    await press('Enter');
    await press('v');
    await tap('#terrain-form [data-value=hip]');
    check('a roof drawn on a linked tower is linked to its height by itself', (await chosen())?.links === 'height', await chosen());
    await run(`document.getElementById('tool-variables').click();`);
    check('the list of variables says how many use it', (await run(`return document.querySelector('.variable-row .note').textContent;`)) === 'Used by 3 outlines', await run(`return document.querySelector('.variable-row .note').textContent;`));
    const roofTop = await heightAt(500, 200);
    await valueIs(6);
    check('changing it there moves every one of them, the roof on top too', near(await heightAt(200, 200), 6) && near(await heightAt(410, 200), 6) && near((await heightAt(500, 200)) - roofTop, 2), [await heightAt(200, 200), await heightAt(410, 200), await heightAt(500, 200), roofTop]);
    await press('z', CTRL);
    check('one Ctrl+Z puts the outlines and the variable back', near(await heightAt(200, 200), 4) && (await run('return T.actions.variables()[0].value;')) === 4 && (await run(`return document.querySelector('.variable-row input[inputmode]').value;`)) === '4');
    await run(`document.querySelector('#variable-window [aria-label=Close]').click();`);
    await press('v');
    await click([200, 200]);
    await change({ height: 3 });
    check('moving the slider by hand unlinks just that outline', (await chosen()).links === '' && (await run('return T.actions.usesOf(T.actions.variables()[0].id);')) === 2, await chosen());
    await run('T.actions.setVariable(T.actions.variables()[0].id, { value: 5 });');
    check('and it stays put when the variable changes', near(await heightAt(200, 200), 3) && near(await heightAt(410, 200), 5));
    const step = await run(`T.actions.link('height', T.actions.variables()[0].id); const id = T.actions.addVariable(); T.actions.setVariable(id, { name: 'castle TOWER', value: 1 }); T.actions.link('inward', id); T.actions.setVariable(id, { value: 0.5 }); const a = T.actions.selectedArea(); return { names: T.actions.variables().map((v) => v.name).join(), links: Object.keys(a.links).sort().join(), inward: a.inward / (T.source.width / T.state.model.width), high: a.height };`);
    check('an outline can use several, two never share a name, and Step in follows too', step.names === 'Castle tower,castle TOWER 2' && step.links === 'height,inward' && near(step.inward, 0.5) && step.high === 5, step);
    const again = await run(`await T.autosave.saveNow(); const { readTerrain, terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js'); const { readVariables } = await import('/js/terrain/variables.js'); const saved = await readTerrain();
      const file = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: saved.settings })], 'a.json'));
      return [saved, file].map((one) => ({ names: readVariables(one.settings.variables).map((v) => v.name + v.value).join(), links: one.itemsFor(T.source).filter((i) => i.kind === 'area').map((i) => Object.keys(i.links).length).join() })).concat([readVariables([{ id: 1 }, null, { id: 'a', name: 'x', value: 'y' }]).length, readVariables('no').length]);`);
    check('they are kept with the terrain, in the browser and in a saved copy', again[0].names === 'Castle tower5,castle TOWER 20.5' && again[0].links === '2,1,1' && again[1].names === again[0].names && again[1].links === again[0].links && again[2] === 0 && again[3] === 0, again);
    await run(`T.actions.removeVariable(T.actions.variables()[0].id);`);
    check('deleting one leaves the heights as they are', near(await heightAt(410, 200), 5) && (await run('return T.actions.variables().length;')) === 1 && (await chosen()).shown === 'inward', await chosen());
    for (let i = 0; i < 40 && !(near((await sum()) / flat5j, 1, 1e-6) && (await run('return T.actions.variables().length;')) === 0); i += 1) await press('z', CTRL);
    check('and undo takes all of it back', near((await sum()) / flat5j, 1, 1e-6) && (await run('return T.actions.variables().length;')) === 0);
    await change({ tool: 'brush', sides: 'rock', tint: null, size: 200, fade: 0, magnet: 'any' });
  }

  section('5k. the eraser');
  {
    const flat5k = await sum();
    const box = (x, y, w, h) => `[[{ x: ${x}, y: ${y} }, { x: ${x + w}, y: ${y} }, { x: ${x + w}, y: ${y + h} }, { x: ${x}, y: ${y + h} }]]`;
    const kindAt = (x, y) => run(`return T.field.kinds[Math.round(${y} / T.field.cell) * T.field.cols + Math.round(${x} / T.field.cell)];`);
    await run(`T.field.clear(); T.field.addArea({ rings: ${box(100, 100, 300, 300)}, height: 4, slope: 0, sides: 'blocks' }); T.field.addArea({ rings: ${box(320, 320, 60, 60)}, height: 4, slope: 0, form: 'hip', rise: 2 }); T.view.updateHeights(null); T.view.fit(); T.change({ tool: 'brush', height: 1, size: 120, fade: 0, sides: 'rock', magnet: 'off' });`);
    const stone = await kindAt(200, 200);
    await drag([[200, 200], [500, 200]]);
    check('painting over an outline takes its place', near(await heightAt(200, 200), 1) && near(await heightAt(500, 200), 1) && (await kindAt(200, 200)) !== stone);
    await press('x');
    check('X is the eraser, with a size and no height to set', await run(`return T.state.tool === 'erase' && document.getElementById('terrain-size').checkVisibility() && !document.getElementById('terrain-height').checkVisibility();`));
    await click([200, 200]);
    check('it brings back the height and the sides of the outline, only where it rubbed', near(await heightAt(200, 200), 4) && (await kindAt(200, 200)) === stone && near(await heightAt(330, 200), 1), [await heightAt(200, 200), await kindAt(200, 200), stone, await heightAt(330, 200)]);
    await click([500, 200]);
    check('and on bare ground it goes back to 0', near(await heightAt(500, 200), 0));
    await press('z', CTRL);
    await press('z', CTRL);
    check('each rub is one undo step', near(await heightAt(500, 200), 1) && near(await heightAt(200, 200), 1));
    await press('y', CTRL);
    check('and one redo', near(await heightAt(200, 200), 4) && near(await heightAt(500, 200), 1));
    await change({ fade: 100, size: 200 });
    const [paintedAt, before] = [330, await heightAt(330, 200)];
    await click([270, 200]);
    const half = await heightAt(paintedAt, 200);
    check('a soft eraser blends between the two', before === 1 && half > 1.05 && half < 3.95, half);
    await press('v');
    await click([200, 200]);
    await button('area-clear');
    const cleared = [await heightAt(200, 200), await heightAt(330, 200), await heightAt(500, 200)];
    check('Clear painting takes all of it off the selected outline and leaves the rest', near(cleared[0], 4) && near(cleared[1], 4) && near(cleared[2], 1), cleared);
    await button('area-clear');
    check('and says so when there is none', (await run(`return document.getElementById('status-line').textContent;`)).includes('no painting over this outline'));
    await press('z', CTRL);
    check('which is one undo step too', near(await heightAt(330, 200), half), await heightAt(330, 200));
    // Painting that an outline hides is not touched: nobody can see it go.
    await run(`T.field.clear(); T.field.begin(); T.field.brush({ x: 250, y: 250 }, { x: 250, y: 250 }, { height: 2, size: 200, fade: 0 }); T.field.end(); T.field.addArea({ rings: ${box(200, 200, 100, 100)}, height: 5, slope: 0 }); T.view.updateHeights(null); T.view.fit(); T.change({ tool: 'erase', size: 400, fade: 0 });`);
    await click([250, 250]);
    const hidden = await run(`const seen = [T.field.at(250, 250), T.field.at(180, 250)]; T.field.removeAreas([T.field.areas[0].id]); return [...seen, T.field.at(250, 250)];`);
    check('painting hidden under an outline stays', near(hidden[0], 5) && near(hidden[1], 0) && near(hidden[2], 2), hidden);
    const kept = await run(`const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js'); T.field.beginErase(); T.field.erase({ x: 250, y: 250 }, { x: 250, y: 250 }, { size: 900, fade: 0 }); T.field.end(); return T.field.save().length;`);
    check('and once all of it is rubbed off nothing is saved of it', kept === 0, kept);
    for (let i = 0; i < 40 && !near((await sum()) / flat5k, 1, 1e-6); i += 1) await press('z', CTRL);
    check('undo takes all of it back', near((await sum()) / flat5k, 1, 1e-6));
  }

  section('5l2. variables on other variables, and their window');
  {
    const flat = await sum();
    const names = () => run(`return T.actions.variables().map((v) => v.name + '=' + v.value + (v.from ? '(' + v.from.offset + ')' : '')).join();`);
    await run(`T.field.clear(); for (const x of [100, 400]) T.field.addArea({ rings: [[{ x, y: 100 }, { x: x + 200, y: 100 }, { x: x + 200, y: 300 }, { x, y: 300 }]], height: 1, slope: 0 }); const a = T.actions.addVariable(); T.actions.setVariable(a, { name: 'Tower', value: 4 }); const b = T.actions.addVariable(); T.actions.setVariable(b, { name: 'Roof', value: 4.3 }); const c = T.actions.addVariable(); T.actions.setVariable(c, { name: 'Flag', value: 5 }); T.view.updateHeights(null); T.view.fit(); T.change({ magnet: 'off', tool: 'edit', links: { height: null } });`);
    await click([200, 200]);
    await run(`T.actions.link('height', T.actions.variables()[2].id);`);
    await press('9');
    const pick = (row, name) => run(`const s = document.querySelectorAll('.variable-row select')[${row}]; s.value = [...s.options].find((o) => o.text === '${name}').value; s.dispatchEvent(new Event('change', { bubbles: true }));`);
    await pick(1, 'Tower');
    await pick(2, 'Roof');
    check('putting a variable on another leaves its number as it is', (await names()) === 'Tower=4,Roof=4.3(0.3),Flag=5(0.7)', await names());
    const offers = await run(`return [...document.querySelectorAll('.variable-row select')].map((s) => [...s.options].map((o) => o.text).join()).join(' / ');`);
    check('one that follows it is not offered, so they never go round', offers === 'Nothing / Nothing,Tower / Nothing,Tower,Roof', offers);
    const first = await run(`const e = document.querySelector('.variable-row input[inputmode]'); e.focus(); e.value = '6'; e.dispatchEvent(new Event('input', { bubbles: true })); e.blur(); return document.querySelectorAll('.variable-total')[2].textContent + ' ' + document.querySelectorAll('.variable-row input[inputmode]')[2].value;`);
    check('all that follow change with it, and the outline on the last one too', (await names()) === 'Tower=6,Roof=6.3(0.3),Flag=7(0.7)' && first === '= 7 +0.7' && near(await heightAt(200, 200), 7), [await names(), first, await heightAt(200, 200)]);
    const large = await run(`const b = document.getElementById('variable-window').getBoundingClientRect(); return { w: b.width, off: Math.abs(b.left + b.width / 2 - innerWidth / 2) };`);
    writeFileSync(path.join(CACHE_DIR, 'variables-large.png'), await browser.screenshot());
    await press('z', CTRL);
    check('Ctrl+Z works in the window, as one step', (await names()) === 'Tower=4,Roof=4.3(0.3),Flag=5(0.7)' && near(await heightAt(200, 200), 5), await names());
    await tap('#variable-window-size');
    const small = await run(`const b = document.getElementById('variable-window').getBoundingClientRect(); return { w: b.width, veil: Boolean(document.querySelector('.modal-veil')), rows: document.querySelectorAll('.variable-row').length, on: document.getElementById('tool-variables').getAttribute('aria-pressed') };`);
    writeFileSync(path.join(CACHE_DIR, 'variables-small.png'), await browser.screenshot());
    check('the window is large in the middle, and shrinks to beside the map', large.w > small.w * 1.8 && large.off < 2 && !small.veil && small.rows === 3 && small.on === 'true', { large, small });
    await run(`document.querySelector('#variable-window [aria-label=Close]').click();`);
    await press('9');
    const again = await run(`return !document.querySelector('.modal-veil') && Boolean(document.getElementById('variable-window'));`);
    await tap('#variable-window-size');
    await press('Escape');
    check('it opens the size it was, and Escape closes the large one', again && (await run(`return !document.getElementById('variable-window') && document.getElementById('tool-variables').getAttribute('aria-pressed') === 'false';`)));
    const kept = await run(`const { readVariables } = await import('/js/terrain/variables.js'); const v = readVariables(JSON.parse(JSON.stringify(T.actions.variables())));
      const loop = readVariables([{ id: 'a', name: 'a', value: 1, from: { id: 'b', offset: 1 } }, { id: 'b', name: 'b', value: 2, from: { id: 'a', offset: 1 } }, { id: 'c', name: 'c', value: 3, from: { id: 'gone', offset: 1 } }]);
      return { same: JSON.stringify(v) === JSON.stringify(T.actions.variables()), loop: loop.map((one) => one.value).join(), left: loop.filter((one) => one.from).length };`);
    check('they are kept, and a file that goes round in a circle is no problem', kept.same && kept.left < 2 && kept.loop.endsWith('3'), kept);
    await run(`T.actions.link('height', T.actions.variables()[0].id, 0.5); document.getElementById('link-height').click();`);
    const says = await run(`return document.querySelector('label[for=variable-name]').textContent;`);
    await run(`document.getElementById('variable-name').focus();`);
    await send('Input.insertText', { text: 'Ledge' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    check('saving a number that is a bit over a variable follows it', says === 'Save Tower +0.5 as a new one' && (await names()).endsWith('Ledge=4.5(0.5)'), [says, await names()]);
    await run(`T.actions.removeVariable(T.actions.variables()[0].id);`);
    check('deleting one leaves what followed it its number', (await names()) === 'Roof=4.3,Flag=5(0.7),Ledge=4.5', await names());
    await run(`document.activeElement.blur();`);
    for (let i = 0; i < 40 && !(near((await sum()) / flat, 1, 1e-6) && (await run('return T.actions.variables().length;')) === 0); i += 1) await press('z', CTRL);
  }

  section('5l. variables with an offset');
  {
    const flat5l = await sum();
    const type = async (value) => run(`const e = document.getElementById('variable-offset'); e.value = '${value}'; e.dispatchEvent(new Event('input', { bubbles: true }));`);
    await run(`T.field.clear(); for (const x of [100, 400]) T.field.addArea({ rings: [[{ x, y: 100 }, { x: x + 200, y: 100 }, { x: x + 200, y: 300 }, { x, y: 300 }]], height: 1, slope: 0 }); const id = T.actions.addVariable(); T.actions.setVariable(id, { name: 'Tower', value: 4 }); T.view.updateHeights(null); T.view.fit(); T.change({ tool: 'edit', magnet: 'off' });`);
    await click([200, 200]);
    await button('link-height');
    await type('0.3');
    const offered = await run(`return document.querySelector('.variable-pick').textContent;`);
    await run(`document.querySelector('.variable-pick').click();`);
    const under = await run(`return document.querySelector('#link-height').closest('.slider').querySelector('.linked').textContent;`);
    check('an offset is added to the variable that is picked', offered.startsWith('Tower') && offered.endsWith('4.3') && near(await heightAt(200, 200), 4.3) && under === 'Tower +0.3', [offered, under, await heightAt(200, 200)]);
    await click([500, 200]);
    await run(`T.actions.link('height', T.actions.variables()[0].id);`);
    await button('link-height');
    await type('-0.1');
    check('on something linked already it shows as it is typed, below the variable too', near(await heightAt(500, 200), 3.9) && (await run(`return document.querySelector('#link-height').closest('.slider').querySelector('.linked').textContent;`)) === 'Tower -0.1');
    await press('Escape');
    await run(`T.actions.setVariable(T.actions.variables()[0].id, { value: 6 });`);
    check('and both keep their distance when it changes', near(await heightAt(200, 200), 6.3) && near(await heightAt(500, 200), 5.9) && (await run('return T.actions.usesOf(T.actions.variables()[0].id);')) === 2, [await heightAt(200, 200), await heightAt(500, 200)]);
    const files = await run(`const { readLinks } = await import('/js/terrain/variables.js'); const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
      const file = await terrainFromFile(new File([await terrainToFile({ source: T.source, items: T.field.save(), settings: {} })], 'a.json'));
      return { kept: file.itemsFor(T.source).map((i) => i.links.height.offset).join(), old: JSON.stringify(readLinks({ height: 'a', rise: { id: 'b', offset: 'x' }, inset: { id: 3 }, nope: 'a' })) };`);
    check('offsets are saved, and links from before them still open', files.kept === '0.3,-0.1' && files.old === '{"height":{"id":"a","offset":0},"rise":{"id":"b","offset":0}}', files);
    for (let i = 0; i < 40 && !(near((await sum()) / flat5l, 1, 1e-6) && (await run('return T.actions.variables().length;')) === 0); i += 1) await press('z', CTRL);
    await change({ tool: 'brush', sides: 'rock', tint: null, size: 200, fade: 0, magnet: 'any' });
  }

  section('5m. sums in a number box');
  {
    const enter = () => send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    const type = async (id, text, key = 'Enter') => {
      await run(`const e = document.getElementById('${id}'); e.focus(); e.select();`);
      await send('Input.insertText', { text });
      if (key === 'Enter') await enter();
      else if (key) await press(key);
    };
    const shown = (id) => run(`return document.getElementById('${id}').value;`);
    const sums = await run(`const { sum } = await import('/js/ui/number-box.js'); return ['3.7-3.4', '1,5+1', '2+3*4', '(2+3)*4', '10/4', '-0.1', '6/-2', ' 3 ', '.5*2', '3.7-', '1/0', '2 3', '(2', '2)', 'alert(1)', '1..2', ''].map(sum);`);
    check('a sum is worked out, and anything unfinished or odd is not one', JSON.stringify(sums) === JSON.stringify([0.3, 2.5, 14, 20, 2.5, -0.1, -3, 3, 1, null, null, null, null, null, null, null, null]), sums);
    await change({ tool: 'brush', height: 2 });
    await type('terrain-height-number', '3.7-3.4');
    check('3.7-3.4 in the height box is 0.3', near(await run('return T.state.height;'), 0.3, 1e-9) && (await shown('terrain-height-number')) === '0.3', await shown('terrain-height-number'));
    await type('terrain-height-number', '4*50');
    check('it stops at the most the box takes', (await run('return T.state.height;')) === 10 && (await shown('terrain-height-number')) === '10');
    await type('terrain-height-number', '4+');
    check('half a sum changes nothing', (await run('return T.state.height;')) === 10 && (await shown('terrain-height-number')) === '10');
    await type('terrain-height-number', '4', 'ArrowDown');
    check('the arrow keys still go up and down', near(await run('return T.state.height;'), 3.9, 1e-9), await run('return T.state.height;'));
    await run(`document.activeElement.blur(); T.actions.addVariable();`);
    await run(`document.getElementById('tool-variables').click();`);
    await run(`document.querySelector('.variable-row input[inputmode]').id = 'sum-box';`);
    await type('sum-box', '5', null);
    const live = await run('return T.actions.variables()[0].value;');
    await type('sum-box', '9/2', null);
    const waiting = await run('return T.actions.variables()[0].value;');
    await enter();
    check('a variable follows a plain number at once, and a sum when it is done', live === 5 && waiting === 5 && (await run('return T.actions.variables()[0].value;')) === 4.5, [live, waiting]);
    await run(`document.activeElement.blur(); T.actions.removeVariable(T.actions.variables()[0].id);`);
    await run(`document.querySelector('#variable-window [aria-label=Close]').click();`);
    await change({ tool: 'brush', size: 200, fade: 0 });
  }

  section('5n. rectangles, circles and polygons');
  {
    const flat5n = await sum();
    const chosen = () => run(`const a = T.actions.selectedArea(); if (!a) return null; const r = a.rings[0]; const xs = r.map((p) => p.x); const ys = r.map((p) => p.y); return { points: r.length, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2, form: a.form, rise: a.rise };`);
    const move = async (p) => mouse('mouseMoved', await screenAt(p), { button: 'none', buttons: 0 });
    const lay = async (from, ...way) => {
      await click(from);
      for (const p of way) await move(p);
      await click(way.at(-1));
    };
    await run(`T.field.clear(); T.view.updateHeights({ left: 0, top: 0, right: T.field.cols - 1, bottom: T.field.rows - 1 }); T.view.fit(); T.change({ magnet: 'off', height: 3, inset: 0, preset: 'free' });`);
    await press('p');
    const panel5n = await run(`return ['terrain-edge', 'terrain-preset', 'terrain-inset', 'terrain-radius'].map((id) => document.getElementById(id).checkVisibility()).join();`);
    await tap('#terrain-preset [data-value=circle]');
    check('an outline has shapes to pick and no hardness; Slope is still there', panel5n === 'false,true,true,false' && await run(`return T.state.preset === 'circle' && document.getElementById('terrain-radius').checkVisibility() && !document.getElementById('terrain-corners').checkVisibility();`), panel5n);
    await click([600, 300]);
    await move([650, 300]);
    await move([700, 300]);
    const nothingYet = await run('return T.field.areas.length;');
    await click([700, 300]);
    const circle = await chosen();
    check('a click on the middle, a move and a click make a circle', nothingYet === 0 && circle && circle.points >= 24 && near(circle.w, 200, 4) && near(circle.h, 200, 4) && near(circle.x, 600, 2) && near(await heightAt(600, 300), 3) && near(await heightAt(675, 375), 0), circle);
    await click([850, 300]);
    await click([850, 300]);
    const again = await chosen();
    check('two clicks on one spot make another of the same size', again && near(again.w, circle.w, 1) && near(again.x, 850, 2), again);
    await press('z', CTRL);
    check('one undo takes it off', near(await heightAt(850, 300), 0) && near(await heightAt(600, 300), 3));
    await tap('#terrain-preset [data-value=polygon]');
    await change({ corners: 5 });
    await lay([850, 300], [850, 260], [850, 220]);
    const five = await run(`const r = T.actions.selectedArea().rings[0]; return [r.length, r[0].x, r[0].y];`);
    check('a polygon has the corners that were asked for, and turns with the pointer', five[0] === 5 && near(five[1], 850, 3) && near(five[2], 220, 3), five);
    const wheel = async (deltaY, times) => {
      for (let i = 0; i < times; i += 1) await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: (await screenAt([850, 230]))[0], y: (await screenAt([850, 230]))[1], deltaX: 0, deltaY });
      await sleep(60);
      return run('return [T.state.corners, T.view.scale()];');
    };
    const [, scale] = await run('return [0, T.view.scale()];');
    await click([850, 300]);
    await move([850, 270]);
    await move([850, 230]);
    const [more, fewest, most] = [await wheel(-100, 2), await wheel(100, 6), await wheel(-100, 60)];
    await wheel(100, 43);
    await click([850, 230]);
    const wheeled = await run('return T.actions.selectedArea().rings[0].length;');
    check('the wheel adds and removes corners before the second click, from 3 to 50, and does not zoom', more[0] === 7 && fewest[0] === 3 && most[0] === 50 && wheeled === 7 && near(most[1], scale, 1e-9), { more, fewest, most, wheeled });
    await press('z', CTRL);
    await change({ corners: 5 });
    await tap('#terrain-preset [data-value=box]');
    await lay([500, 520], [600, 560], [700, 620]);
    const box = await chosen();
    check('a rectangle goes from corner to corner', box && box.points === 4 && near(box.w, 200, 3) && near(box.h, 100, 3), box);
    const count = await run('return T.field.areas.length;');
    await click([850, 520]);
    await move([900, 560]);
    await press('Escape');
    await move([920, 580]);
    check('Escape lets go of one before its second click', (await run('return T.field.areas.length;')) === count);
    await change({ tool: 'outline', preset: 'circle', height: 1, magnet: 'any' });
    await lay([600, 300], [640, 300], [699, 300]);
    await press('v');
    await tap('#terrain-form [data-value=hip]');
    await change({ rise: 2 });
    const cone = await chosen();
    check('a round roof goes on a round tower the same way, snapped to its edge', cone?.form === 'hip' && near(cone.w, circle.w, 6) && near(await heightAt(600, 300), 5, 0.2), [cone, await heightAt(600, 300)]);
    const kept = await run(`await T.autosave.saveNow(); const { readTerrain } = await import('/js/terrain/storage.js'); const s = (await readTerrain()).settings; return [s.preset, s.corners];`);
    check('the shape is remembered', kept.join() === 'circle,5', kept);
    for (let i = 0; i < 40 && !near((await sum()) / flat5n, 1, 1e-6); i += 1) await press('z', CTRL);
    await change({ preset: 'free', tool: 'brush', form: 'flat', size: 200, fade: 0, height: 3 });
  }

  section('5o. outlines on top of each other, and several at once');
  {
    const flat5o = await sum();
    const box = (x, y, w, h) => `[[{ x: ${x}, y: ${y} }, { x: ${x + w}, y: ${y} }, { x: ${x + w}, y: ${y + h} }, { x: ${x}, y: ${y + h} }]]`;
    const state5o = () => run(`return { ids: T.field.areas.map((a) => a.height), chosen: T.actions.howMany(), cursor: document.getElementById('canvas').style.cursor, hint: document.querySelector('.hint-line').textContent, about: document.getElementById('terrain-panel').querySelector('h2').textContent };`);
    const hoverAt = async (p) => mouse('mouseMoved', await screenAt(p), { button: 'none', buttons: 0 });
    await run(`T.field.clear(); T.field.addArea({ rings: ${box(200, 200, 100, 100)}, height: 1.3, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.view.fit(); T.change({ tool: 'outline', preset: 'free', magnet: 'off', height: 4, inset: 0 });`);
    for (const p of [[150, 150], [450, 150], [450, 450], [150, 450]]) await click(p);
    await press('Enter');
    check('an outline drawn round another goes under it, which stands on it', near(await heightAt(250, 250), 5.3) && near(await heightAt(400, 400), 4), [await heightAt(250, 250), await heightAt(400, 400)]);
    await press('z', CTRL);
    check('that is one undo step', near(await heightAt(250, 250), 1.3) && near(await heightAt(400, 400), 0));
    await run(`T.field.clear(); T.field.addArea({ rings: ${box(200, 200, 100, 100)}, height: 6, slope: 0 }); T.field.addArea({ rings: ${box(320, 320, 60, 60)}, height: 0, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.change({ tool: 'outline', height: 4 });`);
    for (const p of [[150, 150], [450, 150], [450, 450], [150, 450]]) await click(p);
    await press('Enter');
    check('one that is taller by itself keeps its height, and a pit stays a pit', near(await heightAt(250, 250), 6) && near(await heightAt(350, 350), 0) && near(await heightAt(430, 430), 4), [await heightAt(250, 250), await heightAt(350, 350)]);

    await run(`T.field.clear(); T.field.addArea({ rings: ${box(100, 100, 200, 200)}, height: 5, slope: 0, form: 'hip', rise: 3 }); T.field.addArea({ rings: ${box(500, 100, 100, 100)}, height: 1, slope: 0 }); T.field.addArea({ rings: ${box(700, 100, 100, 100)}, height: 2, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.view.fit({ tilt: 42, turn: -24 }); T.change({ tool: 'edit' });`);
    // On its line, seen from the side, where the ground under the pointer is not its own.
    const [lx, ly] = await run(`const p = T.view.project(200, 100, 5); const b = document.getElementById('canvas').getBoundingClientRect(); return [p.x + b.left, p.y + b.top - 3];`);
    await mouse('mouseMoved', [lx, ly], { button: 'none', buttons: 0 });
    const over = await state5o();
    await mouse('mousePressed', [lx, ly]);
    await mouse('mouseReleased', [lx, ly]);
    check('the line of a roof selects it, and the pointer says so first', over.cursor === 'pointer' && over.chosen === 0 && (await state5o()).chosen === 1 && (await run('return T.actions.selectedArea().form;')) === 'hip', over);
    await click([200, 300 - 2]);
    check('and so does the roof itself', (await run('return T.actions.selectedArea()?.form;')) === 'hip');

    await run('T.view.fit();');
    await drag([[450, 60], [850, 250]]);
    const two = await state5o();
    check('a drag over the ground selects what is inside its box', two.chosen === 2 && two.about === '2 outlines', two);
    await run(`T.change({ height: 3 });`);
    check('a height goes to all of them, as one step', near(await heightAt(550, 150), 3) && near(await heightAt(750, 150), 3) && near(await heightAt(130, 200), 5, 1.5));
    await press('z', CTRL);
    check('undo brings both back and keeps them selected', near(await heightAt(550, 150), 1) && near(await heightAt(750, 150), 2) && (await state5o()).chosen === 2);
    await drag([[550, 150], [550, 350]]);
    check('dragging one moves them all', near(await heightAt(550, 350), 1) && near(await heightAt(750, 350), 2) && near(await heightAt(550, 150), 0), [await heightAt(550, 350), await heightAt(750, 350)]);
    await click([200, 200], { modifiers: SHIFT });
    const three = await state5o();
    await click([200, 200], { modifiers: SHIFT });
    check('Shift and a click adds one and takes it out again', three.chosen === 3 && (await state5o()).chosen === 2, three);
    await press('Delete');
    check('Delete takes them all', (await run('return T.field.areas.length;')) === 1);
    await press('z', CTRL);
    check('and one undo brings them back', (await run('return T.field.areas.length;')) === 3);

    await run(`T.field.clear(); T.field.addArea({ rings: ${box(100, 100, 300, 300)}, height: 5, slope: 0 }); T.field.addArea({ rings: ${box(600, 150, 80, 80)}, height: 1.3, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.change({ tool: 'edit' });`);
    await click([640, 190]);
    await tap('#area-stand');
    const waits = await state5o();
    await hoverAt([250, 250]);
    await click([250, 250]);
    check('Stand it on puts an outline on the face that is clicked, as thick as it was', waits.hint.startsWith('Stand it on') && near(await heightAt(250, 250), 6.3) && near(await heightAt(640, 190), 0) && near(await heightAt(380, 380), 5), [waits.hint, await heightAt(250, 250)]);
    await run(`const id = T.field.areas.at(-1).id; T.field.editArea(id, { height: 1.3 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.renderNow();`);
    await press('a');
    await press('Escape');
    check('Escape stops waiting for a face', !(await run('return T.actions.placing();')) && near(await heightAt(250, 250), 1.3));

    await run(`T.field.clear(); T.field.setVariables([{ id: 'v1', name: 'Wall', value: 4 }]); T.field.addArea({ rings: ${box(600, 150, 200, 200)}, height: 4, slope: 0, links: { height: { id: 'v1', offset: 0 } } }); T.field.addArea({ rings: ${box(100, 100, 300, 300)}, height: 1, slope: 0 }); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.change({ tool: 'edit' });`);
    await click([200, 200]);
    await run('T.renderNow();');
    const beside = async (by) => { const [x, y] = await screenAt([250, 250]); return [x + by, y]; };
    const magnet = await beside(-37);
    await mouse('mouseMoved', magnet, { button: 'none', buttons: 0 });
    const says = await run(`const c = document.getElementById('canvas'); await wait(450); return [c.style.cursor, document.querySelector('.tooltip.is-on')?.textContent ?? ''];`);
    await mouse('mousePressed', magnet);
    await mouse('mouseReleased', magnet);
    const asks = (await state5o()).hint;
    await click([1000, 700]);
    const stillAsks = await run('return T.actions.placing();');
    await click([700, 250]);
    const linked = await run(`return T.field.areas.map((a) => [a.height, a.links.height?.id]);`);
    check('the magnet left of the height takes the height of the outline clicked next, its variable too', says[0] === 'pointer' && /Same height/.test(says[1]) && asks.startsWith('Same height') && stillAsks === 'match' && linked.join() === '4,v1,4,v1' && near(await heightAt(250, 250), 4), { says, asks, stillAsks, linked });
    await press('z', CTRL);
    check('and one undo takes it back', near(await heightAt(250, 250), 1));

    await press('9');
    const shown = await run(`return [document.getElementById('variable-window')?.checkVisibility(), document.getElementById('tool-variables').getAttribute('aria-pressed'), T.state.tool];`);
    await press('Escape');
    await tap('#tool-variables');
    check('0 and its button open and close the variables, whatever the tool', shown.join() === 'true,true,edit', shown);
    if (await run(`return Boolean(document.getElementById('variable-window'));`)) await run(`document.querySelector('#variable-window [aria-label=Close]').click();`);
    const both = await run(`T.change({ sideView: true }); document.getElementById('tool-variables').click(); document.getElementById('variable-window-size').click(); await wait(100); const [a, b] = ['variable-window', 'side-view'].map((id) => document.getElementById(id).getBoundingClientRect()); document.getElementById('variable-window-size').click(); document.querySelector('#variable-window [aria-label=Close]').click();
      document.getElementById('link-height').click(); await wait(100); const words = document.querySelector('.offset .name'); const lines = Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).fontSize)); document.querySelector('#variable-popover .round-button').click(); T.change({ sideView: false });
      return { over: a.height > 0 && a.top >= 0 && a.bottom <= b.top, lines };`);
    check('the variables open over the side view, with room for their words', both.over && both.lines === 1, both);
    const words = await run(`T.change({ tool: 'outline' }); return [...document.querySelectorAll('.tile')].filter((t) => t.checkVisibility() && t.scrollWidth > t.clientWidth).map((t) => t.textContent);`);
    check('no word is wider than its tile', words.length === 0, words);
    await run(`T.change({ tool: 'edit' });`);
    for (let i = 0; i < 40 && !near((await sum()) / flat5o, 1, 1e-6); i += 1) await press('z', CTRL);
    await change({ tool: 'brush', size: 200, fade: 0, magnet: 'any', height: 3 });
  }

  section('5c. sizing the brush, as in Photoshop');
  await change({ size: 200, fade: 50 });
  const turnBefore = await run('return T.view.camera.turn;');
  const heightsBefore = await sum();
  await keyEvent('keyDown', 'Alt', ALT);
  const stillRaised = await run('return T.view.raised;');
  await drag([[550, 820], [600, 820]], { button: 'right', buttons: 2, modifiers: ALT });
  await keyEvent('keyUp', 'Alt');
  const bigger = await run('return [T.state.size, T.state.fade];');
  check('Alt and a right drag to the side makes it bigger, by as much as the pointer went', stillRaised && near(bigger[0], 300, 4) && bigger[1] === 50, { stillRaised, bigger });
  await drag([[550, 820], [470, 820]], { button: 'right', buttons: 2, modifiers: SHIFT });
  const smaller = await run('return [T.state.size, T.state.fade];');
  await drag([[550, 820], [550, 760]], { button: 'right', buttons: 2, modifiers: SHIFT });
  const softened = await run('return [T.state.size, T.state.fade];');
  check('to the other side smaller, and up and down for the soft edge', near(smaller[0], 140, 4) && near(softened[0], 140, 4) && softened[1] !== 50, { smaller, softened });
  // Let go over the panel, the top bar and the map: Windows opens the menu on the release.
  await run(`window.menus = []; addEventListener('contextmenu', (e) => menus.push([e.target.id || e.target.className || e.target.tagName, e.defaultPrevented]));`);
  const grabbed = await screenAt([550, 820]);
  for (const to of [[150, 300], [700, 20], [grabbed[0] + 20, grabbed[1]]]) {
    await mouse('mouseMoved', grabbed, { button: 'none', buttons: 0 });
    await mouse('mousePressed', grabbed, { button: 'right', buttons: 2, modifiers: SHIFT });
    await mouse('mouseMoved', to, { button: 'right', buttons: 2, modifiers: SHIFT });
    await mouse('mouseReleased', to, { button: 'right', modifiers: SHIFT });
  }
  const opened = await run('return window.menus;');
  check('no browser menu opens, wherever the button is let go', opened.length >= 1 && opened.every(([, stopped]) => stopped), opened);
  check('it neither paints nor turns the view', (await sum()) === heightsBefore && (await run('return T.view.camera.turn;')) === turnBefore);
  await change({ size: 200, fade: 0, height: 4 });

  section('6. the view');
  const colour = await pixel([100, 100]);
  check('flat ground is drawn in the map’s own colours', colour.every((value) => near(value, 140, 4)), colour);
  await change({ raised: true, light: { on: true, angle: 0, sun: 30, strength: 80, crevice: 0 } });
  const [shadow, lit] = [await pixel([625, 300]), await pixel([150, 300])];
  check('a cliff throws its shadow the way it is set, and only that way', shadow[0] < lit[0] * 0.6 && near(lit[0], 140, 8), { shadow, lit });
  await change({ overlay: 'colours', opacity: 100 });
  const [low, high] = [await pixel([400, 320]), await pixel([660, 560])];
  check('the colours tell heights apart', Math.hypot(low[0] - high[0], low[1] - high[1], low[2] - high[2]) > 60, { low, high });
  await change({ overlay: 'numbers' });
  check('numbers are drawn over it', await run(`T.renderNow(); const c = document.getElementById('overlay'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v) => v > 0);`));
  await keyEvent('keyDown', 'f');
  const held = await run('return T.view.raised;');
  await keyEvent('keyUp', 'f');
  check('F shows it flat while it is held', held === false && (await run('return T.view.raised;')) === true);
  await press('t');
  const picked = await run(`return [[400, 300], [650, 560], [120, 800]].map(([x, y]) => { const p = T.view.project(x, y); const at = T.view.pick(p.x, p.y); return Math.hypot(at.x - x, at.y - y); });`);
  check('tilted, the pointer still finds the raised ground', picked.every((off) => off < 4), picked);
  await change({ height: 7, size: 80, fade: 0 });
  await click([400, 300]);
  check('and paints on it', near(await heightAt(400, 300), 7));
  await press('z', CTRL);
  const turned = await run('return T.view.camera.turn;');
  await drag([[600, 700], [700, 700]], { button: 'right', buttons: 2 });
  check('a right drag turns it and paints nothing', (await run('return T.view.camera.turn;')) !== turned && near(await heightAt(650, 700), 0));
  await button('tool-undo');
  await press('y', CTRL);
  await run(`document.getElementById('tool-undo').focus();`);
  await mouse('mouseMoved', await screenAt([600, 700]), { button: 'none', buttons: 0 });
  const steps = await run('return [...T.field.heights].reduce((a, b) => a + b, 0);');
  const from = await run('return [T.view.camera.x, T.view.camera.y];');
  await keyEvent('keyDown', ' ');
  await drag([[600, 700], [700, 700]]);
  await keyEvent('keyUp', ' ');
  check('Space and a drag slides it and paints nothing', (await run('return T.view.camera.x;')) !== from[0] && near(await heightAt(650, 700), 0));
  check('Space over the map does not press the button clicked last', steps === (await run('return [...T.field.heights].reduce((a, b) => a + b, 0);')));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  mkdirSync(path.join(CACHE_DIR, 'shots'), { recursive: true });
  writeFileSync(path.join(CACHE_DIR, 'shots', 'terrain.png'), Buffer.from((shot.result ?? shot).data, 'base64'));
  check('the graphics card had no complaints', (await run('return T.view.error();')) === 0);

  section('7. the model');
  const model = await run(`
    T.change({ model: { ...T.state.model, width: 24, heightScale: 1 }, points: 8000 });
    const { mesh, report, top, walls } = T.buildModel();
    const p = mesh.positions; const place = (i) => p.slice(i * 3, i * 3 + 3).map((v) => v.toFixed(4)).join();
    const edges = new Map(); let volume = 0; let up = 0; let flipped = 0;
    for (const list of [mesh.top, mesh.wallIndices]) for (let t = 0; t < list.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((i) => p.slice(list[t + i] * 3, list[t + i] * 3 + 3));
      volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
      if (list === mesh.top) { up += 1; if (ny <= 0) flipped += 1; }
      for (let i = 0; i < 3; i += 1) { const [f, g] = [place(list[t + i]), place(list[t + ((i + 1) % 3)])]; edges.set(f + '|' + g, (edges.get(f + '|' + g) ?? 0) + 1); }
    }
    let gaps = 0; const rim = new Set();
    for (const [edge, count] of edges) { const back = edges.get(edge.split('|').reverse().join('|')) ?? 0; if (back !== count) { gaps += 1; edge.split('|').forEach((e) => rim.add(Number(e.split(',')[1]))); } }
    const heights = [...T.field.heights]; const want = (heights.reduce((a, b) => a + b, 0) / heights.length + 0.2) * 24 * 18;
    const light = top.getContext('2d').getImageData(625 / 1200 * top.width, 300 / 900 * top.height, 1, 1).data[0];
    return { report, volume, want, flipped, gaps, rim: [...rim], uvs: mesh.uvs.every(Number.isFinite), lengths: mesh.normals.length === p.length, light, walls: [walls.width, walls.height] };`);
  check('the size asked for, standing on 0', model.report.width === 24 && near(model.report.depth, 18) && near(model.report.height, 6.2, 0.1), model.report);
  check('within the points asked for', model.report.vertices <= 8000 && model.report.triangles > 500, model.report);
  check('closed: the only loose edges are along the flat bottom', model.rim.every((y) => y === 0), model.rim.slice(0, 8));
  check('it holds as much as was painted, and faces outwards', near(model.volume / model.want, 1, 0.02) && model.flipped === 0, { volume: model.volume, want: model.want, flipped: model.flipped });
  check('the shadow is painted into its picture', model.light < 100, String(model.light));
  await button('tool-save-model');
  for (let i = 0; i < 60 && !(await run('return T.preview.isReady();')); i += 1) await sleep(100);
  const stats = await run('return T.preview.stats();');
  check('the model view draws exactly that model', stats?.triangles === model.report.triangles && stats.error === 0, { stats, want: model.report.triangles });
  await run('T.preview.close();');
  // TTS itself is left out: what the app asks for and what it says are what is checked.
  const sends = await run(`const real = window.fetch; const asked = []; let key = false; let reply = { status: 409, body: { error: 'Tabletop Simulator is not open on this PC' } };
    window.fetch = (url, options) => (url === '/api/diorama/zaes-upload' ? Promise.resolve(new Response(JSON.stringify({ configured: key }))) : String(url).startsWith('/api/tts/') ? (asked.push(String(url)), new Promise((done) => setTimeout(() => done(new Response(JSON.stringify(reply.body), { status: reply.status })), 150))) : real(url, options));
    const node = document.getElementById('tool-send'); const until = async (status) => { for (let i = 0; i < 100 && node.dataset.status !== status; i += 1) await new Promise((done) => setTimeout(done, 100)); return node.dataset.status; };
    const choose = (id) => { node.click(); document.querySelector('[data-item=' + id + ']').dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); };
    node.click(); const offered = [...document.querySelectorAll('.press-item')].map((one) => one.dataset.item).join(); document.querySelector('.press-veil').dispatchEvent(new PointerEvent('pointerdown')); const closed = !document.querySelector('.press-menu');
    choose('send-here'); const states = [node.dataset.status, await until('failed')]; const why = document.getElementById('status-line').textContent;
    reply = { status: 200, body: { ok: true, heard: true, replaced: false, wide: 14.2, deep: 10.6 } }; choose('send-here'); states.push(await until('done')); const said = document.getElementById('status-line').textContent;
    key = true; await until('idle'); choose('send-zaes'); states.push(await until('done')); const shared = document.getElementById('status-line').textContent;
    window.fetch = real; return { offered, closed, states, why, said, shared, asked };`);
  check('Send to TTS asks which way: a local copy or zaes.dev', sends.offered === 'send-here,send-zaes,send-tiles' && sends.closed, sends);
  check('zaes.dev gets the model at a place of its own, and it says players see it', /to=zaes&folder=terrain-smoke&target=terrain-smoke-terrain$/.test(sends.asked[2]) && !/zaes/.test(sends.asked[1]) && /your players see it too/.test(sends.shared), sends);
  check('Send to TTS saves the model, sends it, and says how that went', sends.states.join() === 'busy,failed,done,done' && /not open/.test(sends.why) && /14 by 11/.test(sends.said) && /name=terrain-smoke-terrain\.glb$/.test(sends.asked[1]), sends);
  const saved = await run('return T.actions.saveModel();');
  check('it saves beside the map’s other exports, under its own name', saved?.ok && /terrain-smoke[\\/]terrain-smoke-terrain\.glb$/.test(saved.path), saved);
  const glb = await run(`
    const { modelFile } = await import('/js/diorama/export/model-export.js');
    const view = new DataView(await (await modelFile(T.buildModel(), 'x')).arrayBuffer());
    const json = JSON.parse(new TextDecoder().decode(new Uint8Array(view.buffer, 20, view.getUint32(12, true))));
    return { magic: view.getUint32(0, true), length: view.getUint32(8, true) === view.byteLength, materials: json.materials.map((m) => m.name), wraps: json.textures.map((t) => json.samplers[t.sampler].wrapS), images: json.images.length, span: json.accessors[0].max.map((v, i) => v - json.accessors[0].min[i]) };`);
  check('the file is a .glb with both pictures inside, the rock one repeating', glb.magic === 0x46546c67 && glb.length && glb.images === 2 && glb.wraps[0] === 33071 && glb.wraps[1] === 10497, glb);
  check('and is written a hundred times smaller, which TTS makes up for', near(glb.span[0], model.report.width / 100, 1e-4) && near(glb.span[1], model.report.height / 100, 1e-4), { span: glb.span, report: model.report });

  section('8. keeping it');
  const kept = await run(`await T.autosave.saveNow(); await wait(200); return { sum: [...T.field.heights].reduce((a, b) => a + b, 0), status: document.getElementById('save-status').textContent };`);
  check('it says when it saved', /^Saved/.test(kept.status), kept.status);
  const file = await run(`
    const { terrainToFile, terrainFromFile } = await import('/js/terrain/storage.js');
    const blob = await terrainToFile({ source: T.source, items: T.field.save(), settings: { ...T.state } });
    const { createField } = await import('/js/terrain/field.js');
    const back = await terrainFromFile(new File([blob], 'a.terrain.json'));
    const again = createField(T.source, back.itemsFor(T.source));
    let off = 0; T.field.heights.forEach((v, i) => { off = Math.max(off, Math.abs(v - again.heights[i])); });
    const url = (part) => new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(new Blob([part])); });
    const map = JSON.parse(await blob.text()).map;
    const old = await terrainFromFile(new File([JSON.stringify({ kind: JSON.parse(await blob.text()).kind, version: 1, name: 'old', settings: {}, map, heights: await url(Uint16Array.from(T.field.heights, (v) => Math.round((v / 10) * 65535))) })], 'old.json'));
    const older = createField(T.source, old.itemsFor(T.source));
    let offOld = 0; T.field.heights.forEach((v, i) => { offOld = Math.max(offOld, Math.abs(v - older.heights[i])); });
    return { off, offOld, areas: [T.field.areas.length, again.areas.length], same: back.blob.size === T.source.blob.size, junk: await terrainFromFile(new File(['{"kind":"x"}'], 'b.json')) };`);
  check('a copy from before outlines could be edited still opens', file.offOld < 0.0002, file);
  check('a downloaded copy reads back the same, and junk does not', file.off < 0.001 && file.areas[0] > 0 && file.areas[0] === file.areas[1] && file.same && file.junk === null, file);
  await collect();
  await send('Page.navigate', { url: APP_URL });
  await sleep(500);
  await boot();
  await listen();
  const after = await run('return { sum: T.field ? [...T.field.heights].reduce((a, b) => a + b, 0) : 0, name: T.source?.name, width: T.state.model.width };');
  check('after a reload the map, heights and settings are back', near(after.sum / kept.sum, 1, 0.0001) && after.name === 'terrain-smoke' && after.width === 24, { kept, after });

  section('9. from the Diorama');
  const layers = await run(`
    const { writeWorkspace } = await import('/js/diorama/storage/diorama-workspace.js');
    const { createField, itemsFromLayers } = await import('/js/terrain/field.js');
    const ring = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    const shapes = [
      { id: 'a', name: 'island', points: ring(100, 100, 600, 600), holes: [ring(150, 150, 60, 60)], height: 1, y: 0, sitsOn: null },
      { id: 'b', name: 'keep', points: ring(300, 300, 200, 200), holes: [], height: 2, y: 0, sitsOn: 'a' },
      { id: 'c', name: 'ramp', points: ring(800, 300, 200, 200), holes: [], height: 4, y: 0, sitsOn: null, surface: { top: 'ramp', angle: 0 } },
    ];
    const made = createField({ width: 1200, height: 900 }, itemsFromLayers(shapes, { width: 1200, height: 900 }));
    const { at } = made;
    return [at(600, 600), at(400, 400), at(180, 180), at(50, 50), at(820, 400), at(900, 400), at(980, 400), made.areas.length];`);
  check('a layer gives its top, one on another adds up, and a hole stays open', near(layers[0], 1) && near(layers[1], 3) && near(layers[2], 0) && near(layers[3], 0), layers);
  check('layers arrive as outlines that can be edited', layers[7] === 2, layers);
  check('a ramp stays a ramp', layers[4] < 0.7 && near(layers[5], 2, 0.1) && layers[6] > 3.3, layers);
  const asked = await run(`
    T.actions.openDiorama(); await wait(300);
    const nothing = document.getElementById('status-line').textContent;
    const file = await makeMapAgain(); T.actions.loadMap(file); await wait(700);
    const dialog = document.querySelector('.modal-veil')?.innerText ?? ''; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(100);
    return { nothing, dialog, still: T.source.width };
    async function makeMapAgain() { const c = Object.assign(document.createElement('canvas'), { width: 600, height: 600 }); c.getContext('2d').fillRect(0, 0, 600, 600); return new File([await new Promise((r) => c.toBlob(r))], 'other.png', { type: 'image/png' }); }`);
  check('an empty Diorama is said so, and changes nothing', /no map/.test(asked.nothing), asked.nothing);
  check('a new map asks before touching painted heights', /Keep the heights/.test(asked.dialog) && asked.still === 1200, asked);
  section('what moves');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const glide = await run(`
    T.view.fit({ tilt: 42, turn: -24 }); T.view.glide(T.view.fit); await wait(80); const half = T.view.camera.tilt; await wait(600); const there = { ...T.view.camera };
    T.view.fit(); const plain = { ...T.view.camera };
    T.view.glide(() => T.view.fit({ tilt: 42, turn: -24 })); await wait(80); T.view.look({}); const held = T.view.camera.tilt; await wait(300);
    return { half, there, plain, held, still: T.view.camera.tilt };`);
  check('the camera glides, and ends exactly where a jump would', glide.half > 43 && glide.half < 89.9 && ['x', 'y', 'distance', 'tilt'].every((key) => Math.abs(glide.there[key] - glide.plain[key]) < 1e-6), glide);
  check('any other move stops the glide', glide.held > 42.1 && glide.held < 90 && glide.held === glide.still, glide);
  // Two places beside the map, whichever no panel is over.
  await run(`T.change({ tool: 'brush' }); T.view.fit(); T.renderNow();`);
  const beside = await run(`const c = document.getElementById('canvas'); const b = c.getBoundingClientRect(); const { width, height } = T.source; return [[-30, height / 2], [width + 30, height / 2], [-30, 60], [width + 30, 60], [width / 2, -30], [width / 2, height + 30]].map(([x, y]) => { const p = T.view.project(x, y); return [p.x + b.left, p.y + b.top]; }).find(([x, y]) => document.elementFromPoint(x, y) === c) ?? null;`);
  const on = await screenAt([600, 400]);
  const cursorAt = async (at, options = { button: 'none', buttons: 0 }) => { await mouse('mouseMoved', at, options); return run(`return document.getElementById('canvas').style.cursor;`); };
  const cursors = [await cursorAt(on), await cursorAt(beside), await cursorAt(on)];
  await mouse('mousePressed', on);
  cursors.push(await cursorAt(beside, {}));
  await mouse('mouseReleased', beside);
  await run(`T.view.look({ tilt: 5 }); T.renderNow();`);
  const sky = await run(`const c = document.getElementById('canvas'); const b = c.getBoundingClientRect(); for (let y = 5; y < b.height; y += 20) for (let x = 5; x < b.width; x += 20) if (!T.view.pick(x, y) && document.elementFromPoint(x + b.left, y + b.top) === c) return [x + b.left, y + b.top]; return null;`);
  cursors.push(sky && await cursorAt(sky));
  check('a brush is its ring on the map, and a crosshair beside it, while painting too, and in the sky', cursors.join() === 'none,crosshair,none,crosshair,crosshair', { cursors, beside, sky });
  const grown = await run(`
    T.field.clear(); T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }); T.field.addArea({ rings: [[{ x: 100, y: 100 }, { x: 500, y: 100 }, { x: 500, y: 500 }, { x: 100, y: 500 }]], height: 5, slope: 0 });
    T.view.updateHeights({ top: 0, bottom: T.field.rows - 1 }, { grow: true }); await wait(60); const during = T.view.growing; await wait(700); return { during, after: T.view.growing, height: T.field.at(300, 300) };`);
  check('ground made in one go rises, and stops', grown.during && !grown.after && grown.height === 5, grown);
  await send('Emulation.setEmulatedMedia', { features: [] });

  await run(`setTimeout(() => { throw new Error('on purpose'); }); await wait(50);`);
  await collect();
  check('nothing threw but the one thrown on purpose', errors.length === 1 && /on purpose/.test(errors[0]), errors);
} catch (error) {
  failed += 1;
  console.log(`FAIL  the run stopped: ${error.stack}`);
} finally {
  await browser.close?.();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

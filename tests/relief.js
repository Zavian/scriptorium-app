/**
 * relief-smoke.js -- the shadows, terraces, 3D preview and 3D model of the diorama maker, and
 * the File menu and file drop that arrived with them (CLAUDE.md decisions 53 to 57 and 59).
 *
 *   node server/tools/relief-smoke.js
 *
 * Needs a server (`SCRIPTORIUM_NO_OPEN=1 node server/serve.js`); DIORAMA_URL points it
 * elsewhere, RELIEF_CACHE moves its browser profile. The export check writes a small
 * project called `relief-smoke` into that server's export folder.
 *
 * The map is a flat mid-grey made in the page. On real art "is it darker here" has to
 * be asked relative to art that varies; on one colour it is subtraction.
 */

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadless, sleep } from './lib/headless.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_URL = process.env.DIORAMA_URL ?? 'http://127.0.0.1:5180/diorama.html';
const CACHE_DIR = process.env.RELIEF_CACHE ?? path.join(ROOT, '.cache');
const DEBUG_PORT = 9341;

let passed = 0;
let failed = 0;
function check(name, condition, detail = '') {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition || !detail ? '' : ` -- ${detail}`}`);
}
const section = (title) => console.log(`\n--- ${title}`);

mkdirSync(CACHE_DIR, { recursive: true });
const browser = await launchHeadless({ url: `${APP_URL}?fresh=1`, port: DEBUG_PORT, profileDir: path.join(CACHE_DIR, 'chrome-profile-relief'), match: 'diorama' });
const { evaluate, send } = browser;
const run = (body) => evaluate(`(async () => { ${body} })()`);
const key = async (name, code, virtualKey) => {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: name, code, windowsVirtualKeyCode: virtualKey });
};

try {
  for (let i = 0; i < 60 && !(await evaluate('Boolean(window.diorama && window.diorama.booted)')); i += 1) await sleep(200);

  section('1. starting: the empty canvas, a dropped file, the File menu');
  check('an empty workspace shows how to begin', await evaluate(`document.getElementById('canvas-empty').checkVisibility()`));
  check('and Draw waits for a map', await evaluate(`document.getElementById('tool-draw').disabled`));
  const dropped = await run(`
    window.wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const ctx = canvas.getContext('2d'); ctx.fillStyle = 'rgb(160,160,160)'; ctx.fillRect(0, 0, 1200, 900);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
    const data = new DataTransfer(); data.items.add(new File([blob], 'grey map.png', { type: 'image/png' }));
    const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
    document.getElementById('canvas').dispatchEvent(over);
    const hinted = document.getElementById('canvas-wrap').classList.contains('is-dropping');
    document.getElementById('canvas').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    for (let i = 0; i < 40 && !window.diorama.getSource(); i += 1) await wait(50);
    await wait(150);
    const source = window.diorama.getSource();
    return { hinted, prevented: over.defaultPrevented, size: source && [source.width, source.height], empty: document.getElementById('canvas-empty').hidden };`);
  check('dropping an image loads it as the map', dropped.hinted && dropped.prevented && dropped.size?.join() === '1200,900' && dropped.empty, JSON.stringify(dropped));
  const menu = await run(`
    const button = document.querySelector('#file-menu .menu-button'); const list = document.querySelector('#file-menu .menu-list');
    button.click(); const opened = !list.hidden && button.getAttribute('aria-expanded') === 'true';
    document.getElementById('canvas').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); const outside = list.hidden;
    button.focus(); button.click(); return { opened, outside };`);
  await key('Escape', 'Escape', 27);
  const escaped = await evaluate(`document.querySelector('#file-menu .menu-list').hidden && document.activeElement.classList.contains('menu-button')`);
  check('the File menu opens, and closes on a press outside and on Escape', menu.opened && menu.outside && escaped, JSON.stringify({ ...menu, escaped }));

  section('2. shadows');
  const shadows = await run(`
    const app = window.diorama; const store = app.store;
    window.rect = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    const ground = store.addShape(rect(100, 100, 1000, 700), { name: 'ground', height: 1 });
    const tower = store.addShape(rect(500, 350, 150, 150), { name: 'tower', height: 3, sitsOn: ground });
    const settings = { ...app.getExportSettings(), shadows: { on: true, strength: 50, angle: 0, length: 120, softness: 8 } };
    const pixels = (id, s) => { const unit = app.exportUnits().find((u) => u.sourceShapeId === id); const c = app.renderUnit(unit, s).canvas; return c.getContext('2d').getImageData(0, 0, c.width, c.height).data; };
    const plain = pixels(ground, { bleed: 4, sampleInset: 3 }); const off = pixels(ground, { ...settings, shadows: { ...settings.shadows, on: false } }); const on = pixels(ground, settings);
    const at = (data, x, y) => data[(y * 1200 + x) * 4];
    let offDiffers = 0, alphaDiffers = 0, partial = 0, edgeTouched = 0;
    for (let i = 0; i < plain.length; i += 4) {
      if (off[i] !== plain[i] || off[i + 3] !== plain[i + 3]) offDiffers += 1;
      if (on[i + 3] !== plain[i + 3]) alphaDiffers += 1;
      if (on[i + 3] !== 0 && on[i + 3] !== 255) partial += 1;
    }
    // A tower at the very edge of the ground: its shadow must not reach the edge pixels.
    const edge = store.addShape(rect(400, 640, 200, 150), { name: 'edge tower', height: 3, sitsOn: ground });
    const down = { ...settings, shadows: { ...settings.shadows, angle: 90 } };
    const near = pixels(ground, down);
    // The ground's outline is y 800, plus 4 of bleed: 803 is its last row.
    const edgeRow = [at(near, 500, 803), at(near, 500, 802)], inside = at(near, 500, 799);
    store.setBorder([ground], { width: 6 }); const bordered = pixels(ground, down); store.setBorder([ground], { width: 0 });
    const towerTop = pixels(tower, settings); 
    store.removeShapes([edge]);
    const { elevations } = await import('/js/diorama/model/elevation.js');
    const heights = elevations(store.shapes);
    window.ids = { ground, tower };
    return { offDiffers, alphaDiffers, partial, right: at(on, 690, 425), far: at(on, 900, 425), left: at(on, 440, 425), edgeRow, inside, borderEdge: at(bordered, 500, 799), borderIn: at(bordered, 500, 795), towerTop: at(towerTop, 575, 425), tops: [heights.get(ground), heights.get(tower)] };`);
  check('off, a layer is the PNG it always was', shadows.offDiffers === 0, String(shadows.offDiffers));
  check('on, the ground is darker where the shadow falls', shadows.right < 100, String(shadows.right));
  check('and untouched on the other side and beyond its length', shadows.left === 160 && shadows.far === 160, `${shadows.left} / ${shadows.far}`);
  check('nothing darkens the top of the tallest layer', shadows.towerTop === 160, String(shadows.towerTop));
  check('the outline is unchanged and still binary (invariant 5)', shadows.alphaDiffers === 0 && shadows.partial === 0, `${shadows.alphaDiffers} / ${shadows.partial}`);
  check('the last two pixels stay clean, so the sides do not streak', shadows.edgeRow.every((v) => v === 160) && shadows.inside < 130, JSON.stringify(shadows.edgeRow.concat(shadows.inside)));
  check('and so does the whole side border', shadows.borderEdge === 160 && shadows.borderIn < 130, `${shadows.borderEdge} / ${shadows.borderIn}`);
  check('a layer stands on its parent’s top', shadows.tops[0].top === 1 && shadows.tops[1].base === 1 && shadows.tops[1].top === 4, JSON.stringify(shadows.tops));

  const preview = await run(`
    const app = window.diorama;
    document.getElementById('shadows-on').click(); await wait(200);
    const slider = document.getElementById('shadows-strength'); slider.focus(); slider.value = 60; slider.dispatchEvent(new Event('input', { bubbles: true })); await wait(150);
    const kept = slider.isConnected && document.activeElement === slider; slider.blur();
    const s = app.getExportSettings();
    const overlay = app.shadowOverlay(); const scale = overlay.width / 1200;
    const unit = app.exportUnits().find((u) => u.sourceShapeId === ids.ground); const layer = app.renderUnit(unit).canvas;
    const worst = [];
    for (const [x, y] of [[665, 430], [700, 470], [700, 540], [720, 560], [600, 540], [450, 300], [900, 600]]) {
      const alpha = overlay.getContext('2d').getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data[3] / 255;
      const exported = layer.getContext('2d').getImageData(x, y, 1, 1).data[0];
      worst.push(Math.round(Math.abs(160 * (1 - alpha) - exported)));
    }
    // The best of ten: a busy machine makes any one of them slow, and none of them fast.
    let ms = Infinity;
    for (let i = 0; i < 10; i += 1) { const t = performance.now(); app.store.translateShape(ids.tower, 1, 0, 'nudge'); app.shadowOverlay().getContext('2d').getImageData(0, 0, 1, 1); ms = Math.min(ms, performance.now() - t); }
    for (let i = 0; i < 10; i += 1) app.store.undo();
    const saved = app.buildBundle().exportSettings.shadows;
    const { normaliseShadows } = await import('/js/diorama/export/shadows.js');
    return { kept, strength: s.shadows.strength, worst, ms, saved, old: normaliseShadows(undefined).on, bad: normaliseShadows({ on: 'yes', strength: 900, length: 'x' }) };`);
  check('a slider keeps hold while it is dragged, and sets the value', preview.kept && preview.strength === 60, JSON.stringify(preview));
  check('the canvas shows what the export writes, within 8 of 255', Math.max(...preview.worst) <= 8, preview.worst.join(', '));
  check('dragging a layer redraws its shadow in under 40ms', preview.ms < 40, `${preview.ms.toFixed(1)}ms`);
  check('the setting is saved with the project', preview.saved?.on === true && preview.saved.strength === 60, JSON.stringify(preview.saved));
  check('an older project opens with shadows off, and nonsense is refused', preview.old === false && preview.bad.on === false && preview.bad.strength === 100 && preview.bad.length === 90, JSON.stringify(preview.bad));

  const exported = await run(`
    const app = window.diorama; app.setProjectName('relief-smoke');
    const result = await app.actions.exportAllShapes();
    return { files: result.files.length, failures: result.failures, map: result.map?.name };`);
  check('an export writes every layer, and the map with its shadows', exported.files === 2 && exported.failures.length === 0 && exported.map === 'grey-map__map-with-shadows.png', JSON.stringify(exported));

  section('3. terraces');
  const terraces = await run(`
    const app = window.diorama; const store = app.store; const { pointInPolygon, polygonBounds, signedArea } = await import('/js/diorama/model/shape.js');
    // "Inside" with two pixels of give: a traced outline is simplified.
    const within = (inner, outer) => { const c = polygonBounds(outer); return inner.every((p) => pointInPolygon({ x: p.x + Math.sign(c.x + c.width / 2 - p.x) * 3, y: p.y + Math.sign(c.y + c.height / 2 - p.y) * 3 }, outer)); };
    store.removeShapes(store.shapes.map((s) => s.id));
    const hill = store.addShape(rect(100, 100, 900, 700), { name: 'hill', height: 0.5 });
    const above = store.addShape(rect(20, 820, 60, 60), { name: 'hut', height: 2 });
    store.selectShapes([hill], hill); await wait(100);
    app.actions.makeTerraces({ steps: 3, ledge: 80, rise: 0.4, roughness: 0 });
    const flat = store.shapes.map((s) => ({ name: s.name, height: s.height, on: store.shapeById(s.sitsOn)?.name ?? null }));
    const box = polygonBounds(store.shapes[1].points);
    store.undo(); const afterUndo = store.shapes.length;
    app.actions.makeTerraces({ steps: 4, ledge: 60, rise: 0.4, roughness: 1 });
    const rough = [store.shapeById(hill), ...store.shapes.filter((s) => /step/.test(s.name))];
    const nested = rough.slice(1).every((s, i) => within(s.points, rough[i].points));
    const first = JSON.stringify(rough[1].points); store.undo();
    app.actions.makeTerraces({ steps: 4, ledge: 60, rise: 0.4, roughness: 1 }); const again = JSON.stringify(store.shapes.find((s) => /step 1/.test(s.name)).points); store.undo();
    // Footprint and an off-centre top.
    const top = store.addShape(rect(700, 250, 200, 200), { name: 'top', height: 0.5 }); store.selectShapes([top, hill], hill); await wait(150);
    const note = document.getElementById('terrace-note').textContent;
    document.getElementById('terrace-make').click();
    const middle = polygonBounds(store.shapes.find((s) => s.name === 'hill step 2').points);
    const order = store.shapes.map((s) => s.name); const topOn = store.shapeById(store.shapeById(top).sitsOn)?.name; const topInside = within(store.shapeById(top).points, store.shapes.find((s) => s.name === 'hill step 3').points);
    store.undo(); store.removeShapes([top]);
    // Off the edge of the map: no step comes in from there.
    const cliff = store.addShape(rect(4, 300, 500, 400), { name: 'cliff', height: 1 }); store.selectShapes([cliff], cliff);
    app.actions.makeTerraces({ steps: 1, ledge: 60, rise: 1, roughness: 0 }); const cliffBox = polygonBounds(store.shapes.find((s) => s.name === 'cliff step 1').points); store.undo();
    const count = store.shapes.length; app.actions.makeTerraces({ steps: 2, ledge: 400, rise: 1, roughness: 0 }); const refused = store.shapes.length === count; const why = document.getElementById('status-line').textContent;
    store.removeShapes([cliff, above]);
    return { flat, box, afterUndo, nested, steps: rough.length - 1, differs: first !== again, note, left: middle.x - 100, right: 1000 - middle.x - middle.width, order, topOn, topInside, cliffBox, refused, why };`);
  check('three steps, each on the one below, above their footprint', JSON.stringify(terraces.flat.map((s) => [s.name, s.on])) === JSON.stringify([['hill', null], ['hill step 1', 'hill'], ['hill step 2', 'hill step 1'], ['hill step 3', 'hill step 2'], ['hut', null]]), JSON.stringify(terraces.flat));
  check('at the height asked for', terraces.flat.slice(1, 4).every((s) => s.height === 0.4));
  check('a step comes in by the ledge width, to within 3px', Math.abs(terraces.box.x - 180) <= 3 && Math.abs(terraces.box.width - 740) <= 6 && Math.abs(terraces.box.y - 180) <= 3, JSON.stringify(terraces.box));
  check('one undo takes them all away', terraces.afterUndo === 2, String(terraces.afterUndo));
  check('even at full roughness no step leaves the one below', terraces.nested && terraces.steps === 4, `${terraces.steps} steps`);
  check('undo and press again gives a different edge', terraces.differs);
  check('two layers: the slope is steep on the near side and gentle on the far one', /hill.*top/.test(terraces.note) && terraces.left > terraces.right * 2, `${Math.round(terraces.left)} / ${Math.round(terraces.right)} · ${terraces.note}`);
  check('and the top ends up on the last step', terraces.topOn === 'hill step 3' && terraces.topInside && terraces.order.at(-1) === 'top', `${terraces.topOn} · ${terraces.order.join(', ')}`);
  check('a hill running off the map keeps running off it', terraces.cliffBox.x < 12 && Math.abs(terraces.cliffBox.x + terraces.cliffBox.width - 444) <= 4, JSON.stringify(terraces.cliffBox));
  check('no room is said, not guessed at', terraces.refused && /No room/.test(terraces.why), terraces.why);

  section('4. a panel that scrolls says so');
  // The stack is the one panel that grows: enough layers to run past the window.
  const long = await run(`
    const store = window.diorama.store; const before = store.shapes.map((s) => s.id);
    const box = document.getElementById('stack'); const scroller = box.querySelector('.body');
    const hint = () => getComputedStyle(box, '::after').content.includes('More below') && getComputedStyle(box, '::after').opacity !== '0';
    const short = { hint: hint(), fits: scroller.scrollHeight <= scroller.clientHeight + 1 };
    for (let i = 0; i < 20; i += 1) store.addShape(rect(10 + i, 10, 60, 60), { name: 'extra ' + i, height: 1 });
    await wait(300); scroller.scrollTop = 0; await wait(200);
    const top = { hint: hint(), overflows: scroller.scrollHeight > scroller.clientHeight + 8, inside: box.getBoundingClientRect().bottom <= innerHeight };
    scroller.scrollTop = 99999; await wait(200); const bottom = hint();
    store.removeShapes(store.shapes.filter((s) => !before.includes(s.id)).map((s) => s.id)); await wait(100);
    return { short, top, bottom };`);
  check('a short stack shows all of itself and says nothing', long.short.fits && !long.short.hint, JSON.stringify(long));
  check('"More below" shows while there is more, and goes at the end', long.top.overflows && long.top.hint && long.top.inside && !long.bottom, JSON.stringify(long));

  section('5. the 3D preview');
  const solid = await run(`
    const app = window.diorama; const store = app.store; store.removeShapes(store.shapes.map((s) => s.id));
    const id = store.addShape(rect(400, 300, 400, 300), { name: 'block', height: 1 });
    store.addHole(id, rect(550, 400, 100, 100)); await wait(100);
    document.getElementById('tool-preview-3d').click();
    for (let i = 0; i < 60 && !app.preview3d.isReady(); i += 1) await wait(50);
    const canvas = document.querySelector('.preview3d-canvas');
    const grab = () => { const c = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height }); const x = c.getContext('2d'); x.drawImage(canvas, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
    const tally = (data) => { const seen = {}; for (let i = 0; i < data.length; i += 40) { const v = data[i]; seen[v] = (seen[v] ?? 0) + 1; } return seen; };
    const tilted = tally(grab()); app.preview3d.look({ turn: 0, tilt: 1.55 }); const above = tally(grab());
    const walls = (seen) => Object.entries(seen).filter(([v]) => v > 70 && v < 140).reduce((sum, [, n]) => sum + n, 0);
    return { stats: app.preview3d.stats(), tilted: walls(tilted), above: walls(above), map: tilted[160] ?? 0, focus: document.activeElement === canvas };`);
  check('it draws the map and the layer with no graphics error', solid.stats?.meshes === 2 && solid.stats.error === 0 && solid.map > 1000, JSON.stringify(solid));
  check('two triangles a top, and two a side, holes included', solid.stats.triangles === 2 + 2 + 8 * 2, String(solid.stats.triangles));
  check('sides show from an angle and hardly at all from above', solid.tilted > 200 && solid.above < solid.tilted / 4, `${solid.tilted} / ${solid.above}`);
  await key('Delete', 'Delete', 46);
  check('Delete does not reach the map behind it', solid.focus && (await evaluate('window.diorama.store.shapes.length')) === 1);
  await key('Escape', 'Escape', 27);
  check('Escape closes it', await evaluate(`!window.diorama.preview3d.isOpen() && !document.querySelector('.preview3d')`));
  await run('document.activeElement.blur(); window.diorama.setProjectName("relief-smoke");');
  await key('6', 'Digit6', 54);
  check('and 6 opens it again', await evaluate('window.diorama.preview3d.isOpen()'));
  await key('Escape', 'Escape', 27);

  section('6. the 3D model: its geometry');
  const solidModel = await run(`
    const app = window.diorama; const store = app.store; const { triangulate } = await import('/js/diorama/export/triangulate.js'); const { signedArea } = await import('/js/diorama/model/shape.js');
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const star = (cx, cy, r, n) => Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2; const q = r * (0.45 + 0.55 * rnd()); return { x: cx + Math.cos(a) * q, y: cy + Math.sin(a) * q }; });
    let wrong = 0;
    for (let k = 0; k < 200; k += 1) {
      const rings = [star(0, 0, 1000, 8 + Math.floor(rnd() * 120))];
      for (let h = 0; h < k % 4; h += 1) rings.push(star(Math.cos(h * 2.1) * 220, Math.sin(h * 2.1) * 220, 100, 5 + Math.floor(rnd() * 20)));
      const points = rings.flat(); const triangles = triangulate(rings);
      const want = rings.reduce((sum, ring, i) => sum + Math.abs(signedArea(ring)) * (i ? -1 : 1), 0);
      const got = triangles.reduce((sum, t) => sum + signedArea(t.map((i) => points[i])), 0);
      if (Math.abs(want - got) > want * 1e-6 || triangles.length !== points.length + 2 * (rings.length - 1) - 2) wrong += 1;
    }
    store.removeShapes(store.shapes.map((s) => s.id));
    const flat = store.addShape(rect(100, 100, 300, 200), { name: 'flat', height: 2 }); store.addHole(flat, rect(200, 150, 50, 50));
    const ramp = store.addShape(rect(100, 300, 300, 400), { name: 'ramp', height: 2 }); store.setSurface([ramp], { top: 'ramp', angle: 270 });
    const hill = store.addShape(rect(600, 200, 400, 400), { name: 'hill', height: 1 }); store.setSurface([hill], { top: 'hill', width: 120 });
    const edge = store.addShape(rect(900, 700, 300, 200), { name: 'edge', height: 1 }); store.setSurface([edge], { top: 'hill', width: 80 });
    const deck = store.addShape(rect(500, 700, 200, 100), { name: 'deck', height: 0.2 }); store.updateShape(deck, { y: 1.5 });
    window.modelIds = { flat, ramp, hill, edge, deck };
    const built = app.currentModel(); const { positions, normals, uvs, top, wallIndices } = built.mesh; window.built = built;
    const at = (i) => positions.slice(i * 3, i * 3 + 3); const all = [...top, ...wallIndices];
    let backwards = 0, uvOff = 0;
    for (let i = 0; i < all.length; i += 3) {
      const [a, b, c] = [at(all[i]), at(all[i + 1]), at(all[i + 2])]; const u = b.map((v, k) => v - a[k]); const w = c.map((v, k) => v - a[k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; const m = normals.slice(all[i] * 3, all[i] * 3 + 3);
      if (!(n[0] * m[0] + n[1] * m[1] + n[2] * m[2] > 0)) backwards += 1;
    }
    for (const i of top) { const [x, , z] = at(i); if (Math.abs(uvs[i * 2] - (x / 30 + 0.5)) > 1e-6 || Math.abs(uvs[i * 2 + 1] - (z / 22.5 + 0.5)) > 1e-6) uvOff += 1; }
    // What a mini dropped at a map pixel lands on.
    window.drop = (px, py, mesh = built.mesh) => { const x = (px / 1200 - 0.5) * 30, z = (py / 900 - 0.5) * 22.5; let best = -1;
      for (let i = 0; i < mesh.top.length; i += 3) { const [a, b, c] = [0, 1, 2].map((k) => mesh.positions.slice(mesh.top[i + k] * 3, mesh.top[i + k] * 3 + 3));
        const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]); if (Math.abs(d) < 1e-12) continue;
        const s = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d; const t = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
        if (s >= -1e-9 && t >= -1e-9 && s + t <= 1 + 1e-9) best = Math.max(best, s * a[1] + t * b[1] + (1 - s - t) * c[1]); } return Math.round((best - 0.2) * 100) / 100; };
    return { wrong, backwards, uvOff, bad: positions.concat(normals, uvs).filter((v) => !Number.isFinite(v)).length, lowest: Math.min(...positions.filter((_, i) => i % 3 === 1)),
      drops: { map: drop(50, 50), flat: drop(120, 120), hole: drop(225, 175), low: drop(250, 699), middle: drop(250, 500), high: drop(250, 301), foot: drop(602, 400), slope: drop(660, 400), hilltop: drop(800, 400), atEdge: drop(1195, 800), under: drop(905, 800), deck: drop(600, 750) },
      hillMax: Math.max(...top.map((i) => positions[i * 3 + 1])), report: built.report };`);
  const drops = solidModel.drops;
  check('200 random outlines with holes are filled exactly, no point lost', solidModel.wrong === 0, String(solidModel.wrong));
  check('every face points outwards, and every number is a number', solidModel.backwards === 0 && solidModel.bad === 0, `${solidModel.backwards} / ${solidModel.bad}`);
  check('the map lies on it exactly as seen from above', solidModel.uvOff === 0, String(solidModel.uvOff));
  check('it stands on 0, one unit per unit', solidModel.lowest === 0 && solidModel.report.width === 30 && solidModel.report.depth === 22.5 && Math.abs(solidModel.report.height - 2.2) < 1e-9, JSON.stringify(solidModel.report));
  check('a flat layer is at its height, and its hole goes down to the map', drops.map === 0 && drops.flat === 2 && drops.hole === 0, JSON.stringify(drops));
  check('a ramp climbs evenly from its base to its height', drops.low < 0.02 && Math.abs(drops.middle - 1) < 0.01 && drops.high > 1.98, JSON.stringify(drops));
  check('a hill starts at the ground, slopes, and is flat on top at its height', drops.foot < 0.1 && drops.slope > 0.3 && drops.slope < 0.7 && drops.hilltop === 1, JSON.stringify(drops));
  check('a hill running off the map stays high at the edge', drops.atEdge === 1 && drops.under < 0.1, JSON.stringify(drops));
  check('a lifted layer is where it should be', drops.deck === 1.7, String(drops.deck));

  section('7. the 3D model: its file');
  const file = await run(`
    const app = window.diorama; const bytes = new Uint8Array(await (await app.modelFile(built, 'test')).arrayBuffer()); const data = new DataView(bytes.buffer);
    const jsonSize = data.getUint32(12, true); const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonSize))); const binAt = 28 + jsonSize;
    const read = (index) => { const a = gltf.accessors[index]; const v = gltf.bufferViews[a.bufferView]; const n = a.count * { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type]; return new ({ 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[a.componentType])(bytes.slice(binAt + v.byteOffset, binAt + v.byteOffset + v.byteLength).buffer, 0, n); };
    const primitives = gltf.meshes[0].primitives; const positions = read(primitives[0].attributes.POSITION); const indices = primitives.map((p) => read(p.indices));
    const pictures = []; for (const image of gltf.images) { const v = gltf.bufferViews[image.bufferView]; const bitmap = await createImageBitmap(new Blob([bytes.slice(binAt + v.byteOffset, binAt + v.byteOffset + v.byteLength)], { type: image.mimeType })); pictures.push([bitmap.width, bitmap.height]); }
    const send = (name, body, type = 'model/gltf-binary') => fetch('/api/diorama/model?project=relief-smoke&name=' + name, { method: 'POST', body }).then((r) => r.status);
    const saved = await app.actions.saveModel();
    return { magic: data.getUint32(0, true) === 0x46546c67, total: data.getUint32(8, true) === bytes.length, bin: data.getUint32(16 + 4 + jsonSize, true) === bytes.length - binAt && gltf.buffers[0].byteLength === bytes.length - binAt,
      aligned: gltf.bufferViews.every((v) => v.byteOffset % 4 === 0), samePoints: positions.length === built.mesh.positions.length && positions.every((v, i) => Math.abs(v * 100 - built.mesh.positions[i]) < 1e-4),
      inRange: indices.every((list) => list.every((i) => i < positions.length / 3)), triangles: indices.reduce((sum, list) => sum + list.length / 3, 0), shared: primitives[0].attributes.POSITION === primitives[1].attributes.POSITION, sixteen: gltf.accessors[primitives[0].indices].componentType === 5123, pictures, saved,
      refused: [await send('x.png', bytes), await send('..%2Fx.glb', bytes), await send('x.glb', new Uint8Array(100)), await send('x.glb', bytes.slice(0, -4))] };`);
  check('the file is a well-formed GLB', file.magic && file.total && file.bin && file.aligned, JSON.stringify(file));
  check('it holds the mesh on screen at a hundredth of the size, as one mesh with two materials', file.samePoints && file.inRange && file.shared && file.sixteen && file.triangles === solidModel.report.triangles, JSON.stringify(file));
  check('with both pictures inside it', file.pictures.length === 2 && file.pictures[0].join() === '1200,900' && file.pictures[1][0] === 2048, JSON.stringify(file.pictures));
  check('it is saved into the project folder', file.saved.ok && /relief-smoke.glb$/.test(file.saved.path), JSON.stringify(file.saved));
  check('that route refuses other names, other places and other files', file.refused.join() === '400,400,415,415', file.refused.join());

  section('8. the 3D model: using it');
  await run('document.activeElement.blur();'); await key('g', 'KeyG', 71);
  const viewed = await run(`
    const app = window.diorama; for (let i = 0; i < 60 && !app.preview3d.isReady(); i += 1) await wait(50);
    const note = () => document.getElementById('preview3d-note').textContent; const before = note(); const stats = app.preview3d.stats();
    const set = async (id, value) => { const input = document.getElementById(id); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); await wait(50); for (let i = 0; i < 60 && document.getElementById('model-save').disabled; i += 1) await wait(50); };
    await set('model-width', 60); await set('model-height-scale', 3); const after = note(); const range = document.getElementById('model-height-scale'); const shown = { at: parseFloat(range.style.getPropertyValue('--at')), want: (range.value - range.min) / (range.max - range.min) * 100, number: document.getElementById('model-height-scale-number').value }; const saved = app.buildBundle().exportSettings.model;
    await set('model-width', 30); await set('model-height-scale', 1); document.getElementById('model-save').click(); for (let i = 0; i < 100 && !/saved/i.test(note()); i += 1) await wait(50);
    const kept = { said: note(), folder: document.getElementById('model-folder').checkVisibility() }; return { before, after, saved, stats, shown, kept };`);
  check('the coloured part of a slider ends at its knob, and its number follows', Math.abs(viewed.shown.at - viewed.shown.want) < 0.5 && viewed.shown.number === '3', JSON.stringify(viewed.shown));
  check('once saved it can open the folder', /^Saved relief-smoke\.glb, /.test(viewed.kept.said) && viewed.kept.folder, JSON.stringify(viewed.kept));
  check('G opens the model, with its size and points', /^30 × 22.5 units, 2.2 tall · [\d,]+ points/.test(viewed.before) && viewed.stats.meshes === 2 && viewed.stats.error === 0, JSON.stringify(viewed));
  check('width and height change it, and are saved with the project', /^60 × 45 units, 6.2 tall/.test(viewed.after) && viewed.saved.width === 60 && viewed.saved.heightScale === 3, JSON.stringify(viewed));
  await key('Escape', 'Escape', 27);
  const settings = await run(`
    const store = window.diorama.store; const { flat, ramp } = modelIds; store.selectShapes([flat, ramp], flat); await wait(150);
    document.getElementById('open-surface').click(); await wait(100);
    const pick = async (id, value) => { const select = document.getElementById(id); select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); await wait(150); };
    await pick('surface-side', 'blocks'); const both = [flat, ramp].map((id) => store.shapeById(id).surface.side); const kept = store.shapeById(ramp).surface.top;
    store.undo(); const undone = [flat, ramp].map((id) => store.shapeById(id).surface.side);
    await pick('surface-top', 'hill'); const width = document.getElementById('surface-width').checkVisibility(); store.undo(); await wait(100);
    const bundle = structuredClone(window.diorama.buildBundle().document); const old = structuredClone(bundle); old.shapes.forEach((s) => delete s.surface); old.shapes[0].surface = { top: 'nonsense', width: 1e9 };
    store.replaceDocument(bundle); const again = store.shapeById(ramp).surface; store.replaceDocument(old); const revived = store.shapes.map((s) => s.surface);
    return { both, kept, undone, width, again, revived };`);
  check('the sides are set on every selected layer, in one undo step', settings.both.join() === 'blocks,blocks' && settings.kept === 'ramp' && settings.undone.join() === 'rock,rock', JSON.stringify(settings));
  check('a slope asks how wide', settings.width);
  check('it is saved, and an older or broken file opens flat', settings.again.top === 'ramp' && settings.again.angle === 270 && settings.revived.every((s) => s.top === 'flat' && s.side === 'rock' && s.width <= 1000), JSON.stringify(settings));
} catch (error) {
  check('the run finished', false, error.stack);
} finally {
  await browser.close();
}
console.log(`\nRELIEF SMOKE: ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

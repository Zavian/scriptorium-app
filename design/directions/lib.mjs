import fs from 'node:fs';
const src = fs.readFileSync('D:/Dev/scriptorium-app/design/ui.html', 'utf8');
export const I = Function(`return ${src.match(/const I = (\{[\s\S]*?\n\});?\n/)[1]}`)();
export const LOGO = Function(`return ${src.match(/const LOGO = (\{[\s\S]*?\n\});?\n/)[1]}`)();
Object.assign(I, { ramp: 'M3 19h18V7zM21 7v12', stairs: 'M3 19h18V5h-4.500v4.700H12v4.600H7.500V19', hip: 'M3 18h18l-5-11H8zM8 7l1 11M16 7l-1 11', flat: 'M3 9h18v9H3z', gable: 'M3 18 12 6l9 12zM12 6v12', table: 'M3 9h18M5 9v10M19 9v10M8 9V6h8v3', open: 'M3.500 18V6h6l2 2.500H19V11M3.500 18l2.500-7h15l-2.500 7z', search: 'M10.500 5a5.500 5.500 0 1 0 .01 0M15 15l5 5', star: 'm12 4 2.400 5.200 5.600.6-4.200 3.800 1.200 5.600L12 16.300 7 19.200l1.200-5.600L4 9.800l5.600-.6z', left: 'm14 6-6 6 6 6', right: 'm10 6 6 6-6 6', cog: 'M12 9a3 3 0 1 0 .01 0M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100' });
export const COL = { handouts: '#e2b53a', diorama: '#a994f5', terrain: '#7cc460' };
export const IMG = { game: '2fe02da5c92b0af490195451e41e7b34', hero: '0111a6b2058ab7f657418f9ed562dade', near: 'a5eeded673d7e2c9b97f28568d2e87c4', whole: '297dee002558c108e6577c97e4d4508c', side: '748a376085fd9872f3d7d68294c1521d', map: 'f002dc30d31856c3081368a788f859e6', wide: 'd94cc03362671d1b02687df640cdadde', paper: '3b7595dbdcb3b297783510d6dd026df2' };
export const url = (n) => `/_blob/${IMG[n]}`;
export const img = (n, alt, st) => `<img src="${url(n)}" alt="${alt}" style="${st}">`;
export const ic = (n, size = 20, w = 1.7) => `<svg aria-hidden="true" viewBox="0 0 24 24" style="width: ${size}px; height: ${size}px; flex: none; display: block; fill: none; stroke: currentColor; stroke-width: ${w}; stroke-linecap: round; stroke-linejoin: round"><path d="${I[n]}"></path></svg>`;
export const logo = (id, size, g = '#7d8295', l = '#eceef4', a = COL[id]) => `<svg aria-hidden="true" viewBox="0 0 48 48" style="width: ${size}px; height: ${size}px; flex: none; display: block">${LOGO[id].replaceAll('class="g"', `fill="${g}"`).replaceAll('class="l"', `fill="${l}"`).replaceAll('class="a"', `fill="${a}"`).replace(/<(path|circle)([^>]*)\/>/g, '<$1$2></$1>')}</svg>`;
export const file = (id) => (id === 'A-Start' ? 'Main' : id) + '.dc.html';
/** Outlines on the flat map, measured on it: x and y in map pixels. */
const pt = (s) => s.split(' ').map((p) => { const [x, y] = p.split(',').map(Number); return [(x - 316) * 6.03, (y - 82) * 6.03]; });
export const RING = { fortress: pt('505,176 641,176 641,197 713,197 713,415 672,415 672,390 530,390 530,356 458,356 458,260 505,260'), roof: pt('555,212 674,212 674,368 555,368'), house: pt('458,421 523,421 523,470 458,470'), fort: pt('431,532 534,532 534,635 431,635'), wall: pt('685,415 712,415 712,485 685,485'), island: pt('452,170 480,130 520,108 590,105 700,118 790,112 870,130 893,150 913,150 913,655 840,668 780,690 700,668 640,690 560,700 470,690 415,665 392,600 400,520 440,420 452,300') };
for (const [k, x, y] of [['t1', 698, 511], ['t2', 626, 583]]) RING[k] = Array.from({ length: 24 }, (_, i) => [(x - 316 + 29 * Math.cos(i * Math.PI / 12)) * 6.03, (y - 82 + 29 * Math.sin(i * Math.PI / 12)) * 6.03]);
export const onWide = (k) => RING[k].map(([x, y]) => `${(x * .4).toFixed(0)},${((y - 300) * .4).toFixed(0)}`).join(' ');
export const onMap = (k) => RING[k].map(([x, y]) => `${(x / 4).toFixed(0)},${(y / 4).toFixed(0)}`).join(' ');
export const clip = (k) => `polygon(${RING[k].map(([x, y]) => `${(x / 36).toFixed(1)}% ${(y / 50.4).toFixed(1)}%`).join(', ')})`;
export function page(id, title, fonts, css, root, body) {
  fs.writeFileSync(`project/${file(id)}`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${fonts}&amp;display=swap">
<style>
body{margin:0}
a{color:inherit;text-decoration:none}a:hover{opacity:.9}
button{font:inherit;color:inherit;cursor:pointer;margin:0}
${css}
</style>
</helmet>
<div style="position: relative; width: 100%; height: 100vh; min-height: 900px; overflow: hidden; box-sizing: border-box; ${root}">
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1440,"height":900}}'>
class Component extends DCLogic {
renderVals() { return {}; }
}
</script>
</body>
</html>
`);
}
export const SCREENS = { W: [['M-Brush', 'Terrain · Brush settings'], ['M-Variables', 'Terrain · Variables'], ['M-Light', 'Terrain · Sun and heights'], ['M-Model', 'Terrain · Save as a 3D model'], ['M-Export', 'Diorama · Export'], ['M-Colour', 'Handouts · Colour picker'], ['M-Pages', 'Handouts · Export'], ['M-Fonts', 'Handouts · All fonts']], M: [['M-Start', 'A + C · Start'], ['M-Terrain', 'A + C · Terrain'], ['M-Side', 'A + C · Terrain, side view open'], ['M-Switch', 'A + C · Switching tools'], ['M-Diorama', 'A + C · Diorama'], ['M-Handouts', 'A + C · Handouts'], ['M-Characters', 'A + C · Handouts, characters'], ['M-Send', 'A + C · Send to TTS'], ['M-Parts', 'A + C · Icons and parts']], A: [['A-Start', 'A · Start'], ['A-Terrain', 'A · Terrain'], ['A-Diorama', 'A · Diorama'], ['A-Handouts', 'A · Handouts'], ['A-Send', 'A · Send to TTS']], B: [['B-Start', 'B · Start'], ['B-Terrain', 'B · Terrain'], ['B-Diorama', 'B · Diorama'], ['B-Handouts', 'B · Handouts'], ['B-Fonts', 'B · Fonts']], C: [['C-Start', 'C · Start'], ['C-Terrain', 'C · Terrain'], ['C-Diorama', 'C · Diorama'], ['C-Handouts', 'C · Handouts'], ['C-Table', 'C · Terrain, last step']] };
const NAMES = { W: 'A + C. The windows and settings', M: 'A + C. Build mode, with the colours and drawn icons of Step by step, and the side view of B', A: 'A. Build mode: the map is the whole window', B: 'B. Side view: heights along the bottom', C: 'C. Step by step: one thing at a time' };
export function index(rows) {
  const boards = {}, order = [], notes = {};
  rows.forEach((r) => { const wide = 'MW'.includes(r), [w, h] = wide ? [1920, 1080] : [1440, 900], y = { M: -3000, W: -1500 }[r] ?? 'ABC'.indexOf(r) * 1400; notes[`t${r}`] = { x: 0, y: y - 300, text: NAMES[r], kind: 'title1', maxW: 17900 }; SCREENS[r].forEach(([id, title], i) => { boards[file(id)] = { x: i * (w + 80), y, w, h, title, expand: 'fill', is_interactive: true }; order.push(file(id)); }); });
  fs.writeFileSync('project/canvas.json', JSON.stringify({ v: 3, createdOnFiles: { v: 1, at: '2026-12-29T12:15:00Z' }, title: 'Scriptorium UI directions', launch: { view: 'canvas' }, pages: [], boards, order, notes, designSystems: [] }));
}

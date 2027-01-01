/**
 * drawn.js -- every icon the app shows. Three sets, and nothing else draws one:
 * `drawn` are the filled ones on tools and tiles, `lineIcon` the plain ones on small
 * buttons, `logo` the three tools themselves.
 *
 * NO COLOUR IS WRITTEN HERE. A drawn icon is light, grey, accent and line, which ui.css
 * sets for each tool, and sets again for anything chosen (`.is-on`).
 */

const [L, G, A, E] = ['l', 'g', 'a', 'e'].map((name) => `var(--i-${name})`);
const p = (d, fill = L, edge = E) => `<path d="${d}" fill="${fill}" stroke="${edge}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`;
const line = (d, width = 1.4, colour = E) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round"/>`;
const dot = (x, y, r = 3.2, fill = A) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" stroke="${E}" stroke-width="1.8"/>`;
/** A block seen from its corner, as all of them are. */
const block = (x, y, w, h, top = L, left = G, right = G) =>
  p(`M${x - w} ${y + w / 2}V${y + w / 2 + h}L${x} ${y + w + h}V${y + w}z`, left) + p(`M${x + w} ${y + w / 2}V${y + w / 2 + h}L${x} ${y + w + h}V${y + w}z`, right) + p(`M${x} ${y}L${x + w} ${y + w / 2} ${x} ${y + w} ${x - w} ${y + w / 2}z`, top);
const ground = p('M24 20 44 30 24 40 4 30z', G);
const sheet = (x, y) => p(`M${x} ${y}h16l7 7v25H${x}z`) + p(`M${x + 16} ${y}v7h7z`, G);

/** On a square of 48. */
const DRAWN = {
  select: p('M11 5 39 24.5 26.5 27.5 20 40z'),
  outline: p('M12 14 33 9 40 27 26 39 9 32z', G) + dot(12, 14) + dot(33, 9) + dot(40, 27) + dot(26, 39) + dot(9, 32),
  detect: p('M7 37 26 18l5 5L12 42z') + p('M22 22l4-4 5 5-4 4z', G) + p('M35 4l2.3 6.7L44 13l-6.7 2.3L35 22l-2.3-6.7L26 13l6.7-2.3z', A) + p('M15 7l1.2 3.3 3.3 1.2-3.3 1.2L15 16l-1.2-3.3-3.3-1.2 3.3-1.2z', A),
  walls: p('M24 11 44 21 24 31 4 21z', G) + p('M4 21V31L24 41V31z') + p('M24 31V41L44 31V21z') + p('M24 11 44 21 24 31 4 21zM24 16.5 15 21 24 25.500 33 21z', A).replace('<path', '<path fill-rule="evenodd"'),
  portal: p('M5 9H43V42H5z', G) + line('M5 20H15M33 20H43M5 31H15M33 31H43') + p('M15 42V24a9 9 0 0 1 18 0V42z', A),
  brush: ground + p('M12 30c0-13 5-20 12-20s12 7 12 20c0 3-5 5.5-12 5.5S12 33 12 30z') + p('M15.5 18c2-5.5 5-8 8.5-8s6.5 2.5 8.5 8c-2 2-5 3-8.5 3s-6.5-1-8.5-3z', A),
  erase: p('M7 31 27 11l13 9-20 20H12z') + p('M7 31l9-9 13 9-9 9h-8z', A) + line('M22 41h20', 2.2),
  slope: p('M6 30V34L24 43V39z', G) + p('M42 16V34L24 43V39z', G) + p('M24 7 42 16 24 39 6 30z', A),
  smooth: p('M4 36c5 0 6-13 13-13 5 0 6 4 9 4 4 0 5-14 10-14 5 0 5 23 8 23z') + p('M4 36c4 0 5-6 9-6 6 0 8 3 13 3 6 0 8-5 11-5 4 0 4 8 7 8z', A),
  sides: p('M4 19H34V43H4z', G) + line('M4 27H34M4 35H34M14 19V27M26 19V27M9 27V35M20 27V35M14 35V43M26 35V43') + p('M41 3c3-1.5 5.5 1 4 4L33 24l-6-5z') + p('M27 19l6 5-3.5 4.5-6.5-5z', G) + p('M23 23.5l6.5 5c-.5 6.5-6.5 10-16 8.5 3.5-2 3-4.5 4-7.5 1-3 3-5 5.5-6z', A),
  height: block(18, 13, 13, 13) + p('M40 6l5.5 7h-3.5v20h3.5L40 40l-5.5-7H38V13h-3.5z', A),
  layer: p('M24 25 44 34 24 43 4 34z', G) + p('M24 7 41 15 24 26 7 15z', A) + dot(24, 7, 2.6, L) + dot(41, 15, 2.6, L) + dot(24, 26, 2.6, L) + dot(7, 15, 2.6, L),
  only: p('M24 30 42 38 24 46 6 38z', 'none', G) + p('M24 2 42 10 24 18 6 10z', 'none', G) + p('M24 13 45 23.5 24 34 3 23.5z', A),
  group: p('M5 11h14l4 5h20v22H5z', G) + p('M24 17 38 23.5 24 30 10 23.5z', A) + p('M5 26h38v12H5z'),
  solid: block(24, 5, 18, 19, A, L, G),
  text: p('M7 8h34v10h-6v-3h-6v21h4v5H15v-5h4V15h-6v3H7z') + p('M19 15h10v21H19z', A),
  picture: p('M5 8h38v32H5z') + p('M9 12h30v24H9z', G) + p('M9 36l9-14 7 9 4-5 10 10z') + dot(30, 19, 3.5),
  paper: p('M14 6 41 11 36 41 9 36z', G) + sheet(9, 7),
  wear: p('M10 5h28v22l-5 3-3 6-6-1-4 7-5-3-5 2z') + line('M16 13h16M16 19h12', 2.2, G) + p('M38 27l-5 3-3 6-6-1-4 7 9 1 9-6z', A),
  newpage: sheet(8, 7) + dot(33, 33, 9.5) + line('M33 28.5v9M28.5 33h9', 2.6, L),
  send: p('M4 22 44 5 32 42 22 30z') + p('M44 5 22 30 20 41 16 26z', A),
  fonts: p('M4 38 15 9h7l11 29h-8l-2-6h-9l-2 6zM16 26h5l-2.5-8z') + p('M32 38V22h12v16z', A),
  sun: p('M24 3l4 8 8.5-3.5-3 8.5L42 20l-6 5 6 7-9-.5 1 9-8-4.5-5 7.5-3-8.5-9 2 3-8.5L4 24l8-4-4-8.5 9 1z', G) + dot(24, 24, 9),
  bin: p('M11 15h26l-3 28H14z') + p('M8 9h32v6H8z', A) + line('M19 21l1 16M29 21l-1 16', 2),
  copy: p('M17 5h24v26H17z', G) + p('M7 15h24v27H7z'),
  hole: p('M4 22v7l20 10 20-10v-7L24 32z', G) + p('M24 12 44 22 24 32 4 22z') + p('M24 17l10 5-10 5-10-5z', A),
  terraces: p('M24 18 44 28 24 38 4 28z', G) + p('M24 13 37 19.5 24 26 11 19.5z') + p('M24 7l8 4-8 4-8-4z', A),
  dropper: p('M6 42l3-10L25 16l7 7-16 16z') + p('M22 13l3-3 13 13-3 3z', G) + p('M28 13l7-7c5-4 11 2 7 7l-7 7z', A),
  textleft: p('M6 7h32v8H6z', A) + p('M6 20h20v8H6z') + p('M6 33h26v8H6z'),
  textmiddle: p('M8 7h32v8H8z', A) + p('M14 20h20v8H14z') + p('M11 33h26v8H11z'),
  textright: p('M10 7h32v8H10z', A) + p('M22 20h20v8H22z') + p('M16 33h26v8H16z'),
  spacing: p('M8 20h9v20H8z') + p('M31 20h9v20h-9z') + line('M11 11h26M15 6l-5 5 5 5M33 6l5 5-5 5', 3.2, A),
  place: p('M8 12h32v26H8z', G) + p('M14 18h20v14H14z') + dot(8, 12) + dot(40, 12) + dot(40, 38) + dot(8, 38),
  variable: p('M8 8h32v32H8z', G) + p('M14 14h20v20H14z') + line('M19 19l10 10M29 19 19 29', 3.2, A),
};

const LINE = {
  undo: 'M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3',
  redo: 'm16 5 4 4-4 4M20 9H10a5 5 0 0 0 0 10h3',
  cog: 'M9.8 5.5L10.0 2.6L14.0 2.6L14.2 5.5L16.5 6.8L19.1 5.6L21.1 9.0L18.8 10.7L18.8 13.3L21.1 15.0L19.1 18.4L16.5 17.2L14.2 18.5L14.0 21.4L10.0 21.4L9.8 18.5L7.5 17.2L4.9 18.4L2.9 15.0L5.2 13.3L5.2 10.7L2.9 9.0L4.9 5.6L7.5 6.8zM12 9.1a2.9 2.9 0 1 0 .01 0',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  larger: 'M6 6h12v12H6z',
  restore: 'M5 9h10v10H5zM9 9V5h10v10h-4',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  down: 'm7 10 5 5 5-5',
  right: 'm10 6 6 6-6 6',
  left: 'm14 6-6 6 6 6',
  open: 'M3.5 18V6h6l2 2.5H19V11M3.5 18l2.5-7h15l-2.5 7z',
  search: 'M10.5 5a5.5 5.5 0 1 0 .01 0M15 15l5 5',
  star: 'm12 4 2.4 5.2 5.6.6-4.2 3.8 1.2 5.6L12 16.3 7 19.2l1.2-5.6L4 9.8l5.6-.6z',
  copy: 'M8.5 8.5h11v11h-11zM15.5 8.5v-4h-11v11h4',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12M12 9.5a2.5 2.5 0 1 0 .01 0',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  folder: 'M3.5 6h6l2 2.5h9V19h-17z',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  again: 'M18.5 9A7.5 7.5 0 1 0 19.5 13M19 4.5V9h-4.5',
  stand: 'M12 3.5v10M8 10l4 4 4-4M4.5 19.5h15',
  magnet: 'M5 19.5V11a7 7 0 0 1 14 0v8.5h-4.5V11a2.5 2.5 0 0 0-5 0v8.5zM5 15.5h4.5M14.5 15.5H19',
  plane: 'M20.5 3.5 3.5 10.5l6.5 3 3 6.5zM10 13.5l4-4',
  spinner: 'M12 4.5a7.5 7.5 0 1 1-7.5 7.5',
  keys: 'M3 7h18v10H3zM7 14h10M7 10.5h.01M12 10.5h.01M17 10.5h.01',
  close: 'M6 6l12 12M18 6 6 18',
  hidden: 'M4 4l16 16M9.5 6a9 9 0 0 1 2.5-.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.5M6 8a16 16 0 0 0-3.5 4s3.5 6.5 9.5 6.5a9 9 0 0 0 3.5-.7',
  wire: 'M12 3.5 19.5 7.8v8.4L12 20.5l-7.5-4.3V7.8zM4.5 7.8 12 12l7.5-4.2M12 12v8.5',
  unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2',
  up: 'm7 14 5-5 5 5',
  link: 'M8 4C5.5 4 6.5 7 6.5 9S5.5 12 4 12c1.5 0 2.5 1 2.5 3S5.5 20 8 20M16 4c2.5 0 1.5 3 1.5 5s1 3 2.5 3c-1.5 0-2.5 1-2.5 3s1 5-1.5 5M10 9.5l4 5M14 9.5l-4 5',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  swap: 'M4 9h15l-4-4M20 15H5l4 4',
};

const LOGO = {
  handouts: '<path class="g" d="m8.5 13.5 21-5 6 25-21 5z"/><path class="l" d="M17 11h22v18L29 39H17z"/><path class="a" d="M39 29 29 39V31a2 2 0 0 1 2-2z"/>',
  diorama: '<path class="g" d="m24 23.5 18 8.5-18 8.5L6 32z"/><path class="l" d="m24 15.5 14 6.75L24 29l-14-6.75z"/><path class="a" d="m24 7.5 10 4.75L24 17l-10-4.75z"/>',
  terrain: '<path class="g" d="M5 38c9 0 9-26 16-26s7 26 16 26z"/><path class="l" d="M17 38c7 0 8-15 14-15s6 15 13 15z"/><circle class="a" cx="36" cy="13" r="5"/>',
};

/** What stands on the ground: a block, or that with another top. On 100 by 92. */
const TOPS = {
  flat: [['M50 22 90 40 50 58 10 40z', 't']],
  ramp: [['M50 4 90 22V40L50 58 10 40z', 't'], ['M90 22V40L50 58z', 'r']],
  stairs: [['M10 40 23 34 63 52 50 58zM23 34V26L63 44V52zM23 26 36 20 76 38 63 44zM36 20V12L76 30V38zM36 12 50 6 90 24 76 30z', 't'], ['M50 58 63 52V44L76 38V30L90 24V40z', 'r']],
  hip: [['M10 40 50 8 50 58z', 't'], ['M90 40 50 8 50 58z', 'r']],
  gable: [['M10 40 30 14 70 32 50 58z', 't'], ['M90 40 70 32 50 58z', 'r'], ['M30 14 50 22 90 40 70 32z', 't']],
};
const WALLS = {
  plain: '',
  blocks: 'M10 50 50 68 90 50M10 60 50 78 90 60M30 49V59M20 54.5V64.5M40 63.5V73.5M30 69V79M70 49V59M80 54.5V64.5M60 63.5V73.5M70 69V79',
  rock: 'M10 54l12 2 8 8 20 5M22 47l2 9-4 8 6 13M38 53l-3 11 5 10M90 52l-14 4-6 9-20 5M74 47l-1 9 6 7-3 13M60 54l4 10-4 12',
};
const MERLONS = [[50, 22], [70, 31], [30, 31], [90, 40], [10, 40], [30, 49], [70, 49], [50, 58]];

function svg(box, inner, name) {
  const at = document.createElement('span');
  at.innerHTML = `<svg class="${name}" viewBox="${box}" aria-hidden="true">${inner}</svg>`;
  return at.firstChild;
}

export const drawn = (name) => svg('0 0 48 48', DRAWN[name], 'drawn');
/** A line icon for a canvas, on 24 by 24. */
export const linePath = (name) => new Path2D(LINE[name]);
export const lineIcon = (name) => svg('0 0 24 24', `<path d="${LINE[name]}"/>`, 'line-icon');
export const logo = (tool) => {
  const mark = svg('0 0 48 48', LOGO[tool].replace(/class="(\w)"/g, 'class="$1" fill="var(--logo-$1)"'), 'logo');
  mark.dataset.tool = tool;
  return mark;
};

/** A piece of ground as a picture: its top, what its sides are made of, battlements. */
export function solid({ top = 'flat', sides = 'plain', crown = false } = {}) {
  const colour = { t: A, l: L, r: G };
  const face = (d, which) => `<path d="${d}" fill="${colour[which]}" stroke="${E}" stroke-width="2.2" stroke-linejoin="round"/>`;
  const merlon = ([x, y]) => face(`M${x} ${y - 15}l8 3.5-8 3.5-8-3.5z`, 't') + face(`M${x - 8} ${y - 11.5}l8 3.5v9l-8-3.5z`, 'l') + face(`M${x + 8} ${y - 11.5}l-8 3.5v9l8-3.5z`, 'r');
  return svg('0 0 100 92', face('M10 40 50 58V88L10 70z', 'l') + face('M90 40 50 58V88L90 70z', 'r') + `<path d="${WALLS[sides]}" fill="none" stroke="${E}" stroke-width="1.7"/>` + TOPS[top].map(([d, which]) => face(d, which)).join('') + (crown ? MERLONS.map(merlon).join('') : ''), 'solid');
}

/** How the edge of a brush falls off, seen from the side. */
export function falloff(kind) {
  const d = { soft: 'M4 40C30 40 32 10 50 10s20 30 46 30z', standard: 'M4 40h10C26 40 26 10 38 10h24c12 0 12 30 24 30h10z', hard: 'M4 40h18V10h56v30h18z' }[kind];
  return svg('0 0 100 50', `<path d="${d}" fill="${A}" stroke="${E}" stroke-width="2.5" stroke-linejoin="round"/><path d="M4 40h92v6H4z" fill="${L}" stroke="${E}" stroke-width="2.5" stroke-linejoin="round"/>`, 'falloff');
}

/** What an outline can be drawn as. */
export function shapeIcon(kind) {
  const d = { free: 'M20 16 58 8l24 20-14 16-42-4z', box: 'M20 9h60v32H20z', square: 'M32 7h36v36H32z', circle: 'M50 5a20 20 0 1 0 .01 0z', polygon: 'M38 6h24l12 19-12 19H38L26 25z' }[kind];
  return svg('0 0 100 50', `<path d="${d}" fill="${A}" stroke="${E}" stroke-width="2.5" stroke-linejoin="round"/>`, 'shape');
}

/** Lines of writing pushed to one side. */
export function alignIcon(kind) {
  const at = { left: [6, 6, 6], center: [6, 12, 9], right: [6, 18, 12] }[kind];
  return svg('0 0 48 34', [36, 24, 30].map((width, i) => `<rect x="${at[i]}" y="${3 + i * 10}" width="${width}" height="7" rx="2" fill="${i ? L : A}" stroke="${E}" stroke-width="1.8"/>`).join(''), 'align');
}

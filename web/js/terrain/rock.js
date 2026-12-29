/**
 * rock.js -- what a cliff is made of: broken rock, cut stone or nothing much (CLAUDE.md
 * decision 63).
 *
 * ONE PICTURE FOR THE SCREEN AND THE FILE. Each kind is a grey tile that repeats both ways,
 * and only ever multiplied by a colour of the map. The view hands the tiles to the graphics
 * card and the model paints them into its rows, so what you see is what is saved.
 *
 * DRAWN LIKE THE MAPS THEY STAND IN: flat, angular faces with a thin dark line of uneven
 * weight round most of them, the way the art inks its own ledges.
 */

import { SIDES } from '../diorama/model/surface.js';

export const KINDS = SIDES.map(([id]) => id);
export const kindOf = (sides) => Math.max(0, KINDS.indexOf(sides));

/** A tile in TTS units, and in pixels. */
export const TILE = Object.freeze({ wide: 10, tall: 5, width: 1024, height: 512 });
/** The brightest a tile can be: its pixels are 0 to 1 and count for this much more. */
export const GAIN = 1.25;
/** How much of the map's own colour is taken out: a cliff under a tree is not bright green. */
export const GREYER = Object.freeze({ rock: 0.65, blocks: 0.5, plain: 0.25 });
/**
 * What a point of the ground is made of is one byte: the kind in the lowest two bits, and
 * above them a place in the field's list of chosen colours, 0 for none.
 */
export const kindIn = (code) => code & 3;
export const tintIn = (code) => code >> 2;
export const TINTS_MAX = 63;
export const isTint = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

const smooth = (t) => t * t * (3 - 2 * t);
const ramp = (from, to, value) => smooth(Math.min(1, Math.max(0, (value - from) / (to - from))));
const wrap = (i, count) => ((i % count) + count) % count;
function hash(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

/** Smooth noise with `across` by `down` bumps in a tile. */
function noise(across, down, seed) {
  const table = Float32Array.from({ length: across * down }, (_, i) => hash((i % across) + seed, Math.floor(i / across) + seed * 3));
  return (s, z) => {
    const [x, y] = [(s / TILE.wide) * across, (z / TILE.tall) * down];
    const [ix, iy] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [smooth(x - ix), smooth(y - iy)];
    const at = (cx, cy) => table[wrap(cy, down) * across + wrap(cx, across)];
    return (at(ix, iy) * (1 - fx) + at(ix + 1, iy) * fx) * (1 - fy) + (at(ix, iy + 1) * (1 - fx) + at(ix + 1, iy + 1) * fx) * fy;
  };
}

/**
 * Straight-edged pieces, `across` by `down` of them in a tile, wider than tall. Written out
 * plainly: it runs for every pixel of a tile. The answer is reused, so read it at once.
 */
function shards(across, down, seed, stretch) {
  const [wide, tall] = [TILE.wide / across, TILE.tall / down];
  const count = across * down;
  const table = (dx, dy) => Float32Array.from({ length: count }, (_, i) => hash((i % across) + seed + dx, Math.floor(i / across) + seed * 5 + dy));
  const [xs, ys, shades, leans] = [table(0, 0), table(50, 0), table(90, 0), table(0, 70)];
  // Height counts for more than width, so the pieces lie in beds.
  const flat = (wide / tall) * stretch;
  const [ids, dxs, dys] = [new Int32Array(15), new Float32Array(15), new Float32Array(15)];
  const out = { edge: 0, level: 0, shade: 0, lean: 0, dx: 0, dy: 0, line: 0 };
  return (s, z) => {
    const [ix, iy] = [Math.floor(s / wide), Math.floor(z / tall)];
    let [n, own, least] = [0, 0, 1e9];
    for (let cy = iy - 2; cy <= iy + 2; cy += 1) {
      for (let cx = ix - 1; cx <= ix + 1; cx += 1) {
        const id = wrap(cy, down) * across + wrap(cx, across);
        ids[n] = id;
        dxs[n] = (cx + 0.1 + xs[id] * 0.8) * wide - s;
        dys[n] = ((cy + 0.15 + ys[id] * 0.7) * tall - z) * flat;
        const far = dxs[n] * dxs[n] + dys[n] * dys[n];
        if (far < least) [least, own] = [far, n];
        n += 1;
      }
    }
    let [edge, other, level] = [9, own, 0];
    for (let i = 0; i < n; i += 1) {
      if (i === own) continue;
      const ex = dxs[i] - dxs[own];
      const ey = dys[i] - dys[own];
      const long = Math.sqrt(ex * ex + ey * ey);
      // Back to real distance: the stretched space is taller than the tile.
      const real = Math.sqrt(ex * ex + ey * ey * flat * flat) / long;
      const off = ((dxs[own] + dxs[i]) * ex + (dys[own] + dys[i]) * ey) / 2 / long / real;
      if (off < edge) [edge, other, level] = [off, i, Math.abs(ey) / long];
    }
    const id = ids[own];
    out.edge = edge;
    out.level = level;
    out.shade = shades[id];
    out.lean = leans[id] * 2 - 1;
    out.dx = -dxs[own] / wide;
    out.dy = -dys[own] / wide;
    out.line = hash(Math.min(id, ids[other]), Math.max(id, ids[other]));
    return out;
  };
}

function rock() {
  const large = shards(8, 13, 3, 0.8);
  const small = shards(26, 34, 8, 0.8);
  const [jag, bend, weight, bulge, grain] = [noise(100, 50, 1), noise(9, 4, 2), noise(36, 18, 4), noise(10, 7, 7), noise(300, 150, 6)];
  return (s, z) => {
    // Bent a little, and ragged, so no edge is quite a ruler's.
    const x = s + (jag(s, z) - 0.5) * 0.09;
    const y = z + (bend(s, z) - 0.5) * 0.5 + (jag(s + 3, z + 2) - 0.5) * 0.05;
    let light = 0.62 + bulge(s, z) * 0.22 + (grain(s, z) - 0.5) * 0.06;
    // Each face is flat but leans, and takes the light from above.
    const face = large(x, y);
    light += face.shade * 0.26 + face.lean * face.dx * 0.3 + face.dy * 0.3;
    // Ink along the beds, heavier in some places and gone in others; only some cracks go down.
    const beds = face.level > 0.72;
    const thick = (beds ? 0.008 : 0.004) + Math.max(0, weight(s, z) - 0.25) * 0.05;
    const ink = face.line > (beds ? 0.12 : 0.62) ? 0.3 + 0.7 * ramp(thick * 0.5, thick * 1.5 + 0.004, face.edge) : 1;
    if (beds && face.dy > 0 && face.edge < 0.05) light += 0.08;
    const chip = small(x, y);
    light += (chip.shade - 0.5) * 0.16;
    return light * ink * (chip.line > 0.86 ? 0.6 + 0.4 * ramp(0.003, 0.018, chip.edge) : 1);
  };
}

function blocks() {
  const courses = 12;
  const tall = TILE.tall / courses;
  const long = 13;
  const joints = Array.from({ length: courses }, (_, row) => Array.from({ length: long }, (_, i) => wrap(((i + (row % 2) * 0.5 + (hash(i, row + 9) - 0.5) * 0.45) * TILE.wide) / long, TILE.wide)).sort((a, b) => a - b));
  const [jag, wear, grain] = [noise(80, 40, 1), noise(40, 20, 5), noise(300, 150, 6)];
  return (s, z) => {
    const y = z + (jag(s, z) - 0.5) * 0.025;
    const row = wrap(Math.floor(y / tall), courses);
    const up = y / tall - Math.floor(y / tall);
    const x = wrap(s + (jag(s + 4, z) - 0.5) * 0.03, TILE.wide);
    let i = joints[row].findLastIndex((at) => at <= x);
    const left = i < 0 ? joints[row][long - 1] - TILE.wide : joints[row][i];
    const right = i === long - 1 ? joints[row][0] + TILE.wide : joints[row][i + 1];
    if (i < 0) i = long - 1;
    // Distance to the joint, with the corners knocked off.
    const [across, down] = [Math.min(x - left, right - x), Math.min(up, 1 - up) * tall];
    const edge = Math.min(across, down, (across + down) * 0.8 - 0.03);
    let light = 0.8 + hash(i + 3, row) * 0.26 + (wear(s, z) - 0.5) * 0.14 + (grain(s, z) - 0.5) * 0.06;
    if (up > 0.5 && edge < 0.07) light += 0.1;
    if (up < 0.5 && edge < 0.07) light -= 0.08;
    return light * (0.32 + 0.68 * ramp(0.008, 0.026, edge));
  };
}

function plain() {
  const [soft, grain] = [noise(14, 9, 2), noise(300, 150, 6)];
  return (s, z) => 0.84 + (soft(s, z) - 0.5) * 0.14 + (grain(s, z) - 0.5) * 0.05;
}

const PATTERNS = { rock, blocks, plain };
const made = new Map();

/** The tile of a kind, one byte per pixel, its foot in the first row. Painted once. */
export function tileOf(kind) {
  if (!made.has(kind)) {
    const at = PATTERNS[kind]();
    const { wide, tall, width, height } = TILE;
    made.set(kind, Uint8Array.from({ length: width * height }, (_, i) => Math.max(0, Math.min(1, at((((i % width) + 0.5) / width) * wide, ((Math.floor(i / width) + 0.5) / height) * tall) / GAIN)) * 255));
  }
  return made.get(kind);
}

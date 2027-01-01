/**
 * tiles.js -- the squares that are drawn on a map: how large one is, which way they lie and
 * where they start. So a model can be made the size at which one of them is a square of the table.
 *
 * FOUND BY THEIR LINES. A grid is the one thing on a map that comes back at the same distance all
 * the way across, both ways. The dark lines are turned a little at a time until they fall on top
 * of each other, and then what matters is how far apart the piles are.
 *
 * A grid is `{ size, angle, x, y }`: the side of a tile in map pixels, how far it is turned in
 * radians (less than a quarter turn), and a corner of one of the tiles.
 */

/** The map is looked at in this many pixels, and a tile is at least so many of those. */
const LOOK = 1100;
const LEAST = 14;
/** A tile is not larger than this part of the map. */
const MOST = 1 / 4;
/** Points of dark line that are looked at. More of them says the same, only later. */
const POINTS = 45000;
const QUARTER = Math.PI / 2;

/**
 * The thin dark lines of a picture, as points with how dark they are next to what is beside them.
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image
 */
export function darkLines({ data, width, height }) {
  const light = new Float32Array(width * height);
  for (let i = 0; i < light.length; i += 1) light[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
  const all = [];
  const far = 4;
  for (let y = far; y < height - far; y += 1) {
    for (let x = far; x < width - far; x += 1) {
      const i = y * width + x;
      const here = light[i];
      let best = 0;
      // Lighter on both sides, or it is the edge of something and not a line.
      for (const step of [far, far * width, 3 * width + 3, 3 * width - 3]) best = Math.max(best, Math.min(light[i - step], light[i + step]) - here);
      if (best > 5) all.push(x, y, Math.min(best, 30));
    }
  }
  const every = Math.max(1, Math.ceil(all.length / 3 / POINTS));
  const count = Math.floor(all.length / 3 / every);
  const [xs, ys, dark] = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  for (let n = 0; n < count; n += 1) [xs[n], ys[n], dark[n]] = [all[n * every * 3], all[n * every * 3 + 1], all[n * every * 3 + 2]];
  return { xs, ys, dark, count, width, height };
}

/** How much line there is at every distance along one direction, without what changes slowly. */
function pile({ xs, ys, dark, count, width, height }, cos, sin) {
  const reach = Math.ceil(Math.hypot(width, height));
  const sum = new Float32Array(reach * 2 + 2);
  for (let n = 0; n < count; n += 1) {
    const at = xs[n] * cos + ys[n] * sin + reach;
    const low = Math.floor(at);
    sum[low] += dark[n] * (low + 1 - at);
    sum[low + 1] += dark[n] * (at - low);
  }
  const out = new Float32Array(sum.length);
  const wide = 7;
  let run = 0;
  for (let i = 0; i < sum.length + wide; i += 1) {
    run += (sum[i] ?? 0) - (sum[i - wide * 2 - 1] ?? 0);
    if (i >= wide) out[i - wide] = sum[i - wide] - run / (wide * 2 + 1);
  }
  return out;
}
const power = (list) => list.reduce((sum, value) => sum + value * value, 0);
const both = (lines, angle) => [pile(lines, Math.cos(angle), Math.sin(angle)), pile(lines, -Math.sin(angle), Math.cos(angle))];

/** How alike a pile is to itself this much further on: 1 is the same. */
function again(list, by) {
  const low = Math.floor(by);
  const part = by - low;
  let sum = 0;
  for (let i = 0; i + low + 1 < list.length; i += 1) sum += list[i] * (list[i + low] * (1 - part) + list[i + low + 1] * part);
  return sum;
}

/** The first line of a pile, when they are `size` apart, and how much of the pile is on them. */
function firstLine(list, size) {
  const steps = Math.ceil(size * 2);
  let best = { at: 0, sum: -Infinity };
  for (let n = 0; n < steps; n += 1) {
    const at = (n / steps) * size;
    let sum = 0;
    for (let p = at; p < list.length - 1; p += size) {
      const low = Math.floor(p);
      sum += list[low] * (low + 1 - p) + list[low + 1] * (p - low);
    }
    if (sum > best.sum) best = { at, sum };
  }
  return best;
}

/** The best of `from` to `to`, looked at closer and closer round the best so far. */
function closer(score, from, to, step, rounds) {
  let best = { at: from, score: -Infinity };
  const look = (low, high, by) => {
    for (let at = low; at <= high + by / 2; at += by) {
      const now = score(at);
      if (now > best.score) best = { at, score: now };
    }
  };
  look(from, to, step);
  for (let n = 0, by = step; n < rounds; n += 1) {
    const { at } = best;
    look(at - by, at + by, by / 5);
    by /= 5;
  }
  return best;
}

/** How well the lines fit tiles of this size: how much there is on every line, on average. */
const fitOf = (piles, whole) => (size) => piles.reduce((sum, list, i) => sum + (firstLine(list, size).sum * size) / list.length / Math.sqrt(whole[i] / list.length), 0);

/**
 * The tiles on a picture.
 * @param {Object} lines From `darkLines`.
 * @returns {?Object} The grid, with `sure`: from 0 to 1, how much the picture repeats at it.
 */
export function findTiles(lines) {
  if (lines.count < 200) return null;
  const angle = turnOf(lines);
  const piles = both(lines, angle);
  const whole = piles.map(power);
  if (!whole.every((sum) => sum > 0)) return null;
  const alike = (by) => piles.reduce((sum, list, i) => sum + again(list, by) / whole[i], 0) / 2;
  const most = Math.max(lines.width, lines.height) * MOST;
  const marks = [];
  for (let by = LEAST; by <= most; by += 0.5) marks.push(alike(by));
  // Twice and three times as far is as alike. The tile is the first that is nearly the best.
  const top = Math.max(...marks);
  const n = marks.findIndex((mark, i) => mark > top * 0.6 && mark >= (marks[i - 1] ?? -1) && mark >= (marks[i + 1] ?? -1));
  if (n < 0) return null;
  // Being a little off adds up over many tiles, so the size is measured over all of them.
  const rough = LEAST + n * 0.5;
  const size = closer(fitOf(piles, whole), rough - 1, rough + 1, 0.1, 2).at;
  return { ...cornerOf(lines, piles, size, angle), sure: Math.max(0, Math.min(1, marks[n])) };
}

/** Which way most lines go, less than an eighth of a turn either way: there the piles are the highest. */
export function turnOf(lines) {
  lines.angle ??= closer((angle) => both(lines, angle).reduce((sum, list) => sum + power(list), 0), -QUARTER / 2, QUARTER / 2, QUARTER / 360, 1).at;
  return lines.angle;
}

function cornerOf({ width, height }, piles, size, angle) {
  const reach = Math.ceil(Math.hypot(width, height));
  const [u, v] = piles.map((list) => firstLine(list, size).at - reach);
  return { size, angle, x: u * Math.cos(angle) - v * Math.sin(angle), y: u * Math.sin(angle) + v * Math.cos(angle) };
}

/**
 * The tiles, from a drag over some of them, from one corner to the one across.
 * @param {?{across: number, down: number}} [count] How many there are in between. Without it that
 *   is worked out from the lines.
 * @returns {Object} The grid, with `across` and `down`.
 */
export function tilesBetween(lines, from, to, count = null) {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const long = Math.hypot(dx, dy);
  const turn = turnOf(lines);
  const piles = (lines.piles ??= both(lines, turn));
  const whole = piles.map((list) => power(list) || 1);
  const fit = fitOf(piles, whole);
  const { across, down } = count ?? counted(dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn), fit);
  const drawn = long / Math.hypot(across, down);
  // However the tiles lie, how far it is to the corner across them says how they are turned.
  const angle = Math.atan2(dy, dx) - Math.atan2(down * (Math.sign(dy) || 1), across * (Math.sign(dx) || 1));
  const straight = Math.abs(angle - turn) < 0.06;
  // A hand is a few pixels off, and over a whole map that adds up. The lines are not.
  const size = straight ? closer(fit, drawn * 0.97, drawn * 1.03, drawn * 0.005, 2).at : drawn;
  return { size, angle: straight ? turn : angle, x: from.x, y: from.y, across, down };
}

/**
 * How many tiles fit in a box. Tiles of twice the size have all their lines on real ones as well,
 * and tiles of half the size only every other one: so the most that fit nearly as well as the best.
 */
function counted(wide, high, fit) {
  const [w, h] = [Math.abs(wide), Math.abs(high)];
  const long = Math.max(w, h);
  const all = [];
  for (let n = 1; n <= 40 && (n === 1 || long / n >= LEAST); n += 1) {
    const size = long / n;
    const other = Math.min(w, h) / size;
    const off = Math.abs(other - Math.round(other));
    if (off < 0.22) all.push({ n, m: Math.round(other), score: long / n >= LEAST ? closer(fit, size * 0.97, size * 1.03, size * 0.01, 0).score * (1 - off) : 0 });
  }
  const top = Math.max(...all.map((one) => one.score));
  const best = all.findLast((one) => one.score >= top * 0.75) ?? { n: 1, m: 1 };
  return w >= h ? { across: best.n, down: best.m } : { across: best.m, down: best.n };
}

/** How many times smaller a map is looked at. */
export const lookScale = (width, height) => Math.max(1, Math.max(width, height) / LOOK);
export const scaled = (grid, by) => ({ ...grid, size: grid.size * by, x: grid.x * by, y: grid.y * by });

/** From a file, which can hold anything. */
export function readTiles(raw) {
  const good = raw && ['size', 'angle', 'x', 'y'].every((key) => Number.isFinite(raw[key])) && raw.size > 1;
  return good ? { size: raw.size, angle: raw.angle, x: raw.x, y: raw.y } : null;
}

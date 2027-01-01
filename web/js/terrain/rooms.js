/**
 * rooms.js -- an outline with walls instead of a solid top: the walls round it, the ones that
 * divide it, and the floors of the rooms between them. All of the shape and none of the
 * mouse, which is wall-edit.js.
 *
 * ONE OUTLINE HOLDS ALL OF IT, in `area.walls`. There is no second outline to keep in step,
 * and going back to a solid one only turns `on` off, so the rooms are still there after.
 *
 * NOTHING THAT CAN BE WORKED OUT IS KEPT. A dividing wall knows a place in its middle, its
 * direction, and for each end what it reaches: the `'sides'` of the outline, another wall by
 * its id, or nothing, and then how far it goes. So an end that reached a wall follows it.
 *
 * ENDS THAT MEET SHARE ONE POINT. An end put on a corner of the outline is `{corner: id}`, and
 * one on the end of another wall `{wall: id, n}`. The point is that corner or that end, so
 * nothing can drift apart. Only corners that hold something have an id.
 *
 * A PIECE is the part of a wall between two others. What was set for one is kept with its
 * wall as a stretch of it, 0 to 1, and is looked up by the middle of a piece, so a piece that
 * is cut in two gives the same to both. Those of the outline's own sides are on the point
 * each side starts at (`own`), and move with it.
 *
 * A portal is a stretch of wall that is open: `{from, to, portal: true}` among the `own` of its
 * wall. The rooms on both sides stay two rooms, which a piece that is `gone` makes one.
 *
 * A floor, and what a piece has of its own, can come from a variable (variables.js). The link is
 * kept right beside the number, as `link`, `thickLink` or `highLink`, and goes where it goes.
 *
 * THE HEIGHT OF THE OUTLINE IS ITS FLOOR, and the walls go up from there: `walls.high`, and the
 * `high` of a piece, count from the floor beside them. A room can have another floor, which
 * belongs to a place on the map and through it to whatever room that place is in. One that is
 * `open` shows the ground that is there, and its `height` is only what the walls count from.
 */

import { newId } from '../model/ids.js';

export const THICK = Object.freeze({ min: 5, max: 400 });
export const WALL_SIDES = Object.freeze([['inside', 'Inside'], ['middle', 'Middle'], ['outside', 'Outside']]);
/** A wall drawn this close to a multiple of 45 degrees is one. */
const SQUARE = 0.16;
/** No wall is thinner on the ground than this many points of the grid. */
const THINNEST = 2.5;
/** How many points away from its place a floor still finds its room, when a wall was put on it. */
const LOST = 40;
const TOP = 10;

/** How high walls are, from the floor. */
export const HIGH = Object.freeze({ min: 0, max: TOP, default: 3 });

export const isWalled = (area) => Boolean(area?.walls?.on);
export const newWalls = (thick, high = HIGH.default) => ({ on: true, side: 'inside', high, thick: Math.min(THICK.max, Math.max(THICK.min, Math.round(thick))), inner: [], floors: [] });

const minus = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const along = (p, d, t) => ({ x: p.x + d.x * t, y: p.y + d.y * t });
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const areaOf = (ring) => ring.reduce((sum, p, i) => sum + p.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * p.y, 0);

export function offSegment(a, b, p) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

export function insideRings(rings, at) {
  let inside = false;
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if (a.y > at.y !== b.y > at.y && at.x < ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    });
  }
  return inside;
}

// --- the points of an outline ------------------------------------------------------

/** What was set for a stretch of wall, as it is on a part of that wall that is now a whole one. */
const cutOut = (own, from, to) => (own ?? [])
  .filter((one) => one.to > from + 1e-6 && one.from < to - 1e-6)
  .map((one) => ({ ...one, from: Math.max(0, (one.from - from) / (to - from)), to: Math.min(1, (one.to - from) / (to - from)) }));
const putIn = (own, from, to) => (own ?? []).map((one) => ({ ...one, from: from + one.from * (to - from), to: from + one.to * (to - from) }));
const withOwn = (p, own) => {
  const { own: _, ...rest } = p;
  return own.length ? { ...rest, own } : rest;
};

/** A ring with a point more on the side that starts at `i`. Both halves keep what the side had. */
export function insertPoint(ring, i, { x, y }) {
  const a = ring[i];
  const b = ring[(i + 1) % ring.length];
  const t = Math.min(0.999, Math.max(0.001, length(a, { x, y }) / (length(a, b) || 1)));
  return ring.with(i, withOwn(a, cutOut(a.own, 0, t))).toSpliced(i + 1, 0, withOwn({ x, y }, cutOut(a.own, t, 1)));
}

/** A ring without some of its points. The two sides that met there become one. */
export function removePoints(ring, gone) {
  let out = ring.map((p, i) => ({ p, gone: gone.has(i) }));
  while (out.some((one) => one.gone) && out.length > 1) {
    const i = out.findIndex((one) => one.gone);
    const [before, here, after] = [out.at(i - 1).p, out[i].p, out[(i + 1) % out.length].p];
    const t = length(before, here) / (length(before, here) + length(here, after) || 1);
    const at = (i + out.length - 1) % out.length;
    out[at] = { ...out[at], p: withOwn(before, [...putIn(before.own, 0, t), ...putIn(here.own, t, 1)]) };
    out = out.toSpliced(i, 1);
  }
  return out.map((one) => one.p);
}

// --- which side of its line a wall is on ---------------------------------------------

/**
 * The side a dividing wall is on, seen from its start: 1, -1, or 0 for in the middle. `lean` is
 * the side that counts as inside, and `side` is only there when it does not follow the outline.
 * One without `lean` is from before there was a choice, and stays in the middle.
 */
/** What comes after a side: the other one, then the middle, and round again. */
export const nextLean = (lean) => (lean === 1 ? -1 : lean === -1 ? 0 : 1);
/** The same, from the side a wall has by itself: the other one first, and back to it last. */
const turnedLean = (lean, turns) => (lean ? [lean, -lean, 0] : [0, 1, -1])[turns % 3];
/** A wall some of those further on. */
export function turnedWall(wall, walls, turns) {
  return turns % 3 ? leaning(wall, turnedLean(leanOf(wall, walls), turns)) : wall;
}
const leaning = (wall, lean) => ({ ...wall, lean: lean || wall.lean || 1, side: lean ? 'inside' : 'middle' });
export const leanOf = (wall, walls) => (wall.lean ? { inside: wall.lean, outside: -wall.lean }[wall.side ?? walls.side] ?? 0 : 0);
/** What is on its line and what is across it, as distances to both faces. */
const facesOf = (lean, thick) => (lean > 0 ? [0, thick] : lean < 0 ? [-thick, 0] : [-thick / 2, thick / 2]);
/** Which way is in from each ring, as `lean` has it for a wall that runs along it. */
const inwardOf = (rings) => rings.map((ring, r) => (areaOf(ring) > 0 === (r === 0) ? 1 : -1));

/** How far a wall may turn away from the side it goes on from, as a sine. */
const STRAIGHT_ON = 0.35;

/**
 * The side a new wall belongs on: that of the wall or the side of the outline it goes on from,
 * so that their faces are in one line. Otherwise the inside of a room drawn clockwise.
 * @param {Object[]} joins What its two ends share, as in `ends`.
 */
export function leanLike(d, joins, { rings, inner }) {
  const inward = inwardOf(rings);
  for (const [k, join] of joins.entries()) {
    const other = join?.wall && inner.find((wall) => wall.id === join.wall);
    // From its end they go the same way round, and from its start the other way.
    if (other?.lean) return join.n === k ? -other.lean : other.lean;
    if (!join?.corner) continue;
    let best = null;
    for (const line of sidesOf(rings)) {
      if (line.a.id !== join.corner && line.b.id !== join.corner) continue;
      const e = minus(line.b, line.a);
      const long = length(line.a, line.b) || 1;
      const off = Math.abs(d.x * e.y - d.y * e.x) / long;
      if (off < (best?.off ?? STRAIGHT_ON)) best = { off, lean: Math.sign(d.x * e.x + d.y * e.y) * inward[line.r] };
    }
    if (best) return best.lean;
  }
  return 1;
}

/** Puts the walls of these pieces on another side of their lines. @param {number} lean 1, 0 or -1. */
export function setLean(walls, keys, lean) {
  return { ...walls, inner: walls.inner.map((wall) => (keys.has(wall.id) ? leaning(wall, lean) : wall)) };
}

// --- where the walls are --------------------------------------------------------------

const sidesOf = (rings) => rings.flatMap((ring, r) => ring.map((a, i) => ({ key: `${r}.${i}`, r, i, a, b: ring[(i + 1) % ring.length], own: a.own })));

/** Where a line from `p` that way first meets one of these. */
function meets(p, d, lines) {
  let best = null;
  for (const line of lines) {
    const e = minus(line.b, line.a);
    const det = d.x * e.y - d.y * e.x;
    if (Math.abs(det) < 1e-9) continue;
    const off = minus(line.a, p);
    const t = (off.x * e.y - off.y * e.x) / det;
    const u = (off.x * d.y - off.y * d.x) / det;
    if (t > 0.5 && u >= -0.001 && u <= 1.001 && t < (best?.t ?? Infinity)) best = { t, u, on: line };
  }
  return best;
}

/** Both ends of every dividing wall, oldest first: a wall only ever leans on an older one. */
function lay(rings, sides, inner) {
  const laid = [];
  /** The point an end shares with something, or null when it has none. `tip` when that is in the open. */
  const shared = (to) => {
    const side = to?.corner && sides.find((line) => line.a.id === to.corner);
    if (side) return [side.a, { t: 0, u: 0, on: side }];
    const line = to?.wall && laid.find(({ key }) => key === to.wall);
    return line ? [to.n ? line.b : line.a, (to.n ? line.onB : line.onA) ?? { t: 0, u: to.n, on: line, tip: true }] : null;
  };
  /** The other end of a wall that is held at `p`: the same way as before if that is still inside. */
  const across = (p, wall, way, to) => {
    const d = { x: wall.d.x * way, y: wall.d.y * way };
    if (typeof to === 'number') return [along(p, d, to * 2), null];
    const lines = typeof to === 'string' && to !== 'sides' ? laid.filter((line) => line.key === to) : sides;
    let hit = meets(p, d, lines);
    if (hit && insideRings(rings, along(p, d, hit.t / 2))) return [along(p, d, hit.t), hit];
    const long = length(p, wall.at) || 1;
    const there = { x: (wall.at.x - p.x) / long, y: (wall.at.y - p.y) / long };
    hit = meets(p, there, lines) ?? meets(p, there, sides);
    return [along(p, there, hit?.t ?? long), hit];
  };
  for (const wall of inner) {
    const held = wall.ends.map(shared);
    if (held[0] || held[1]) {
      const [a, onA] = held[0] ?? across(held[1][0], wall, -1, wall.ends[0]);
      const [b, onB] = held[1] ?? across(held[0][0], wall, 1, wall.ends[1]);
      laid.push({ key: wall.id, wall, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, onA, onB, own: wall.own });
      continue;
    }
    const end = (way, to) => {
      if (typeof to === 'number') return [along(wall.at, wall.d, way * to), null];
      const d = { x: wall.d.x * way, y: wall.d.y * way };
      const hit = meets(wall.at, d, to === 'sides' ? sides : laid.filter((line) => line.key === to)) ?? meets(wall.at, d, [...sides, ...laid]);
      return [along(wall.at, d, hit?.t ?? 10), hit];
    };
    const [a, onA] = end(-1, wall.ends[0]);
    const [b, onB] = end(1, wall.ends[1]);
    laid.push({ key: wall.id, wall, a, b, onA, onB, own: wall.own });
  }
  return laid;
}

/** How much further along it a wall may be when it is met at a slant. */
const SLANT = 4;

/**
 * A dividing wall from one place to another. An end near a wall reaches it.
 * @param {number|number[]} options.slack How near is near, in map pixels, or for each end.
 * @param {boolean} [options.free] Leaves the direction as it was drawn.
 * @param {Object[]} [options.joins] What an end shares its point with, null for nothing.
 * @param {?{a: Object, b: Object}} [options.from] What it was started on, to stand square to.
 * @returns {?Object} Null when it would not be inside the outline.
 */
export function wallBetween(a, b, { rings, inner, slack, free = false, from = null, id = newId('wall'), own = [], joins = [null, null], lean = null, side = null }) {
  const slacks = [slack, slack].map((one, k) => (Array.isArray(one) ? one[k] : one));
  let turn = Math.atan2(b.y - a.y, b.x - a.x);
  if (!free) {
    const steps = [0, ...(from ? [Math.atan2(from.b.y - from.a.y, from.b.x - from.a.x)] : [])];
    const near = steps.map((base) => base + Math.round((turn - base) / (Math.PI / 4)) * (Math.PI / 4)).sort((x, y) => Math.abs(x - turn) - Math.abs(y - turn))[0];
    // To a point that is fixed it goes straight only when that hardly moves where it began.
    const off = Math.abs(near - turn);
    if (joins[1] ? !joins[0] && off * length(a, b) < slacks[0] / 2 : off < SQUARE) turn = near;
  }
  // Exactly level or upright, not a millionth off.
  const d = { x: Math.round(Math.cos(turn) * 1e9) / 1e9, y: Math.round(Math.sin(turn) * 1e9) / 1e9 };
  const half = length(a, b) / 2;
  const at = joins[1] && !joins[0] ? along(b, d, -half) : along(a, d, half);
  const sides = sidesOf(rings);
  const older = lay(rings, sides, inner);
  const ends = [-1, 1].map((way, k) => {
    if (joins[k]) return { to: joins[k], far: half };
    const slack = slacks[k];
    const p = along(at, d, half * way);
    const that = { x: d.x * way, y: d.y * way };
    // It reaches a wall it stops just short of. One it only passes close by, round a corner,
    // is not in its way: then the next one it would hit can be right across the map.
    const reaches = (hit, line) => Math.abs(hit.t - half) < slack || (offSegment(line.a, line.b, p) < slack && hit.t < half + slack * SLANT);
    const side = meets(at, that, sides);
    if (side && (side.t < half || reaches(side, side.on))) return { to: 'sides', far: side.t };
    const other = older.map((line) => ({ line, hit: meets(at, that, [line]) }))
      .filter(({ line, hit }) => hit && reaches(hit, line))
      .sort((x, y) => Math.abs(x.hit.t - half) - Math.abs(y.hit.t - half))[0];
    return other ? { to: other.line.key, far: other.hit.t } : { to: null, far: half };
  });
  // Known by its real middle, which stays inside the longest when the outline changes.
  const long = (ends[0].far + ends[1].far) / 2;
  const middle = along(at, d, (ends[1].far - ends[0].far) / 2);
  if (!insideRings(rings, middle)) return null;
  return { id, at: middle, d, ends: ends.map((end) => end.to ?? long), own, ...(lean && { lean }), ...(side && { side }) };
}

/** The older walls one can lean on: all but itself and those that lean on it. In that order they stay right. */
export function apartFrom(inner, id) {
  const tied = new Set([id]);
  const younger = inner.filter((wall) => wall.id !== id && wall.ends.some((end) => tied.has(end?.wall ?? end)) && tied.add(wall.id));
  return { older: inner.filter((wall) => !tied.has(wall.id)), younger };
}

/**
 * The place a wall can start or end at, near `p`: first a point where something is already,
 * then a line. Null when there is neither.
 * @param {number} options.reach, near How near a point and a line have to be.
 * @param {Object[]} options.lines Sides and dividing walls.
 * @returns {?{x, y, line: Object, end: ?number}} `end` is 0 or 1 when it is that end of the line.
 */
export function spotNear(p, { reach, near, lines, not = null }) {
  let on = null;
  for (const line of lines) {
    const e = minus(line.b, line.a);
    const t = Math.min(1, Math.max(0, ((p.x - line.a.x) * e.x + (p.y - line.a.y) * e.y) / (e.x * e.x + e.y * e.y || 1)));
    const spot = along(line.a, e, t);
    const off = length(spot, p);
    if (off <= (on?.off ?? near)) on = { ...spot, off, line, end: null };
  }
  let best = null;
  for (const line of lines) {
    // A side only has its first point: the other one is the next side's.
    for (const [end, at] of [line.a, line.b].slice(0, line.wall ? 2 : 1).entries()) {
      const off = Math.min(length(at, p), on ? length(at, on) : Infinity);
      if (off <= reach && off < (best?.off ?? Infinity) && !(not && length(at, not) < 1)) best = { x: at.x, y: at.y, off, line, end };
    }
  }
  return best ?? on;
}

/** What an end shares its point with, by such a spot, and the rings with an id on that corner. */
export function joinAt(rings, { line, end }) {
  if (end === null) return { rings, join: null };
  if (line.wall) return { rings, join: { wall: line.key, n: end } };
  const p = rings[line.r][line.i];
  const id = p.id ?? newId('corner');
  return { rings: p.id ? rings : rings.with(line.r, rings[line.r].with(line.i, { ...p, id })), join: { corner: id } };
}

/**
 * Ends that are on the same point as a corner or another end from now on share it.
 * @param {number} near How far off they may be. They are brought together.
 * @param {?Set<string>} only The corners it is about ("r.i"), or null for all and for ends too.
 */
export function joined({ rings, walls }, near, only = null) {
  let inner = walls.inner;
  let out = rings;
  for (const [n, { id }] of walls.inner.entries()) {
    for (const k of [0, 1]) {
      if (typeof inner[n].ends[k] === 'object') continue;
      const sides = sidesOf(out);
      const laid = lay(out, sides, inner);
      const line = laid[n];
      const ends = [line.a, line.b];
      const lines = [...sides.filter(({ key }) => !only || only.has(key)), ...(only ? [] : laid.slice(0, n))];
      const spot = spotNear(ends[k], { reach: near, near: 0, lines });
      if (!spot || spot.end === null) continue;
      const made = joinAt(out, spot);
      ends[k] = { x: spot.x, y: spot.y };
      if (length(ends[0], ends[1]) < 1) continue;
      out = made.rings;
      inner = inner.with(n, straightFrom(inner.find((wall) => wall.id === id), ends, inner[n].ends.with(k, made.join)));
    }
  }
  return inner === walls.inner ? { rings, walls } : { rings: out, walls: { ...walls, inner } };
}

/** A wall by where its two ends are now. */
function straightFrom(wall, [a, b], ends) {
  const long = length(a, b) || 1;
  return { ...wall, at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d: { x: (b.x - a.x) / long, y: (b.y - a.y) / long }, ends: ends.map((end) => (typeof end === 'number' ? long / 2 : end)) };
}

/** A wall that lets go of the points it shared, and stays where it is. */
export function loosened({ wall, a, b, onA, onB }, which = () => true) {
  return straightFrom(wall, [a, b], wall.ends.map((end, k) => (typeof end !== 'object' || !which(end) ? end : (k ? onB : onA)?.on.wall?.id ?? 'sides')));
}

/** Where two endless lines cross, or null when they run (nearly) the same way. */
function crossing(p, d, q, e) {
  const det = d.x * e.y - d.y * e.x;
  if (Math.abs(det) < 0.05 * Math.hypot(d.x, d.y) * Math.hypot(e.x, e.y)) return null;
  const off = minus(q, p);
  return along(p, d, (off.x * e.y - off.y * e.x) / det);
}

/**
 * A dividing wall moved straight across itself. Its ends slide along what they were on. A bend
 * it makes with one other wall goes along; where more come together the others stay as they
 * are, and it finds its own place on them. An end that then has nothing to be on is open: it
 * never goes looking further off, which could be right across the map.
 * @param {Object} line It, as in `plan.laid`.
 * @param {{x: number, y: number}} by How far.
 * @returns {?Object} The walls, or null when it would not be inside the outline.
 */
export function slidWall({ rings, walls, plan }, line, by) {
  const { laid } = plan;
  const id = line.key;
  const d = minus(line.b, line.a);
  const [far, long] = [Math.hypot(by.x, by.y), length(line.a, line.b) || 1];
  const start = { x: line.a.x + by.x, y: line.a.y + by.y };
  const same = (p, q) => length(p, q) < 1;
  const others = new Map(laid.filter((one) => one !== line).map((one) => [one.key, one.wall]));
  const moveTo = (one, n, p) => {
    const now = others.get(one.key);
    const places = [one.a, one.b].with(n, p);
    if (length(...places) >= 1) others.set(one.key, straightFrom(now, places, now.ends));
  };

  const places = [line.a, line.b].map((p, k) => {
    const mine = line.wall.ends[k];
    const beside = laid.filter((one) => one !== line).flatMap((one) => [one.a, one.b].map((q, n) => ({ one, n, q }))).filter(({ q }) => same(p, q));
    const through = [...sidesOf(rings), ...laid].some((one) => one !== line && !beside.some((end) => end.one === one) && offSegment(one.a, one.b, p) < 1);
    const bend = beside.length === 1 && !through ? crossing(start, d, beside[0].one.a, minus(beside[0].one.b, beside[0].one.a)) : null;
    if (bend) {
      const { one, n } = beside[0];
      moveTo(one, n, bend);
      return { p: bend, end: typeof mine === 'object' ? mine : 1 };
    }
    // Those that were held by this end get what it was on itself, or stay where they are.
    for (const { one, n } of beside) {
      const now = others.get(one.key);
      if (now.ends[n]?.wall !== id) continue;
      others.set(one.key, straightFrom(now, [one.a, one.b], now.ends.with(n, typeof mine === 'object' ? mine : 1)));
    }
    return { p: { x: p.x + by.x, y: p.y + by.y }, on: k ? line.onB : line.onA };
  });

  // What stands against it keeps doing that, and does not end up on its other side.
  for (const one of laid) for (const n of [0, 1]) {
    if (one.wall.ends[n] !== id) continue;
    const p = crossing(start, d, one.a, minus(one.b, one.a));
    if (p) moveTo(one, n, p);
  }

  const { older, younger } = apartFrom([...laid.map((one) => others.get(one.key) ?? line.wall)], id);
  const lines = [...sidesOf(rings), ...lay(rings, sidesOf(rings), older)];
  const ends = places.map(({ p, on, end }) => {
    if (end !== undefined || !on) return { p, end: end ?? 1 };
    let best = null;
    for (const one of lines) {
      const spot = crossing(start, d, one.a, minus(one.b, one.a));
      const off = spot && offSegment(one.a, one.b, spot) < 1 ? length(spot, p) : Infinity;
      if (off <= far * 4 + 1 && off < (best?.off ?? Infinity)) best = { p: spot, off, end: one.wall ? one.key : 'sides' };
    }
    return best ?? { p, end: 1 };
  });
  const [a, b] = ends.map(({ p }) => p);
  if ((b.x - a.x) * d.x + (b.y - a.y) * d.y < long) return null;
  const wall = straightFrom(line.wall, [a, b], ends.map(({ end }) => end));
  return insideRings(rings, wall.at) ? { ...walls, inner: [...older, wall, ...younger] } : null;
}

/** Where along a line each dividing wall touches or crosses it. */
function marksOn(line, laid, margin) {
  const long = length(line.a, line.b) || 1;
  const least = Math.min(0.4, margin / long);
  const marks = [0, 1];
  const e = minus(line.b, line.a);
  for (const other of laid) {
    if (other === line) continue;
    const f = minus(other.b, other.a);
    const det = e.x * f.y - e.y * f.x;
    if (Math.abs(det) < 1e-9) continue;
    const off = minus(other.a, line.a);
    const u = (off.x * f.y - off.y * f.x) / det;
    const t = (off.x * e.y - off.y * e.x) / det;
    const slack = 1 / (length(other.a, other.b) || 1);
    if (t >= -slack && t <= 1 + slack && u > least && u < 1 - least && !marks.some((one) => Math.abs(one - u) < least)) marks.push(u);
  }
  return marks.sort((x, y) => x - y);
}

/**
 * The walls of an outline as they stand: `laid` are the dividing walls with their two ends,
 * `pieces` every side and wall cut where another meets it. A piece has its `shape` as four
 * corners, and `band`, which goes a little further where the edge of the outline cuts it off.
 * Some have a `corner` that fills a bend.
 */
export function planOf({ rings, walls, height }, cell) {
  // Only old ones have none, until they are `renewed`.
  const { high = 0 } = walls;
  const sides = sidesOf(rings);
  const laid = lay(rings, sides, walls.inner);
  const pieces = [];
  const byLine = new Map();
  for (const line of [...sides, ...laid]) {
    const marks = marksOn(line, laid, walls.thick);
    const place = (t) => along(line.a, minus(line.b, line.a), t);
    const mine = marks.slice(1).map((to, n) => {
      const from = marks[n];
      const middle = (from + to) / 2;
      const own = line.own?.findLast((one) => !one.portal && one.from <= middle && one.to >= middle) ?? null;
      return { key: line.key, line, inner: Boolean(line.wall), lean: line.wall ? leanOf(line.wall, walls) : null, from, to, middle, a: place(from), b: place(to), thick: Math.max(own?.thick ?? walls.thick, cell * THINNEST), high: own?.high ?? high, gone: own?.gone ?? false, own };
    });
    byLine.set(line.key, mine);
    pieces.push(...mine);
  }
  const at = (key, t) => byLine.get(key)?.filter((piece) => piece.from <= t + 0.001 && piece.to >= t - 0.001) ?? [];
  const inward = inwardOf(rings);
  const bandOf = (piece) => (piece.inner ? bandOfInner(piece, at, cell) : bandOfSide(piece, { rings, side: walls.side, inward: inward[piece.line.r], at, cell }));
  for (const piece of pieces) {
    Object.assign(piece, bandOf(piece));
    const { line } = piece;
    /** A stretch of it, with the same as the piece has. */
    const part = (from, to) => {
      const [a, b] = [from, to].map((t) => along(line.a, minus(line.b, line.a), t));
      return { from, to, a, b, ...bandOf({ ...piece, from, to, a, b }) };
    };
    const open = portalsOf(line.own).filter((one) => one.from < piece.to && one.to > piece.from).sort((a, b) => a.from - b.from);
    piece.portals = open.map((one) => ({ ...part(Math.max(one.from, piece.from), Math.min(one.to, piece.to)), own: one }));
    // What still stands of it between them.
    piece.parts = [];
    let from = piece.from;
    for (const one of [...piece.portals, { from: piece.to, to: piece.to }]) {
      if (one.from > from + 1e-6) piece.parts.push(part(from, one.from));
      from = Math.max(from, one.to);
    }
  }
  fillCorners(laid, byLine);
  for (const piece of pieces) piece.top = upTo(height + piece.high);
  return { sides, laid, pieces, tops: new Map(), lift: upTo(height + high) - height };
}

/** How sharp a corner may be drawn to a point, in half thicknesses. Past it, it is cut off flat. */
const SHARPEST = 3;

/**
 * Where dividing walls meet in the open each stops at that point, which leaves a notch on the
 * outside of the bend. One of them gets it as `corner`, out to where their faces meet.
 */
function fillCorners(laid, byLine) {
  const tips = new Map();
  for (const line of laid) {
    for (const [k, p] of [line.a, line.b].entries()) {
      const on = k ? line.onB : line.onA;
      const key = typeof line.wall.ends[k] === 'number' ? `${line.key}/${k}` : on?.tip ? `${on.on.key}/${on.u}` : null;
      const piece = byLine.get(line.key).at(-k);
      if (key === null || piece.gone) continue;
      const far = minus(k ? line.a : line.b, p);
      const long = Math.hypot(far.x, far.y) || 1;
      const d = { x: far.x / long, y: far.y / long };
      // How far its two faces are from the point, seen from there.
      const [lo, hi] = facesOf(piece.lean, piece.thick);
      const [before, after] = k ? [hi, -lo] : [-lo, hi];
      tips.set(key, [...(tips.get(key) ?? []), { piece, p, d, before, after, turn: Math.atan2(d.y, d.x) }]);
    }
  }
  for (const walls of tips.values()) {
    if (walls.length < 2) continue;
    walls.sort((a, b) => a.turn - b.turn);
    // Only a gap of more than half a turn is not covered by the walls themselves.
    const n = walls.findIndex((one, i) => ((walls[(i + 1) % walls.length].turn - one.turn + 2 * Math.PI) % (2 * Math.PI)) > Math.PI + 0.01);
    if (n < 0) continue;
    const [one, two] = [walls[n], walls[(n + 1) % walls.length]];
    // With both on the inside of the bend there is no notch.
    if (!one.after && !two.before) continue;
    const from = { x: one.p.x - one.d.y * one.after, y: one.p.y + one.d.x * one.after };
    const to = { x: one.p.x + two.d.y * two.before, y: one.p.y - two.d.x * two.before };
    const det = one.d.x * two.d.y - one.d.y * two.d.x;
    const off = minus(to, from);
    const back = (off.x * two.d.y - off.y * two.d.x) / det;
    const point = along(from, one.d, back);
    const sharp = !(back <= 0) || length(point, one.p) > SHARPEST * Math.max(one.after, two.before);
    const corner = sharp ? [one.p, from, to] : [one.p, from, point, to];
    const piece = one.piece.high > two.piece.high ? one.piece : two.piece;
    piece.corner = areaOf(corner) > 0 ? corner : corner.reverse();
  }
}

/** Four corners round a piece, always the same way round so that two of them never cancel out. */
function boxOn({ a, b }, inward, s0, s1, lo, hi) {
  const long = length(a, b) || 1;
  const d = { x: (b.x - a.x) / long, y: (b.y - a.y) / long };
  const n = { x: -d.y * inward, y: d.x * inward };
  const corners = [[s0, lo], [long + s1, lo], [long + s1, hi], [s0, hi]].map(([t, o]) => ({ x: a.x + d.x * t + n.x * o, y: a.y + d.y * t + n.y * o }));
  return inward > 0 ? corners : corners.reverse();
}

function bandOfInner(piece, at, cell) {
  const { onA, onB, a, b } = piece.line;
  // As far as the other face of the wall it meets, so that two make a full corner; at the
  // outline further still, since its edge cuts it off.
  const far = (hit, shown, way) => {
    if (!hit || hit.tip) return 0;
    if (!hit.on.wall) return shown ? 0 : piece.thick + cell * 2;
    const { a: p, b: q } = hit.on;
    const from = Math.sign((b.x - a.x) * (p.y - q.y) + (b.y - a.y) * (q.x - p.x)) * way;
    return Math.min(...at(hit.on.key, hit.u).map((other) => {
      const [lo, hi] = facesOf(other.lean, other.thick);
      return other.gone ? 0 : from > 0 ? hi : -lo;
    }));
  };
  const box = (shown) => boxOn(piece, 1, piece.from === 0 ? -far(onA, shown, -1) : 0, piece.to === 1 ? far(onB, shown, 1) : 0, ...facesOf(piece.lean, piece.thick));
  return { shape: box(true), band: box(false) };
}

function bandOfSide(piece, { rings, side, inward, at, cell }) {
  const { thick, line: { r, i } } = piece;
  const ring = rings[r];
  const count = ring.length;
  const share = side === 'middle' ? 0.5 : 1;
  /** Round a corner as far as the wall there is thick, and hardly at all where it barely turns. */
  const past = (corner, other) => {
    if (!other || other.gone) return 0;
    const [a, b, c] = [ring[(corner + count - 1) % count], ring[corner], ring[(corner + 1) % count]];
    const turn = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
    return other.thick * share * Math.min(1.5, Math.tan(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) / 2));
  };
  const s0 = piece.from === 0 ? -past(i, at(`${r}.${(i + count - 1) % count}`, 1).at(-1)) : 0;
  const s1 = piece.to === 1 ? past((i + 1) % count, at(`${r}.${(i + 1) % count}`, 0)[0]) : 0;
  const [lo, hi] = side === 'inside' ? [0, thick] : side === 'outside' ? [-thick, 0] : [-thick / 2, thick / 2];
  const over = cell * 2;
  return { shape: boxOn(piece, inward, s0, s1, lo, hi), band: boxOn(piece, inward, s0, s1, side === 'inside' ? -over : lo, side === 'outside' ? over : hi) };
}

/**
 * Every wall on the floor beside it: `top` is how high it comes, `high` how far that is above the
 * floor. Between two rooms it is the higher floor that counts. The plan gets `tops` for the points of
 * the outline and the ends of walls, and `lift` for anywhere else.
 */
function standOnFloors({ walls, height }, plan, rooms, reach) {
  const floorOf = (room) => room.floor ?? height;
  for (const piece of plan.pieces) {
    const { a, b, shape } = piece;
    const long = length(a, b) || 1;
    const n = { x: -(b.y - a.y) / long, y: (b.x - a.x) / long };
    const across = shape.map((p) => (p.x - a.x) * n.x + (p.y - a.y) * n.y);
    const beside = [Math.min(...across) - reach, Math.max(...across) + reach].flatMap((off) => [0.2, 0.5, 0.8].map((t) => rooms.at({ x: a.x + (b.x - a.x) * t + n.x * off, y: a.y + (b.y - a.y) * t + n.y * off })));
    const all = beside.filter(Boolean).map(floorOf);
    piece.top = upTo(piece.high + (all.length ? Math.max(...all) : height));
    for (const p of [piece.from === 0 && piece.line.a, piece.to === 1 && piece.line.b]) if (p) plan.tops.set(p, Math.max(plan.tops.get(p) ?? 0, piece.top));
  }
  const largest = largestOf(rooms.list);
  plan.lift = upTo(walls.high + (largest ? floorOf(largest) : height)) - height;
}
const upTo = (value) => Math.min(TOP, Math.max(0, value));
export const largestOf = (rooms) => rooms.reduce((most, room) => (room.size > (most?.size ?? 0) ? room : most), null);

/** How high an outline with walls comes, at one of its points or the ends of its walls when that is given. */
export const topOf = ({ height, plan }, p) => plan?.tops.get(p) ?? height + (plan?.lift ?? 0);

/** How far the walls stand outside the outline. */
export const reachOut = ({ walls }, { pieces }) => (walls.side === 'inside' ? 0 : pieces.reduce((most, piece) => Math.max(most, piece.inner ? 0 : piece.thick * 1.5), 0));

// --- on the grid ----------------------------------------------------------------------

/**
 * The walls and floors as heights for one box of the grid.
 * @param {Float32Array} whole How much of each point is inside the outline.
 * @returns {{cover: Float32Array, wall: Object, floor: Object, rooms: Function}} `wall` and
 *   `floor` each have a `cover` and a `value`, a height already multiplied by that cover, as
 *   paint has it (field.js). `cover` is the two together, and `rooms()` the rooms between the walls.
 */
export function heightsOfWalls(area, plan, { cols, rows, map, cell }, box, whole) {
  const { walls } = area;
  const [width, height] = [box.right - box.left + 1, box.bottom - box.top + 1];
  const [sx, sy] = [(cols - 1) / map.width, (rows - 1) / map.height];
  const size = { width, height, box, sx, sy };
  let { cover, value } = raster(walls, plan, whole, size);
  // For the rooms a portal is as good as a wall, or a whole dungeon would be one room.
  const isOpen = plan.pieces.some((piece) => piece.portals.length && !piece.gone);
  const shut = isOpen ? raster(walls, plan, whole, size, true).cover : cover;
  let made = null;
  const rooms = () => (made ??= roomsOf(walls, shut, whole, size));
  if (walls.floors.length) {
    // Where the walls are says what the rooms are, and their floors how high the walls come.
    standOnFloors(area, plan, rooms(), cell * 1.5);
    ({ cover, value } = raster(walls, plan, whole, size));
  }
  const floor = layFloors(rooms(), { wall: cover, whole, width, height: area.height, isOpen });
  return { cover: cover.map((strength, i) => 1 - (1 - strength) * (1 - floor.cover[i])), wall: { cover, value }, floor, rooms };
}

/** The walls drawn on the grid: how much of each point they cover, and how high they come there. `shut` is with the portals filled in. */
function raster(walls, plan, whole, { width, height, box, sx, sy }, shut = false) {
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  const cover = new Float32Array(width * height);
  const value = new Float32Array(width * height);
  const standing = plan.pieces.filter((piece) => !piece.gone);
  // The lowest first, so that where two overlap the higher one shows.
  for (const high of [...new Set(standing.map((piece) => piece.top))].sort((a, b) => a - b)) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    ctx.setTransform(sx, 0, 0, sy, 0.5 - box.left, 0.5 - box.top);
    // The outline's own walls in one colour and the others in another, to be read apart.
    ctx.globalCompositeOperation = 'lighter';
    for (const [inner, colour] of [[false, '#f00'], [true, '#00f']]) {
      ctx.beginPath();
      for (const piece of standing) {
        if (piece.inner !== inner || piece.top !== high) continue;
        for (const shape of [...(shut ? [piece] : piece.parts).map(({ band }) => band), piece.corner ?? []]) {
          shape.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
          ctx.closePath();
        }
      }
      ctx.fillStyle = colour;
      ctx.fill();
    }
    const { data } = ctx.getImageData(0, 0, width, height);
    for (let i = 0; i < cover.length; i += 1) {
      if (data[i * 4] === 0 && data[i * 4 + 2] === 0) continue;
      const within = whole[i];
      const side = data[i * 4] / 255;
      const inner = Math.min(data[i * 4 + 2] / 255, within);
      const strength = walls.side === 'outside' ? Math.min(1, Math.min(side, 1 - within) + inner) : Math.max(walls.side === 'middle' ? side : Math.min(side, within), inner);
      cover[i] += (1 - cover[i]) * strength;
      value[i] += (high - value[i]) * strength;
    }
  }
  return { cover, value };
}

/** Every room: the points that can be reached from each other without crossing a wall. */
function roomsOf(walls, wall, whole, { width, height, box, sx, sy }) {
  const label = new Int32Array(width * height);
  const list = [];
  let todo = [];
  let id = 0;
  const visit = (next) => {
    if (label[next] || whole[next] < 0.5 || wall[next] >= 0.5) return;
    label[next] = id;
    todo.push(next);
  };
  for (let start = 0; start < label.length; start += 1) {
    if (label[start] || whole[start] < 0.5 || wall[start] >= 0.5) continue;
    id = list.length + 1;
    todo = [start];
    label[start] = id;
    let [size, x, y] = [0, 0, 0];
    while (todo.length) {
      const i = todo.pop();
      const col = i % width;
      size += 1;
      x += col;
      y += (i - col) / width;
      if (col > 0) visit(i - 1);
      if (col < width - 1) visit(i + 1);
      if (i >= width) visit(i - width);
      if (i + width < label.length) visit(i + width);
    }
    list.push({ id, size, x: x / size, y: y / size, off: Infinity, floor: null, open: false, link: null });
  }
  // The middle of a room that bends can be outside it, so the nearest place that is in it.
  for (let i = 0; i < label.length; i += 1) {
    if (!label[i]) continue;
    const room = list[label[i] - 1];
    const off = ((i % width) - room.x) ** 2 + (Math.floor(i / width) - room.y) ** 2;
    if (off < room.off) Object.assign(room, { off, near: i });
  }
  const toMap = (i) => ({ x: (box.left + (i % width)) / sx, y: (box.top + Math.floor(i / width)) / sy });
  const at = (p) => {
    const [col, row] = [Math.round(p.x * sx) - box.left, Math.round(p.y * sy) - box.top];
    return col < 0 || row < 0 || col >= width || row >= height ? null : list[label[row * width + col] - 1] ?? null;
  };
  for (const room of list) room.middle = toMap(room.near);
  /** The same, or the nearest room when a wall stands there now. */
  const nearest = (p) => {
    for (let ring = 0; ring <= LOST; ring += 1) {
      for (let turn = 0; turn < (ring ? 16 : 1); turn += 1) {
        const found = at({ x: p.x + (Math.cos((turn * Math.PI) / 8) * ring) / sx, y: p.y + (Math.sin((turn * Math.PI) / 8) * ring) / sy });
        if (found) return found;
      }
    }
    return null;
  };
  for (const floor of walls.floors) {
    const room = nearest(floor);
    if (room) Object.assign(room, { floor: floor.height, open: floor.open === true, link: floor.link ?? null });
  }
  for (const { x, y, name } of walls.names ?? []) {
    const room = at({ x, y });
    if (room) room.name = name;
  }
  return {
    list,
    label,
    at,
    /** Where on the grid `label` is. */
    box,
  };
}

/** The rooms with the portals between them, each half with the room that is nearest. */
function grown(rooms, { wall, whole, width }) {
  const label = rooms.slice();
  let edge = [];
  for (let i = 0; i < label.length; i += 1) if (label[i]) edge.push(i);
  while (edge.length) {
    const next = [];
    for (const i of edge) {
      const col = i % width;
      for (const to of [col > 0 && i - 1, col < width - 1 && i + 1, i - width, i + width]) {
        if (to === false || to < 0 || to >= label.length || label[to] || whole[to] === 0 || wall[to] >= 0.5) continue;
        label[to] = label[i];
        next.push(to);
      }
    }
    edge = next;
  }
  return label;
}

/** Under the walls, so the foot of one stands on the floor beside it. */
function layFloors({ list, label: rooms }, { wall, whole, width, height, isOpen }) {
  const label = isOpen ? grown(rooms, { wall, whole, width }) : rooms;
  const [cover, value] = [new Float32Array(wall.length), new Float32Array(wall.length)];
  for (let i = 0; i < label.length; i += 1) {
    if (whole[i] === 0 || wall[i] === 1) continue;
    let id = label[i];
    // The edge of a wall is in no room, and takes after the room it is the edge of.
    if (!id) for (const by of [1, -1, width, -width, width + 1, width - 1, -width + 1, -width - 1]) if ((id = label[i + by] ?? 0)) break;
    if (!id || list[id - 1].open) continue;
    value[i] = (list[id - 1].floor ?? height) * whole[i];
    cover[i] = whole[i];
  }
  return { cover, value };
}

// --- changing them ----------------------------------------------------------------------

/**
 * What pieces have of their own, changed. Null takes all of it away again.
 * @returns {{rings: Object[][], walls: Object}}
 */
export function setPieces({ rings, walls }, pieces, patch) {
  const lines = new Map();
  for (const piece of pieces) {
    const own = (lines.get(piece.key) ?? piece.line.own ?? []).filter((one) => one.portal || !(one.from >= piece.from - 0.01 && one.to <= piece.to + 0.01));
    const next = { ...piece.own, ...patch, from: piece.from, to: piece.to };
    // A number set by hand has no variable any more.
    for (const key of ['thick', 'high']) if (patch && key in patch && !patch[`${key}Link`]) delete next[`${key}Link`];
    if (!next.gone) delete next.gone;
    if (patch && ['thick', 'high', 'gone'].some((key) => key in next)) own.push(next);
    lines.set(piece.key, own);
  }
  return {
    rings: rings.map((ring, r) => ring.map((p, i) => (lines.has(`${r}.${i}`) ? withOwn(p, lines.get(`${r}.${i}`)) : p))),
    walls: { ...walls, inner: walls.inner.map((wall) => (lines.has(wall.id) ? { ...wall, own: lines.get(wall.id) } : wall)) },
  };
}

export const portalsOf = (own) => (own ?? []).filter((one) => one.portal);

/** Other portals for one wall. @param {Object} line It, as in `plan.sides` and `plan.laid`. */
export function setPortals({ rings, walls }, line, portals) {
  const own = [...(line.own ?? []).filter((one) => !one.portal), ...portals];
  return {
    rings: line.wall ? rings : rings.map((ring, r) => (r === line.r ? ring.with(line.i, withOwn(ring[line.i], own)) : ring)),
    walls: line.wall ? { ...walls, inner: walls.inner.map((wall) => (wall.id === line.key ? { ...wall, own } : wall)) } : walls,
  };
}

/** After walls got longer, shorter or moved: their portals where they were on the map, or as near to it as they can be. */
export function portalsKept(old, next) {
  const linesOf = ({ rings, walls }) => {
    const sides = sidesOf(rings);
    return [...sides, ...lay(rings, sides, walls.inner)];
  };
  if (![...old.rings.flat(), ...old.walls.inner].some((one) => portalsOf(one.own).length)) return next;
  const now = new Map(linesOf(next).map((line) => [line.key, line]));
  for (const was of linesOf(old)) {
    const line = now.get(was.key);
    const portals = portalsOf(was.own);
    if (!line || !portals.length || (length(was.a, line.a) < 1e-6 && length(was.b, line.b) < 1e-6)) continue;
    const [e, long, before] = [minus(line.b, line.a), length(line.a, line.b) || 1, length(was.a, was.b)];
    next = setPortals(next, line, portals.map((one) => {
      const middle = minus(along(was.a, minus(was.b, was.a), (one.from + one.to) / 2), line.a);
      const wide = Math.min(1, ((one.to - one.from) * before) / long);
      const from = Math.min(1 - wide, Math.max(0, (middle.x * e.x + middle.y * e.y) / long ** 2 - wide / 2));
      return { ...one, from, to: from + wide };
    }));
  }
  return next;
}

/** Without the dividing walls that have nothing left of them, unless another one leans on them. */
export function withoutEmpty(area, cell) {
  const { laid, pieces } = planOf(area, cell);
  const held = new Set(laid.flatMap(({ wall, onA, onB }) => [onA?.on.key, onB?.on.key, ...wall.ends.map((end) => end?.wall)]));
  return { ...area.walls, inner: area.walls.inner.filter((wall) => held.has(wall.id) || pieces.some((piece) => piece.key === wall.id && !piece.gone)) };
}

/** What a room is called, or no name with an empty one. */
export function setName(walls, rooms, room, name) {
  const { names: old = [], ...rest } = walls;
  const names = [...old.filter((one) => rooms.at(one) !== room), ...(name ? [{ ...room.middle, name }] : [])];
  return names.length ? { ...rest, names } : rest;
}

/** Another floor for some of the rooms, or with null the outline's own. */
export function setFloor(walls, rooms, some, height, { link = null, open = false } = {}) {
  const floors = walls.floors.filter((floor) => !some.includes(rooms.at(floor)));
  return { ...walls, floors: height === null ? floors : [...floors, ...some.map(({ middle }) => ({ ...middle, height, ...(link && { link }), ...(open && { open }) }))] };
}

/**
 * After walls changed: a room that was cut in two has its floor in both halves, and a floor
 * whose place now has a wall on it gets one in the open, or it could go to either side.
 */
export function keepFloors(old, before, after) {
  // A name with a wall on it now goes to what is left of its room.
  const names = old.names?.map((one) => {
    if (after.at(one) || !before.at(one)) return one;
    const left = after.list.filter((room) => before.at(room.middle) === before.at(one)).sort((a, b) => b.size - a.size)[0];
    return left ? { ...one, ...left.middle } : one;
  });
  const walls = names?.some((one, i) => one !== old.names[i]) ? { ...old, names } : old;
  if (!walls.floors.length) return walls;
  const floors = after.list.filter((room) => room.size > 4).map((room) => {
    const { floor: height = null, link, open } = (room.floor === null ? before.at(room.middle) : room) ?? {};
    return height !== null && (walls.floors.findLast((floor) => after.at(floor) === room && floor.height === height) ?? { ...room.middle, height, ...(link && { link }), ...(open && { open }) });
  }).filter(Boolean);
  return floors.length === walls.floors.length && floors.every((floor) => walls.floors.includes(floor)) ? walls : { ...walls, floors };
}

/** Moved along with their outline. */
export const movedWalls = (walls, dx, dy) => walls && {
  ...walls,
  inner: walls.inner.map((wall) => ({ ...wall, at: { x: wall.at.x + dx, y: wall.at.y + dy } })),
  floors: walls.floors.map((floor) => ({ ...floor, x: floor.x + dx, y: floor.y + dy })),
  ...(walls.names && { names: walls.names.map((one) => ({ ...one, x: one.x + dx, y: one.y + dy })) }),
};

/** Everything special about pieces and floors changed at once. */
const withEach = ({ rings, walls }, ofOwn, ofFloor) => ({
  rings: rings.map((ring) => ring.map((p) => (p.own ? { ...p, own: p.own.map(ofOwn) } : p))),
  walls: { ...walls, inner: walls.inner.map((wall) => ({ ...wall, own: wall.own.map(ofOwn) })), floors: walls.floors.map(ofFloor) },
});

const height = (value) => Math.round(Math.min(TOP, Math.max(0, value)) * 100) / 100;
/**
 * An outline that goes up as a whole takes the floors of its rooms along. Its walls count from those.
 * @param {boolean} linked Whether those from a variable stay that, so much further off.
 */
export function raised({ rings, walls }, by, linked = false) {
  if (!walls) return {};
  return { rings, walls: { ...walls, floors: walls.floors.map((floor) => {
    const next = { ...floor, height: height(floor.height + by) };
    if (linked && floor.link) next.link = { ...floor.link, offset: Number((floor.link.offset + next.height - floor.height).toFixed(2)) };
    return next;
  }) } };
}

/** Walls from before they had a height of their own: then the height of the outline was theirs. */
export const isOld = (area) => Boolean(area.walls) && area.walls.high === undefined;
/**
 * Those, made to look the same with the height of the outline as its floor. It gets the floor of
 * its largest room. They counted from `base`, or from the bottom of the map without one.
 * @param {number} ground What it stands on, which a room without a floor showed.
 */
export function renewed(area, ground) {
  const { base, ...walls } = area.walls;
  const rooms = area.plan?.rooms().list.filter((room) => room.size > 4) ?? [];
  const main = largestOf(rooms.filter((room) => room.floor !== null));
  const floor = main?.floor ?? ground;
  const from = walls.floors.length ? base ?? floor : base ?? ground;
  const lower = (one, key, link) => (key in one ? { ...one, [key]: height(one[key] - from), ...(one[link] && { [link]: less(one[link], from) }) } : one);
  const less = (link, by) => ({ ...link, offset: Number((link.offset - by).toFixed(2)) });
  const same = (room) => room.floor === floor && (room.link?.id ?? null) === (main?.link?.id ?? null);
  const floors = rooms.filter((room) => !same(room)).map(({ middle, floor: own, link }) => ({ ...middle, height: own ?? base ?? ground, ...(link && { link }), ...(own === null && { open: true }) }));
  const { height: wasLinked, ...links } = area.links;
  return {
    ...withEach({ rings: area.rings, walls: { ...walls, high: height(area.height - from), floors } }, (one) => lower(one, 'high', 'highLink'), (one) => one),
    outer: area.outer, inward: area.inward, height: floor,
    links: { ...links, ...(main?.link && { height: main.link }), ...(wasLinked && { wallHigh: less(wasLinked, from) }) },
  };
}

/** Every number here that came from a variable, as the setting it is, its value and its link. */
export function linkedIn({ rings, walls }) {
  if (!walls) return [];
  const own = [...rings.flat(), ...walls.inner].flatMap((one) => one.own ?? []);
  return [
    ...own.flatMap((one) => [['pieceThick', one.thick, one.thickLink], ['pieceHigh', one.high, one.highLink]]),
    ...walls.floors.map((floor) => ['floor', floor.height, floor.link]),
  ].filter(([, value, link]) => link && value !== undefined);
}

/** Those numbers changed. @param {(key: string, value: number, link: Object) => number} to */
export function relinked(area, to) {
  const own = (one) => ({ ...one, ...(one.thickLink && 'thick' in one && { thick: to('pieceThick', one.thick, one.thickLink) }), ...(one.highLink && 'high' in one && { high: to('pieceHigh', one.high, one.highLink) }) });
  return withEach(area, own, (floor) => (floor.link ? { ...floor, height: to('floor', floor.height, floor.link) } : floor));
}

/** For a picture of another size. */
export function stretchedWalls(walls, kx, ky) {
  if (!walls) return walls;
  const thicker = (own) => own.map((one) => ('thick' in one ? { ...one, thick: one.thick * kx } : one));
  return {
    ...walls,
    thick: walls.thick * kx,
    inner: walls.inner.map((wall) => {
      const long = Math.hypot(wall.d.x * kx, wall.d.y * ky);
      return { ...wall, at: { x: wall.at.x * kx, y: wall.at.y * ky }, d: { x: (wall.d.x * kx) / long, y: (wall.d.y * ky) / long }, ends: wall.ends.map((end) => (typeof end === 'number' ? end * long : end)), own: thicker(wall.own) };
    }),
    floors: walls.floors.map((floor) => ({ ...floor, x: floor.x * kx, y: floor.y * ky })),
    ...(walls.names && { names: walls.names.map((one) => ({ ...one, x: one.x * kx, y: one.y * ky })) }),
  };
}

// --- from a file --------------------------------------------------------------------------

/** The longest name of a room. */
export const NAME = 40;

const isPoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const within = (value, { min, max }) => Math.min(max, Math.max(min, value));

/** A link from a file, or null. At first it was only the variable's id. */
export function readLink(raw) {
  const { id, offset } = typeof raw === 'string' ? { id: raw } : raw ?? {};
  return typeof id === 'string' ? { id, offset: Number.isFinite(offset) ? offset : 0 } : null;
}
const maybe = (key, raw) => {
  const link = readLink(raw);
  return link && { [key]: link };
};

function readOwn(raw) {
  return (Array.isArray(raw) ? raw : []).filter((one) => Number.isFinite(one?.from) && Number.isFinite(one.to) && one.from < one.to).map(({ from, to, thick, high, gone, portal, thickLink, highLink }) => ({
    from: within(from, { min: 0, max: 1 }),
    to: within(to, { min: 0, max: 1 }),
    ...(portal === true && { portal }),
    ...(Number.isFinite(thick) && { thick: within(thick, THICK), ...maybe('thickLink', thickLink) }),
    ...(Number.isFinite(high) && { high: height(high), ...maybe('highLink', highLink) }),
    ...(gone === true && { gone }),
  }));
}

export const readPoint = ({ x, y, own, id }) => withOwn({ x, y, ...(typeof id === 'string' && { id }) }, readOwn(own));

export function readWalls(raw) {
  if (!raw || !Number.isFinite(raw.thick)) return null;
  const names = (Array.isArray(raw.names) ? raw.names : []).filter((one) => isPoint(one) && typeof one.name === 'string' && one.name.trim()).map(({ x, y, name }) => ({ x, y, name: name.trim().slice(0, NAME) }));
  const inner = [];
  for (const wall of Array.isArray(raw.inner) ? raw.inner : []) {
    if (typeof wall?.id !== 'string' || !isPoint(wall.at) || !isPoint(wall.d) || !(Math.hypot(wall.d.x, wall.d.y) > 0)) continue;
    const long = Math.hypot(wall.d.x, wall.d.y);
    const ends = [0, 1].map((n) => wall.ends?.[n]).map((end) => {
      const known = (id) => inner.some((one) => one.id === id);
      if (Number.isFinite(end) || known(end)) return end;
      if (typeof end?.corner === 'string') return { corner: end.corner };
      return known(end?.wall) ? { wall: end.wall, n: end.n ? 1 : 0 } : 'sides';
    });
    inner.push({ id: wall.id, at: { x: wall.at.x, y: wall.at.y }, d: { x: wall.d.x / long, y: wall.d.y / long }, ends, own: readOwn(wall.own), ...((wall.lean === 1 || wall.lean === -1) && { lean: wall.lean, ...(WALL_SIDES.some(([id]) => id === wall.side) && { side: wall.side }) }) });
  }
  return {
    on: raw.on === true,
    side: WALL_SIDES.some(([id]) => id === raw.side) ? raw.side : 'inside',
    thick: within(raw.thick, THICK),
    ...(Number.isFinite(raw.high) ? { high: height(raw.high) } : Number.isFinite(raw.base) && { base: height(raw.base) }),
    inner,
    floors: (Array.isArray(raw.floors) ? raw.floors : []).filter((floor) => isPoint(floor) && Number.isFinite(floor.height)).map((floor) => ({ x: floor.x, y: floor.y, height: height(floor.height), ...maybe('link', floor.link), ...(floor.open === true && { open: true }) })),
    ...(names.length && { names }),
  };
}

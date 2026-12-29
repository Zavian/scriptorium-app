/**
 * triangulate.js -- a polygon with holes, as triangles (ear clipping).
 *
 * NO POINT IS EVER ADDED OR DROPPED, including ones in the middle of a straight
 * edge: the walls and slopes beside this surface share them, and a missing one would
 * open a hairline crack.
 *
 * @param {Array<Array<{x: number, y: number}>>} rings The outline, then its holes.
 * @returns {Array<[number, number, number]>} Indices into `rings.flat()`, each
 *   triangle with a positive `signedArea` (model/shape.js).
 */

import { signedArea } from '../model/shape.js';

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const same = (a, b) => a.x === b.x && a.y === b.y;

export function triangulate(rings) {
  const points = rings.flat();
  let start = 0;
  const loops = rings.map((ring, i) => {
    const loop = ring.map((_, at) => start + at);
    start += ring.length;
    return signedArea(ring) > 0 === (i === 0) ? loop : loop.reverse();
  });
  let loop = loops[0];
  // Rightmost hole first, each joined to the outline by a two-way bridge.
  const right = (hole) => hole.reduce((best, i) => (points[i].x > points[best].x ? i : best));
  for (const hole of loops.slice(1).sort((a, b) => points[right(b)].x - points[right(a)].x)) loop = bridge(points, loop, hole, right(hole));
  return clip(points, loop);
}

function bridge(points, loop, hole, from) {
  const p = points[from];
  // The nearest outline corner the hole's rightmost point can see.
  const order = loop.map((_, at) => at).sort((a, b) => distance(points[loop[a]], p) - distance(points[loop[b]], p));
  const at = order.find((k) => sees(points, loop, hole, from, k)) ?? order[0];
  const turn = hole.indexOf(from);
  return [...loop.slice(0, at + 1), ...hole.slice(turn), ...hole.slice(0, turn + 1), ...loop.slice(at)];
}

const distance = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

function sees(points, loop, hole, from, at) {
  const p = points[from];
  const q = points[loop[at]];
  // Into the polygon at q, not out of the back of its corner.
  if (!inCorner(points[loop[(at + loop.length - 1) % loop.length]], q, points[loop[(at + 1) % loop.length]], p)) return false;
  for (const ring of [loop, hole]) {
    for (let i = 0; i < ring.length; i += 1) {
      const a = points[ring[i]];
      const b = points[ring[(i + 1) % ring.length]];
      if (same(a, p) || same(b, p) || same(a, q) || same(b, q)) continue;
      if (cross(p, q, a) * cross(p, q, b) <= 0 && cross(a, b, p) * cross(a, b, q) <= 0) return false;
    }
  }
  return true;
}

function inCorner(before, at, after, p) {
  const convex = cross(before, at, after) >= 0;
  const left = cross(before, at, p) > 0;
  const right = cross(at, after, p) > 0;
  return convex ? left && right : left || right;
}

function clip(points, loop) {
  const triangles = [];
  const next = loop.map((_, i) => (i + 1) % loop.length);
  const prev = loop.map((_, i) => (i + loop.length - 1) % loop.length);
  let left = loop.length;
  let at = 0;
  let misses = 0;
  while (left > 2) {
    const [a, b, c] = [points[loop[prev[at]]], points[loop[at]], points[loop[next[at]]]];
    const area = cross(a, b, c);
    // After a full lap without an ear the outline crosses itself or only straight
    // points are left: cut anyway rather than hang, and skip what has no area.
    const forced = misses > left;
    if (forced || (area > 1e-9 && !blocked(points, loop, next, at, prev[at], a, b, c))) {
      if (area > 1e-9) triangles.push([loop[prev[at]], loop[at], loop[next[at]]]);
      next[prev[at]] = next[at];
      prev[next[at]] = prev[at];
      left -= 1;
      misses = 0;
      // Skipping one after a cut spreads the ears round instead of making a fan of slivers.
      at = next[next[at]];
    } else {
      at = next[at];
      misses += 1;
    }
  }
  return triangles;
}

function blocked(points, loop, next, at, last, a, b, c) {
  for (let i = next[next[at]]; i !== last; i = next[i]) {
    const p = points[loop[i]];
    if (same(p, a) || same(p, b) || same(p, c)) continue;
    if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) return true;
  }
  return false;
}

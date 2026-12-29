/**
 * holes.js -- holes in a layer, and where to cut them so Tabletop Simulator
 * shows them (2026-10-08, diorama stage 6, CLAUDE.md decision 47).
 *
 * THE CONSTRAINT (docs/diorama-maker.md, "How Tabletop Simulator consumes the
 * output", 1): a Custom Token is cut from the OUTER silhouette of its image only.
 * A donut arrives in game as a disc. So a layer with a hole -- a wall round a
 * courtyard, a rim round a pit -- has to be exported as several pieces, none
 * with a hole, that reassemble into exactly the holed shape.
 *
 * THE CUT. Each hole is crossed by one straight CHORD through it, running from
 * the outer boundary on one side to the outer boundary on the other. That opens
 * the hole on both sides, so every piece the chords leave is hole-free -- the
 * hole becomes a notch in two pieces instead of a hole in one. Several holes get
 * a chord each; a chord that crosses another hole on its way simply passes
 * through it, which opens that one too.
 *
 * WHERE THE CHORD GOES is the design doc's two heuristics, scored together:
 *   1. a seam UNDER A HIGHER LAYER is hidden in game, so it costs almost nothing;
 *   2. otherwise the SHORTEST seam is the least conspicuous.
 * So the cost of an angle is the seam length NOT covered by any layer above this
 * one, plus a tenth of the covered length (to break ties towards short ones),
 * tried every 3 degrees. The doc is explicit that this is "a heuristic producing
 * a suggestion, not a solved problem" and that the user must see the cut and be
 * able to move it -- so the angle can be overridden per hole
 * (`shape.seamAngles[i]`), and the renderer draws the cut on the selected layer.
 *
 * Geometry is in IMAGE space throughout, like everything in this workspace
 * (decision 20): one unit is one map pixel.
 */

import { pointInPolygon, polygonBounds, signedArea } from './shape.js';

const ANGLE_STEP = 3;
const COVER_SAMPLE_PX = 4;
const COVERED_WEIGHT = 0.1;

/**
 * Can `hole` be cut out of `shape`? Every vertex must be strictly inside the
 * outer ring and outside the other holes, and no edge may cross the outer ring
 * or another hole. Refused with a sentence, never repaired: a hole poking out of
 * its layer has no meaning the exporter could honour.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function validateHole(shape, hole) {
  if (!Array.isArray(hole) || hole.length < 3) return { ok: false, reason: 'A hole needs at least three points.' };
  if (Math.abs(signedArea(hole)) < 16) return { ok: false, reason: 'That hole is too small to export.' };
  if (!hole.every((point) => pointInPolygon(point, shape.points))) {
    return { ok: false, reason: 'A hole has to be entirely inside the layer it is cut from.' };
  }
  if (ringsCross(hole, shape.points)) return { ok: false, reason: 'The hole crosses the layer’s own edge.' };
  for (const other of shape.holes ?? []) {
    if (hole.some((point) => pointInPolygon(point, other)) || other.some((point) => pointInPolygon(point, hole)) || ringsCross(hole, other)) {
      return { ok: false, reason: 'Holes in one layer cannot overlap.' };
    }
  }
  return { ok: true };
}

/** Why the holes of `shape` do not fit it, or null when they all do. */
export function holesProblem(shape) {
  const holes = shape.holes ?? [];
  for (let i = 0; i < holes.length; i += 1) {
    const verdict = validateHole({ points: shape.points, holes: holes.filter((_, other) => other !== i) }, holes[i]);
    if (!verdict.ok) return verdict.reason;
  }
  return null;
}

/**
 * The chord for every hole of `shape`: its angle (chosen or overridden) and the
 * seam segments it produces.
 *
 * @param {Object} shape `{points, holes, seamAngles}`
 * @param {Array<Object>} covers Layers above this one; a seam under them is hidden.
 * @returns {Array<{hole: number, angle: number, auto: boolean, segments: Array<[{x,y},{x,y}]>,
 *                  length: number, covered: number}>}
 */
export function chooseSeams(shape, covers = []) {
  const holes = shape.holes ?? [];
  return holes.map((hole, index) => {
    const manual = shape.seamAngles?.[index];
    if (Number.isFinite(manual)) {
      return { hole: index, angle: normaliseAngle(manual), auto: false, ...seamAt(shape, index, manual, covers) };
    }
    let best = null;
    for (let angle = 0; angle < 180; angle += ANGLE_STEP) {
      const candidate = seamAt(shape, index, angle, covers);
      if (!candidate.segments.length) continue;
      const cost = candidate.length - candidate.covered + COVERED_WEIGHT * candidate.covered;
      if (!best || cost < best.cost) best = { cost, angle, ...candidate };
    }
    if (!best) return { hole: index, angle: 0, auto: true, segments: [], length: 0, covered: 0 };
    const { cost, ...rest } = best;
    return { hole: index, auto: true, ...rest };
  });
}

/**
 * The seam segments for hole `index` at `angle` degrees: the parts of the chord
 * through the hole's centre that lie inside the layer and outside its holes.
 */
function seamAt(shape, index, angle, covers) {
  const hole = shape.holes[index];
  const centre = interiorPoint(hole);
  // A hair off the requested angle, always. A chord aimed EXACTLY through a
  // vertex (a 45-degree cut through a square's corners) lands on the shared end of
  // two edges, and floating point can count that crossing on neither -- the ray
  // then "never leaves" the hole and the cut silently vanishes. 0.0001 rad is a
  // tenth of a pixel over a 1000 px chord, and makes every crossing a clean one.
  const rad = (angle * Math.PI) / 180 + 1e-4;
  const direction = { x: Math.cos(rad), y: Math.sin(rad) };
  const segments = [];
  for (const sign of [1, -1]) {
    const d = { x: direction.x * sign, y: direction.y * sign };
    const piece = rayToOuter(shape, centre, d);
    if (!piece) return { segments: [], length: 0, covered: 0 };
    segments.push(...piece);
  }
  let length = 0;
  let covered = 0;
  for (const [a, b] of segments) {
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    length += span;
    covered += span * coveredFraction(a, b, covers);
  }
  return { segments, length, covered };
}

/**
 * From a point inside a hole, along `d`, out to the FIRST crossing of the outer
 * ring. Returns the solid stretches on the way -- inside the layer, outside every
 * hole -- or null when the ray never meets the outer ring (it always should).
 */
function rayToOuter(shape, from, d) {
  const outerHits = rayHits(from, d, shape.points);
  if (outerHits.length === 0) return null;
  const tOuter = outerHits[0];
  // Every boundary crossing before the outer one, in order: each toggles between
  // "in a hole" and "in solid layer". The ray starts inside a hole.
  const crossings = [];
  for (const hole of shape.holes) for (const t of rayHits(from, d, hole)) if (t < tOuter) crossings.push(t);
  crossings.sort((a, b) => a - b);
  const at = (t) => ({ x: from.x + d.x * t, y: from.y + d.y * t });
  const segments = [];
  let inHole = true;
  let solidFrom = null;
  for (const t of crossings) {
    if (inHole) solidFrom = t;
    else segments.push([at(solidFrom), at(t)]);
    inHole = !inHole;
  }
  if (!inHole) segments.push([at(solidFrom), at(tOuter)]);
  return segments;
}

/** Parameters t > 0 at which the ray from `p` along `d` crosses `ring`, ascending. */
function rayHits(p, d, ring) {
  const hits = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denominator = d.x * ey - d.y * ex;
    if (Math.abs(denominator) < 1e-12) continue;
    const t = ((a.x - p.x) * ey - (a.y - p.y) * ex) / denominator;
    const u = ((a.x - p.x) * d.y - (a.y - p.y) * d.x) / denominator;
    if (t > 1e-9 && u >= 0 && u < 1) hits.push(t);
  }
  return hits.sort((x, y) => x - y);
}

/** How much of the segment a..b lies under any of `covers`, sampled every few px. */
function coveredFraction(a, b, covers) {
  if (covers.length === 0) return 0;
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const samples = Math.max(2, Math.ceil(span / COVER_SAMPLE_PX));
  let inside = 0;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const point = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    if (covers.some((cover) => pointInShape(point, cover))) inside += 1;
  }
  return inside / (samples + 1);
}

/** Inside the outer ring and outside every hole -- what "on this layer" means. */
export function pointInShape(point, shape) {
  if (!pointInPolygon(point, shape.points)) return false;
  return !(shape.holes ?? []).some((hole) => pointInPolygon(point, hole));
}

/**
 * A point guaranteed to be inside `ring`: its centroid when that is inside (any
 * convex hole), otherwise the middle of the widest horizontal chord through the
 * ring's vertical centre -- a concave hole's centroid can lie outside it.
 */
export function interiorPoint(ring) {
  let x = 0;
  let y = 0;
  for (const point of ring) {
    x += point.x;
    y += point.y;
  }
  const centroid = { x: x / ring.length, y: y / ring.length };
  if (pointInPolygon(centroid, ring)) return centroid;
  const bounds = polygonBounds(ring);
  const yMid = bounds.y + bounds.height / 2;
  const xs = rayHits({ x: bounds.x - 1, y: yMid }, { x: 1, y: 0 }, ring).map((t) => bounds.x - 1 + t);
  let best = centroid;
  let widest = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > widest) {
      widest = xs[i + 1] - xs[i];
      best = { x: (xs[i] + xs[i + 1]) / 2, y: yMid };
    }
  }
  return best;
}

function normaliseAngle(angle) {
  return ((angle % 180) + 180) % 180;
}

/** Any edge of `a` crossing any edge of `b`. */
function ringsCross(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    const p = a[i];
    const q = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j += 1) {
      if (segmentsCross(p, q, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return false;
}

function segmentsCross(p, q, r, s) {
  const d1 = cross(r, s, p);
  const d2 = cross(r, s, q);
  const d3 = cross(p, q, r);
  const d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function cross(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

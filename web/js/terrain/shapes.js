/**
 * shapes.js -- what an outline can be besides flat: a ramp, stairs or a roof, and the
 * battlements on its edge (CLAUDE.md decision 65). Walls and rooms are rooms.js.
 *
 * ONE ARROW, `turn`, IS ALL THE DIRECTION THERE IS, and it points uphill. A ramp always
 * runs the whole length of its outline along that arrow, so reshaping the outline never
 * leaves a gap at either end. Two ramps that meet are a roof; the two roof shapes are the
 * short way there. `turn` null is worked out from the outline.
 *
 * A ROOF WITH SLOPES ON ALL SIDES IS HOW FAR IN YOU ARE, so the ridge and the hips come out
 * by themselves where two edges are equally far, where a map draws them. A round tower
 * gets a cone.
 */

import { readWalls } from './rooms.js';

export const FORMS = Object.freeze([['flat', 'Flat'], ['ramp', 'Ramp'], ['stairs', 'Stairs'], ['hip', 'Roof, slopes on all sides'], ['gable', 'Roof, two slopes']]);
export const isForm = (form) => FORMS.some(([id]) => id === form);
/** The ones that go up in one direction. */
export const climbs = (form) => form === 'ramp' || form === 'stairs';
export const hasArrow = (form) => climbs(form) || form === 'gable';
/** How far the top is above the bottom, in TTS units. */
export const RISE = Object.freeze({ min: 0.1, max: 10, default: 1.5 });
/** How deep a step is, in map pixels. */
export const TREAD = Object.freeze({ min: 10, max: 400, default: 50 });
export const CROWN = Object.freeze({ height: { min: 0.1, max: 2 }, thick: { min: 10, max: 200 }, gap: { min: 10, max: 400 } });
/** What a new area is unless something else is said. */
export const PLAIN = Object.freeze({ form: 'flat', rise: RISE.default, turn: null, tread: TREAD.default, crown: null, walls: null, cut: false });
/** The ones of them that change where an area is high. */
export const FORM_KEYS = Object.freeze(Object.keys(PLAIN));
/** More edges than this and measuring to each of them would slow a drag down. */
const MANY = 40;
/** A bend sharper than this is a corner, and a corner always has a merlon on it. */
const CORNER = Math.PI / 6;

export const formOf = (area) => Object.fromEntries(FORM_KEYS.map((key) => [key, area[key]]));

/** The same, from a file. */
export function readForm(raw) {
  const within = (value, { min, max }, otherwise) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : otherwise);
  const crown = raw?.crown;
  const whole = crown && Object.keys(CROWN).every((key) => Number.isFinite(crown[key]));
  return {
    form: isForm(raw?.form) ? raw.form : 'flat',
    rise: within(raw?.rise, RISE, RISE.default),
    turn: Number.isFinite(raw?.turn) ? raw.turn : null,
    tread: within(raw?.tread, TREAD, TREAD.default),
    crown: whole ? Object.fromEntries(Object.entries(CROWN).map(([key, range]) => [key, within(crown[key], range)])) : null,
    walls: readWalls(raw?.walls),
    cut: raw?.cut === true,
  };
}

/** Where an outline is along its arrow: its middle, the way up, and how far it goes either side. */
export function arrowOf({ rings, form, turn }) {
  const [ring] = rings;
  const angle = turn ?? wayUp(ring, form);
  const way = { x: Math.cos(angle), y: Math.sin(angle) };
  const spread = (x, y) => {
    const at = ring.map((p) => p.x * x + p.y * y);
    return [Math.min(...at), Math.max(...at)];
  };
  const [low, high] = spread(way.x, way.y);
  const [left, right] = spread(-way.y, way.x);
  const [along, side] = [(low + high) / 2, (left + right) / 2];
  return { angle, way, half: (high - low) / 2, middle: { x: way.x * along - way.y * side, y: way.y * along + way.x * side } };
}

/** Along the smallest rectangle round an outline: the long way for a ramp, the short way for a roof. */
export function wayUp(ring, form) {
  let best = null;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) === 0) return;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const size = (x, y) => {
      const at = ring.map((p) => p.x * x + p.y * y);
      return Math.max(...at) - Math.min(...at);
    };
    const [long, across] = [size(Math.cos(angle), Math.sin(angle)), size(-Math.sin(angle), Math.cos(angle))];
    if (best && long * across >= best.area) return;
    best = { area: long * across, angle: long > across === climbs(form) ? angle : angle + Math.PI / 2 };
  });
  return best?.angle ?? 0;
}

/** How many steps fit. None is narrower than the grid can show. */
export function stepsOf(area, cell) {
  return Math.max(1, Math.round((arrowOf(area).half * 2) / Math.max(area.tread, cell * 3)));
}

/** A function from a map pixel to how much of the rise is there, 0 to 1. Not for `hip`. */
export function slopeOf(area, cell) {
  const { middle, way, half } = arrowOf(area);
  const along = (p) => (half ? ((p.x - middle.x) * way.x + (p.y - middle.y) * way.y) / half : 0);
  if (area.form === 'gable') return (p) => Math.max(0, 1 - Math.abs(along(p)));
  const up = (p) => Math.min(1, Math.max(0, (along(p) + 1) / 2));
  if (area.form !== 'stairs') return up;
  // Every rise is the same, the ones onto the first step and off the last too.
  const steps = stepsOf(area, cell);
  return (p) => (Math.min(steps - 1, Math.floor(up(p) * steps)) + 1) / (steps + 1);
}

/**
 * How far above its own height an outline is at each point, in units.
 * @param {(i: number) => {x: number, y: number}} place The map pixel of a point.
 * @param {() => Float32Array} distances A rougher distance in, for outlines with many points.
 */
export function liftOf(area, mask, cell, place, distances) {
  const out = new Float32Array(mask.length);
  let measure;
  if (area.form !== 'hip') measure = slopeOf(area, cell);
  else {
    const edges = area.rings.flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]));
    const rough = edges.length > MANY && distances();
    measure = rough ? (p, i) => rough[i] : ({ x, y }) => edges.reduce((least, [a, b]) => Math.min(least, toEdge(x, y, a, b)), Infinity);
  }
  let top = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] === 0) continue;
    out[i] = measure(place(i), i);
    top = Math.max(top, out[i]);
  }
  const scale = area.form === 'hip' ? area.rise / (top || 1) : area.rise;
  for (let i = 0; i < out.length; i += 1) out[i] *= scale;
  return out;
}

function toEdge(x, y, a, b) {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
}

/**
 * The merlons round a ring, as lines along its edge. Each side between two corners begins
 * and ends with one, and its gaps are made to fit it evenly, near the width asked for.
 */
export function merlons(ring, gap) {
  const count = ring.length;
  const at = (i) => ring[(i + count) % count];
  const bend = (i) => {
    const [a, b, c] = [at(i - 1), at(i), at(i + 1)];
    const turn = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
  };
  const corners = ring.map((_, i) => i).filter((i) => bend(i) > CORNER);
  const round = corners.length === 0;
  const starts = round ? [0] : corners;
  const out = [];
  starts.forEach((from, n) => {
    const to = n + 1 < starts.length ? starts[n + 1] : starts[0] + count;
    const side = [];
    for (let i = from; i <= to; i += 1) side.push(at(i));
    const long = side.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - side[i].x, p.y - side[i].y), 0);
    // Round and round there is a gap for each merlon; between corners there is one less.
    const parts = round ? Math.max(1, Math.round(long / gap / 2)) * 2 : Math.max(0, Math.round((long / gap - 1) / 2)) * 2 + 1;
    for (let k = 0; k < parts; k += 2) out.push(stretch(side, (long * k) / parts, (long * (k + 1)) / parts));
  });
  return out;
}

/** The part of a line from one distance along it to another. */
function stretch(side, from, to) {
  const out = [];
  let done = 0;
  for (let i = 1; i < side.length; i += 1) {
    const [a, b] = [side[i - 1], side[i]];
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    const point = (d) => ({ x: a.x + ((b.x - a.x) * (d - done)) / long, y: a.y + ((b.y - a.y) * (d - done)) / long });
    if (long && done + long > from && done < to) {
      if (!out.length) out.push(point(Math.max(from, done)));
      out.push(point(Math.min(to, done + long)));
    }
    done += long;
  }
  return out;
}

/** What an outline can be drawn as. Whatever it is, it ends up as points like any other. */
export const PRESETS = Object.freeze({ free: 'Free', box: 'Rectangle', circle: 'Circle', polygon: 'Polygon' });
export const CORNERS = Object.freeze({ min: 3, max: 50 });

/** A ring round a middle, with one of its corners in the direction `turn`. */
export const ringAround = ({ x, y }, radius, corners, turn = 0) =>
  Array.from({ length: corners }, (_, i) => {
    const angle = turn + (i * 2 * Math.PI) / corners;
    return { x: x + radius * Math.cos(angle), y: y + radius * Math.sin(angle) };
  });

/** Enough corners to look round, and still few enough to drag. */
export const cornersOfCircle = (radius) => Math.min(64, Math.max(24, Math.round(radius / 7)));

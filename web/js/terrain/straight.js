/**
 * straight.js -- what keeps an outline straight while it is dragged: level and upright with
 * its other corners, square to the side next to it, and the guides, lines that are only
 * there to be snapped to. Plain geometry in map pixels; areas.js has the mouse.
 *
 * A point of an outline is known by `ring.point`, like "0.3".
 */

/** Two sides that differ by less than this from level or upright were meant to be. About 8 degrees. */
const NEARLY = 0.14;
/** Only a real corner is worth lining up with: a traced coast has a point level with every place. */
const CORNER = Math.PI / 6;
const STEP = Math.PI / 4;

export const keyAt = (r, i) => `${r}.${i}`;
export const placeOf = (key) => key.split('.').map(Number);
const beforeOf = (ring, i) => (i + ring.length - 1) % ring.length;
const afterOf = (ring, i) => (i + 1) % ring.length;

/** The points at both ends of some sides. */
export const endsOf = (rings, sides) => new Set([...sides].flatMap((key) => {
  const [r, i] = placeOf(key);
  return [key, keyAt(r, afterOf(rings[r], i))];
}));

/** The nearest place on an endless line through `a` that runs along `d`. */
export function onto(a, d, p) {
  const t = ((p.x - a.x) * d.x + (p.y - a.y) * d.y) / (d.x * d.x + d.y * d.y);
  return { x: a.x + d.x * t, y: a.y + d.y * t };
}

/** The nearest guide to a place, if one is near enough. */
export function guideAt(guides, p, reach) {
  let best = null;
  guides.forEach((guide, i) => {
    const on = onto(guide, guide.d, p);
    const off = Math.hypot(on.x - p.x, on.y - p.y);
    if (off <= (best?.off ?? reach)) best = { ...on, off, i };
  });
  return best;
}

/** A guide from one place to another, exactly level, upright or slanted when it nearly is. */
export function guideBetween(a, b, free) {
  const turn = Math.atan2(b.y - a.y, b.x - a.x);
  const near = Math.round(turn / STEP) * STEP;
  const use = !free && Math.abs(turn - near) < 0.13 ? near : turn;
  return { x: a.x, y: a.y, d: { x: Math.round(Math.cos(use) * 1e9) / 1e9, y: Math.round(Math.sin(use) * 1e9) / 1e9 } };
}

const bendAt = (ring, i) => {
  const [a, b, c] = [ring[beforeOf(ring, i)], ring[i], ring[afterOf(ring, i)]];
  const turn = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
  return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
};

/**
 * Pulls what is being moved until it lines up with something.
 * @param {Object[][]} rings As they were before the drag.
 * @param {Set<string>} moving Which of their points go along.
 * @returns {{dx: number, dy: number, marks: Object[]}} `marks` are the lines it was pulled to, `{x, y, d}`.
 */
export function pullStraight(rings, moving, dx, dy, { guides, reach }) {
  const still = rings.flatMap((ring, r) => ring.map((p, i) => ({ p, r, i })).filter(({ i }) => !moving.has(keyAt(r, i))).map((one) => ({ ...one, corner: bendAt(ring, one.i) > CORNER })));
  let [across, down, slanted] = [null, null, null];
  for (const key of moving) {
    const [r, i] = placeOf(key);
    const ring = rings[r];
    const p = { x: ring[i].x + dx, y: ring[i].y + dy };
    const beside = [beforeOf(ring, i), afterOf(ring, i)];
    for (const { p: q, r: other, i: n, corner } of still) {
      const next = other === r && beside.includes(n);
      if (!next && !corner) continue;
      const less = next ? 0 : reach / 3;
      const [offX, offY] = [Math.abs(q.x - p.x) + less, Math.abs(q.y - p.y) + less];
      if (offX < (across?.off ?? reach)) across = { off: offX, by: q.x - p.x, mark: { x: q.x, y: q.y, d: { x: 0, y: 1 } } };
      if (offY < (down?.off ?? reach)) down = { off: offY, by: q.y - p.y, mark: { x: q.x, y: q.y, d: { x: 1, y: 0 } } };
    }
    // A guide was put there for this, so it wins from what only happens to be near.
    for (const guide of guides) {
      const on = onto(guide, guide.d, p);
      const off = Math.hypot(on.x - p.x, on.y - p.y) - reach / 4;
      if (guide.d.x === 0) {
        if (off < (across?.off ?? reach)) across = { off, by: guide.x - p.x, mark: guide };
      } else if (guide.d.y === 0) {
        if (off < (down?.off ?? reach)) down = { off, by: guide.y - p.y, mark: guide };
      } else if (off < (slanted?.off ?? reach)) slanted = { off, x: on.x - p.x, y: on.y - p.y, mark: guide };
    }
    if (moving.size > 1) continue;
    for (const [n, way] of [[beside[0], -1], [beside[1], 1]]) {
      const [near, far] = [ring[n], ring[(n + way + ring.length) % ring.length]];
      const turn = Math.atan2(near.y - far.y, near.x - far.x);
      for (const by of [Math.PI / 2, STEP, -STEP]) {
        const d = { x: Math.cos(turn + by), y: Math.sin(turn + by) };
        const on = onto(near, d, p);
        const off = Math.hypot(on.x - p.x, on.y - p.y);
        if (off < (slanted?.off ?? reach * 0.55)) slanted = { off, x: on.x - p.x, y: on.y - p.y, mark: { x: near.x, y: near.y, d } };
      }
    }
  }
  if (slanted && !across && !down) return { dx: dx + slanted.x, dy: dy + slanted.y, marks: [slanted.mark] };
  return { dx: dx + (across?.by ?? 0), dy: dy + (down?.by ?? 0), marks: [across, down].filter(Boolean).map((one) => one.mark) };
}

/**
 * Every side that is nearly level or upright, made exactly that. Those that touch move together.
 * @param {?Set<string>} [only] Just these sides, or null for all.
 */
export function straightened(rings, only = null) {
  return rings.map((ring, r) => {
    let out = ring;
    for (const [axis, other] of [['y', 'x'], ['x', 'y']]) {
      const group = ring.map((_, i) => i);
      const root = (i) => (group[i] === i ? i : root(group[i]));
      ring.forEach((_, i) => {
        if (only && !only.has(keyAt(r, i))) return;
        const [a, b] = [out[i], out[afterOf(ring, i)]];
        if (Math.abs(b[axis] - a[axis]) < Math.abs(b[other] - a[other]) * NEARLY) group[root(i)] = root(afterOf(ring, i));
      });
      const sums = new Map();
      out.forEach((p, i) => {
        const [sum, count] = sums.get(root(i)) ?? [0, 0];
        sums.set(root(i), [sum + p[axis], count + 1]);
      });
      const before = out;
      out = before.map((p, i) => {
        const [sum, count] = sums.get(root(i));
        return count > 1 ? { ...p, [axis]: sum / count } : p;
      });
    }
    return out;
  });
}

/** The corner at a point: how wide it is in degrees, and which way is into it. */
export function cornerAt(rings, key) {
  const [r, i] = placeOf(key);
  const ring = rings[r];
  const p = ring[i];
  const [a, b] = [ring[beforeOf(ring, i)], ring[afterOf(ring, i)]].map((q) => Math.atan2(q.y - p.y, q.x - p.x));
  const turn = Math.abs(((a - b) * 180) / Math.PI);
  const degrees = Math.round((turn > 180 ? 360 - turn : turn) * 10) / 10;
  const [x, y] = [Math.cos(a) + Math.cos(b), Math.sin(a) + Math.sin(b)];
  const long = Math.hypot(x, y) || 1;
  return { p, degrees, exact: degrees % 45 === 0, into: { x: x / long, y: y / long } };
}

/** The corners worth measuring while some points move: those points and the ones beside them. */
export const cornersNear = (rings, moving) => new Set([...moving].flatMap((key) => {
  const [r, i] = placeOf(key);
  return [keyAt(r, beforeOf(rings[r], i)), key, keyAt(r, afterOf(rings[r], i))];
}));

/** Guides from a file. */
export const readGuides = (raw) => (Array.isArray(raw) ? raw : [])
  .filter((guide) => [guide?.x, guide?.y, guide?.d?.x, guide?.d?.y].every(Number.isFinite) && Math.hypot(guide.d.x, guide.d.y) > 0)
  .map(({ x, y, d }) => ({ x, y, d: { x: d.x, y: d.y } }));

/**
 * simplify.js -- a height map as few triangles: big ones where it is flat, small ones
 * along slopes and cliffs (CLAUDE.md decision 60).
 *
 * The whole map as a plain grid would be 700,000 points and TTS advises under 25,000.
 * So it starts as two triangles and keeps adding the one point the surface is furthest
 * from, keeping the triangles well shaped as it goes (Garland and Heckbert's greedy
 * insertion). It stops when nothing is off by more than `tolerance`, or at `limit`.
 *
 * AN EDGE MAY LIE ONE POINT OF THE GRID BESIDE ITS PLACE, which nobody sees. Without that a
 * wall at a slant needs a point at every step it takes across the grid, a dungeon of them
 * needs more points than there are, and the walls that come last are left with gaps and slabs.
 */

/** The lowest and the highest there is within one point of each. */
function around({ heights, cols, rows }) {
  const [low, high] = [Float32Array.from(heights), Float32Array.from(heights)];
  const spread = (list, pick) => {
    const before = Float32Array.from(list);
    for (let i = 0; i < before.length; i += 1) {
      const x = i % cols;
      if (x) list[i] = pick(list[i], before[i - 1]);
      if (x < cols - 1) list[i] = pick(list[i], before[i + 1]);
    }
    const wide = Float32Array.from(list);
    for (let i = 0; i < wide.length; i += 1) {
      if (i >= cols) list[i] = pick(list[i], wide[i - cols]);
      if (i < cols * (rows - 1)) list[i] = pick(list[i], wide[i + cols]);
    }
  };
  spread(low, (a, b) => (b < a ? b : a));
  spread(high, (a, b) => (b > a ? b : a));
  return { low, high };
}

/** @returns {{points: number[], triangles: number[], error: number}} `points` are x, y pairs of the grid. */
export function simplify({ heights, cols, rows }, { limit, tolerance }) {
  const { low, high } = around({ heights, cols, rows });
  const points = [];
  const triangles = [];
  /** The matching corner in the triangle across each edge, or -1. Edge e runs from corner e to the next. */
  const across = [];
  const worst = []; // per triangle: the grid point it misses by most
  const errors = [];
  // A heap of triangles, the worst fit first.
  const heap = [];
  const place = [];
  let pending = [];

  const height = (x, y) => heights[y * cols + x];
  const next = (e) => (e % 3 === 2 ? e - 2 : e + 1);
  const previous = (e) => (e % 3 === 0 ? e + 2 : e - 1);
  const turn = (ax, ay, bx, by, cx, cy) => (bx - cx) * (ay - cy) - (by - cy) * (ax - cx);

  const addPoint = (x, y) => points.push(x, y) / 2 - 1;

  function setTriangle(a, b, c, ab, bc, ca, e = triangles.length) {
    [triangles[e], triangles[e + 1], triangles[e + 2]] = [a, b, c];
    [ab, bc, ca].forEach((other, i) => {
      across[e + i] = other;
      if (other >= 0) across[other] = e + i;
    });
    const t = e / 3;
    // Out of the heap BEFORE its error changes: several change at once, and a heap with
    // two wrong places in it cannot be put right one at a time.
    if (place[t] >= 0) remove(t);
    place[t] = -1;
    worst[t] = 0;
    errors[t] = 0;
    pending.push(t);
    return e;
  }

  /** The grid point under a triangle that it misses by most. */
  function measure(t) {
    const [ax, ay, bx, by, cx, cy] = [0, 1, 2].flatMap((i) => [points[triangles[t * 3 + i] * 2], points[triangles[t * 3 + i] * 2 + 1]]);
    const area = turn(ax, ay, bx, by, cx, cy);
    if (area === 0) return;
    const [za, zb, zc] = [height(ax, ay) / area, height(bx, by) / area, height(cx, cy) / area];
    const [left, right, top, bottom] = [Math.min(ax, bx, cx), Math.max(ax, bx, cx), Math.min(ay, by, cy), Math.max(ay, by, cy)];
    let most = 0;
    let at = -1;
    for (let y = top; y <= bottom; y += 1) {
      let wa = turn(bx, by, cx, cy, left, y);
      let wb = turn(cx, cy, ax, ay, left, y);
      let wc = turn(ax, ay, bx, by, left, y);
      const [da, db, dc] = [cy - by, ay - cy, by - ay];
      let entered = false;
      for (let x = left; x <= right; x += 1, wa += da, wb += db, wc += dc) {
        if (wa < 0 || wb < 0 || wc < 0) {
          if (entered) break;
          continue;
        }
        entered = true;
        const z = za * wa + zb * wb + zc * wc;
        const i = y * cols + x;
        const off = z < low[i] ? low[i] - z : z > high[i] ? z - high[i] : 0;
        if (off > most) {
          most = off;
          at = i;
        }
      }
    }
    // A corner is never off, so this is a new point or nothing.
    errors[t] = most;
    worst[t] = at;
  }

  // --- the heap ---------------------------------------------------------------
  const swap = (i, j) => {
    [heap[i], heap[j]] = [heap[j], heap[i]];
    place[heap[i]] = i;
    place[heap[j]] = j;
  };
  const rise = (i) => {
    for (let up = (i - 1) >> 1; i > 0 && errors[heap[i]] > errors[heap[up]]; i = up, up = (i - 1) >> 1) swap(i, up);
    return i;
  };
  const sink = (i) => {
    for (;;) {
      let big = i;
      for (const child of [i * 2 + 1, i * 2 + 2]) if (child < heap.length && errors[heap[child]] > errors[heap[big]]) big = child;
      if (big === i) return;
      swap(i, big);
      i = big;
    }
  };
  const settle = (t) => {
    place[t] = heap.push(t) - 1;
    rise(place[t]);
  };
  function remove(t) {
    const i = place[t];
    const last = heap.pop();
    if (last === t) return;
    heap[i] = last;
    place[last] = i;
    sink(rise(i));
  }
  function flush() {
    for (const t of new Set(pending)) {
      measure(t);
      settle(t);
    }
    pending = [];
  }

  // --- adding a point ----------------------------------------------------------
  function insert(t) {
    const [e0, e1, e2] = [t * 3, t * 3 + 1, t * 3 + 2];
    const [a, b, c] = [triangles[e0], triangles[e1], triangles[e2]];
    const x = worst[t] % cols;
    const y = Math.floor(worst[t] / cols);
    const p = addPoint(x, y);
    const on = (i, j) => turn(points[i * 2], points[i * 2 + 1], points[j * 2], points[j * 2 + 1], x, y) === 0;
    if (on(a, b)) splitEdge(p, e0);
    else if (on(b, c)) splitEdge(p, e1);
    else if (on(c, a)) splitEdge(p, e2);
    else {
      const [ab, bc, ca] = [across[e0], across[e1], across[e2]];
      const t0 = setTriangle(a, b, p, ab, -1, -1, e0);
      const t1 = setTriangle(b, c, p, bc, -1, t0 + 1);
      const t2 = setTriangle(c, a, p, ca, t0 + 2, t1 + 1);
      [t0, t1, t2].forEach(legalise);
    }
    flush();
  }

  /** A point on an edge splits the triangle on each side of it. */
  function splitEdge(p, e) {
    const base = e - (e % 3);
    const [from, to, apex] = [triangles[e], triangles[next(e)], triangles[previous(e)]];
    const [toApex, apexFrom] = [across[next(e)], across[previous(e)]];
    const other = across[e];
    if (other < 0) {
      const t0 = setTriangle(p, apex, from, -1, apexFrom, -1, base);
      const t1 = setTriangle(apex, p, to, t0, -1, toApex);
      legalise(t0 + 1);
      legalise(t1 + 2);
      return;
    }
    const far = triangles[previous(other)];
    const [fromFar, farTo] = [across[next(other)], across[previous(other)]];
    const otherBase = other - (other % 3);
    const t0 = setTriangle(from, p, apex, -1, -1, apexFrom, base);
    const t1 = setTriangle(p, from, far, t0, fromFar, -1, otherBase);
    const t2 = setTriangle(apex, p, to, t0 + 1, -1, toApex);
    const t3 = setTriangle(to, p, far, t2 + 1, t1 + 2, farTo);
    [t0 + 2, t1 + 1, t2 + 2, t3 + 2].forEach(legalise);
  }

  /** Swaps an edge for the other diagonal when that makes better triangles (Delaunay). */
  function legalise(a) {
    const b = across[a];
    if (b < 0) return;
    const [al, ar, bl, br] = [next(a), previous(a), previous(b), next(b)];
    const [p0, pr, pl, p1] = [triangles[ar], triangles[a], triangles[al], triangles[bl]];
    if (!inCircle(p0, pr, pl, p1)) return;
    const [hal, har, hbl, hbr] = [across[al], across[ar], across[bl], across[br]];
    const [baseA, baseB] = [a - (a % 3), b - (b % 3)];
    const t0 = setTriangle(p0, p1, pl, -1, hbl, hal, baseA);
    const t1 = setTriangle(p1, p0, pr, t0, har, hbr, baseB);
    legalise(t0 + 1);
    legalise(t1 + 2);
  }

  function inCircle(a, b, c, p) {
    const [px, py] = [points[p * 2], points[p * 2 + 1]];
    const [dx, dy, ex, ey, fx, fy] = [a, b, c].flatMap((i) => [points[i * 2] - px, points[i * 2 + 1] - py]);
    const [ap, bp, cp] = [dx * dx + dy * dy, ex * ex + ey * ey, fx * fx + fy * fy];
    return dx * (ey * cp - bp * fy) - dy * (ex * cp - bp * fx) + ap * (ex * fy - ey * fx) < 0;
  }

  const corners = [[0, 0], [cols - 1, 0], [0, rows - 1], [cols - 1, rows - 1]].map(([x, y]) => addPoint(x, y));
  const first = setTriangle(corners[3], corners[0], corners[2], -1, -1, -1);
  setTriangle(corners[0], corners[3], corners[1], first, -1, -1);
  flush();
  while (points.length / 2 < limit && errors[heap[0]] > tolerance) insert(heap[0]);
  return { points, triangles, error: errors[heap[0]] };
}

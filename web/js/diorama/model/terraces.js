/**
 * terraces.js -- the steps between a hill's footprint and its top (2026-12-28,
 * docs/diorama-maker.md D2, CLAUDE.md decision 55).
 *
 * A hill in TTS is several nested cutouts at rising heights. Two ways to ask:
 *
 *   ONE LAYER    each step comes in from the layer's edge by a ledge width.
 *   TWO LAYERS   the footprint and the top, both drawn. Each step sits part of the
 *                way from one to the other, so a top drawn off-centre gives a steep
 *                side and a gentle one -- which even insetting never does.
 *
 * DONE ON A GRID OF DISTANCES, not by offsetting the polygon, for the reason the
 * exporter erodes with the rasteriser (decision 20): offset polygons cross
 * themselves. Every step is one threshold of one field, so the steps CANNOT cross.
 * Roughness bends that field with smooth noise before it is cut, which moves
 * neighbouring steps together the way a real slope does.
 *
 * The map's own edge does not count as an edge of the hill: a hill that runs off the
 * map keeps running off it at every step.
 *
 * The result is a starting point, meant to be nudged. Heights are the caller's.
 */

import { polygonBounds, pointInPolygon } from './shape.js';
import { largestComponent, traceMaskToPolygon } from '../detect/region.js';

export const TERRACE_LIMITS = Object.freeze({ steps: 8, ledge: 400 });
const GRID_MAX = 640;
const VERTEX_BUDGET = 70;
/** How near the map's edge, in map pixels, still counts as running off it. */
const MAP_EDGE = 10;
/** The most roughness may move a step, as a share of one step. Under half, so steps stay apart. */
const MAX_WOBBLE = 0.42;

/** Whether `inner` was drawn entirely inside `outer`. */
export function contains(outer, inner) {
  return inner.points.every((point) => pointInPolygon(point, outer.points));
}

/**
 * @param {Object} footprint A layer without holes.
 * @param {Object} options
 * @param {?Object} options.top A layer inside it, or null.
 * @param {number} options.steps How many layers to make.
 * @param {number} options.ledge Map pixels between steps. Unused with a `top`.
 * @param {number} options.roughness 0 to 1.
 * @param {number} options.seed Which wobble.
 * @param {{width: number, height: number}} options.source
 * @returns {Array<Array<{x: number, y: number}>>} One ring per step, lowest first.
 *   Shorter than `steps` when the footprint is too small to hold them all.
 */
export function terraceRings(footprint, { top = null, steps, ledge, roughness, seed, source }) {
  const box = polygonBounds(footprint.points);
  const scale = Math.min(1, GRID_MAX / Math.max(box.width, box.height));
  const pad = 3;
  const width = Math.ceil(box.width * scale) + pad * 2;
  const height = Math.ceil(box.height * scale) + pad * 2;
  const toMap = (gx, gy) => ({ x: (gx - pad) / scale + box.x, y: (gy - pad) / scale + box.y });

  const inside = rasterise(footprint.points, { width, height, scale, pad, box });
  const outside = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = toMap(x + 0.5, y + 0.5);
      const onMap = at.x > MAP_EDGE && at.y > MAP_EDGE && at.x < source.width - MAP_EDGE && at.y < source.height - MAP_EDGE;
      outside[y * width + x] = !inside[y * width + x] && onMap ? 1 : 0;
    }
  }

  const fromEdge = distanceTo(outside, width, height);
  const topMask = top ? rasterise(top.points, { width, height, scale, pad, box }) : null;
  const toTop = topMask ? distanceTo(topMask, width, height) : null;
  const wavelength = Math.max(12, Math.min(width, height) / 3.5);
  const wobble = smoothNoise(seed, wavelength);

  // 0 at the footprint's edge, 1 at the first step, 2 at the second...
  const field = new Float32Array(width * height);
  for (let i = 0; i < field.length; i += 1) {
    if (!inside[i]) field[i] = -1;
    else if (topMask?.[i]) field[i] = steps + 2;
    else {
      const level = toTop ? (fromEdge[i] / (fromEdge[i] + toTop[i])) * (steps + 1) : fromEdge[i] / (ledge * scale);
      field[i] = level + wobble(i % width, Math.floor(i / width)) * MAX_WOBBLE * roughness;
    }
  }

  const rings = [];
  for (let step = 1; step <= steps; step += 1) {
    const mask = new Uint8Array(width * height);
    let count = 0;
    for (let i = 0; i < mask.length; i += 1) if (field[i] >= step) { mask[i] = 1; count += 1; }
    if (count < 40) break;
    const traced = traceMaskToPolygon(largestComponent(mask, width, height), width, height, VERTEX_BUDGET);
    if (traced.error) break;
    rings.push(traced.points.map((point) => toMap(point.x, point.y)));
  }
  return rings;
}

function rasterise(points, { width, height, scale, pad, box }) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.setTransform(scale, 0, 0, scale, pad - box.x * scale, pad - box.y * scale);
  ctx.beginPath();
  points.forEach((point, i) => (i === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
  ctx.fill();
  const data = ctx.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i += 1) mask[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
  return mask;
}

/** Distance from every cell to the nearest marked one (Felzenszwalb and Huttenlocher's exact transform). */
function distanceTo(marked, width, height) {
  const far = 1e12;
  const squared = new Float64Array(width * height);
  for (let i = 0; i < squared.length; i += 1) squared[i] = marked[i] ? 0 : far;
  const longest = Math.max(width, height);
  const line = new Float64Array(longest);
  const hull = new Int32Array(longest);
  const edges = new Float64Array(longest + 1);

  const pass = (start, stride, count) => {
    for (let i = 0; i < count; i += 1) line[i] = squared[start + i * stride];
    let k = 0;
    hull[0] = 0;
    edges[0] = -Infinity;
    edges[1] = Infinity;
    for (let q = 1; q < count; q += 1) {
      let s;
      do {
        const p = hull[k];
        s = (line[q] + q * q - (line[p] + p * p)) / (2 * q - 2 * p);
      } while (s <= edges[k] && --k >= 0);
      k += 1;
      hull[k] = q;
      edges[k] = s;
      edges[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < count; q += 1) {
      while (edges[k + 1] < q) k += 1;
      squared[start + q * stride] = (q - hull[k]) ** 2 + line[hull[k]];
    }
  };
  for (let x = 0; x < width; x += 1) pass(x, width, height);
  for (let y = 0; y < height; y += 1) pass(y * width, 1, width);
  return Float32Array.from(squared, Math.sqrt);
}

/** Smooth value noise in [-1, 1], the same for the same seed. */
function smoothNoise(seed, wavelength) {
  const corner = (x, y) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (((h ^ (h >>> 16)) >>> 0) / 4294967295) * 2 - 1;
  };
  const ease = (t) => t * t * (3 - 2 * t);
  return (px, py) => {
    const x = px / wavelength;
    const y = py / wavelength;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = ease(x - x0);
    const ty = ease(y - y0);
    const upper = corner(x0, y0) * (1 - tx) + corner(x0 + 1, y0) * tx;
    const lower = corner(x0, y0 + 1) * (1 - tx) + corner(x0 + 1, y0 + 1) * tx;
    return upper * (1 - ty) + lower * ty;
  };
}

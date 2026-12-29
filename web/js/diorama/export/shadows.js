/**
 * shadows.js -- shadows painted into the exported layers (2026-12-28, CLAUDE.md
 * decision 54).
 *
 * TTS lights a stack of tokens flatly, so a tower and the grass beside it read as
 * one picture. A shadow painted where a taller layer stands over a lower one is
 * what makes the step visible, and it costs nothing in game: it is only pixels.
 *
 * WHAT IS CAST. For a surface at elevation E, every layer whose top is above E
 * casts its own outline, swept along the direction the shadow falls from where its
 * base is to where its top is, then blurred. A layer resting on the surface starts
 * at zero offset, so its shadow touches it; one lifted by `y` leaves a gap.
 *
 * LENGTH IS FOR THE TALLEST LAYER, in map pixels, and the others are in
 * proportion. Heights are typed TTS units (decision 52) with no fixed size in map
 * pixels, so "pixels per unit" would be a number nobody could guess.
 *
 * THE LAST FEW PIXELS OF EVERY LAYER STAY UNSHADED. TTS colours a token's sides
 * from its edge pixels, so a shadow that reached the edge would run down the side
 * face as a dark streak. It is applied after the side colours are settled, inside
 * the layer's own alpha, so all five export invariants still hold.
 *
 * ONE FUNCTION CASTS FOR THE CANVAS PREVIEW, THE EXPORT AND THE 3D VIEW.
 */

import { elevations } from '../model/elevation.js';
import { polygonBounds } from '../model/shape.js';

export const DEFAULT_SHADOWS = Object.freeze({ on: false, strength: 45, angle: 45, length: 90, softness: 14 });

export const SHADOW_LIMITS = Object.freeze({ strength: 100, length: 600, softness: 80 });

/** Which way a shadow falls, in degrees clockwise from "to the right". */
export const SHADOW_DIRECTIONS = Object.freeze([
  [45, 'Down and right'],
  [90, 'Down'],
  [135, 'Down and left'],
  [180, 'Left'],
  [225, 'Up and left'],
  [270, 'Up'],
  [315, 'Up and right'],
  [0, 'Right'],
]);

/** Pixels of every layer's edge that no shadow touches. */
const CLEAN_EDGE = 2;
/** Shadows are blurred anyway, so an export casts them at half size. */
const EXPORT_SCALE = 0.5;

/** Every field checked on its own: an older project has none, a hand-edited one may have some. */
export function normaliseShadows(raw) {
  const number = (value, fallback, max) => (Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : fallback);
  return {
    on: raw?.on === true,
    strength: number(raw?.strength, DEFAULT_SHADOWS.strength, SHADOW_LIMITS.strength),
    angle: number(raw?.angle, DEFAULT_SHADOWS.angle, 360),
    length: number(raw?.length, DEFAULT_SHADOWS.length, SHADOW_LIMITS.length),
    softness: number(raw?.softness, DEFAULT_SHADOWS.softness, SHADOW_LIMITS.softness),
  };
}

/**
 * The shadow falling on one surface, as black pixels with alpha.
 *
 * @param {Object} options
 * @param {{x: number, y: number, width: number, height: number}} options.box Map pixels.
 * @param {number} options.scale Output pixels per map pixel.
 * @param {number} options.elevation The surface's height.
 * @param {?string} options.receiverId Never casts on itself.
 * @returns {?HTMLCanvasElement} null when nothing reaches it.
 */
function castOnto({ shapes, heights, settings, box, scale, elevation, receiverId }) {
  const tallest = Math.max(...[...heights.values()].map((at) => at.top), 0);
  if (tallest <= 0 || settings.strength <= 0) return null;
  const perUnit = settings.length / tallest;
  const dx = Math.cos((settings.angle * Math.PI) / 180);
  const dy = Math.sin((settings.angle * Math.PI) / 180);

  // Room round the box, so a blur near its edge still sees what is outside it.
  const pad = Math.ceil(settings.softness * 2);
  const width = Math.ceil((box.width + pad * 2) * scale);
  const height = Math.ceil((box.height + pad * 2) * scale);
  let union = null;

  for (const shape of shapes) {
    const at = heights.get(shape.id);
    if (shape.noShadow || shape.id === receiverId || !(at.top > elevation + 1e-6)) continue;
    const from = Math.max(0, at.base - elevation) * perUnit;
    const reach = (at.top - elevation) * perUnit - from;

    const own = polygonBounds(shape.points);
    const left = own.x + Math.min(0, dx) * (from + reach);
    const top = own.y + Math.min(0, dy) * (from + reach);
    if (left > box.x + box.width + pad || top > box.y + box.height + pad) continue;
    if (left + own.width + Math.abs(dx) * (from + reach) < box.x - pad) continue;
    if (top + own.height + Math.abs(dy) * (from + reach) < box.y - pad) continue;

    const swept = canvasOf(width, height);
    const ctx = swept.getContext('2d');
    ctx.setTransform(scale, 0, 0, scale, (pad - box.x + dx * from) * scale, (pad - box.y + dy * from) * scale);
    ctx.fill(ringPath(shape.points));
    if (shape.holes?.length) {
      ctx.globalCompositeOperation = 'destination-out';
      for (const hole of shape.holes) ctx.fill(ringPath(hole));
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    sweep(swept, dx * reach * scale, dy * reach * scale);

    union ??= canvasOf(width, height);
    union.getContext('2d').drawImage(swept, 0, 0);
  }
  if (!union) return null;

  const out = canvasOf(Math.ceil(box.width * scale), Math.ceil(box.height * scale));
  const ctx = out.getContext('2d');
  ctx.globalAlpha = settings.strength / 100;
  if (settings.softness > 0) ctx.filter = `blur(${(settings.softness * scale) / 2}px)`;
  ctx.drawImage(union, -pad * scale, -pad * scale);
  return out;
}

/**
 * Everything the canvas covers while sliding by (dx, dy). Each pass draws it over
 * itself, doubling how far it has slid, so a 300px shadow takes nine draws.
 */
function sweep(canvas, dx, dy) {
  const total = Math.hypot(dx, dy);
  if (total < 0.5) return;
  const ctx = canvas.getContext('2d');
  const copy = canvasOf(canvas.width, canvas.height);
  const copyCtx = copy.getContext('2d');
  for (let done = 0; done < total; ) {
    const step = Math.min(Math.max(1, done), total - done);
    copyCtx.clearRect(0, 0, copy.width, copy.height);
    copyCtx.drawImage(canvas, 0, 0);
    ctx.drawImage(copy, (dx * step) / total, (dy * step) / total);
    done += step;
  }
}

/**
 * For the exporter: `shaderFor(shapes, settings)(shapeId)` is the `shade` option of
 * `renderLayerPng`, or null when shadows are off.
 */
export function shaderFor(shapes, rawSettings) {
  const settings = normaliseShadows(rawSettings);
  if (!settings.on) return () => null;
  const heights = elevations(shapes);
  return (shapeId) => (patch, origin, border) => {
    const box = { x: origin.x, y: origin.y, width: patch.width, height: patch.height };
    const elevation = heights.get(shapeId)?.top ?? 0;
    const cast = castOnto({ shapes, heights, settings, box, scale: EXPORT_SCALE, elevation, receiverId: shapeId });
    if (!cast) return;
    // Full size, then cut to the layer minus its clean edge.
    const shadow = canvasOf(patch.width, patch.height);
    const ctx = shadow.getContext('2d');
    ctx.drawImage(cast, 0, 0, cast.width / EXPORT_SCALE, cast.height / EXPORT_SCALE);
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(insideOf(patch, Math.max(CLEAN_EDGE, border?.width ?? 0)), 0, 0);
    const out = patch.getContext('2d');
    out.globalCompositeOperation = 'source-atop';
    out.drawImage(shadow, 0, 0);
    out.globalCompositeOperation = 'source-over';
  };
}

/** The whole map with the shadows that fall on the ground, for the board the layers stand on. */
export function renderShadedMap(source, shapes, rawSettings) {
  const settings = normaliseShadows(rawSettings);
  const canvas = canvasOf(source.width, source.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(source.image, 0, 0, source.width, source.height);
  if (!settings.on) return canvas;
  const box = { x: 0, y: 0, width: source.width, height: source.height };
  const cast = castOnto({ shapes, heights: elevations(shapes), settings, box, scale: EXPORT_SCALE, elevation: 0, receiverId: null });
  if (cast) ctx.drawImage(cast, 0, 0, cast.width / EXPORT_SCALE, cast.height / EXPORT_SCALE);
  return canvas;
}

/**
 * The canvas preview: every shadow at once, seen from above. Lowest surface first,
 * and each layer replaces whatever was under it with the shadow on its own top.
 */
export function renderShadowOverlay(source, allShapes, rawSettings, maxSide = 720) {
  const settings = normaliseShadows(rawSettings);
  const shapes = allShapes.filter((shape) => !shape.hidden && shape.points.length >= 3);
  if (!settings.on || shapes.length === 0) return null;
  const heights = elevations(allShapes);
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const box = { x: 0, y: 0, width: source.width, height: source.height };
  const common = { shapes, heights, settings, scale };

  const out = canvasOf(Math.ceil(box.width * scale), Math.ceil(box.height * scale));
  const ctx = out.getContext('2d');
  const ground = castOnto({ ...common, box, elevation: 0, receiverId: null });
  if (ground) ctx.drawImage(ground, 0, 0);

  const upwards = [...shapes].sort((a, b) => heights.get(a.id).top - heights.get(b.id).top);
  for (const shape of upwards) {
    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    // Even-odd, so a hole stays the surface below it.
    const path = ringPath(shape.points);
    for (const hole of shape.holes ?? []) path.addPath(ringPath(hole));
    ctx.clip(path, 'evenodd');
    const own = polygonBounds(shape.points);
    const x = Math.floor(own.x);
    const y = Math.floor(own.y);
    const area = { x, y, width: Math.ceil(own.width) + 2, height: Math.ceil(own.height) + 2 };
    ctx.clearRect(area.x, area.y, area.width, area.height);
    const cast = castOnto({ ...common, box: area, elevation: heights.get(shape.id).top, receiverId: shape.id });
    if (cast) ctx.drawImage(cast, area.x, area.y, cast.width / scale, cast.height / scale);
    ctx.restore();
  }
  return out;
}

/** The patch's opaque area, `inset` pixels smaller all round. */
function insideOf(patch, inset) {
  const inside = canvasOf(patch.width, patch.height);
  const ctx = inside.getContext('2d');
  ctx.drawImage(patch, 0, 0);
  const copy = canvasOf(patch.width, patch.height);
  const copyCtx = copy.getContext('2d');
  for (let pass = 0; pass < inset; pass += 1) {
    copyCtx.clearRect(0, 0, copy.width, copy.height);
    copyCtx.drawImage(inside, 0, 0);
    ctx.globalCompositeOperation = 'destination-in';
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) ctx.drawImage(copy, dx, dy);
    ctx.globalCompositeOperation = 'source-over';
  }
  return inside;
}

function ringPath(ring) {
  const path = new Path2D();
  ring.forEach((point, i) => (i === 0 ? path.moveTo(point.x, point.y) : path.lineTo(point.x, point.y)));
  path.closePath();
  return path;
}

function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  return canvas;
}

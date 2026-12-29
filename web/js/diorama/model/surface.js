/**
 * surface.js -- what a layer's top and sides are like in the 3D model (2026-12-28,
 * CLAUDE.md decision 59). The PNG layers ignore it: a token is always a flat slab.
 *
 *   top 'flat'  a playable area with a cliff all round. The default, and most layers.
 *   top 'ramp'  one tilted plane, from the layer's base up to its height.
 *   top 'hill'  slopes up from its outline over `width` map pixels, then flat.
 */

export const TOPS = Object.freeze([['flat', 'Flat, with cliffs'], ['ramp', 'Ramp'], ['hill', 'Slope on all sides']]);
export const SIDES = Object.freeze([['rock', 'Rock'], ['blocks', 'Stone blocks'], ['plain', 'Plain']]);

/** Which way a ramp climbs, in degrees clockwise from "to the right". */
export const CLIMBS = Object.freeze([
  [0, 'Right'], [45, 'Down and right'], [90, 'Down'], [135, 'Down and left'],
  [180, 'Left'], [225, 'Up and left'], [270, 'Up'], [315, 'Up and right'],
]);

export const SURFACE_LIMITS = Object.freeze({ minWidth: 10, maxWidth: 1000 });
export const DEFAULT_SURFACE = Object.freeze({ top: 'flat', angle: 270, width: 150, side: 'rock' });

const oneOf = (list, value, fallback) => (list.some(([id]) => id === value) ? value : fallback);

/** Field by field: older layers have none of it, a hand-edited file may have some. */
export function normaliseSurface(raw) {
  return {
    top: oneOf(TOPS, raw?.top, DEFAULT_SURFACE.top),
    angle: Number.isFinite(raw?.angle) ? ((raw.angle % 360) + 360) % 360 : DEFAULT_SURFACE.angle,
    width: Number.isFinite(raw?.width) ? Math.min(SURFACE_LIMITS.maxWidth, Math.max(SURFACE_LIMITS.minWidth, raw.width)) : DEFAULT_SURFACE.width,
    side: oneOf(SIDES, raw?.side, DEFAULT_SURFACE.side),
  };
}

export const MODEL_LIMITS = Object.freeze({ minWidth: 1, maxWidth: 500, minScale: 0.1, maxScale: 100 });
export const DEFAULT_MODEL = Object.freeze({ width: 30, heightScale: 1 });

/** The whole model's size: how wide the map is in Unity units, and what a height of 1 comes to. */
export function normaliseModel(raw) {
  const number = (value, fallback, min, max) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback);
  return {
    width: number(raw?.width, DEFAULT_MODEL.width, MODEL_LIMITS.minWidth, MODEL_LIMITS.maxWidth),
    heightScale: number(raw?.heightScale, DEFAULT_MODEL.heightScale, MODEL_LIMITS.minScale, MODEL_LIMITS.maxScale),
  };
}

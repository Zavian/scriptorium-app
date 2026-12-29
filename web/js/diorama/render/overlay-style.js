/**
 * overlay-style.js -- how a selection is marked on top of unknown artwork.
 *
 * ============================================================================
 * THE REPORT, AND WHY A TINT CANNOT BE THE ANSWER.
 * ============================================================================
 *
 * Emanuele, stage 5: "the visibility of a region (the yellow tint) is a bit
 * difficult to tell, i think a bit more contrast could be useful".
 *
 * The failure is specific and it is not "the alpha is too low". Stages 1-4 marked
 * the selected polygon with a flat gold wash, and gold over the castle's
 * yellow-brown courtyard is **the same colour as the courtyard**: raising the alpha
 * makes it a slightly stronger yellow-brown, which is still not a mark. Any single
 * colour has some patch of battlemap it disappears into, and a battlemap is
 * precisely a picture containing every colour a landscape has. Tuning the hue for
 * this map would move the blind spot to a different map.
 *
 * SO THE CONTRAST IS CARRIED BY LIGHTNESS IN BOTH DIRECTIONS AT ONCE, not by hue.
 * Everything in here paints a dark mark and a light mark side by side:
 *
 *   - `hatchPattern` is a 45-degree hatch of alternating near-black and near-white
 *     stripes with a clear gap between them. Whatever is underneath, one of the two
 *     stripes contrasts with it -- the dark one on pale sand, the light one on deep
 *     water -- so the region reads as marked on every surface. The clear gap is half
 *     the pattern, which is what keeps the art legible through it; the point is to
 *     mark the region, not to hide it.
 *   - `strokeTwoTone` draws an outline twice, a wide dark pass under a narrow light
 *     one, so the boundary is a light line with a dark halo. This is not a new idea
 *     in this project: the snap-comparison screenshot in `diorama-smoke.js` already
 *     draws its crosses black-under-white, with the comment "a white cross on pale
 *     sand and a black one on dark water are each invisible on their own". That was
 *     true of a 20px cross in a screenshot and it is true of a 3000px coastline on
 *     the canvas.
 *
 * Hue still does a job, just not this one: the *selected* shape keeps a faint gold
 * tint and the unselected ones a faint blue one, so "which of these is selected" is
 * answerable at a glance. Hue says WHICH; the two-tone treatment says THAT.
 *
 * EVERYTHING HERE IS IN SCREEN PIXELS, like the vertex handles in `view.js` and for
 * the same reason: a hatch measured in map pixels would be a solid wash at 8% zoom
 * on a 5040px map and four enormous bands at 400%. A mark whose density depends on
 * the zoom is a mark the user cannot form a habit about.
 */

/**
 * Hatch geometry, in SCREEN pixels.
 *
 * `PERIOD` is one dark stripe, one light stripe and a clear gap. 10px at 45 degrees
 * puts roughly seven stripe pairs across a 100px feature, which is dense enough to
 * read as a fill rather than as a few stray lines and coarse enough that the art
 * underneath is still recognisable. `STRIPE` is 2.5 so the two stripes together
 * cover half the area and the gap is the other half -- the split that makes the mark
 * unmissable while leaving the map readable.
 */
const PERIOD = 10;
const STRIPE = 2.5;

/**
 * Stripe alpha.
 *
 * 0.42 of black and 0.42 of white shift a mid-tone by roughly fifty levels in each
 * direction, which is far above the few-levels difference the old flat gold wash
 * managed against the courtyard. It is deliberately the same value for both, so the
 * mark has no net brightness: a region does not look darker or lighter than its
 * surroundings, it looks *striped*, which is harder to mistake for a feature of the
 * art than a uniform shading is.
 */
const DARK = 'rgba(0, 0, 0, 0.42)';
const LIGHT = 'rgba(255, 255, 255, 0.42)';

/**
 * Patterns are expensive to build and there are at most a couple of distinct device
 * pixel ratios in a session, so they are cached by the resolution they were built
 * for. Keyed by dpr alone because nothing else about the pattern varies.
 */
const patternCache = new Map();

/**
 * A 45-degree two-tone hatch, as a `CanvasPattern` in the caller's user space.
 *
 * BUILT AT DEVICE RESOLUTION AND SCALED BACK DOWN. The tile is drawn `dpr` times
 * larger and the pattern's own transform divides by `dpr`, so the stripes land on
 * whole device pixels and come out crisp instead of as a grey blur -- the same
 * reasoning as `resizeCanvasIfNeeded` in `diorama.js`, one level down.
 *
 * THE TILE IS SQUARE AND THE ROTATION IS THE PATTERN'S, NOT THE CONTEXT'S. Drawing
 * diagonal lines into the tile directly means getting the wraparound right at two
 * corners, which is three extra draws and a seam if any of them is off by a pixel. A
 * square tile of vertical bands tiles perfectly by construction; rotating the
 * pattern afterwards costs nothing and cannot seam.
 *
 * @param {CanvasRenderingContext2D} ctx The context the pattern will be used on.
 * @param {number} dpr Device pixel ratio the canvas bitmap is scaled by.
 * @returns {CanvasPattern}
 */
export function hatchPattern(ctx, dpr = 1) {
  const key = Math.round(dpr * 100);
  const cached = patternCache.get(key);
  if (cached) return cached;

  const scale = Math.max(1, dpr);
  const tile = document.createElement('canvas');
  tile.width = Math.round(PERIOD * scale);
  tile.height = Math.round(PERIOD * scale);
  const tx = tile.getContext('2d');
  tx.scale(scale, scale);
  tx.fillStyle = DARK;
  tx.fillRect(0, 0, STRIPE, PERIOD);
  tx.fillStyle = LIGHT;
  tx.fillRect(STRIPE, 0, STRIPE, PERIOD);
  // The remaining PERIOD - 2 * STRIPE is left untouched, which is the clear gap.

  const pattern = ctx.createPattern(tile, 'repeat');
  // -45 so the stripes run from bottom-left to top-right. Either diagonal works;
  // what matters is that it is a diagonal, because horizontal or vertical stripes
  // line up with the straight walls and roof ridges of drawn map art and read as
  // part of the drawing.
  pattern.setTransform(new DOMMatrix().rotate(-45).scale(1 / scale));
  patternCache.set(key, pattern);
  return pattern;
}

/**
 * Strokes the CURRENT PATH twice: a wide dark pass, then a narrow light one.
 *
 * The caller owns the path, so this works for a polygon, a lasso stroke or anything
 * else. It does not save/restore -- the callers here already do, and a helper that
 * quietly resets the context is a helper that fights whoever wraps it.
 *
 * @param {CanvasRenderingContext2D} ctx With a path already built.
 * @param {Object} [options]
 * @param {number} [options.width] Width of the visible (light) line.
 * @param {string} [options.light] The inner colour. Defaults to white.
 * @param {number[]} [options.dash] Dash pattern, applied to both passes.
 */
export function strokeTwoTone(ctx, { width = 1.5, light = '#ffffff', dash = null } = {}) {
  if (dash) ctx.setLineDash(dash);
  // The halo is the line plus two pixels of surround. Any wider and a dashed line's
  // gaps close up; any narrower and the halo vanishes on a busy texture.
  ctx.lineWidth = width + 2.5;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
  ctx.stroke();
  ctx.lineWidth = width;
  ctx.strokeStyle = light;
  ctx.stroke();
  if (dash) ctx.setLineDash([]);
}

/**
 * How dark everything outside the isolated region goes.
 *
 * ============================================================================
 * ISOLATE: PHOTOSHOP'S "VIEW MASK", AND WHY IT IS DIMMED RATHER THAN BLACK.
 * ============================================================================
 *
 * The other half of the report: "perhaps even a button to isolate the region itself
 * (similar to me showing a mask on photoshop vs hiding it)". The question it answers
 * is "is this the shape I meant", and a hatch cannot answer it -- a hatch tells you
 * where the boundary is, not whether the boundary is in the right place, because you
 * are still looking at the whole map and judging a line against it.
 *
 * ISOLATE REMOVES THE JUDGEMENT. Everything outside the region goes dark and the
 * region itself is shown with NO overlay at all, so what is on screen is the art the
 * layer will actually export. A tower that is half a tower is then obvious, where
 * under a hatch it is a line that looks approximately right.
 *
 * 0.88 AND NOT 1.0, which was the first instinct. At full black the map's own frame
 * of reference goes with it: a tower isolated on pure black could be anywhere on the
 * map, and the thing most worth checking is often whether the region is in the right
 * *place* relative to the coastline. At 0.88 the surroundings are a faint ghost --
 * enough to locate the region, nowhere near enough to be confused with it.
 */
export const ISOLATE_VEIL = 'rgba(8, 9, 13, 0.88)';

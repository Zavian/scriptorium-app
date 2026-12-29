/**
 * compositor.js -- paints a page: its background, then every layer, with each
 * layer's blend mode applied against the page and nothing else.
 *
 * THIS IS THE FILE STAGE 4's DESIGN NOTE WAS ABOUT. CLAUDE.md and RECAP.md both
 * said blend modes would want a per-layer offscreen canvas "so a layer
 * composites against the page rather than against the whole scene", and that it
 * was the one part worth designing before typing. Here is why, in the two
 * independent senses that turned out to be hiding behind one sentence.
 *
 * 1. A LAYER IS A GROUP, NOT A SEQUENCE OF DRAW CALLS.
 *    `globalCompositeOperation` applies to each drawing operation separately.
 *    A text layer is one `fillText` per line; an image layer with a missing
 *    bitmap is a fill, then a stroke, then a label. Set `multiply` and paint
 *    them straight onto the page and each operation multiplies against the
 *    result of the one before it -- so the layer blends with *itself* wherever
 *    its own marks overlap, and anti-aliased glyph edges overlap by a fraction
 *    of a pixel everywhere. Photoshop flattens a layer first and composites the
 *    flattened result once. So do we: the layer is drawn onto a transparent
 *    offscreen canvas with `source-over`, and that canvas is composited onto
 *    the page in a single operation.
 *    Opacity rides along with it. `globalAlpha` per draw call would fade each
 *    line of text independently, which is visible wherever two marks overlap;
 *    applied to the flattened layer it is what the Opacity slider means.
 *
 * 2. THE BACKDROP MUST BE THE PAGE, NOT THE SCREEN.
 *    `globalCompositeOperation` blends against whatever is already in the
 *    canvas. The editor's canvas is the whole infinite-canvas view: a dark void
 *    colour, a dot grid, a drop shadow, and a checkerboard under see-through
 *    pages. Multiplying a paper texture against that gives a result that is not
 *    wrong so much as meaningless, and -- the part that matters -- it is not
 *    what the PNG export produces, because the export's canvas starts
 *    transparent and holds only the page. An export that does not match the
 *    preview is worse than no feature.
 *    So the page is composited on its own surface, by this module, and BOTH the
 *    editor and the exporter use it. There is one page-rendering path in the
 *    app; "the export matches the canvas" is then a property of the
 *    architecture rather than a thing to keep testing for. (It is tested anyway,
 *    pixel for pixel, in server/tools/blend-smoke.js -- see decision 15 on why
 *    this project does not trust a render it has not read back.)
 *
 * THE SURFACE IS A WINDOW ON THE PAGE, NOT THE WHOLE PAGE. The editor asks for
 * only the part of the page that is on screen, at `zoom x dpr`, so the bitmap
 * is never larger than the canvas however far in the user zooms -- a letter
 * sheet at 400% would otherwise be a 14-megapixel allocation per frame. That is
 * safe because blending is per-pixel: no blend mode in the table reads a
 * neighbouring pixel, so a window gives the same answer as the whole page. If a
 * blur-based effect is ever added (shadow and glow are the rest of stage 4),
 * that stops being true at the window's edge and the window will need a margin
 * of at least the blur radius.
 *
 * The two canvases are kept and resized rather than reallocated, because this
 * runs once per handout per animation frame.
 */

import { drawLayer } from './draw-layer.js';
import { blendModeInfo } from './blend-modes.js';
import { alphaOf } from '../util/colour.js';
import { maskSource } from '../model/masks.js';

/**
 * A compositor owns its scratch bitmaps, so make one and keep it. Two are
 * enough: the page being built, and the single layer being flattened.
 *
 * @returns {{renderPage: Function}}
 */
export function createCompositor() {
  const page = makeSurface();
  const scratch = makeSurface();
  const tint = makeSurface();

  /**
   * Draws background + layers and returns the bitmap. The returned canvas is
   * REUSED on the next call, so read it (or draw it somewhere) before calling
   * again -- which both callers do immediately.
   *
   * @param {Object} options
   * @param {Array} options.layers Resolved layers, bottom-first (resolve.js sorts them).
   * @param {?string} options.background Page background colour, or null for none.
   * @param {number} options.pageWidth Page size in page px.
   * @param {number} options.pageHeight
   * @param {number} options.width Output bitmap size, in device px.
   * @param {number} options.height
   * @param {number} options.scale Device px per page px.
   * @param {number} [options.originX] Device-px offset of page x=0 within the
   *   bitmap. The transform is `[scale, 0, 0, scale, originX, originY]`, so a
   *   caller that wants the whole page passes 0 and a caller showing a scrolled
   *   window passes the (possibly negative, possibly fractional) offset that
   *   keeps its own pixel grid aligned.
   * @param {number} [options.originY]
   * @param {?string} [options.skipLayerId] A layer not to draw -- the editor
   *   hides the layer being text-edited, which the overlay <textarea> shows.
   * @returns {HTMLCanvasElement}
   */
  function renderPage({
    layers,
    background,
    pageWidth,
    pageHeight,
    width,
    height,
    scale,
    originX = 0,
    originY = 0,
    skipLayerId = null,
  }) {
    const pageWidthPx = Math.max(1, Math.round(width));
    const pageHeightPx = Math.max(1, Math.round(height));
    const ctx = page.prepare(pageWidthPx, pageHeightPx);
    const transform = [scale, 0, 0, scale, originX, originY];
    ctx.setTransform(...transform);

    // A fresh surface is fully transparent, so "no background" is simply not
    // painting one -- and a background with alpha stays see-through, which is
    // how a handout exports with transparency. Identical to what the exporter
    // did before this module existed, deliberately.
    if (background && alphaOf(background) > 0) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, pageWidth, pageHeight);
    }

    // No clip to the page rectangle is needed, and that is worth stating
    // because the old code had one. The surface *is* the page (or a window on
    // it), so anything hanging off the sheet's edge falls outside the bitmap by
    // construction. Which matters: `putImageData` below ignores clipping
    // regions, so a clip here would have applied to some modes and not others.
    for (const layer of layers) {
      if (layer.hidden) continue;
      if (skipLayerId && layer.id === skipLayerId) continue;

      const mode = blendModeInfo(layer.style.blendMode);
      const mask = maskSource(layer);
      const effects = effectsOf(layer.style);
      const fill = clampOpacity(layer.style.fill ?? 1);
      if (mode.id === 'normal' && !mask && !effects && fill === 1) {
        // Nothing to isolate: source-over at the layer's own opacity is both
        // correct and the cheap path, and it is what every sheet in every
        // existing document uses.
        drawLayer(ctx, layer);
        continue;
      }

      const layerCtx = scratch.prepare(pageWidthPx, pageHeightPx);
      layerCtx.setTransform(...transform);
      // `flatten` leaves opacity off: it belongs to the composite below.
      drawLayer(layerCtx, layer, { flatten: true });

      // A MASK (decision 45) is applied to the flattened layer, before it meets
      // the page: that is what a Photoshop layer mask does, and it is why a masked
      // layer always takes this isolated path even at Normal. Masking each draw
      // call instead would mask nothing -- the mask has to cut the finished layer.
      if (mask) applyMask(layerCtx, layer, mask);

      const opacity = clampOpacity(layer.style.opacity);

      // LAYER EFFECTS (decision 46), under the paint and in Photoshop's order:
      // drop shadow, then outer glow, each composited onto the page with its OWN
      // blend mode. Built from the flattened, masked layer, so a faded word casts a
      // faded shadow. Opacity governs them; Fill does not -- that is the whole
      // difference between the two sliders.
      if (effects) {
        drawEffects(ctx, scratch.canvas, tint, effects, opacity, scale, pageWidthPx, pageHeightPx);
      }

      const paint = opacity * fill;
      if (mode.id === 'normal') {
        compositeNative(ctx, scratch.canvas, 'source-over', paint);
      } else if (mode.composite) {
        compositeNative(ctx, scratch.canvas, mode.composite, paint);
      } else {
        compositeComputed(ctx, layerCtx, mode.blend, paint, {
          layer,
          transform,
          width: pageWidthPx,
          height: pageHeightPx,
        });
      }
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return page.canvas;
  }

  return { renderPage };
}

/**
 * Cuts a flattened layer by its mask. The mask is drawn over the layer's own box
 * -- translated, rotated and stretched exactly as `drawLayer` places the layer --
 * with `destination-in`, so the layer keeps only as much alpha as the mask has.
 *
 * Outside the box the mask has no pixels, so `destination-in` clears whatever
 * the layer drew there (text spilling past its box, for instance). That is the
 * same as a Photoshop mask whose surroundings are black, and it is stated in the
 * README rather than discovered.
 */
function applyMask(layerCtx, layer, mask) {
  const { frame } = layer;
  layerCtx.save();
  layerCtx.translate(frame.x + frame.w / 2, frame.y + frame.h / 2);
  if (frame.rotation) layerCtx.rotate((frame.rotation * Math.PI) / 180);
  layerCtx.translate(-frame.w / 2, -frame.h / 2);
  layerCtx.globalCompositeOperation = 'destination-in';
  layerCtx.drawImage(mask, 0, 0, frame.w, frame.h);
  layerCtx.restore();
}

const EFFECT_BLENDS = { normal: 'source-over', multiply: 'multiply', screen: 'screen' };

/**
 * The layer's effects as plain numbers, or null when it has none. Kept apart
 * from the drawing so `effectsExtent` -- which the editor needs to size its
 * window -- reads exactly the same values.
 */
export function effectsOf(style) {
  const list = [];
  if (style.shadow) {
    const angle = ((Number(style.shadowAngle) || 0) * Math.PI) / 180;
    const distance = Math.max(0, Number(style.shadowDistance) || 0);
    list.push({
      kind: 'shadow',
      colour: style.shadowColour || '#000000',
      opacity: clampOpacity(style.shadowOpacity),
      // The light comes FROM the angle, so the shadow falls the other way.
      dx: -Math.cos(angle) * distance,
      dy: Math.sin(angle) * distance,
      size: Math.max(0, Number(style.shadowSize) || 0),
      composite: EFFECT_BLENDS[style.shadowBlend] ?? 'multiply',
    });
  }
  if (style.glow) {
    list.push({
      kind: 'glow',
      colour: style.glowColour || '#ffe7a3',
      opacity: clampOpacity(style.glowOpacity),
      dx: 0,
      dy: 0,
      size: Math.max(0, Number(style.glowSize) || 0),
      composite: EFFECT_BLENDS[style.glowBlend] ?? 'screen',
    });
  }
  return list.length > 0 ? list : null;
}

/**
 * How far, in PAGE px, a layer's effects reach beyond the layer itself. The
 * editor widens the window it asks the compositor for by this much, because a
 * blur needs the pixels just outside the visible area to come out the same as
 * in the export (the caveat decision 36 wrote down for exactly this stage).
 */
export function effectsExtent(style) {
  const effects = effectsOf(style);
  if (!effects) return 0;
  return Math.max(...effects.map((effect) => Math.hypot(effect.dx, effect.dy) + effect.size * 2));
}

/**
 * Shadow and glow: the layer's silhouette, tinted, blurred, offset, and
 * composited onto the page.
 *
 * SIZE IS A BLUR IN PAGE PX, scaled to device px with everything else, so the
 * export at 2x has the same softness relative to the page as the screen at 1x.
 * `blur(σ)` with σ = size / 2 is the Gaussian whose visible spread is about
 * `size`, which is what Photoshop's Size reads as.
 *
 * Canvas `filter` is Chromium's and Firefox's; Safari only gained it recently.
 * Scriptorium runs in Chrome on Windows, and the editor and exporter use the same
 * call, so where it exists both have it and where it did not both would lack it.
 */
function drawEffects(ctx, layerCanvas, tint, effects, opacity, scale, width, height) {
  for (const effect of effects) {
    if (effect.opacity <= 0) continue;
    const tintCtx = tint.prepare(width, height);
    tintCtx.drawImage(layerCanvas, 0, 0);
    tintCtx.globalCompositeOperation = 'source-in';
    tintCtx.fillStyle = effect.colour;
    tintCtx.fillRect(0, 0, width, height);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = opacity * effect.opacity;
    ctx.globalCompositeOperation = effect.composite;
    const sigma = (effect.size / 2) * scale;
    if (sigma > 0.01) ctx.filter = `blur(${sigma}px)`;
    ctx.drawImage(tint.canvas, effect.dx * scale, effect.dy * scale);
    ctx.restore();
  }
}

/** Composites the flattened layer with a blend mode Canvas 2D already has. */
function compositeNative(ctx, layerCanvas, composite, opacity) {
  ctx.save();
  // Device pixels: the two bitmaps are the same size and aligned, so the
  // composite is 1:1 and must not be run through the page transform again.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = opacity;
  ctx.globalCompositeOperation = composite;
  ctx.drawImage(layerCanvas, 0, 0);
  ctx.restore();
}

/**
 * Composites the flattened layer with a blend function Canvas does not have.
 *
 * Only the layer's own bounding box is read and written. On a letter sheet a
 * full-surface `getImageData` is ~3 MB of copying each way, and a signature
 * occupies 2% of the page; the box keeps the hand-rolled modes in the same
 * performance class as the native ones for everything except a full-page paper
 * texture, where there is nothing to save.
 */
function compositeComputed(ctx, layerCtx, blend, opacity, { layer, transform, width, height }) {
  const box = deviceBounds(layer.frame, transform, width, height);
  if (!box) return;

  const backdrop = ctx.getImageData(box.x, box.y, box.w, box.h);
  const source = layerCtx.getImageData(box.x, box.y, box.w, box.h);
  blendPixels(backdrop.data, source.data, blend, opacity);

  ctx.save();
  // `putImageData` is in device pixels and honours neither the transform nor
  // the alpha; everything it needs has already been folded into the data.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.putImageData(backdrop, box.x, box.y);
  ctx.restore();
}

/**
 * The W3C Compositing and Blending alpha model, per channel, in place.
 *
 * This is the same arithmetic the browser runs for the native modes, which is
 * the point: a hand-rolled Linear Light over a half-transparent layer has to
 * behave the way Multiply does, or the two halves of the mode list disagree
 * about what opacity means.
 *
 *   co = as x ab x B(Cb, Cs) + as x (1 - ab) x Cs + ab x (1 - as) x Cb
 *   ao = as + ab x (1 - as)
 *
 * The blend function only applies where both layers are present (the first
 * term); where the backdrop is transparent the source shows through unblended,
 * which is why a multiply layer over empty page does not go black.
 *
 * `data` is non-premultiplied RGBA bytes, which is what ImageData holds.
 */
function blendPixels(backdrop, source, blend, opacity) {
  for (let index = 0; index < backdrop.length; index += 4) {
    const alphaSource = (source[index + 3] / 255) * opacity;
    if (alphaSource === 0) continue;
    const alphaBackdrop = backdrop[index + 3] / 255;
    const alphaOut = alphaSource + alphaBackdrop * (1 - alphaSource);
    if (alphaOut === 0) continue;

    for (let channel = 0; channel < 3; channel += 1) {
      const sourceValue = source[index + channel] / 255;
      const backdropValue = backdrop[index + channel] / 255;
      const blended = blend(backdropValue, sourceValue);
      const out =
        (alphaSource * alphaBackdrop * blended +
          alphaSource * (1 - alphaBackdrop) * sourceValue +
          alphaBackdrop * (1 - alphaSource) * backdropValue) /
        alphaOut;
      backdrop[index + channel] = Math.round(out * 255);
    }
    backdrop[index + 3] = Math.round(alphaOut * 255);
  }
}

/**
 * The axis-aligned device-pixel box a layer's frame can mark, clamped to the
 * surface. Rotation is why this is not just four multiplications: a rotated box
 * reaches beyond its own width and height, and a box one pixel too small loses
 * a visible corner of the blend.
 *
 * @returns {?{x: number, y: number, w: number, h: number}} null when the layer
 *   falls entirely outside the surface.
 */
function deviceBounds(frame, [scale, , , , originX, originY], width, height) {
  const centreX = frame.x + frame.w / 2;
  const centreY = frame.y + frame.h / 2;
  const angle = ((frame.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [dx, dy] of [
    [-frame.w / 2, -frame.h / 2],
    [frame.w / 2, -frame.h / 2],
    [frame.w / 2, frame.h / 2],
    [-frame.w / 2, frame.h / 2],
  ]) {
    const pageX = centreX + dx * cos - dy * sin;
    const pageY = centreY + dx * sin + dy * cos;
    minX = Math.min(minX, pageX * scale + originX);
    minY = Math.min(minY, pageY * scale + originY);
    maxX = Math.max(maxX, pageX * scale + originX);
    maxY = Math.max(maxY, pageY * scale + originY);
  }

  // One pixel of slack each way covers anti-aliasing on the outermost edge and
  // the rounding above; it costs nothing and a missing edge pixel is visible.
  const x = Math.max(0, Math.floor(minX) - 1);
  const y = Math.max(0, Math.floor(minY) - 1);
  const right = Math.min(width, Math.ceil(maxX) + 1);
  const bottom = Math.min(height, Math.ceil(maxY) + 1);
  if (right <= x || bottom <= y) return null;
  return { x, y, w: right - x, h: bottom - y };
}

function clampOpacity(value) {
  const opacity = Number(value);
  if (!Number.isFinite(opacity)) return 1;
  return opacity < 0 ? 0 : opacity > 1 ? 1 : opacity;
}

/**
 * A canvas that is resized rather than replaced.
 *
 * Setting `width` clears the bitmap, which is what we want on a resize; when
 * the size has not changed, `clearRect` is the cheaper way to get the same
 * blank surface. Skipping the clear is not an option -- the previous frame's
 * pixels would be the backdrop every blend mode saw.
 */
function makeSurface() {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  return {
    canvas,
    prepare(width, height) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, width, height);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      return ctx;
    },
  };
}

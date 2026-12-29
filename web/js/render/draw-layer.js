/**
 * draw-layer.js -- paints one resolved layer.
 *
 * The caller has already put the context into PAGE coordinates for the layer's
 * handout (translate to the sheet's screen position, scale by zoom), so
 * everything here is in page px and needs no knowledge of the camera. That is
 * also why the same function will work for export: point it at an offscreen
 * canvas scaled 1:1 and the output is identical.
 *
 * BLEND MODE IS NOT HERE, and that is the design decision of stage 4. A blend
 * mode cannot be a `globalCompositeOperation` set in this function, because
 * this function draws a layer with several operations (one `fillText` per line)
 * and a composite operation applies to each of them separately -- so the layer
 * would blend with itself. It is applied by `render/compositor.js`, which
 * flattens one call to this function onto its own canvas and composites that
 * once. Read the header of that file before changing anything here.
 *
 * WHAT IS STILL OUTSTANDING in stage 4: shadow and glow. Those *do* belong in
 * `beginLayerPaint` below, as `ctx.shadowColor` / `shadowBlur` / `shadowOffset`
 * -- with one caveat written down while it was fresh: the compositor hands this
 * function a *window* on the page, so a blur that reaches past the window's
 * edge will be cut off. Give the window a margin of the blur radius when that
 * work starts.
 */

import { layoutText, applyTextStyle } from './text-layout.js';
import { getAsset } from '../model/assets.js';

/**
 * Applies the per-layer paint state. Returns nothing; the caller is inside a
 * save()/restore() pair.
 *
 * @param {boolean} flatten True when the compositor is rendering this layer
 *   into an isolated bitmap it will fade itself. Opacity then belongs to that
 *   composite, not to each draw call: `globalAlpha` here would fade every line
 *   of text separately, which shows up wherever two marks overlap.
 */
function beginLayerPaint(ctx, layer, flatten) {
  if (!flatten) ctx.globalAlpha *= layer.style.opacity ?? 1;
}

/**
 * Draws a layer.
 *
 * @param {CanvasRenderingContext2D} ctx In page coordinates for this handout.
 * @param {Object} layer A resolved layer from model/resolve.js.
 * @param {{flatten?: boolean}} [options] See `beginLayerPaint`. Set by
 *   render/compositor.js only.
 */
export function drawLayer(ctx, layer, { flatten = false } = {}) {
  if (layer.hidden) return;
  const { frame } = layer;
  ctx.save();
  // Rotate about the box's centre: it is what handles imply and what every
  // other editor does, so any other choice feels like a bug.
  ctx.translate(frame.x + frame.w / 2, frame.y + frame.h / 2);
  if (frame.rotation) ctx.rotate((frame.rotation * Math.PI) / 180);
  ctx.translate(-frame.w / 2, -frame.h / 2);
  beginLayerPaint(ctx, layer, flatten);

  if (layer.type === 'text') drawTextLayer(ctx, layer);
  else if (layer.type === 'image') drawImageLayer(ctx, layer);

  ctx.restore();
}

function drawTextLayer(ctx, layer) {
  const { style, frame } = layer;
  const layout = layoutText(layer.text, style, frame.w, ctx);
  applyTextStyle(ctx, style);
  ctx.fillStyle = style.colour;

  // Vertical alignment inside the box. Boxes that size themselves to their text
  // (autoHeight) have nothing to align, so this only bites on boxes the user
  // resized by hand -- which is exactly when they asked for it.
  const slack = Math.max(0, frame.h - layout.height);
  const top =
    style.valign === 'middle' ? slack / 2 : style.valign === 'bottom' ? slack : 0;

  layout.lines.forEach((line, index) => {
    const lineTop = top + index * layout.lineHeight;
    const leading = layout.lineHeight - (layout.ascent + layout.descent);
    const baseline = lineTop + leading / 2 + layout.ascent;
    let x = 0;
    if (style.align === 'center') x = (frame.w - line.width) / 2;
    else if (style.align === 'right') x = frame.w - line.width;
    ctx.fillText(line.text, x, baseline);
  });
}

function drawImageLayer(ctx, layer) {
  const { frame, style } = layer;
  const asset = layer.assetId ? getAsset(layer.assetId) : null;

  if (!asset) {
    drawMissingImage(ctx, frame, layer.assetId ? 'Image not loaded' : 'No image chosen');
    return;
  }

  const scale =
    style.fit === 'cover'
      ? Math.max(frame.w / asset.width, frame.h / asset.height)
      : style.fit === 'contain'
        ? Math.min(frame.w / asset.width, frame.h / asset.height)
        : null;

  if (scale === null) {
    ctx.drawImage(asset.image, 0, 0, frame.w, frame.h); // fill: stretch
    return;
  }

  const width = asset.width * scale;
  const height = asset.height * scale;
  const x = (frame.w - width) / 2;
  const y = (frame.h - height) / 2;

  if (style.fit === 'cover') {
    // Cover overflows the box by design, so clip it to the box.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, frame.w, frame.h);
    ctx.clip();
    ctx.drawImage(asset.image, x, y, width, height);
    ctx.restore();
    return;
  }
  ctx.drawImage(asset.image, x, y, width, height);
}

/**
 * A visible placeholder. An image layer with no bitmap must look deliberate --
 * an empty rectangle reads as a bug in the editor rather than a missing file,
 * and after a page reload (stage 2 keeps assets in memory only) this is what
 * the user sees.
 */
function drawMissingImage(ctx, frame, message) {
  ctx.save();
  ctx.strokeStyle = 'rgba(150, 120, 60, 0.9)';
  ctx.fillStyle = 'rgba(150, 120, 60, 0.12)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.fillRect(0, 0, frame.w, frame.h);
  ctx.strokeRect(1, 1, frame.w - 2, frame.h - 2);
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(90, 70, 30, 0.85)';
  ctx.font = "600 14px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(message, frame.w / 2, frame.h / 2);
  ctx.restore();
}

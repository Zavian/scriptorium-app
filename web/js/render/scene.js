/**
 * scene.js -- draws the whole canvas, once per animation frame.
 *
 * The renderer is stateless: it is handed the camera, the resolved handouts and
 * the current interaction state, and it paints them. It never reads the store
 * and never keeps a display list. That is what makes "the screen is wrong"
 * always a question about the data, never about a stale cache in here.
 *
 * Cost, for the record: one full repaint per frame, no dirty rectangles. At a
 * handful of sheets with tens of text layers that is comfortably under a frame
 * budget, and partial repaint is the kind of optimisation that quietly breaks
 * rotation and shadows. If it ever does get slow, cache each handout's surface
 * keyed by its resolved state -- `render/compositor.js` already produces one
 * bitmap per handout per frame, so the cache has somewhere obvious to go. Do
 * not start tracking dirty rectangles by hand.
 *
 * SINCE STAGE 4 THE PAGE IS NOT PAINTED DIRECTLY ONTO THIS CANVAS. It is
 * composited on its own surface and blitted in, because blend modes need the
 * page as their backdrop rather than the editor's void and grid. See
 * `drawPageSurface` below.
 */

import { createCompositor, effectsExtent } from './compositor.js';
import { drawChrome } from './chrome.js';
import { isTranslucent } from '../util/colour.js';

/**
 * One compositor for the whole editor view.
 *
 * It is shared between handouts within a frame, which is safe because its
 * surface is read (blitted to the screen) immediately after each page is
 * rendered and before the next one starts. It is NOT shared with the exporter;
 * see the note on that in export/render-artboard.js.
 */
const compositor = createCompositor();

const VOID_COLOUR = '#16130f';
const GRID_COLOUR = 'rgba(250, 244, 232, 0.05)';
const PAGE_EDGE = 'rgba(0, 0, 0, 0.55)';
const LABEL_COLOUR = '#cfc2aa';
const LABEL_ACTIVE = '#f0b53f';

/** The transparency checkerboard. Screen-space, so the squares never scale. */
const CHECKER_LIGHT = '#8b909c';
const CHECKER_DARK = '#6f7480';
const CHECKER_SIZE = 9;

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {Object} options
 * @param {Object} options.camera
 * @param {{width: number, height: number}} options.viewport CSS px.
 * @param {number} options.dpr Device pixel ratio the canvas was sized for.
 * @param {Array<{handout: Object, resolved: Object}>} options.scenes
 * @param {?string} options.activeHandoutId
 * @param {string[]} options.selection Block ids, within the active handout.
 * @param {Object} options.interaction `{marquee, guides, editingBlockId}`.
 */
export function drawScene(ctx, options) {
  const { camera, viewport, dpr, scenes } = options;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewport.width, viewport.height);
  ctx.fillStyle = VOID_COLOUR;
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  drawGrid(ctx, camera, viewport);

  const visible = camera.visibleWorld(viewport);
  for (const scene of scenes) {
    if (!intersects(visible, boundsOf(scene.handout))) continue;
    drawHandout(ctx, scene, options);
  }

  drawChrome(ctx, options);
}

function boundsOf(handout) {
  return {
    x: handout.position.x,
    y: handout.position.y,
    width: handout.size.width,
    height: handout.size.height,
  };
}

function intersects(a, b) {
  return (
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  );
}

/**
 * A dot grid, purely so panning an empty canvas feels like moving rather than
 * like nothing happening. The step doubles until dots are at least 44 screen px
 * apart, which keeps the cost flat however far you zoom out.
 */
function drawGrid(ctx, camera, viewport) {
  if (camera.zoom < 0.08) return;
  let step = 100;
  while (step * camera.zoom < 44) step *= 2;
  while (step * camera.zoom > 200) step /= 2;

  const world = camera.visibleWorld(viewport);
  const startX = Math.floor(world.x / step) * step;
  const startY = Math.floor(world.y / step) * step;
  const size = camera.zoom > 1.5 ? 2 : 1.5;

  ctx.fillStyle = GRID_COLOUR;
  for (let wx = startX; wx < world.x + world.width + step; wx += step) {
    for (let wy = startY; wy < world.y + world.height + step; wy += step) {
      const point = camera.worldToScreen(wx, wy);
      ctx.fillRect(point.x, point.y, size, size);
    }
  }
}

function drawHandout(
  ctx,
  { handout, resolved },
  { camera, viewport, dpr, activeHandoutId, interaction = {} },
) {
  const origin = camera.worldToScreen(handout.position.x, handout.position.y);
  const width = handout.size.width * camera.zoom;
  const height = handout.size.height * camera.zoom;
  const isActive = handout.id === activeHandoutId;

  // Paper drop shadow, drawn in screen space so it stays a constant visual
  // weight at every zoom -- a shadow that scales with the page looks like a
  // 40px blur when you zoom in.
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  // The shadow needs something opaque to be cast by, and a see-through page has
  // nothing. Draw the checkerboard as the shadow caster instead.
  const background = resolved.page.background ?? '#ffffff';
  const seeThrough = isTranslucent(background);
  ctx.fillStyle = seeThrough ? CHECKER_LIGHT : background;
  ctx.fillRect(origin.x, origin.y, width, height);
  ctx.restore();

  // A transparent page has to LOOK transparent, or the user exports a PNG with
  // an alpha channel they did not know they asked for. The checkerboard is the
  // universal sign for it, and it goes UNDER the page rather than instead of
  // it, so a half-opaque wash still reads as half-opaque. The page's own
  // background is painted by the compositor below, not here: painting it twice
  // would stack two half-opaque washes into one three-quarters-opaque one.
  if (seeThrough) drawCheckerboard(ctx, origin.x, origin.y, width, height);

  drawPageSurface(ctx, { handout, resolved }, { camera, viewport, dpr, interaction });

  ctx.strokeStyle = isActive ? LABEL_ACTIVE : PAGE_EDGE;
  ctx.lineWidth = 1;
  ctx.strokeRect(origin.x + 0.5, origin.y + 0.5, width - 1, height - 1);

  // Name plate above the sheet, in screen space so it stays readable.
  ctx.fillStyle = isActive ? LABEL_ACTIVE : LABEL_COLOUR;
  ctx.font = "600 12px 'Bricolage Grotesque', 'Segoe UI', sans-serif";
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  const size = `${handout.size.width}×${handout.size.height}`;
  ctx.fillText(`${handout.name}  ·  ${size}`, origin.x, origin.y - 6);
}

/**
 * The page itself -- background and layers, with blend modes -- composited on
 * its own surface and blitted into the view.
 *
 * WHY NOT STRAIGHT ONTO THIS CANVAS, which is what stages 2 and 3 did and what
 * is obviously cheaper: a blend mode composites against whatever is already in
 * the canvas, and this canvas has the void colour, a dot grid, a drop shadow
 * and a checkerboard in it. Multiplying a paper texture against the editor's
 * furniture is meaningless, and -- the part that matters -- it is not what the
 * PNG export produces. One module paints a page and both callers use it, so the
 * preview and the export cannot drift. The reasoning is in full at the top of
 * render/compositor.js.
 *
 * ONLY THE VISIBLE PART of the page is composited, at `zoom x dpr`, so the
 * surface is never bigger than this canvas however far the user zooms in.
 *
 * The surface is aligned to the DEVICE pixel grid and blitted at an integer
 * offset, with the page's fractional screen position folded into the surface's
 * own transform instead. Blitting at a fractional offset would resample every
 * glyph through a second bilinear filter and the whole sheet would go soft --
 * which, unlike a wrong blend, is the kind of regression you would notice but
 * not be able to name.
 */
function drawPageSurface(ctx, { handout, resolved }, { camera, viewport, dpr, interaction }) {
  const scale = camera.zoom * dpr;
  const origin = camera.worldToScreen(handout.position.x, handout.position.y);
  const pageLeft = origin.x * dpr;
  const pageTop = origin.y * dpr;

  // The page rectangle, in device px, clipped to the canvas.
  const left = Math.max(0, pageLeft);
  const top = Math.max(0, pageTop);
  const right = Math.min(viewport.width * dpr, pageLeft + handout.size.width * scale);
  const bottom = Math.min(viewport.height * dpr, pageTop + handout.size.height * scale);
  if (right <= left || bottom <= top) return;

  const x = Math.floor(left);
  const y = Math.floor(top);
  const width = Math.ceil(right) - x;
  const height = Math.ceil(bottom) - y;

  // THE MARGIN (decision 46). A shadow or glow is a blur, and a blur near the
  // window's edge needs the pixels just beyond it: a layer half off-screen casts
  // its shadow onto the visible half too. So the compositor is asked for a window
  // wider by the effects' reach -- never past the page, which is where the export
  // stops as well -- and only the visible part is blitted.
  const reach = Math.ceil(
    Math.max(0, ...resolved.layers.filter((layer) => !layer.hidden).map((layer) => effectsExtent(layer.style))) * scale,
  );
  const wx = Math.max(Math.floor(pageLeft), x - reach);
  const wy = Math.max(Math.floor(pageTop), y - reach);
  const wRight = Math.min(Math.ceil(pageLeft + handout.size.width * scale), x + width + reach);
  const wBottom = Math.min(Math.ceil(pageTop + handout.size.height * scale), y + height + reach);

  const surface = compositor.renderPage({
    layers: resolved.layers,
    background: resolved.page.background,
    pageWidth: handout.size.width,
    pageHeight: handout.size.height,
    width: wRight - wx,
    height: wBottom - wy,
    scale,
    originX: pageLeft - wx,
    originY: pageTop - wy,
    // The layer being edited is shown by the overlay <textarea> instead, or the
    // user would see their text twice, half a pixel apart.
    skipLayerId: interaction.editingBlockId ?? null,
  });

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(surface, x - wx, y - wy, width, height, x, y, width, height);
  ctx.restore();
}

/** The familiar grey chequer, clipped to the page rectangle. */
function drawCheckerboard(ctx, x, y, width, height) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.fillStyle = CHECKER_LIGHT;
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = CHECKER_DARK;
  // Anchored to the page corner, not to the screen, so the squares do not crawl
  // across the paper while panning.
  for (let row = 0; row * CHECKER_SIZE < height; row += 1) {
    for (let column = row % 2; column * CHECKER_SIZE < width; column += 2) {
      ctx.fillRect(x + column * CHECKER_SIZE, y + row * CHECKER_SIZE, CHECKER_SIZE, CHECKER_SIZE);
    }
  }
  ctx.restore();
}

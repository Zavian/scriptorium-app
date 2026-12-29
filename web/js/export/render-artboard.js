/**
 * render-artboard.js -- draws one handout off-screen at its true size.
 *
 * THE RULE: an export must not depend on the view. Not the zoom, not the pan,
 * not the window size, not whether the sheet was scrolled off screen. So this
 * asks `render/compositor.js` for the page at `handout.size × scale`.
 * Screenshotting the visible canvas would have been fewer lines and would have
 * produced an image whose resolution depended on how far the user happened to
 * be zoomed in.
 *
 * IT IS THE SAME PAGE-RENDERING CODE THE EDITOR USES, which since stage 4 is a
 * stronger claim than "the same `drawLayer`". Blend modes depend on what is
 * underneath a layer, so an export that merely drew the same layers in the same
 * order could still differ from the preview -- the editor's canvas has a dark
 * void and a dot grid under the page, and the export has transparency. One
 * module owns "paint a page" and both callers hand it a surface; the match is
 * then structural rather than something to keep re-checking. It is checked
 * anyway, pixel for pixel, by server/tools/blend-smoke.js.
 *
 * FONTS MUST BE LOADED BEFORE ANYTHING IS RASTERISED. Canvas text has no
 * loading state: `fillText` with a font the browser has not fetched yet draws
 * silently in a default face and the export looks subtly wrong in a way nobody
 * notices until it is printed and handed to a player. `ensureFontsReady` below
 * fetches every face the document names, waits for `document.fonts.ready`, and
 * then ASKS whether each one is actually usable -- because "the promise
 * resolved" and "the font is available" are not the same claim, especially for
 * a face whose file turned out to be corrupt.
 *
 * IMAGES have the same failure mode and the same fix: `assetsReady()`.
 */

import { createCompositor } from '../render/compositor.js';
import { fontStringFor } from '../render/text-layout.js';
import { ensureFaceLoaded } from '../font-loader.js';
import { assetsReady } from '../model/assets.js';

/**
 * The exporter's own compositor, separate from the editor's.
 *
 * A compositor reuses its scratch bitmaps, so sharing one would mean an export
 * and an animation frame could be mid-composite on the same canvas at the same
 * time. Two compositors cost two bitmaps; the bug costs a torn PNG that only
 * appears when the user exports while something is animating.
 */
const compositor = createCompositor();

/** Export scales offered in the UI. Screen resolution only -- decision 4. */
export const EXPORT_SCALES = [
  { value: 1, label: '1× (actual size)' },
  { value: 2, label: '2× (retina / for shrinking)' },
];

/** Every host face id a resolved scene draws with. */
export function faceIdsIn(scenes) {
  const ids = new Set();
  for (const scene of scenes) {
    for (const layer of scene.resolved.layers) {
      if (layer.hidden || layer.type !== 'text') continue;
      if (layer.style.fontFaceId) ids.add(layer.style.fontFaceId);
    }
  }
  return [...ids];
}

/**
 * Makes sure every face is loaded and usable, then reports the truth.
 *
 * @param {Array} scenes
 * @returns {Promise<{ready: boolean, unavailable: Array<{faceId: string, label: string}>}>}
 *   `unavailable` lists faces the document asks for that this browser cannot
 *   draw with. The caller must surface it: exporting anyway is fine, exporting
 *   anyway *without saying so* is the bug this return value exists to prevent.
 */
export async function ensureFontsReady(scenes) {
  const ids = faceIdsIn(scenes);
  await Promise.all(ids.map((faceId) => ensureFaceLoaded(faceId)));

  // Resolves when every pending font load has settled. Necessary but not
  // sufficient: a face that failed to load also settles.
  if (document.fonts?.ready) await document.fonts.ready;
  await assetsReady();

  const unavailable = [];
  for (const scene of scenes) {
    for (const layer of scene.resolved.layers) {
      if (layer.hidden || layer.type !== 'text' || !layer.style.fontFaceId) continue;
      // `check` asks the question that matters: would fillText use this face?
      if (document.fonts?.check(fontStringFor(layer.style))) continue;
      if (unavailable.some((entry) => entry.faceId === layer.style.fontFaceId)) continue;
      unavailable.push({
        faceId: layer.style.fontFaceId,
        label: layer.style.fontFaceLabel || layer.style.fontFaceId,
      });
    }
  }
  return { ready: unavailable.length === 0, unavailable };
}

/**
 * Draws one handout onto a fresh canvas.
 *
 * @param {{handout: Object, resolved: Object}} scene
 * @param {{scale?: number, transparent?: boolean}} [options]
 *   `transparent` forces the page background off, whatever the preset says.
 *   Otherwise a background with alpha below 1 is drawn as-is, so a page that is
 *   half-transparent exports half-transparent rather than being flattened.
 * @returns {HTMLCanvasElement}
 */
export function renderArtboard({ handout, resolved }, { scale = 1, transparent = false } = {}) {
  const width = Math.max(1, Math.round(handout.size.width * scale));
  const height = Math.max(1, Math.round(handout.size.height * scale));

  // The whole page, no window: `originX/Y` are 0 and the surface is the sheet.
  // Anything hanging off its edge therefore falls outside the bitmap, exactly
  // as the editor shows it.
  const surface = compositor.renderPage({
    layers: resolved.layers,
    // "Transparent background" is simply not painting one; the compositor's
    // surface starts transparent and PNG carries the alpha through.
    background: transparent ? null : resolved.page.background,
    pageWidth: handout.size.width,
    pageHeight: handout.size.height,
    width,
    height,
    scale,
  });

  // Copied out, because the compositor reuses its surface on the next call and
  // the caller of this function holds the result (to download it, or to put it
  // in a thumbnail).
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(surface, 0, 0);
  return canvas;
}

/**
 * How much of a rendered artboard is not the background colour.
 *
 * Used by the test harnesses rather than by the app: it is the cheapest honest
 * answer to "did the text actually draw, and did it draw in the font we asked
 * for". Two renders of the same text in different faces cover measurably
 * different numbers of pixels; a render in a font that failed to load matches
 * the fallback render instead.
 *
 * @returns {{inked: number, total: number, ratio: number}}
 */
export function inkCoverage(canvas) {
  const ctx = canvas.getContext('2d');
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // Sample corner pixel as the background; an artboard's corner is page, never ink.
  const background = [data[0], data[1], data[2], data[3]];
  let inked = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (
      Math.abs(data[index] - background[0]) > 12 ||
      Math.abs(data[index + 1] - background[1]) > 12 ||
      Math.abs(data[index + 2] - background[2]) > 12 ||
      Math.abs(data[index + 3] - background[3]) > 12
    ) {
      inked += 1;
    }
  }
  const total = data.length / 4;
  return { inked, total, ratio: inked / total };
}

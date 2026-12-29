/**
 * masks.js -- layer masks: what a mask IS, and where the renderer gets one.
 * (2026-10-08, CLAUDE.md decision 45.)
 *
 * The request: *"a simple brush for masking/editing the text, working exactly as
 * photoshop masks, with alpha... used for example to fade some text if it's
 * worn out or w/e in a crease"*.
 *
 * WHAT A MASK IS. A bitmap laid over the layer's own box -- it moves, rotates and
 * stretches with the layer, as a linked Photoshop mask does -- whose ALPHA is the
 * layer's visibility: opaque keeps the layer, transparent removes it, everything
 * between fades it. Photoshop shows a mask as greyscale (white shows, black
 * hides); the panels draw it that way too, but storing visibility in the alpha
 * channel is what lets the compositor apply it with one `destination-in` instead
 * of converting luminance to alpha on every frame.
 *
 * WHERE IT LIVES. `handout.masks[blockId] = { assetId, enabled }` -- per sheet,
 * like a frame or a style override (decision 5: the shared content block never
 * learns about it). The pixels are an ordinary image ASSET (model/assets.js), so
 * they are saved, exported and restored by machinery that already exists, and
 * they are IMMUTABLE: a brush stroke produces a new asset and points the mask at
 * it, which is what makes undo free (decision 10).
 *
 * THE LIVE MASK. While a stroke is being painted the asset does not exist yet --
 * encoding a PNG per mouse move would be absurd -- so the brush registers the
 * canvas it is painting on here, and `maskSource` hands the renderer that canvas
 * instead of the asset. The editor and the exporter both draw through
 * render/compositor.js, which asks `maskSource`, so there is one place a mask is
 * looked up and the export cannot disagree with the screen (decision 36).
 */

import { getAsset, addImageAsset } from './assets.js';

/** The largest side a mask bitmap gets, in pixels. Text boxes are rarely bigger. */
const MAX_MASK_SIDE = 2048;

/** layerId -> canvas being painted right now. */
const live = new Map();

export function setLiveMask(layerId, canvas) {
  live.set(layerId, canvas);
}

export function clearLiveMask(layerId) {
  live.delete(layerId);
}

/**
 * The image to mask `layer` with, or null when it has no mask, the mask is
 * switched off, or its pixels are not loaded. Null means "draw it unmasked",
 * which is the honest fallback for a missing asset: the layer is still there.
 */
export function maskSource(layer) {
  // A stroke in progress wins, even on a layer with no mask yet: its first
  // stroke is what creates the mask, and it has to be seen while it is painted.
  const painting = live.get(layer.id);
  if (painting) return painting;
  if (!layer.mask || layer.mask.enabled === false) return null;
  const asset = layer.mask.assetId ? getAsset(layer.mask.assetId) : null;
  return asset?.image ?? null;
}

/**
 * Mask bitmap dimensions for a layer box: one mask pixel per page pixel, capped.
 * A text box is a few hundred page pixels, so this is sharp at 1x export and soft
 * enough at 2x that nobody will see it -- a mask is a soft thing.
 */
export function maskSizeFor(frame) {
  const scale = Math.min(1, MAX_MASK_SIDE / Math.max(frame.w, frame.h, 1));
  return {
    width: Math.max(16, Math.round(frame.w * scale)),
    height: Math.max(16, Math.round(frame.h * scale)),
  };
}

/** A canvas holding the layer's current mask, or a fresh all-visible one. */
export function maskCanvasFor(layer) {
  const source = layer.mask?.assetId ? getAsset(layer.mask.assetId)?.image : null;
  const { width, height } = source
    ? { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height }
    : maskSizeFor(layer.frame);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (source) {
    ctx.drawImage(source, 0, 0);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  return canvas;
}

/** Visible becomes hidden and the other way round -- Photoshop's Invert on a mask. */
export function invertedMaskCanvas(layer) {
  const canvas = maskCanvasFor(layer);
  const ctx = canvas.getContext('2d');
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < data.data.length; i += 4) {
    data.data[i] = 255;
    data.data[i + 1] = 255;
    data.data[i + 2] = 255;
    data.data[i + 3] = 255 - data.data[i + 3];
  }
  ctx.putImageData(data, 0, 0);
  return canvas;
}

/** Encodes a mask canvas as a new asset. @returns {Promise<string>} its id. */
export async function maskAssetFrom(canvas) {
  const blob = await new Promise((resolve, reject) =>
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('mask did not encode'))), 'image/png'),
  );
  const asset = await addImageAsset(new File([blob], 'mask.png', { type: 'image/png' }));
  return asset.id;
}

/**
 * Every asset id a serialised document still uses: image layers and masks.
 * storage/project.js saves only these, because every brush stroke leaves a new
 * mask asset behind and a project file that kept them all would grow with every
 * stroke ever painted, including the undone ones.
 */
export function referencedAssetIds(documentState) {
  const ids = new Set();
  for (const content of Object.values(documentState.contents ?? {})) {
    for (const block of content.blocks ?? []) {
      if (block.type === 'image' && block.value?.assetId) ids.add(block.value.assetId);
    }
  }
  for (const handout of documentState.handouts ?? []) {
    for (const mask of Object.values(handout.masks ?? {})) if (mask?.assetId) ids.add(mask.assetId);
  }
  return ids;
}

/**
 * mask-thumb.js -- a small picture of a layer's mask, the way Photoshop draws
 * one: WHITE where the layer shows, BLACK where it is hidden, grey between
 * (decision 45). The mask itself stores visibility in its alpha channel
 * (model/masks.js says why); this turns that back into the greyscale a
 * Photoshop user reads at a glance.
 */

import { el } from '../ui/dom.js';
import { maskSource } from '../model/masks.js';
import { getAsset } from '../model/assets.js';

/**
 * @param {Object} layer A resolved layer with a `mask`.
 * @param {{size?: number, className?: string}} [options]
 * @returns {HTMLCanvasElement}
 */
export function maskThumb(layer, { size = 28, className = 'mask-thumb' } = {}) {
  const canvas = el('canvas', { class: className });
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  // The stored mask even when switched off: a disabled mask still has a picture,
  // it is just not being applied -- the caller marks it with `is-off`.
  const source = maskSource({ ...layer, mask: layer.mask && { ...layer.mask, enabled: true } }) ??
    (layer.mask?.assetId ? getAsset(layer.mask.assetId)?.image : null);
  if (source) {
    const aspect = layer.frame.w / layer.frame.h;
    const w = aspect >= 1 ? size : size * aspect;
    const h = aspect >= 1 ? size / aspect : size;
    ctx.drawImage(source, (size - w) / 2, (size - h) / 2, w, h);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
  }
  return canvas;
}

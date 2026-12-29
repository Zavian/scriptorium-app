/**
 * mask-brush.js -- painting a layer's mask (2026-10-08, CLAUDE.md decision 45).
 *
 * Photoshop's brush on a layer mask, cut down to what fading worn text needs:
 * a soft round brush with SIZE, HARDNESS and OPACITY, painting either HIDE
 * (black, in Photoshop's terms) or REVEAL (white), swapped with X. One stroke
 * is one undo step.
 *
 * HOW A STROKE PAINTS, and why it has two canvases. Photoshop's Opacity is a
 * ceiling for the whole stroke: going back over the same spot inside one stroke
 * does not darken it further. Dabbing straight onto the mask at 30% would
 * accumulate -- ten overlapping dabs and the text is gone. So the dabs go, at
 * full strength, onto a STROKE canvas (where overlaps saturate at 100%), and the
 * mask shown is always `base mask + stroke × opacity`, recomposed from the base
 * on every move. A second stroke can then take it further, which is also what
 * Photoshop does.
 *
 * COORDINATES. The mask lives in the layer's box, unrotated, stretched to the
 * mask bitmap's size. The pointer arrives in screen space and is taken into the
 * box by the same `screenToLayerLocal` the resize handles use, so a rotated
 * layer paints where the pointer is. Size is in PAGE pixels, like Photoshop's in
 * image pixels: zooming in does not make the brush cover less of the text.
 *
 * NOTHING TOUCHES THE DOCUMENT UNTIL THE STROKE ENDS. During it the canvas being
 * painted is registered as the layer's live mask (model/masks.js) and the
 * renderer draws it; on release it is encoded into a new asset and the store is
 * pointed at it -- one command, one undo step.
 */

import { screenToLayerLocal } from './hit-test.js';
import { maskCanvasFor, maskAssetFrom, setLiveMask, clearLiveMask } from '../model/masks.js';

export const BRUSH_LIMITS = Object.freeze({ minSize: 2, maxSize: 600 });

/**
 * @param {{store: Object, camera: Object, requestRender: () => void}} options
 */
export function createMaskBrush({ store, camera, requestRender }) {
  const settings = { size: 40, hardness: 0.5, opacity: 1, mode: 'hide' };
  /** The stroke in progress, or null. */
  let stroke = null;

  function begin(scene, layer, point) {
    const mask = maskCanvasFor(layer);
    const base = document.createElement('canvas');
    base.width = mask.width;
    base.height = mask.height;
    base.getContext('2d').drawImage(mask, 0, 0);
    const marks = document.createElement('canvas');
    marks.width = mask.width;
    marks.height = mask.height;
    stroke = {
      handoutId: scene.handout.id,
      layer,
      handout: scene.handout,
      base,
      marks,
      live: mask,
      last: null,
      sx: mask.width / layer.frame.w,
      sy: mask.height / layer.frame.h,
      // A layer's first stroke is what gives it a mask, so the undo step says so.
      label: layer.mask ? 'paint mask' : 'add mask',
    };
    setLiveMask(layer.id, stroke.live);
    move(point);
  }

  /** Dabs from the last point to this one, spaced at a quarter of the size. */
  function move(point) {
    if (!stroke) return;
    const local = screenToLayerLocal(point, stroke.layer, stroke.handout, camera);
    const here = { x: local.x * stroke.sx, y: local.y * stroke.sy };
    const radius = Math.max(0.5, (settings.size / 2) * ((stroke.sx + stroke.sy) / 2));
    const ctx = stroke.marks.getContext('2d');
    const from = stroke.last ?? here;
    const distance = Math.hypot(here.x - from.x, here.y - from.y);
    const spacing = Math.max(1, radius * 0.25);
    const steps = Math.max(1, Math.ceil(distance / spacing));
    for (let i = stroke.last ? 1 : 0; i <= steps; i += 1) {
      const t = i / steps;
      dab(ctx, from.x + (here.x - from.x) * t, from.y + (here.y - from.y) * t, radius, settings.hardness);
    }
    stroke.last = here;
    recompose();
    requestRender();
  }

  /** live = base, then the stroke at the stroke's opacity, hiding or revealing. */
  function recompose() {
    const ctx = stroke.live.getContext('2d');
    ctx.save();
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(stroke.base, 0, 0);
    ctx.globalAlpha = settings.opacity;
    // Hide removes visibility (alpha) where the stroke is; reveal adds it back.
    ctx.globalCompositeOperation = settings.mode === 'hide' ? 'destination-out' : 'source-over';
    ctx.drawImage(stroke.marks, 0, 0);
    ctx.restore();
  }

  /** Encodes the result as a new asset and points the mask at it: one undo step. */
  async function end() {
    if (!stroke) return;
    const finished = stroke;
    stroke = null;
    try {
      const assetId = await maskAssetFrom(finished.live);
      // Enabled as well: painting a switched-off mask switches it back on, as in
      // Photoshop, because otherwise the stroke would vanish the moment it ends.
      store.setLayerMask(finished.handoutId, finished.layer.id, { assetId, enabled: true }, finished.label);
    } finally {
      clearLiveMask(finished.layer.id);
      requestRender();
    }
  }

  /** Escape mid-stroke: throw the stroke away. */
  function cancel() {
    if (!stroke) return;
    clearLiveMask(stroke.layer.id);
    stroke = null;
    requestRender();
  }

  return {
    settings,
    begin,
    move,
    end,
    cancel,
    get painting() {
      return stroke !== null;
    },
    set(patch) {
      if (patch.size !== undefined) {
        settings.size = Math.round(Math.min(BRUSH_LIMITS.maxSize, Math.max(BRUSH_LIMITS.minSize, patch.size)));
      }
      if (patch.hardness !== undefined) settings.hardness = Math.min(1, Math.max(0, patch.hardness));
      if (patch.opacity !== undefined) settings.opacity = Math.min(1, Math.max(0.01, patch.opacity));
      if (patch.mode === 'hide' || patch.mode === 'reveal') settings.mode = patch.mode;
    },
    swap() {
      settings.mode = settings.mode === 'hide' ? 'reveal' : 'hide';
    },
  };
}

/**
 * One round dab at full strength. Hardness is where the falloff starts: 1 is a
 * hard disc, 0 fades from the very centre -- the same meaning as Photoshop's.
 */
function dab(ctx, x, y, radius, hardness) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  const solid = Math.min(0.999, Math.max(0, hardness));
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(solid, 'rgba(255,255,255,1)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

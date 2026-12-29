/**
 * chrome.js -- selection outlines, handles, snap guides, marquee.
 *
 * Drawn in SCREEN space on purpose: handles must be the same size and outlines
 * the same weight at every zoom level, or they become unusable when zoomed out
 * and absurd when zoomed in. That is the one place in this renderer where
 * something deliberately does not scale with the document.
 */

import { layerHandleGeometry, pageHandleGeometry, HANDLE_SIZE } from './handles.js';

const SELECT_COLOUR = '#b5341a';
const SELECT_SOFT = 'rgba(181, 52, 26, 0.6)';
const SELECT_HALO = 'rgba(255, 246, 230, 0.5)';
const LOCKED_COLOUR = 'rgba(154, 160, 176, 0.9)';
const GUIDE_COLOUR = '#e0557a';
const MARQUEE_FILL = 'rgba(181, 52, 26, 0.12)';
/** Page handles: pale, not red -- red means "a layer is selected". */
const PAGE_HANDLE = 'rgba(250, 244, 232, 0.85)';

/**
 * @param {CanvasRenderingContext2D} ctx Identity transform (screen space).
 * @param {Object} options See drawScene.
 */
export function drawChrome(ctx, options) {
  const { scenes, activeHandoutId, selection, camera, interaction = {} } = options;
  const scene = scenes.find((entry) => entry.handout.id === activeHandoutId);

  // The PAGE's own handles (decision 42), only while nothing on it is selected.
  // A full-page paper layer's handles sit exactly on the page corners, so the
  // two sets cannot both be live; "select nothing to resize the sheet" is the
  // rule that keeps every grip unambiguous, and the page shows them hollow and
  // pale so they never read as a layer's.
  // With the mask brush every drag paints, so no grip may suggest otherwise:
  // page handles and layer handles both stand down, the outline stays.
  const painting = interaction.tool === 'brush';
  if (scene && selection.length === 0 && !interaction.editingBlockId && !painting) drawPageHandles(ctx, scene.handout, camera);

  if (scene) {
    for (const layer of scene.resolved.layers) {
      if (layer.hidden) continue;
      const selected = selection.includes(layer.id);
      if (!selected && layer.id !== interaction.hoverBlockId) continue;
      // The layer being text-edited gets its outline from the overlay textarea,
      // so drawing handles on top of it would be two selection UIs at once.
      if (layer.id === interaction.editingBlockId) continue;
      drawLayerBox(ctx, layer, scene.handout, camera, {
        selected,
        single: selected && selection.length === 1 && !painting,
      });
    }
  }

  if (interaction.guides?.length) drawGuides(ctx, interaction.guides);
  if (interaction.brush) drawBrushCursor(ctx, interaction.brush);
  if (interaction.marquee) drawMarquee(ctx, interaction.marquee);
}

function drawLayerBox(ctx, layer, handout, camera, { selected, single }) {
  const geometry = layerHandleGeometry(layer, handout, camera);
  ctx.save();
  ctx.strokeStyle = layer.locked ? LOCKED_COLOUR : selected ? SELECT_COLOUR : SELECT_SOFT;
  if (layer.locked) ctx.setLineDash([5, 4]);

  ctx.beginPath();
  geometry.corners.forEach((point, index) => {
    if (index === 0) ctx.moveTo(point.x, point.y);
    else ctx.lineTo(point.x, point.y);
  });
  ctx.closePath();
  // Light under red, so it also shows on dark paper.
  const { strokeStyle } = ctx;
  if (selected) {
    ctx.lineWidth = 5;
    ctx.strokeStyle = SELECT_HALO;
    ctx.stroke();
  }
  ctx.lineWidth = selected ? 2.5 : 1.5;
  ctx.strokeStyle = strokeStyle;
  ctx.stroke();
  ctx.setLineDash([]);

  // Handles only for a single unlocked selection. With several layers selected
  // the handles would contradict each other, and a locked layer must not offer
  // a grip it will refuse to honour.
  if (single && !layer.locked) {
    ctx.beginPath();
    ctx.moveTo(geometry.topCentre.x, geometry.topCentre.y);
    ctx.lineTo(geometry.rotateHandle.x, geometry.rotateHandle.y);
    ctx.stroke();

    ctx.fillStyle = '#16130f';
    for (const handle of geometry.handles) square(ctx, handle.x, handle.y);
    circle(ctx, geometry.rotateHandle.x, geometry.rotateHandle.y);
  }
  ctx.restore();
}

function drawPageHandles(ctx, handout, camera) {
  const geometry = pageHandleGeometry(handout, camera);
  ctx.save();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = PAGE_HANDLE;
  ctx.fillStyle = 'rgba(22, 19, 15, 0.85)';
  for (const handle of geometry.handles) square(ctx, handle.x, handle.y);
  ctx.restore();
}

function square(ctx, x, y) {
  ctx.beginPath();
  ctx.rect(x - HANDLE_SIZE, y - HANDLE_SIZE, HANDLE_SIZE * 2, HANDLE_SIZE * 2);
  ctx.fill();
  ctx.stroke();
}

function circle(ctx, x, y) {
  ctx.beginPath();
  ctx.arc(x, y, HANDLE_SIZE + 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/**
 * The mask brush's cursor: a circle the size of the brush, dark under light so
 * it shows on any page (decision 31's reasoning, on the handout side), with a
 * dot at the centre and a minus or plus saying whether it hides or reveals.
 */
function drawBrushCursor(ctx, { x, y, radius, mode }) {
  ctx.save();
  const r = Math.max(2, radius);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.stroke();
  ctx.lineWidth = 1.25;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.fillRect(x - 1, y - 1, 2, 2);
  const sx = x + r * 0.72 + 6;
  const sy = y - r * 0.72 - 6;
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.beginPath();
  ctx.moveTo(sx - 4, sy);
  ctx.lineTo(sx + 4, sy);
  if (mode === 'reveal') {
    ctx.moveTo(sx, sy - 4);
    ctx.lineTo(sx, sy + 4);
  }
  ctx.stroke();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
  ctx.restore();
}

/** Alignment guides, already in screen coordinates. */
function drawGuides(ctx, guides) {
  ctx.save();
  ctx.strokeStyle = GUIDE_COLOUR;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  for (const guide of guides) {
    ctx.beginPath();
    ctx.moveTo(guide.x1, guide.y1);
    ctx.lineTo(guide.x2, guide.y2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMarquee(ctx, rect) {
  ctx.save();
  ctx.fillStyle = MARQUEE_FILL;
  ctx.strokeStyle = SELECT_COLOUR;
  ctx.lineWidth = 1;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.width, rect.height);
  ctx.restore();
}

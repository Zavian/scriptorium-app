/**
 * hit-test.js -- what is under the pointer.
 *
 * Boxes, not pixels. A text layer is hit anywhere inside its box, not only
 * where a glyph happens to be -- the same as Photoshop's text tool, and the
 * alternative (reading pixels back, or testing glyph outlines) makes selecting a
 * sparse word an exercise in precision aiming.
 *
 * Everything here works in SCREEN space and asks the camera for conversions, so
 * tolerances are in pixels the user can see: an 8px grab radius stays an 8px
 * grab radius at every zoom.
 */

import { layerHandleGeometry, layerScreenBounds, pageHandleGeometry, HANDLE_HIT_RADIUS } from '../render/handles.js';

/**
 * Which handle of a selected layer, if any, is under the pointer.
 *
 * @returns {?{kind: 'resize'|'rotate', id: string, cursor: string}}
 */
export function hitTestHandles(point, layer, handout, camera) {
  if (layer.locked) return null;
  const geometry = layerHandleGeometry(layer, handout, camera);
  if (within(point, geometry.rotateHandle, HANDLE_HIT_RADIUS + 2)) {
    return { kind: 'rotate', id: 'rotate', cursor: 'grab' };
  }
  for (const handle of geometry.handles) {
    if (within(point, handle, HANDLE_HIT_RADIUS)) {
      return { kind: 'resize', id: handle.id, cursor: handle.cursor };
    }
  }
  return null;
}

/**
 * Which of a page's eight resize handles, if any, is under the pointer.
 *
 * ONLY THE OUTER HALF OF EACH HANDLE GRABS. A rubber band started on empty paper
 * just inside the page corner is the most ordinary gesture in the editor, and at
 * fit zoom "just inside" is within a full-size handle's radius -- so a whole-
 * handle hit zone turned the user's marquee into a page resize (the self-test's
 * marquee check caught exactly that). A point more than `INSIDE_GRACE` px inside
 * the page is paper, not a handle.
 */
const INSIDE_GRACE = 2;

export function hitTestPageHandles(point, handout, camera) {
  const topLeft = camera.worldToScreen(handout.position.x, handout.position.y);
  const bottomRight = camera.worldToScreen(handout.position.x + handout.size.width, handout.position.y + handout.size.height);
  const inside =
    point.x > topLeft.x + INSIDE_GRACE &&
    point.x < bottomRight.x - INSIDE_GRACE &&
    point.y > topLeft.y + INSIDE_GRACE &&
    point.y < bottomRight.y - INSIDE_GRACE;
  if (inside) return null;
  for (const handle of pageHandleGeometry(handout, camera).handles) {
    if (within(point, handle, HANDLE_HIT_RADIUS)) return { kind: 'page', id: handle.id, cursor: handle.cursor };
  }
  return null;
}

function within(point, target, radius) {
  return Math.abs(point.x - target.x) <= radius && Math.abs(point.y - target.y) <= radius;
}

/** True when a screen point falls inside a layer's (possibly rotated) box. */
export function pointInLayer(point, layer, handout, camera) {
  const local = screenToLayerLocal(point, layer, handout, camera);
  const { frame } = layer;
  return local.x >= 0 && local.y >= 0 && local.x <= frame.w && local.y <= frame.h;
}

/**
 * Screen point -> the layer's own coordinates (0,0 at its top-left, unrotated).
 * Exported because resize and text-editing both need it.
 */
export function screenToLayerLocal(point, layer, handout, camera) {
  const world = camera.screenToWorld(point.x, point.y);
  const page = { x: world.x - handout.position.x, y: world.y - handout.position.y };
  const { frame } = layer;
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  const angle = (-(frame.rotation ?? 0) * Math.PI) / 180; // inverse rotation
  const dx = page.x - cx;
  const dy = page.y - cy;
  return {
    x: dx * Math.cos(angle) - dy * Math.sin(angle) + frame.w / 2,
    y: dx * Math.sin(angle) + dy * Math.cos(angle) + frame.h / 2,
  };
}

/** Paper or wear as large as the page, give or take a little. */
export function coversPage({ role, frame }, { size }) {
  if (role !== 'paper' && role !== 'overlay') return false;
  const [x, y] = [size.width * 0.02, size.height * 0.02];
  return !frame.rotation && frame.x <= x && frame.y <= y && frame.x + frame.w >= size.width - x && frame.y + frame.h >= size.height - y;
}

/**
 * The topmost layer under the pointer in one handout.
 *
 * @param {Object} resolved Resolved handout (layers bottom-first).
 * @param {{includeLocked?: boolean}} options Locked layers are skipped so a lock
 *   actually protects a layer from being grabbed by accident.
 *   `includePapers`: a paper over the whole page is passed over, because a click on
 *   it means the page, or what lies under it. The page's card has a button for it.
 */
export function topLayerAt(point, resolved, handout, camera, { includeLocked = false, includePapers = false } = {}) {
  for (let index = resolved.layers.length - 1; index >= 0; index -= 1) {
    const layer = resolved.layers[index];
    if (layer.hidden) continue;
    if (layer.locked && !includeLocked) continue;
    if (!includePapers && coversPage(layer, handout)) continue;
    if (pointInLayer(point, layer, handout, camera)) return layer;
  }
  return null;
}

/**
 * The handout under a screen point, topmost (last) first.
 * @param {Array<{handout: Object}>} scenes
 */
export function handoutAt(point, scenes, camera) {
  const world = camera.screenToWorld(point.x, point.y);
  for (let index = scenes.length - 1; index >= 0; index -= 1) {
    const handout = scenes[index].handout;
    if (
      world.x >= handout.position.x &&
      world.y >= handout.position.y &&
      world.x <= handout.position.x + handout.size.width &&
      world.y <= handout.position.y + handout.size.height
    ) {
      return handout;
    }
  }
  return null;
}

/**
 * Block ids whose boxes intersect a screen rectangle.
 *
 * Intersection, not containment: dragging a marquee that touches a layer selects
 * it. Containment-only selection means you cannot rubber-band a body column
 * without enclosing the entire page.
 */
export function layersInRect(rect, resolved, handout, camera) {
  const hits = [];
  for (const layer of resolved.layers) {
    if (layer.hidden || layer.locked) continue;
    const bounds = layerScreenBounds(layer, handout, camera);
    const overlaps =
      bounds.x < rect.x + rect.width &&
      rect.x < bounds.x + bounds.width &&
      bounds.y < rect.y + rect.height &&
      rect.y < bounds.y + bounds.height;
    if (overlaps) hits.push(layer.id);
  }
  return hits;
}

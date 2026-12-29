/**
 * handles.js -- where a selected layer's handles are, in screen space.
 *
 * Shared by the renderer (which draws them) and the hit-tester (which decides
 * what the pointer grabbed). One source of geometry, because handles that are
 * drawn a few pixels from where they are tested is the single most common way a
 * canvas editor feels broken, and it is invisible in code review if the two
 * calculations live in different files.
 */

/** Half-width of a square handle, in screen px. Hit tolerance is a bit larger. */
export const HANDLE_SIZE = 4.5;
export const HANDLE_HIT_RADIUS = 8;
/** Distance from the top edge to the rotation handle, in screen px. */
export const ROTATE_OFFSET = 26;

/** The eight resize handles, with the local direction each one pulls. */
export const RESIZE_HANDLES = [
  { id: 'nw', fx: 0, fy: 0, cursor: 'nwse-resize' },
  { id: 'n', fx: 0.5, fy: 0, cursor: 'ns-resize' },
  { id: 'ne', fx: 1, fy: 0, cursor: 'nesw-resize' },
  { id: 'e', fx: 1, fy: 0.5, cursor: 'ew-resize' },
  { id: 'se', fx: 1, fy: 1, cursor: 'nwse-resize' },
  { id: 's', fx: 0.5, fy: 1, cursor: 'ns-resize' },
  { id: 'sw', fx: 0, fy: 1, cursor: 'nesw-resize' },
  { id: 'w', fx: 0, fy: 0.5, cursor: 'ew-resize' },
];

/**
 * Screen-space geometry for one layer's selection box.
 *
 * @param {Object} layer Resolved layer.
 * @param {Object} handout Its handout (for the page -> world offset).
 * @param {Object} camera
 * @returns {{centre: {x,y}, angle: number, corners: Array<{x,y}>,
 *            handles: Array<{id,x,y,cursor}>, rotateHandle: {x,y}}}
 */
export function layerHandleGeometry(layer, handout, camera) {
  const { frame } = layer;
  const centreWorld = {
    x: handout.position.x + frame.x + frame.w / 2,
    y: handout.position.y + frame.y + frame.h / 2,
  };
  const centre = camera.worldToScreen(centreWorld.x, centreWorld.y);
  const angle = ((frame.rotation ?? 0) * Math.PI) / 180;
  const halfWidth = (frame.w / 2) * camera.zoom;
  const halfHeight = (frame.h / 2) * camera.zoom;

  const place = (fx, fy) => {
    const localX = (fx - 0.5) * 2 * halfWidth;
    const localY = (fy - 0.5) * 2 * halfHeight;
    return {
      x: centre.x + localX * Math.cos(angle) - localY * Math.sin(angle),
      y: centre.y + localX * Math.sin(angle) + localY * Math.cos(angle),
    };
  };

  const handles = RESIZE_HANDLES.map((handle) => ({
    ...handle,
    ...place(handle.fx, handle.fy),
  }));

  // The rotate handle sits above the top edge along the box's own up-vector, so
  // it follows the rotation instead of drifting across the shape.
  const up = { x: Math.sin(angle), y: -Math.cos(angle) };
  const topCentre = place(0.5, 0);
  const rotateHandle = {
    x: topCentre.x + up.x * ROTATE_OFFSET,
    y: topCentre.y + up.y * ROTATE_OFFSET,
  };

  return {
    centre,
    angle,
    corners: [place(0, 0), place(1, 0), place(1, 1), place(0, 1)],
    handles,
    rotateHandle,
    topCentre,
  };
}

/** Screen-space axis-aligned bounds of a (possibly rotated) layer box. */
export function layerScreenBounds(layer, handout, camera) {
  const { corners } = layerHandleGeometry(layer, handout, camera);
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

/**
 * World-space axis-aligned bounds of a layer, for zoom-to-selection.
 * Rotation is accounted for, so zooming to a rotated signature frames the
 * signature rather than its unrotated box.
 */
export function layerWorldBounds(layer, handout) {
  const { frame } = layer;
  const angle = ((frame.rotation ?? 0) * Math.PI) / 180;
  const cx = handout.position.x + frame.x + frame.w / 2;
  const cy = handout.position.y + frame.y + frame.h / 2;
  const corners = [
    [-frame.w / 2, -frame.h / 2],
    [frame.w / 2, -frame.h / 2],
    [frame.w / 2, frame.h / 2],
    [-frame.w / 2, frame.h / 2],
  ].map(([lx, ly]) => ({
    x: cx + lx * Math.cos(angle) - ly * Math.sin(angle),
    y: cy + lx * Math.sin(angle) + ly * Math.cos(angle),
  }));
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

/**
 * The eight handles on a PAGE, for resizing the handout itself (2026-10-08,
 * decision 42). The same geometry as a layer's, computed by the same function
 * from a frame that is the whole page, so the page's handles cannot drift from
 * where they are tested any more than a layer's can. No rotate handle: a sheet
 * on the canvas is never rotated.
 */
export function pageHandleGeometry(handout, camera) {
  const frame = { x: 0, y: 0, w: handout.size.width, h: handout.size.height, rotation: 0 };
  return layerHandleGeometry({ frame }, handout, camera);
}

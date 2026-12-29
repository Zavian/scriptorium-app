/**
 * snapping.js -- alignment guides while dragging.
 *
 * Scope, deliberately: snapping applies to MOVE only, and only to the page's
 * own lines (edges, centre, padding) and the edges/centres of the other layers
 * on the same sheet. No distance matching, no equal-spacing detection, no
 * snapping during resize or rotate. Everything here has to be exactly right to
 * be worth having -- a snap that fires when you did not want it is worse than no
 * snapping at all -- so this does the three things that matter for a handout
 * (centre a title, line up a signature, sit on the margin) and stops.
 *
 * Tolerance is in SCREEN px, converted to page units by the caller, so the snap
 * feels the same when zoomed in and does not become a magnet when zoomed out.
 */

/** Snap radius in screen px. */
export const SNAP_TOLERANCE_SCREEN = 7;

/**
 * Candidate lines on a sheet, in page coordinates.
 *
 * @param {Object} handout
 * @param {Object} resolved Resolved handout.
 * @param {string[]} excludeIds Layers being dragged -- they must not snap to themselves.
 */
export function buildSnapTargets(handout, resolved, excludeIds) {
  const pageWidth = handout.size.width;
  const pageHeight = handout.size.height;
  const padding = (resolved.page.padding ?? 0.08) * Math.min(pageWidth, pageHeight);

  const vertical = [
    { position: 0, kind: 'page' },
    { position: padding, kind: 'page' },
    { position: pageWidth / 2, kind: 'page-centre' },
    { position: pageWidth - padding, kind: 'page' },
    { position: pageWidth, kind: 'page' },
  ];
  const horizontal = [
    { position: 0, kind: 'page' },
    { position: padding, kind: 'page' },
    { position: pageHeight / 2, kind: 'page-centre' },
    { position: pageHeight - padding, kind: 'page' },
    { position: pageHeight, kind: 'page' },
  ];

  for (const layer of resolved.layers) {
    if (layer.hidden || excludeIds.includes(layer.id)) continue;
    const { frame } = layer;
    vertical.push(
      { position: frame.x, kind: 'layer' },
      { position: frame.x + frame.w / 2, kind: 'layer' },
      { position: frame.x + frame.w, kind: 'layer' },
    );
    horizontal.push(
      { position: frame.y, kind: 'layer' },
      { position: frame.y + frame.h / 2, kind: 'layer' },
      { position: frame.y + frame.h, kind: 'layer' },
    );
  }
  return { vertical, horizontal };
}

/**
 * Nudges a bounding box onto the nearest candidate line on each axis.
 *
 * @param {{x: number, y: number, w: number, h: number}} bounds Page coordinates.
 * @param {{vertical: Array, horizontal: Array}} targets
 * @param {number} tolerance In page units.
 * @returns {{dx: number, dy: number, guides: Array<{axis: 'v'|'h', position: number}>}}
 */
export function snapBounds(bounds, targets, tolerance) {
  const result = { dx: 0, dy: 0, guides: [] };

  const edgesX = [bounds.x, bounds.x + bounds.w / 2, bounds.x + bounds.w];
  const edgesY = [bounds.y, bounds.y + bounds.h / 2, bounds.y + bounds.h];

  const best = { x: null, y: null };
  for (const edge of edgesX) {
    for (const target of targets.vertical) {
      const delta = target.position - edge;
      if (Math.abs(delta) > tolerance) continue;
      if (!best.x || Math.abs(delta) < Math.abs(best.x.delta)) {
        best.x = { delta, position: target.position };
      }
    }
  }
  for (const edge of edgesY) {
    for (const target of targets.horizontal) {
      const delta = target.position - edge;
      if (Math.abs(delta) > tolerance) continue;
      if (!best.y || Math.abs(delta) < Math.abs(best.y.delta)) {
        best.y = { delta, position: target.position };
      }
    }
  }

  if (best.x) {
    result.dx = best.x.delta;
    result.guides.push({ axis: 'v', position: best.x.position });
  }
  if (best.y) {
    result.dy = best.y.delta;
    result.guides.push({ axis: 'h', position: best.y.position });
  }
  return result;
}

/**
 * Turns page-space guides into screen-space line segments spanning the sheet,
 * ready for the renderer.
 */
export function guidesToScreen(guides, handout, camera) {
  return guides.map((guide) => {
    if (guide.axis === 'v') {
      const top = camera.worldToScreen(handout.position.x + guide.position, handout.position.y);
      const bottom = camera.worldToScreen(
        handout.position.x + guide.position,
        handout.position.y + handout.size.height,
      );
      return { x1: top.x, y1: top.y, x2: bottom.x, y2: bottom.y };
    }
    const left = camera.worldToScreen(handout.position.x, handout.position.y + guide.position);
    const right = camera.worldToScreen(
      handout.position.x + handout.size.width,
      handout.position.y + guide.position,
    );
    return { x1: left.x, y1: left.y, x2: right.x, y2: right.y };
  });
}

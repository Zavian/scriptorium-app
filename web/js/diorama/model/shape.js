/**
 * shape.js -- one cut-out region of a battlemap, and the geometry questions the
 * editor asks about it.
 *
 * A shape is a closed polygon in IMAGE space (pixels of the source battlemap,
 * origin top-left) plus a height. Image space, not world or page space: the
 * export has to write pixels at the source map's own resolution, and every
 * conversion between the polygon and those pixels would otherwise be a chance to
 * be off by a scale factor. The camera converts image px <-> screen px for
 * drawing and pointing; nothing here knows about the camera.
 *
 * ONE RING PER SHAPE, deliberately. `docs/diorama-maker.md` requires that a
 * polygon with an interior hole be split into hole-free pieces before export,
 * because TTS custom tokens ignore interior transparency -- and that splitting is
 * still unbuilt (it is stage 3 now; stage 2 was multiple layers, persistence and
 * batch export). A multi-ring model that nothing can produce and nothing can
 * export correctly would be a trap: it would look as though holes were supported.
 * So a shape carries a single ring and the exporter takes a LIST of rings
 * (`[shape.points]`), which is the seam hole splitting grows through.
 *
 * Geometry here is deliberately plain and O(n) over vertices. A shape has tens of
 * vertices and a map has a dozen shapes (see the scale note in the design doc),
 * so there is no spatial index and there should not be one.
 */

import { newId } from '../../model/ids.js';
import { normaliseSurface } from './surface.js';

/** Fewer than three vertices is not a polygon; the editor refuses to go below it. */
export const MIN_VERTICES = 3;

/**
 * What a new layer is: 0.1 thick, the thinnest slab the stacker builds with. Heights
 * are TTS Custom Token thicknesses, 1:1 (decision 52).
 */
export const DEFAULT_HEIGHT = 0.1;

/**
 * @param {Object} options
 * @param {Array<{x: number, y: number}>} options.points Image-space vertices, in order.
 * @param {number} [options.height] TTS token thickness, typed as-is (1 = 1, 0.1 = 0.1).
 *   Explicit -- decision D3 in the design doc: heights are typed, never inferred.
 * @param {string} [options.name] Used for the exported filename.
 * @param {boolean} [options.hidden] CANVAS visibility only -- see `hidden` below.
 */
export function createShape({ points, height = DEFAULT_HEIGHT, name = 'layer', hidden = false, border = null, surface = null, sitsOn = null, y = 0 }) {
  return {
    id: newId('shp'),
    name,
    height,
    /**
     * THE SIDE BORDER (decision 48): the outer `width` px of the exported layer
     * painted one even colour, so the sides TTS extrudes from the edge pixels
     * come out smooth instead of streaked. `colour` null means "this layer's own
     * edge colour, smoothed"; a hex string means that solid colour. Width 0 is off.
     */
    border: normaliseBorder(border),
    /** Its top and sides in the 3D model; the PNG layers ignore it. model/surface.js. */
    surface: normaliseSurface(surface),
    /** What this layer stands on (a shape id, or null for the ground) and the gap above it. model/sits-on.js. */
    sitsOn: typeof sitsOn === 'string' && sitsOn ? sitsOn : null,
    y: Number.isFinite(y) ? y : 0,
    /**
     * WHAT `hidden` MEANS, AND WHAT IT DOES NOT.
     *
     * It hides the shape on the canvas and makes it unclickable, so a layer can
     * be got out of the way while drawing the layer underneath it. That is the
     * use Emanuele described and it is the whole of it.
     *
     * It does NOT exclude the shape from export. A hidden layer is still part of
     * the map: it was hidden to see past it, not deleted. Skipping it at export
     * would mean a thirteen-layer stack quietly arriving in TTS with twelve
     * layers, and the missing one is discovered in game after uploading. The
     * opposite mistake -- exporting one PNG the user did not need -- costs a
     * keystroke. So export takes every layer and says how many, and the batch
     * export button names the count out loud.
     */
    hidden,
    points: points.map((point) => ({ x: point.x, y: point.y })),
    /**
     * HOLES (stage 6, decision 47): rings cut out of this layer -- a courtyard
     * inside a wall. Tabletop Simulator ignores holes in a token, so a holed
     * layer is exported as hole-free pieces; see model/holes.js. Empty for almost
     * every layer, and always present so no reader has to ask.
     */
    holes: [],
    /** Per hole: a cut angle in degrees chosen by the user, or null for automatic. */
    seamAngles: [],
  };
}

/**
 * A copy of `shape` with a new id.
 *
 * NOT OFFSET FROM THE ORIGINAL, deliberately. Duplication here is how terraced
 * terrain gets built by hand (design doc D2): copy the footprint, then pull the
 * copy's vertices inward to make the next step up. Nudging the copy sideways
 * first would mean undoing that nudge before any of that work is useful, and a
 * polygon's coordinates are map pixels -- "a bit to the right" is a wrong
 * position, not a neutral one.
 *
 * The consequence is that a fresh duplicate is invisible on the canvas because it
 * sits exactly under its original. That is why the store selects it and the panel
 * scrolls to its row: the feedback is in the layer list, not on the map.
 */
export function copyShape(shape, { name = `${shape.name} copy` } = {}) {
  return {
    ...structuredClone(shape),
    id: newId('shp'),
    name,
  };
}

/** @returns {{x: number, y: number, width: number, height: number}} */
export function polygonBounds(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** Signed area. Positive is counter-clockwise in a y-down space. */
export function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/**
 * Area-weighted centroid, used to place the height label.
 *
 * Falls back to the average of the vertices for a degenerate (zero-area)
 * polygon, which a shape mid-draw genuinely is.
 */
export function centroid(points) {
  const area = signedArea(points);
  if (Math.abs(area) < 1e-9) {
    const sum = points.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 });
    return { x: sum.x / (points.length || 1), y: sum.y / (points.length || 1) };
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const cross = a.x * b.y - b.x * a.y;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
}

/**
 * Ray casting. Used to decide whether a click landed inside a shape, so its
 * exact behaviour on a boundary does not matter -- vertex and edge hits are
 * tested first and win.
 */
export function pointInPolygon(point, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    const straddles = a.y > point.y !== b.y > point.y;
    if (!straddles) continue;
    const crossingX = a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x);
    if (point.x < crossingX) inside = !inside;
  }
  return inside;
}

/** Distance from `point` to segment `a`-`b`, plus the closest point on it. */
export function closestPointOnSegment(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));
  const closest = { x: a.x + dx * t, y: a.y + dy * t };
  return { point: closest, distance: Math.hypot(point.x - closest.x, point.y - closest.y), t };
}

/**
 * The vertex nearest `target` within `tolerance`, or null.
 *
 * @returns {?{index: number, distance: number}}
 */
export function nearestVertex(points, target, tolerance) {
  let best = null;
  for (let i = 0; i < points.length; i += 1) {
    const distance = Math.hypot(points[i].x - target.x, points[i].y - target.y);
    if (distance <= tolerance && (!best || distance < best.distance)) best = { index: i, distance };
  }
  return best;
}

/**
 * The edge nearest `target` within `tolerance`, or null. `index` is the edge's
 * FIRST vertex, so inserting a new vertex goes at `index + 1`.
 *
 * @returns {?{index: number, distance: number, point: {x: number, y: number}}}
 */
export function nearestEdge(points, target, tolerance) {
  let best = null;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const hit = closestPointOnSegment(target, a, b);
    if (hit.distance <= tolerance && (!best || hit.distance < best.distance)) {
      best = { index: i, distance: hit.distance, point: hit.point };
    }
  }
  return best;
}

/**
 * A LAYER'S VERTICES ARE ONE NUMBERED LIST: the outline first, then each hole in
 * turn (decision 58). Vertex 4 of a square with a hole is the hole's first point.
 * The numbers of the outline are what they always were, so selection, Delete, box
 * select and nudge work on a hole without knowing there is one.
 */
export function allVertices(shape) {
  return shape.holes?.length ? shape.points.concat(...shape.holes) : shape.points;
}

/** Which ring vertex `index` is in (0 is the outline, 1 the first hole) and where. */
export function locateVertex(shape, index) {
  const rings = [shape.points, ...(shape.holes ?? [])];
  let start = 0;
  for (let ring = 0; ring < rings.length; ring += 1) {
    if (index >= start && index < start + rings[ring].length) return { ring, at: index - start };
    start += rings[ring].length;
  }
  return null;
}

/** Like `nearestEdge`, over the outline and every hole; `index` is in the list above. */
export function nearestShapeEdge(shape, target, tolerance) {
  let best = null;
  let start = 0;
  for (const ring of [shape.points, ...(shape.holes ?? [])]) {
    const hit = nearestEdge(ring, target, tolerance);
    if (hit && (!best || hit.distance < best.distance)) best = { ...hit, index: hit.index + start };
    start += ring.length;
  }
  return best;
}

/** Keeps a point inside the source image. Vertices outside it cannot be exported. */
export function clampToImage(point, source) {
  return {
    x: Math.min(source.width, Math.max(0, point.x)),
    y: Math.min(source.height, Math.max(0, point.y)),
  };
}

export const BORDER_LIMITS = Object.freeze({ maxWidth: 32 });

/** A border as stored: whole pixels, 0..maxWidth, and a #rrggbb or null. Never throws. */
export function normaliseBorder(border) {
  const width = Number.isFinite(border?.width) ? Math.round(Math.min(BORDER_LIMITS.maxWidth, Math.max(0, border.width))) : 0;
  const colour = typeof border?.colour === 'string' && /^#[0-9a-f]{6}$/i.test(border.colour) ? border.colour.toLowerCase() : null;
  return { width, colour };
}

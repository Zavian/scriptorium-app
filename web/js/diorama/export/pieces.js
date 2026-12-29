/**
 * pieces.js -- a layer with holes, cut into hole-free pieces for export
 * (2026-10-08, diorama stage 6, CLAUDE.md decision 47).
 *
 * model/holes.js decides WHERE the seams go. This file turns "the layer, minus
 * its holes, minus the seams" into separate pieces, and does it on a RASTER
 * rather than with polygon booleans, for the same reason the exporter erodes and
 * dilates with the rasteriser (decision 20): offsetting and clipping polygons by
 * hand is where self-intersections and slivers live, and the output is a raster
 * anyway. Fill the layer, erase the holes, erase each seam as a 2 px line, and
 * label what is left by 4-connectivity: every connected part is a piece.
 *
 * A PIECE IS A CLIP, NOT A NEW POLYGON. The exporter still renders the WHOLE
 * holed layer through its five invariants (export/layer-png.js) and then keeps
 * only the piece's part of it, the clip dilated by the bleed. So the two pieces
 * either side of a seam OVERLAP by about twice the bleed: in game the seam is
 * covered by both, with no hairline of map showing through -- invariant 3's own
 * argument, applied inside one layer. And the sample inset, the binary alpha and
 * the transparent border all come out exactly as for any other layer, because
 * nothing about them was touched.
 *
 * Specks smaller than `MIN_PIECE_PX` (where a seam grazes a concave corner) are
 * dropped: a neighbouring piece's bleed already covers anything that thin, and a
 * 3-pixel PNG is not a layer anyone wants to import.
 */

import { chooseSeams } from '../model/holes.js';
import { polygonBounds } from '../model/shape.js';

const SEAM_WIDTH = 2;
const MIN_PIECE_PX = 24;
/** Room round the layer for the exporter to grow a clip by the bleed without cropping it. */
const MARGIN = 32;

/**
 * @param {Object} shape A layer with `holes`.
 * @param {Array<Object>} covers Layers above it, for the seam heuristic.
 * @returns {{seams: Array, pieces: Array<{canvas: HTMLCanvasElement, x: number, y: number, area: number}>}}
 *   Pieces in image coordinates, biggest first. A shape with no holes returns no
 *   pieces -- it is exported whole, as always.
 */
export function splitShape(shape, covers = []) {
  if (!shape.holes?.length) return { seams: [], pieces: [] };
  const seams = chooseSeams(shape, covers);
  const box = polygonBounds(shape.points);
  const x0 = Math.floor(box.x) - MARGIN;
  const y0 = Math.floor(box.y) - MARGIN;
  const width = Math.ceil(box.width) + MARGIN * 2 + 1;
  const height = Math.ceil(box.height) + MARGIN * 2 + 1;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.translate(-x0, -y0);
  ctx.fillStyle = '#fff';
  ctx.fill(ringPath(shape.points));
  ctx.globalCompositeOperation = 'destination-out';
  for (const hole of shape.holes) ctx.fill(ringPath(hole));
  ctx.lineWidth = SEAM_WIDTH;
  ctx.lineCap = 'square';
  for (const seam of seams) {
    for (const [a, b] of seam.segments) {
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  const alpha = ctx.getImageData(0, 0, width, height).data;
  const solid = new Uint8Array(width * height);
  for (let i = 0; i < solid.length; i += 1) solid[i] = alpha[i * 4 + 3] >= 128 ? 1 : 0;
  const labels = labelComponents(solid, width, height);

  const pieces = [];
  for (const component of labels.components) {
    if (component.area < MIN_PIECE_PX) continue;
    const clip = document.createElement('canvas');
    clip.width = width;
    clip.height = height;
    const clipCtx = clip.getContext('2d');
    const image = clipCtx.createImageData(width, height);
    for (let i = 0; i < labels.map.length; i += 1) {
      if (labels.map[i] !== component.id) continue;
      image.data[i * 4] = 255;
      image.data[i * 4 + 1] = 255;
      image.data[i * 4 + 2] = 255;
      image.data[i * 4 + 3] = 255;
    }
    clipCtx.putImageData(image, 0, 0);
    pieces.push({ canvas: clip, x: x0, y: y0, area: component.area });
  }
  pieces.sort((a, b) => b.area - a.area);
  return { seams, pieces };
}

/** 4-connected labelling with an explicit stack: no recursion on a 2000 px blob. */
function labelComponents(solid, width, height) {
  const map = new Int32Array(width * height);
  const components = [];
  const stack = new Int32Array(width * height);
  let next = 1;
  for (let start = 0; start < solid.length; start += 1) {
    if (!solid[start] || map[start]) continue;
    let top = 0;
    stack[top++] = start;
    map[start] = next;
    let area = 0;
    while (top > 0) {
      const index = stack[--top];
      area += 1;
      const x = index % width;
      if (x > 0 && solid[index - 1] && !map[index - 1]) { map[index - 1] = next; stack[top++] = index - 1; }
      if (x < width - 1 && solid[index + 1] && !map[index + 1]) { map[index + 1] = next; stack[top++] = index + 1; }
      if (index >= width && solid[index - width] && !map[index - width]) { map[index - width] = next; stack[top++] = index - width; }
      if (index < solid.length - width && solid[index + width] && !map[index + width]) { map[index + width] = next; stack[top++] = index + width; }
    }
    components.push({ id: next, area });
    next += 1;
  }
  return { map, components };
}

function ringPath(ring) {
  const path = new Path2D();
  path.moveTo(ring[0].x, ring[0].y);
  for (let i = 1; i < ring.length; i += 1) path.lineTo(ring[i].x, ring[i].y);
  path.closePath();
  return path;
}

/**
 * EXPORT UNITS: what actually becomes a PNG. A layer without holes is one unit,
 * itself; a layer with holes is one unit per piece, named so the files sort and
 * read together ("wall piece 1 of 2") -- letters, digits and spaces only, because
 * the server's name rule refuses anything else (decision 28).
 *
 * A unit looks like a shape to everything downstream (name, height, hidden,
 * points, holes), plus `piece` and `sourceShapeId`, so the export dialog, its
 * thumbnails and the zaes.dev upload need no second code path.
 *
 * @param {Array<Object>} shapes Bottom of the stack first.
 */
export function exportUnits(shapes) {
  const units = [];
  shapes.forEach((shape, index) => {
    if (!shape.holes?.length) {
      units.push({ ...shape, sourceShapeId: shape.id, piece: null });
      return;
    }
    const covers = shapes.slice(index + 1);
    const { pieces } = splitShape(shape, covers);
    pieces.forEach((piece, k) => {
      units.push({
        ...shape,
        id: `${shape.id}#${k + 1}`,
        name: `${shape.name} piece ${k + 1} of ${pieces.length}`,
        sourceShapeId: shape.id,
        piece: { index: k + 1, count: pieces.length, clip: piece },
      });
    });
  });
  return units;
}

/** The rings the exporter fills for a unit: the outer ring first, then holes. */
export function unitRings(unit) {
  return [unit.points, ...(unit.holes ?? [])];
}

/**
 * thumbnail.js -- a layer as a small tile lying on the table, for its row in the stack.
 */

import { el } from '../../ui/dom.js';

const WIDTH = 88;
const HEIGHT = 48;
const SMALL = 220;

/** The map, small. Shrinking a whole battlemap for every row is what makes a list slow. */
const smallMaps = new WeakMap();
function smallMap(image, width, height) {
  if (!smallMaps.has(image)) {
    const scale = SMALL / Math.max(width, height);
    const canvas = el('canvas', { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    smallMaps.set(image, canvas);
  }
  return smallMaps.get(image);
}

/** @param {?Object} shape Null for the map itself. */
export function thumbnail(source, shape, bright = false) {
  const sharp = 2;
  const canvas = el('canvas', { class: 'layer-thumb', width: WIDTH * sharp, height: HEIGHT * sharp });
  const { width, height, image } = source;
  const across = (WIDTH * sharp * 0.48) / Math.max(width, height);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(across, across / 2, -across, across / 2, (WIDTH * sharp - (width - height) * across) / 2, (HEIGHT * sharp - ((width + height) * across) / 2) / 2);
  if (shape) {
    ctx.fillStyle = bright ? 'rgba(255, 255, 255, 0.85)' : 'rgba(255, 255, 255, 0.14)';
    ctx.fillRect(0, 0, width, height);
    ctx.beginPath();
    for (const ring of [shape.points, ...(shape.holes ?? [])]) {
      ring.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    }
    ctx.clip('evenodd');
  }
  ctx.drawImage(smallMap(image, width, height), 0, 0, width, height);
  return canvas;
}

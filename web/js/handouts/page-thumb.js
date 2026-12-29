/** page-thumb.js -- a small picture of a page, drawn by the export itself. */

import { renderArtboard } from '../export/render-artboard.js';

export function pageThumb(scene, width) {
  const canvas = renderArtboard(scene, { scale: (width * (window.devicePixelRatio || 1)) / scene.handout.size.width });
  canvas.className = 'page-thumb';
  return canvas;
}

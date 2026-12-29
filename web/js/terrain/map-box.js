/**
 * map-box.js -- the box at the right of Terrain: the whole map small, with what is on screen
 * marked on it, the buttons for the side view and the light, and zooming.
 */

import { el } from '../ui/dom.js';
import { button, roundButton } from '../ui/parts.js';

const WIDE = 285;
const TALLEST = 1.25;

export function createMapBox({ host, view, getSource, onSide, onLight, onFit, isSideOpen, isLightOpen, watch }) {
  const canvas = el('canvas', { width: WIDE, height: 300 });
  const here = el('span', { class: 'height-here', id: 'terrain-under' });
  const map = el('div', { class: 'mini-map', title: 'Drag to move over the map' }, canvas, here);
  const side = button({ id: 'side-toggle', icon: 'pick', text: 'Side view', onClick: onSide });
  const light = button({ id: 'light-toggle', icon: 'sun', text: 'Light', onClick: onLight });
  const node = el('aside', { class: 'floating map-box', 'aria-label': 'The whole map' }, map, side, light,
    el('div', { class: 'between' },
      roundButton({ line: 'minus', id: 'view-out', label: 'Zoom out', onClick: () => zoom(1.35) }),
      roundButton({ line: 'fit', id: 'view-top', label: 'Show the whole map', title: 'Show the whole map from above (Home). T tilts it.', onClick: onFit }),
      roundButton({ line: 'plus', id: 'view-in', label: 'Zoom in', onClick: () => zoom(1 / 1.35) })));
  watch(() => {
    side.classList.toggle('is-on', isSideOpen());
    side.setAttribute('aria-pressed', String(isSideOpen()));
    light.classList.toggle('is-on', isLightOpen());
    light.setAttribute('aria-pressed', String(isLightOpen()));
  });
  host.append(node);

  const zoom = (factor) => view.zoom(factor, host.clientWidth / 2, host.clientHeight / 2);
  let picture = null;
  let shown = null;
  let scale = 1;

  map.addEventListener('pointerdown', (event) => {
    map.setPointerCapture(event.pointerId);
    go(event);
  });
  map.addEventListener('pointermove', (event) => map.hasPointerCapture(event.pointerId) && go(event));
  function go(event) {
    const box = canvas.getBoundingClientRect();
    const source = getSource();
    if (source) view.look({ x: ((event.clientX - box.left) / box.width) * source.width, y: ((event.clientY - box.top) / box.height) * source.height });
  }

  /** The map small enough to draw every frame. */
  function prepare(source) {
    shown = source;
    scale = WIDE / source.width;
    canvas.height = Math.round(Math.min(source.height * scale, WIDE * TALLEST));
    // A very tall one is squeezed in sideways rather than cut off.
    scale = canvas.height / source.height;
    canvas.width = Math.round(source.width * scale);
    picture = new OffscreenCanvas(canvas.width, canvas.height);
    const ctx = picture.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, 0, 0, canvas.width, canvas.height);
  }

  return {
    element: node,
    setHere: (height) => (here.textContent = height === null ? '' : `Height ${height.toFixed(1)}`),
    draw(width, height) {
      const source = getSource();
      if (!source) return;
      if (shown !== source) prepare(source);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(picture, 0, 0);
      const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => view.pickAt(x, y, 0));
      // Tilted far enough to see past the edge of the world there is no box to draw.
      if (corners.some((corner) => !corner)) return;
      const place = new Path2D();
      corners.forEach(({ x, y }, i) => place[i ? 'lineTo' : 'moveTo'](x * scale, y * scale));
      place.closePath();
      const outside = new Path2D();
      outside.rect(-1, -1, canvas.width + 2, canvas.height + 2);
      outside.addPath(place);
      ctx.fillStyle = 'rgba(12, 42, 27, 0.45)';
      ctx.fill(outside, 'evenodd');
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#b9e05a';
      ctx.stroke(place);
    },
  };
}

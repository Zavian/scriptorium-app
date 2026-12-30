/**
 * gizmo.js -- the little ball of directions at the top right of Terrain: which way the map is
 * seen from, a click to see it from one of them, a drag to turn it, and the lock that keeps it.
 *
 * Locked, only choosing a direction turns the map; the right mouse button slides it.
 */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { withKey } from '../ui/bindings.js';
import { roundButton } from '../ui/parts.js';

/** Where it points in the world (right, up, down the map), and the camera that looks from there. */
const WAYS = {
  top: { text: 'Top', name: 'From above', at: [0, 1, 0], camera: { tilt: 90, turn: 0 } },
  north: { text: 'N', name: 'From the north', at: [0, 0, -1], camera: { tilt: 12, turn: 180 } },
  east: { text: 'E', name: 'From the east', at: [1, 0, 0], camera: { tilt: 12, turn: 90 } },
  south: { text: 'S', name: 'From the south', at: [0, 0, 1], camera: { tilt: 12, turn: 0 } },
  west: { text: 'W', name: 'From the west', at: [-1, 0, 0], camera: { tilt: 12, turn: -90 } },
};
const REACH = 38;
const DRAG_PX = 4;

export function createGizmo({ host, view, watch, isLocked, onLock, isShown, onTurned }) {
  const ball = el('div', { class: 'gizmo-ball', html: `<svg viewBox="-60 -60 120 120" role="group" aria-label="Which way you look">
    <circle class="gizmo-back" r="57"/>${Object.entries(WAYS).map(([id, { text }]) => `<g data-way="${id}" tabindex="0" role="button"><line/><circle r="${id === 'top' ? 15 : 12}"/><text dy="0.36em">${text}</text></g>`).join('')}</svg>` });
  const svg = ball.firstElementChild;
  const parts = Object.keys(WAYS).map((id) => svg.querySelector(`[data-way="${id}"]`));
  parts.forEach((part) => part.setAttribute('aria-label', WAYS[part.dataset.way].name));
  const lock = roundButton({ line: 'unlock', id: 'view-lock', label: 'Lock the view', onClick: onLock });
  const node = el('div', { class: 'gizmo', id: 'gizmo' }, ball, lock);
  watch(() => {
    node.hidden = !isShown();
    lock.replaceChildren(lineIcon(isLocked() ? 'lock' : 'unlock'));
    lock.classList.toggle('is-on', isLocked());
    lock.setAttribute('aria-pressed', String(isLocked()));
    lock.title = withKey(isLocked() ? 'Locked: the map does not turn' : 'Lock it, so the right button only slides the map', 'lock');
    ball.title = isLocked() ? 'Click a direction' : 'Click a direction, or drag to turn';
  });
  host.append(node);

  function goTo(id) {
    view.glide(() => view.look(WAYS[id].camera));
    onTurned();
  }

  let drag = null;
  ball.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    ball.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, moved: false, way: event.target.closest('[data-way]')?.dataset.way };
  });
  ball.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_PX) return;
    Object.assign(drag, { x: event.clientX, y: event.clientY, moved: true });
    if (!isLocked()) view.look({ turn: view.camera.turn - dx, tilt: view.camera.tilt + dy });
  });
  ball.addEventListener('pointerup', () => {
    if (drag?.moved) onTurned();
    else if (drag?.way) goTo(drag.way);
    drag = null;
  });
  ball.addEventListener('pointercancel', () => (drag = null));
  svg.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    goTo(event.target.closest('[data-way]').dataset.way);
  });

  let drawn = '';
  return {
    element: node,
    /** Called with every picture, so it only does something when the camera has turned. */
    draw() {
      const { tilt, turn } = view.camera;
      if (drawn === `${tilt} ${turn}`) return;
      drawn = `${tilt} ${turn}`;
      const [a, b] = [(tilt * Math.PI) / 180, (turn * Math.PI) / 180];
      const right = [Math.cos(b), 0, -Math.sin(b)];
      const up = [-Math.sin(b) * Math.sin(a), Math.cos(a), -Math.cos(b) * Math.sin(a)];
      const back = [Math.sin(b) * Math.cos(a), Math.sin(a), Math.cos(b) * Math.cos(a)];
      const dot = (one, other) => one.reduce((sum, v, i) => sum + v * other[i], 0);
      for (const part of parts) {
        const { at } = WAYS[part.dataset.way];
        const [x, y] = [dot(at, right) * REACH, -dot(at, up) * REACH];
        part.near = dot(at, back);
        part.classList.toggle('is-behind', part.near < -0.05);
        // Looking straight along it.
        part.classList.toggle('is-here', part.near > 0.97);
        part.querySelector('line').setAttribute('x2', x);
        part.querySelector('line').setAttribute('y2', y);
        for (const mark of part.querySelectorAll('circle, text')) mark.setAttribute('transform', `translate(${x} ${y})`);
      }
      // What is nearest is drawn last.
      const order = [...parts].sort((one, other) => one.near - other.near);
      if (order.some((part, i) => svg.children[i + 1] !== part)) {
        const focused = order.find((part) => part === document.activeElement);
        svg.append(...order);
        focused?.focus();
      }
    },
  };
}

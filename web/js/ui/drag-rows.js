/**
 * drag-rows.js -- putting the rows of a list in another order, by the grip on each of them.
 * The arrow keys do the same while a grip has the focus, and Escape lets go of it.
 *
 * By pointer and not by the browser's own dragging: that one drags a picture of the row about
 * and gets in the way of the text boxes in it.
 */

import { el } from './dom.js';
import { lineIcon } from './drawn.js';

/** Before it is a drag and not a click, in pixels. */
const FAR = 4;

export const grip = (label) => el('button', { type: 'button', class: 'grip', title: `${label} (or press ↑ and ↓)`, 'aria-label': label }, lineIcon('grip'));

/**
 * @param {HTMLElement} options.list The rows are its children, each with a grip in it.
 * @param {(row: HTMLElement) => HTMLElement[]} [options.along] What goes with a row.
 * @param {(row: HTMLElement, to: ?HTMLElement, after: boolean) => void} options.drop Before or
 *   after the row `to`, or under all of them when that is null.
 */
export function dragRows({ list, along = () => [], drop }) {
  let drag = null;
  const rowOf = (node) => [...list.children].find((row) => row.contains(node));
  const others = (row) => {
    const held = [row, ...along(row)];
    return [...list.children].filter((one) => !one.hidden && !held.includes(one));
  };

  function stop() {
    if (!drag) return;
    unmark();
    for (const row of [drag.row, ...along(drag.row)]) row.classList.remove('is-dragging');
    drag = null;
  }
  const unmark = () => drag.to?.classList.remove('drop-above', 'drop-below');

  list.addEventListener('pointerdown', (event) => {
    const held = event.button === 0 && event.target.closest('.grip');
    if (!held) return;
    event.preventDefault();
    held.focus();
    held.setPointerCapture(event.pointerId);
    drag = { row: rowOf(held), y: event.clientY, on: false, to: null, after: false, past: false };
  });
  list.addEventListener('pointermove', (event) => {
    if (!drag || (!drag.on && Math.abs(event.clientY - drag.y) < FAR)) return;
    if (!drag.on) for (const row of [drag.row, ...along(drag.row)]) row.classList.add('is-dragging');
    drag.on = true;
    unmark();
    const rows = others(drag.row);
    const y = event.clientY;
    const to = rows.find((row) => row.getBoundingClientRect().bottom > y) ?? rows.at(-1) ?? null;
    drag.to = to;
    if (!to) return;
    const { top, bottom } = to.getBoundingClientRect();
    drag.past = y > bottom;
    drag.after = y > (top + bottom) / 2;
    to.classList.add(drag.after ? 'drop-below' : 'drop-above');
    to.scrollIntoView({ block: 'nearest' });
  });
  list.addEventListener('pointerup', () => {
    if (!drag) return;
    const { row, on, to, after, past } = drag;
    stop();
    if (on && to) drop(row, past ? null : to, after);
  });
  list.addEventListener('pointercancel', stop);
  // Before the window it is in hears it, or that would close.
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !drag) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stop();
  }, true);

  list.addEventListener('keydown', (event) => {
    const held = event.target.closest('.grip');
    const down = event.key === 'ArrowDown';
    if (!held || !(down || event.key === 'ArrowUp')) return;
    event.preventDefault();
    const row = rowOf(held);
    const all = [...list.children];
    const rows = others(row);
    const at = all.indexOf(row);
    const to = down ? rows.find((one) => all.indexOf(one) > at) : rows.findLast((one) => all.indexOf(one) < at);
    if (to) drop(row, to, down);
    else if (down) drop(row, null, true);
    held.focus();
    held.scrollIntoView({ block: 'nearest' });
  });
}

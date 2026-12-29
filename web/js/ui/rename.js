/** rename.js -- typing a new name where the old one stands. Enter or a click away keeps it, Escape does not. */

import { el } from './dom.js';

export function renameInPlace(node, value, write) {
  let cancelled = false;
  const input = el('input', { type: 'text', class: 'inline-input', value, on: {
    click: (event) => event.stopPropagation(),
    dblclick: (event) => event.stopPropagation(),
    keydown: (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') cancelled = true;
      if (event.key === 'Enter' || event.key === 'Escape') input.blur();
    },
    blur: () => {
      const next = input.value.trim();
      input.replaceWith(node);
      if (!cancelled && next && next !== value) write(next);
    },
  } });
  node.replaceWith(input);
  input.focus();
  input.select();
  return input;
}

/** Starts renaming what a row in a list stands for, as double-clicking its name does. */
export function renameRow(selector) {
  const name = document.querySelector(`${selector} .layer-name`);
  if (!name) return;
  name.scrollIntoView({ block: 'nearest' });
  const { left, top, width, height } = name.getBoundingClientRect();
  name.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: left + width / 2, clientY: top + height / 2 }));
}

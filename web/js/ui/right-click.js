/**
 * right-click.js -- what the right mouse button brings up, on every page, instead of the
 * browser's own menu. A page says what there is to do where it was pressed; text boxes get
 * cut, copy and paste here. Everywhere else nothing comes up.
 *
 * The menu never takes the focus: a box being typed in would close itself, and there would be
 * nothing left to paste into.
 */

import { el } from './dom.js';

const EDGE = 6;
const TEXT_BOX = 'textarea, input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button])';

let open = null;
let itemsFor = () => null;

/**
 * @param {(event: MouseEvent) => ?Array} find The items for what was pressed, or null. An item
 *   is `{ id, text, key, run, off, on }`: `key` is its shortcut, `note` a few
 *   words more, `off` greys it out, `on` ticks
 *   it. Anything falsy is left out, and '-' is a line between two groups.
 */
export function setRightClick(find) {
  itemsFor = find;
}

/** No line first, last, or next to another one. */
const tidied = (items) => items.filter(Boolean).filter((item, i, all) => item !== '-' || (i > 0 && all[i - 1] !== '-' && all.slice(i).some((later) => later !== '-')));

/** Opens to the right of `x`, or to the left of `end` when there is no room. */
export function openMenu(x, y, wanted, end = x) {
  closeMenu();
  const items = tidied(wanted ?? []);
  if (!items.length) return;
  const rows = items.map((item) => (item === '-'
    ? el('div', { class: 'menu-line', role: 'separator' })
    : el('div', { class: 'press-item', role: 'menuitem', 'aria-disabled': String(Boolean(item.off)), dataset: { item: item.id }, on: {
      pointerenter: () => point(item.off ? null : row(item)),
      pointerup: () => choose(item),
    } },
      el('span', { class: 'press-tick', text: item.on ? '✓' : '' }), el('span', { text: item.text }), item.note && el('span', { class: 'key', text: item.note }), item.key && el('span', { class: 'key', text: item.key }))));
  const row = (item) => rows[items.indexOf(item)];
  const menu = el('div', { class: 'floating press-menu', role: 'menu' }, rows);
  // Over the whole page, so pressing beside the menu only closes it and does not paint or draw.
  const veil = el('div', { class: 'press-veil', on: {
    pointerdown: (event) => event.target === veil && closeMenu(),
    pointerleave: () => point(null),
  } }, menu);
  veil.addEventListener('mousedown', (event) => event.preventDefault());
  veil.addEventListener('wheel', closeMenu, { passive: true });
  document.body.append(veil);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(EDGE, x + width + EDGE > innerWidth ? end - width : x)}px`;
  menu.style.top = `${Math.max(EDGE, Math.min(y, innerHeight - height - EDGE))}px`;

  let pointed = null;
  function point(next) {
    pointed?.classList.remove('is-pointed');
    pointed = next;
    pointed?.classList.add('is-pointed');
  }
  function choose(item) {
    if (!item || item.off) return;
    closeMenu();
    item.run();
  }
  open = {
    veil,
    step(by) {
      const can = items.filter((item) => item !== '-' && !item.off).map(row);
      if (can.length) point(can.at((can.indexOf(pointed) + (pointed || by > 0 ? by : 0)) % can.length));
    },
    choose: () => choose(items[rows.indexOf(pointed)]),
  };
}

export function closeMenu() {
  open?.veil.remove();
  open = null;
}

// Before the page's own shortcuts, which must not run while a menu is up.
addEventListener('keydown', (event) => {
  if (!open) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.key === 'ArrowDown') open.step(1);
  else if (event.key === 'ArrowUp') open.step(-1);
  else if (event.key === 'Enter' || event.key === ' ') open.choose();
  else if (event.key === 'Escape' || event.key === 'Tab' || event.key === 'Alt') closeMenu();
}, { capture: true });
addEventListener('blur', closeMenu);
addEventListener('resize', closeMenu);

addEventListener('contextmenu', (event) => {
  // A page that had its own use for the button has said so.
  if (event.defaultPrevented) return;
  event.preventDefault();
  if (event.target.closest?.('.press-veil')) return;
  const box = event.target.closest?.(TEXT_BOX);
  openMenu(event.clientX, event.clientY, box ? textItems(box) : itemsFor(event));
});

function textItems(box) {
  if (box.disabled) return null;
  box.focus();
  // Number boxes do not say what is selected in them.
  const some = box.selectionStart === null || box.selectionStart !== box.selectionEnd;
  const run = (command, value) => () => {
    box.focus();
    document.execCommand(command, false, value);
  };
  const fixed = box.readOnly;
  return [
    !fixed && { id: 'undo', text: 'Undo', key: 'Ctrl+Z', run: run('undo') },
    '-',
    !fixed && { id: 'cut', text: 'Cut', key: 'Ctrl+X', off: !some, run: run('cut') },
    { id: 'copy', text: 'Copy', key: 'Ctrl+C', off: !some, run: run('copy') },
    !fixed && { id: 'paste', text: 'Paste', key: 'Ctrl+V', run: async () => {
      const text = await navigator.clipboard.readText().catch(() => '');
      if (text) run('insertText', box.matches('textarea') ? text : text.replace(/\s*[\r\n]+\s*/g, ' '))();
    } },
    '-',
    { id: 'all', text: 'Select all', key: 'Ctrl+A', off: !box.value, run: run('selectAll') },
  ];
}

// The rest of what makes a page feel like a page: links that open a second window, and the
// side buttons of a mouse going back to the page before.
addEventListener('click', (event) => {
  if (event.target.closest?.('a[href]') && (event.ctrlKey || event.shiftKey || event.metaKey)) event.preventDefault();
}, { capture: true });
addEventListener('auxclick', (event) => {
  if (event.target.closest?.('a[href]') || event.button > 2) event.preventDefault();
}, { capture: true });
addEventListener('mouseup', (event) => event.button > 2 && event.preventDefault(), { capture: true });

/**
 * parts.js -- one of each part the interface is made of. A page puts these together and
 * never makes its own button, slider or switch, so changing one here changes it everywhere.
 * How they look is ui.css; the pictures on them are drawn.js.
 *
 * A PART SHOWS WHAT `read` GIVES AND SAYS `write` WHEN IT IS USED. It keeps nothing itself.
 * `watch` runs a function now and on every update, so a part is told what changed and never
 * replaced under the hand that is dragging it.
 */

import { onBindings } from './bindings.js';
import { drawn, lineIcon } from './drawn.js';
import { el } from './dom.js';
import { numberBox } from './number-box.js';
import './tooltip.js';
import './window-bar.js';

/** What keeps a page's parts up to date: hand `watch` to them, call `update` after a change. */
/** Also runs when a key or the place of a tool changes, so whatever names one says the new one. */
export function createSync() {
  const all = new Set();
  onBindings(() => all.forEach((run) => run()));
  return {
    watch(fn, node = null) {
      const run = () => fn();
      run.node = node;
      all.add(run);
      fn();
    },
    update() {
      for (const run of all) run();
    },
    /** Forgets the parts that were in a node that is gone. */
    drop(node) {
      for (const run of all) if (run.node === node) all.delete(run);
    },
  };
}

const press = (node, on) => {
  node.classList.toggle('is-on', on);
  node.setAttribute('aria-pressed', String(on));
};

// --- buttons -----------------------------------------------------------------------

/** On or off. While it is off, pointing at it says what is missing: `why`. */
export function enable(node, on, why) {
  // While it is pointed at, tooltip.js has its title.
  if (!('title' in node.dataset) && node.title) node.dataset.title = node.title;
  node.disabled = !on;
  node.title = on || !why ? (node.dataset.title ?? '') : why;
}

/** @param {Object} options `icon` is a drawn one, `line` a plain one. `main` is the one thing a place is for. */
export function button({ text, icon, line, main = false, big = false, onClick, class: extra = '', ...props }) {
  return el('button', { type: 'button', class: ['button', main && 'is-main', big && 'is-big', extra].filter(Boolean).join(' '), on: { click: onClick }, ...props }, icon && drawn(icon), line && lineIcon(line), text && el('span', { text }));
}

const STATUS_ICON = { busy: 'spinner', done: 'check', failed: 'again' };

/**
 * A button that says itself how its work is going: `busy` turns, `done` and `failed` stay.
 * `showStatus` changes one that is on screen, so its colour moves over instead of jumping.
 */
export function statusButton({ status = 'idle', line = 'plus', text, class: extra = '', ...props }) {
  const node = button({ text, line: STATUS_ICON[status] ?? line, class: `is-status ${extra}`, ...props });
  node.dataset.status = status;
  node.dataset.line = line;
  node.setAttribute('aria-busy', String(status === 'busy'));
  return node;
}

export function showStatus(node, { status, text, title = '' }) {
  if (node.dataset.status === status) return;
  node.dataset.status = status;
  node.setAttribute('aria-busy', String(status === 'busy'));
  node.title = title;
  setText(node, text);
  node.querySelector('svg').replaceWith(lineIcon(STATUS_ICON[status] ?? node.dataset.line));
  node.classList.add('is-fresh');
}

/** Changes the words on a button and leaves its icon. */
export const setText = (node, text) => {
  const at = node.querySelector('span') ?? node;
  if (at.textContent !== text) at.textContent = text;
};

export const roundButton = ({ line, label, title = label, onClick, ...props }) => el('button', { type: 'button', class: 'round-button', title, 'aria-label': label, on: { click: onClick }, ...props }, lineIcon(line));

export const smallButton = ({ icon, line, label, title = label, onClick, ...props }) => el('button', { type: 'button', class: 'small-button', title, 'aria-label': label, on: { click: onClick }, ...props }, icon ? drawn(icon) : lineIcon(line));

// --- settings ----------------------------------------------------------------------

/** A stretch from `min` to `max` that is even in steps of doubling, for sizes. */
export const doubling = (min, max) => ({ to: (value) => (Math.log(value / min) / Math.log(max / min)) * 1000, from: (at) => Math.round(min * (max / min) ** (at / 1000)) });

/** Where the filled part of a slider ends. */
export const fill = (range) => range.style.setProperty('--at', `${((range.value - range.min) / (range.max - range.min)) * 100}%`);

/**
 * A name, its number and a slider. The number can be typed in, sums too.
 * @param {{beside: Node, below: Node}} [options.link] What goes by the number and under the slider.
 * @param {number} [options.limit] The most that can be typed, when that is more than the slider has.
 * @param {() => void} [options.done] When the slider is let go or the number is settled.
 */
export function slider({ watch, label, id, read, write, min, max, limit = max, step = 1, unit = '', curve = null, title = '', link = null, done = () => {} }) {
  const to = curve?.to ?? ((value) => value);
  const from = curve?.from ?? ((value) => value);
  // The browser says nothing when a slider is let go where it started, so the hand is watched too.
  let moved = false;
  const settle = () => {
    if (!moved) return;
    moved = false;
    done();
  };
  const range = el('input', { type: 'range', id, title, 'aria-label': label, min: curve ? 0 : min, max: curve ? 1000 : max, step: curve ? 1 : step, on: { input: () => { moved = true; write(from(Number(range.value))); }, change: settle, pointerup: settle, blur: settle } });
  const number = numberBox({ id: `${id}-number`, 'aria-label': `${label}, as a number`, read, write: (value) => { write(value); done(); }, min, max: limit, step });
  watch(() => {
    range.value = to(read());
    number.update();
    // As wide as what is in it, so the unit stands right behind the number.
    number.box.style.width = `${Math.max(2, number.box.value.length) * 0.62 + 0.5}em`;
    fill(range);
  });
  return el('div', { class: 'slider' },
    el('div', { class: 'slider-top' }, el('label', { class: 'name', for: `${id}-number`, text: label, title }), link?.beside, el('span', { class: 'slider-number' }, number.box, unit && el('span', { class: 'unit', text: unit }))),
    range,
    link?.below);
}

/** Pictures to choose one from. @param {Array<[*, string, Node?]>} options.items */
export function tiles({ watch, items, read, write, id, label, columns = 3, low = false, wide = false }) {
  return el('div', { class: `tiles${wide ? ' is-wide' : ''}`, id, role: 'group', 'aria-label': label, style: { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } },
    items.map(([value, text, art]) => {
      const node = tile({ text, art, low, onClick: () => write(value) });
      node.dataset.value = value;
      watch(() => press(node, read() === value));
      return node;
    }));
}

export const tile = ({ text, art, low = false, onClick, ...props }) => el('button', { type: 'button', class: `tile${low ? ' is-low' : ''}`, on: { click: onClick }, ...props }, art, el('span', { text }));

/** A tile that is on or off by itself. */
export function tileSwitch({ watch, read, write, ...props }) {
  const node = tile({ ...props, onClick: () => write(!read()) });
  watch(() => press(node, read()));
  return node;
}

/** Words or numbers to choose one from. `items` may be a function, for a list that changes. */
export function chips({ watch, items, read, write, id, label }) {
  const row = el('div', { class: 'chips', id, role: 'group', 'aria-label': label });
  let shown = null;
  watch(() => {
    const now = typeof items === 'function' ? items() : items;
    if (JSON.stringify(now) !== shown) {
      shown = JSON.stringify(now);
      row.replaceChildren(...now.map(([value, text]) => el('button', { type: 'button', class: 'chip', text, dataset: { value }, on: { click: () => write(value) } })));
    }
    for (const node of row.children) press(node, String(read()) === node.dataset.value);
  });
  return row;
}

export function toggle({ watch, label, id, title, read, write }) {
  const box = el('input', { type: 'checkbox', role: 'switch', id, on: { change: () => write(box.checked) } });
  watch(() => (box.checked = read()));
  return el('label', { class: 'switch', title }, el('span', { text: label }), box);
}

/** A name with a drop-down behind it. `items` may be a function, for a list that changes. */
export function choice({ watch, label, id, title, items, read, write }) {
  const list = el('select', { id, title, 'aria-label': label, on: { change: () => write(list.value) } });
  let shown = null;
  watch(() => {
    const now = typeof items === 'function' ? items() : items;
    if (JSON.stringify(now) !== shown) {
      shown = JSON.stringify(now);
      list.replaceChildren(...now.map(([value, text, off]) => el('option', { value, text, disabled: off })));
    }
    list.value = read();
  });
  return el('div', { class: 'between' }, el('label', { class: 'name', for: id, text: label }), list);
}

/** Settings that are only there when they mean something. */
export function part({ watch, when }, ...inside) {
  const node = el('div', { class: 'part' }, inside);
  watch(() => (node.hidden = !when()));
  return node;
}

/** A name over whatever it is the name of. */
export const block = (label, ...inside) => el('div', { class: 'block' }, label && el('span', { class: 'name', text: label }), inside);
export const apart = (node) => (node.classList.add('is-apart'), node);
export const between = (label, node) => el('div', { class: 'between' }, el('span', { class: 'name', text: label }), node);
export const note = (text = '', props = {}) => el('p', { class: 'note', text, ...props });

// --- cards, panels and windows --------------------------------------------------------

/** What scrolls inside a card, which says so when there is more of it below. */
export function body(...inside) {
  const node = el('div', { class: 'body' }, inside);
  const check = () => {
    node.classList.toggle('is-scrolling', node.scrollHeight > node.clientHeight + 1);
    node.parentElement?.classList.toggle('has-more', node.scrollHeight - node.scrollTop - node.clientHeight > 12);
  };
  // A frame later: a scrollbar changes sizes itself, and the browser calls that a loop.
  const sizes = new ResizeObserver(() => requestAnimationFrame(check));
  const watchAll = () => {
    sizes.disconnect();
    sizes.observe(node);
    for (const child of node.children) sizes.observe(child);
  };
  new MutationObserver(watchAll).observe(node, { childList: true });
  node.addEventListener('scroll', check, { passive: true });
  watchAll();
  return node;
}

/**
 * A floating box with a name. `place` is where: `card` at the left, `panel` at the right,
 * `beside` next to the card.
 * @param {string|Node} options.title
 * @param {() => void} [options.onClose] Gives it a close button.
 */
export function box({ place, id, title, about, actions = [], onClose, inside = [] }) {
  const titleNode = typeof title === 'string' ? el('h2', { text: title }) : title;
  const aboutNode = about === undefined ? null : typeof about === 'string' ? note(about) : about;
  return el('aside', { class: `floating ${place}`, id, 'aria-label': typeof title === 'string' ? title : undefined },
    el('div', { class: 'head' }, el('div', { class: 'head-text' }, titleNode, aboutNode), actions, onClose && roundButton({ line: 'close', label: 'Close', onClick: onClose })),
    body(inside));
}

/** Tabs over a box. `items`: [id, name, node]. */
export function tabs({ items, first = items[0][0], onShow = () => {} }) {
  const bar = el('div', { class: 'tabs', role: 'tablist' }, items.map(([id, name]) => el('button', { type: 'button', class: 'tab', role: 'tab', id: `tab-${id}`, text: name, on: { click: () => show(id) } })));
  let now = null;
  function show(id) {
    now = id;
    for (const [key, , node] of items) {
      bar.querySelector(`#tab-${key}`).setAttribute('aria-selected', String(key === id));
      node.hidden = key !== id;
    }
    onShow(id);
  }
  show(first);
  return { element: bar, show, get now() { return now; } };
}

/**
 * A window over everything. Keys stay in it; Escape and a press beside it close it, unless
 * `canClose` says it is busy. `keys` gets to see every key first.
 * @returns {{element: HTMLElement, close: () => void}}
 */
export function modal({ id, label, width, class: extra = '', canClose = () => true, onClose = () => {}, keys = () => {}, inside = [] }) {
  const back = document.activeElement;
  const window_ = el('div', { class: `modal ${extra}`.trim(), role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: -1, style: width ? { width: `min(${width}, 100%)` } : {} }, inside);
  const veil = el('div', { class: 'modal-veil', id, on: { pointerdown: (event) => event.target === veil && close(), keydown: (event) => event.stopPropagation() } }, window_);
  /** The page behind it hears no keys at all. The one on top is the one Escape closes. */
  const onKey = (event) => {
    if ([...document.querySelectorAll('.modal-veil')].at(-1) !== veil) return;
    keys(event);
    if (event.key === 'Escape') close();
    else if (veil.contains(event.target)) return;
    event.stopPropagation();
  };
  let open = true;
  function close() {
    if (!open || !canClose()) return false;
    open = false;
    document.removeEventListener('keydown', onKey, true);
    veil.remove();
    back?.focus?.();
    onClose();
    return true;
  }
  document.addEventListener('keydown', onKey, true);
  document.body.append(veil);
  window_.focus();
  return { element: window_, veil, close };
}

/** The top of a window: its name, a line about it and what is at the right. */
export const windowHead = (title, about, ...actions) => el('div', { class: 'head window-head' }, el('div', { class: 'head-text' }, el('h2', { class: 'title', text: title }), about && note(about)), actions);

/**
 * A window with two sizes: large in the middle of the screen, or small beside the card, where
 * the picture can be seen and worked on. Which one it was is remembered.
 * @param {HTMLElement} options.host Where the small one goes.
 * @param {HTMLElement} options.content Has `is-large` while it is in the large one.
 */
export function sizedWindow({ id, title, about, host, width, content, keys = () => {}, onClose = () => {} }) {
  const kept = `scriptorium.small.${id}`;
  let small = false;
  try {
    small = localStorage.getItem(kept) === '1';
  } catch { /* then it opens large */ }
  let shown = null;
  let back = null;

  function show() {
    const size = roundButton({ id: `${id}-size`, line: small ? 'larger' : 'minus', label: small ? 'Make it large' : 'Make it small', title: small ? 'Large, in the middle' : 'Small, beside the map', onClick: resize });
    content.classList.toggle('is-large', !small);
    if (small) {
      const element = box({ place: 'beside', id, title, about, actions: [size], onClose: close, inside: [content] });
      element.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Escape') close();
      });
      host.append(element);
      shown = { element, remove: () => element.remove() };
    } else {
      const large = modal({ id: `${id}-veil`, label: title, width, keys, onClose: () => shown && gone(), inside: [windowHead(title, about, size, roundButton({ line: 'close', label: 'Close', onClick: () => close() })), body(content)] });
      large.element.id = id;
      shown = { element: large.element, remove: large.close };
    }
  }
  function gone() {
    shown = null;
    back?.focus?.();
    onClose();
  }
  /** Takes it off the screen without that counting as closing it. */
  function take() {
    const { remove } = shown;
    shown = null;
    remove();
  }
  function resize() {
    take();
    small = !small;
    try {
      localStorage.setItem(kept, small ? '1' : '0');
    } catch { /* it opens the other way next time */ }
    show();
    shown.element.querySelector(`#${id}-size`).focus();
  }
  function close() {
    if (!shown) return;
    take();
    gone();
  }
  return {
    open() {
      if (shown) return;
      back = document.activeElement;
      show();
    },
    close,
    get isOpen() { return shown !== null; },
  };
}

/** A line at the top of the window about the app itself. It stays until it is closed. */
export function notice({ id, text, action, onAction, onClose = () => {} }) {
  const close = () => {
    node.remove();
    onClose();
  };
  const node = el('div', { class: 'floating notice', id, role: 'status' }, el('span', { text }),
    action && button({ text: action, main: true, onClick: () => { close(); onAction(); } }), roundButton({ line: 'close', label: 'Close', onClick: close }));
  let list = document.querySelector('.notices');
  if (!list) document.body.append(list = el('div', { class: 'notices' }));
  list.append(node);
}

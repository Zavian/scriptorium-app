/**
 * frame.js -- what is round the picture in every tool: the tool switcher, the name and
 * whether it is saved, undo, the menu, the main button, and the bar of tools with the line
 * that says what the chosen one does. A page says what goes in; where it goes is here.
 */

import { inWords } from './status-label.js';
import { drawn, lineIcon, logo } from './drawn.js';
import { el } from './dom.js';
import { attachMenu } from './menu.js';
import { button, createSync, modal, note, roundButton, slider, toggle } from './parts.js';
import { PAGES, noteOpen, openName, sendFile, toolOfFile } from './recent.js';
import { SIZE, setUiSize, uiSize } from './size.js';
import { openPlace, placeReady } from './place.js';
import { openNews } from './updates.js';
import { openKeyWindow } from './zaes-key.js';
import { openBindings } from './bindings-window.js';
import { keyOf, moveTool, nameOf, numberOf, toolOrder, withKey } from './bindings.js';

export const APPS = Object.freeze([
  { id: 'terrain', name: 'Terrain', about: 'Raise a map into 3D' },
  { id: 'diorama', name: 'Diorama', about: 'Cut a map into stacked layers' },
  { id: 'handouts', name: 'Handouts', about: 'Letters, notices and scrolls' },
]);

/**
 * @param {Object} options
 * @param {string} options.tool
 * @param {{id: string, text: string, icon: string, title: string}} options.main
 *   or a button made elsewhere.
 * @param {?Object} options.also A second, quieter button before it.
 * @param {?HTMLElement} options.extra A round button beside the menu.
 * @param {Array<?Object>} options.menu Items for the menu: id, text, line (its icon), key. Null is a line.
 * @param {() => Array<[string, Array<[?string, string]>]>} options.keys The keys, in groups, as they are now.
 */
export function createFrame({ tool, main, also = null, extra = null, menu, keys, name = '' }) {
  const app = APPS.find(({ id }) => id === tool);
  const sync = createSync();
  const title = el('strong', { id: 'open-name', text: name || app.name });
  const status = el('span', { id: 'save-status', class: 'save-status', text: 'Saves as you work' });
  const left = el('header', { class: 'floating top-left' },
    el('button', { type: 'button', class: 'switch-button', id: 'app-button', title: 'Switch tool', 'aria-label': `${app.name}. Switch tool`, 'aria-haspopup': 'true', on: { click: () => openSwitcher(tool) } }, logo(tool)),
    el('span', { class: 'top-name' }, title, status));

  /** The letter of something, beside its name. */
  const keyMark = (does) => {
    const mark = el('span', { class: 'key' });
    sync.watch(() => (mark.textContent = keyOf(does) ?? ''));
    return mark;
  };
  const list = el('div', { class: 'floating menu-list', hidden: true },
    menu.map((item) => (item === null ? el('div', { class: 'menu-line' }) : el('button', { type: 'button', class: 'menu-item', id: item.id, title: item.title, disabled: item.disabled }, lineIcon(item.line), el('span', { text: item.text }), item.does ? keyMark(item.does) : item.key && el('span', { class: 'key', text: item.key })))),
    el('div', { class: 'menu-line' }),
    el('button', { type: 'button', class: 'menu-item', id: 'menu-zaes', title: 'For putting pictures online, so your players see them', on: { click: () => openKeyWindow() } }, lineIcon('unlock'), 'zaes.dev key'),
    placeReady && el('button', { type: 'button', class: 'menu-item', id: 'menu-place', title: 'Choose the folder', on: { click: () => openPlace() } }, lineIcon('folder'), 'Where your work is kept'),
    el('button', { type: 'button', class: 'menu-item', id: 'menu-news', title: 'New versions, and what is in them', on: { click: () => openNews() } }, lineIcon('star'), 'What’s new'),
    el('button', { type: 'button', class: 'menu-item', id: 'menu-keys', on: { click: () => showKeys(keys()) } }, lineIcon('keys'), 'Keys'));
  // Put in when the slider is let go: resizing at once would move it from under the hand.
  let wanted = uiSize();
  const size = el('div', { style: { padding: '0.6rem 0.9rem' } }, slider({ watch: sync.watch, label: 'Buttons and text', id: 'ui-size', ...SIZE, step: 5, unit: '%', title: 'How big all of it is', read: () => wanted, write: (value) => { wanted = value; sync.update(); }, done: () => setUiSize(wanted) }));
  // Only the app has a way in for Claude (src-tauri/src/look.rs).
  if (placeReady) {
    let on = false;
    const known = (reply) => reply.json().then((now) => { on = now.on; sync.update(); });
    fetch('/api/claude/look').then(known).catch(() => {});
    size.append(toggle({ watch: sync.watch, id: 'claude-look', label: 'Claude can look along', title: 'Claude on this PC can see this window and try things in it, in every tool', read: () => on, write: (next) => fetch('/api/claude/look', { method: 'POST', body: String(next) }).then(known) }));
  }
  // A choice in the menu closes it, but trying sizes should not.
  size.addEventListener('click', (event) => event.stopPropagation());
  list.append(size);
  const cog = roundButton({ line: 'cog', label: 'File and settings' });
  cog.classList.add('menu-button');
  const menuBox = el('div', { class: 'menu', id: 'file-menu' }, cog, list);
  const undo = roundButton({ line: 'undo', label: 'Undo', title: 'Undo (Ctrl+Z)', id: 'tool-undo', disabled: true });
  const redo = roundButton({ line: 'redo', label: 'Redo', title: 'Redo (Ctrl+Shift+Z)', id: 'tool-redo', disabled: true });
  const mainButton = main instanceof Node ? main : button({ ...main, main: true });
  const { does, ...second } = also instanceof Node ? {} : also ?? {};
  const alsoButton = also instanceof Node ? also : also && button(second);
  if (does) sync.watch(() => (alsoButton.title = withKey(second.title, does)));
  const right = el('div', { class: 'floating top-right' }, undo, redo, extra, menuBox, alsoButton, mainButton);
  document.querySelector('.empty-sign')?.append(logo(tool));
  document.body.append(left, right);
  attachMenu(menuBox);

  return {
    left,
    right,
    mainButton,
    menu: menuBox,
    /** @param {?string} back, forward What the two arrows would do; null when there is nothing. */
    setHistory(back, forward) {
      for (const [node, name, key, label] of [[undo, 'Undo', 'Ctrl+Z', back], [redo, 'Redo', 'Ctrl+Shift+Z', forward]]) {
        node.disabled = label === null;
        node.title = label ? `${name}: ${inWords(label)} (${key})` : `${name} (${key})`;
      }
    },
    setName(text) {
      title.textContent = text?.replaceAll('_', ' ') || app.name;
      title.title = text || '';
      noteOpen(tool, text?.replaceAll('_', ' '));
    },
  };
}

/** Moving a tool less than this is a click on it. */
const DRAG_PX = 6;

/**
 * The bar of tools at the foot of the window, with the button to change their keys. Their
 * names, places and letters are in bindings.js.
 * @param {Array<{id: string, icon: string, title?: string, key?: string}>} options.tools `key` is
 *   one that cannot be changed, such as Ctrl+G.
 *   `sub` is a tool that belongs to this one and comes up over it while this one is on.
 * @param {(id: string) => boolean} options.isOn
 * @param {() => [string, string]} options.hint What the line over the bar says; the first part is the tool's name.
 */
export function createToolBar({ watch, tools, isOn, pick, hint, isOff = () => false }) {
  const say = el('p', { class: 'say hint-line' });
  const status = el('p', { class: 'say', id: 'status-line', role: 'status' });
  const nodes = new Map(tools.map(({ id, icon, title, key, apart }) => {
    const number = el('span', { class: 'tool-key' });
    const node = el('button', { type: 'button', class: 'tool', id: `tool-${id}`, 'aria-label': nameOf(id), on: { click: () => pick(id) } }, drawn(icon), number);
    watch(() => {
      number.textContent = numberOf(id);
      node.title = `${title ?? nameOf(id)} (${[numberOf(id), keyOf(id) ?? key].filter(Boolean).join(' or ')})`;
      // The line before it only makes sense at the end.
      node.classList.toggle('is-apart', Boolean(apart) && toolOrder().at(-1) === id);
      node.classList.toggle('is-on', isOn(id));
      node.setAttribute('aria-pressed', String(isOn(id)));
      node.disabled = isOff(id);
    });
    return [id, node];
  }));
  const bar = el('div', { class: 'floating tool-bar', role: 'toolbar', 'aria-label': 'Tools' });
  let shown = '';
  watch(() => {
    if (shown === toolOrder().join()) return;
    shown = toolOrder().join();
    bar.replaceChildren(...toolOrder().map((id) => nodes.get(id)));
  });
  dragTools(bar, nodes);
  watch(() => {
    const [name, text] = hint();
    say.replaceChildren(el('strong', { text: name ? `${name}. ` : '' }), text);
  });
  const change = roundButton({ line: 'cog', id: 'tool-bindings', label: 'Toolbar and keys', title: 'Change the keys. Drag a tool to move it', onClick: () => openBindings((id) => tools.find((tool) => tool.id === id).icon) });
  const subs = tools.filter(({ sub }) => sub).map(({ id, sub }) => {
    const node = el('button', { type: 'button', class: 'tool', id: `tool-${sub.id}`, 'aria-label': nameOf(sub.id), on: { click: sub.pick } }, drawn(sub.icon));
    const holder = el('div', { class: 'floating tool-sub' }, node);
    watch(() => {
      holder.hidden = !isOn(id);
      holder.style.left = `${nodes.get(id).offsetLeft}px`;
      node.title = withKey(sub.title, sub.id);
      node.classList.toggle('is-on', sub.isOn());
      node.setAttribute('aria-pressed', String(sub.isOn()));
    });
    return holder;
  });
  const foot = el('div', { class: 'foot' }, status, say, el('div', { class: 'tool-row' }, bar, subs, change));
  watch(() => foot.classList.toggle('has-sub', subs.some((node) => !node.hidden)));
  document.body.append(foot);
  return { element: foot };
}

/** Drags a tool along the bar. The others make room, and nothing changes until it is let go. */
function dragTools(bar, nodes) {
  let drag = null;
  /** A drag ends in a click on the tool, which would pick it. */
  let moved = false;
  bar.addEventListener('pointerdown', (event) => {
    moved = false;
    if (event.button) return;
    const order = toolOrder();
    const boxes = order.map((id) => nodes.get(id).getBoundingClientRect());
    const from = boxes.findIndex(({ left, right }) => event.clientX >= left && event.clientX <= right);
    if (from >= 0) drag = { id: order[from], order, boxes, from, to: from, x: event.clientX, on: false };
  });
  addEventListener('pointermove', (event) => {
    if (!drag) return;
    if (!(event.buttons & 1)) return stop();
    const { order, boxes, from } = drag;
    const by = Math.min(boxes.at(-1).left - boxes[from].left, Math.max(boxes[0].left - boxes[from].left, event.clientX - drag.x));
    if (!drag.on && Math.abs(event.clientX - drag.x) < DRAG_PX) return;
    drag.on = moved = true;
    const middle = boxes[from].left + boxes[from].width / 2 + by;
    const near = (box) => Math.abs(box.left + box.width / 2 - middle);
    drag.to = boxes.reduce((best, box, i) => (near(box) < near(boxes[best]) ? i : best), from);
    bar.classList.add('is-moving');
    order.forEach((id, i) => {
      const node = nodes.get(id);
      node.classList.toggle('is-held', i === from);
      const place = i > from && i <= drag.to ? i - 1 : i < from && i >= drag.to ? i + 1 : i;
      node.style.translate = `${i === from ? by : boxes[place].left - boxes[i].left}px 0`;
    });
  });
  addEventListener('pointerup', () => {
    if (!drag) return;
    const { id, from, to, on } = drag;
    stop();
    if (on && to !== from) moveTool(id, to);
  });
  addEventListener('pointercancel', stop);
  addEventListener('blur', stop);
  addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !drag?.on) return;
    event.stopImmediatePropagation();
    stop();
  }, true);
  bar.addEventListener('click', (event) => {
    if (!moved) return;
    moved = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function stop() {
    if (!drag) return;
    drag = null;
    bar.classList.remove('is-moving');
    for (const node of nodes.values()) {
      node.classList.remove('is-held');
      node.style.translate = '';
    }
  }
}

/** The letters of the tools, in the order of the bar. */
export const toolLetters = () => toolOrder().map(keyOf).filter(Boolean).join(' ');

function showKeys(keys) {
  const list = el('div', { class: 'shortcuts' }, keys.map(([name, rows]) => [el('h3', { text: name }), ...rows.map(([key, text]) => key && el('div', { class: 'shortcut' }, el('kbd', { text: key }), el('span', { text })))]).flat());
  const shown = modal({ id: 'keys-window', label: 'Keys', width: '56rem', inside: [el('div', { class: 'between' }, el('h2', { text: 'Keys' }), roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })), el('div', { style: { overflowY: 'auto', minHeight: 0 } }, list)] });
}

/** The three tools, large. Also what the start screen's icon would open. */
export function openSwitcher(here) {
  if (document.querySelector('.switcher')) return;
  const back = document.activeElement;
  const close = () => {
    veil.remove();
    list.remove();
    document.removeEventListener('keydown', onKey, true);
    back?.focus?.();
  };
  const onKey = (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close();
    const way = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!way) return;
    event.preventDefault();
    const all = [...list.querySelectorAll('a, button')];
    all[(all.indexOf(document.activeElement) + way + all.length) % all.length].focus();
  };
  const veil = el('div', { class: 'veil', on: { pointerdown: close } });
  const list = el('nav', { class: 'switcher', 'aria-label': 'Tools', 'data-tool': 'none' },
    APPS.map(({ id, name, about }) =>
      el('a', { class: 'switcher-row', id: `app-${id}`, href: PAGES[id], 'data-tool': id, ...(id === here ? { 'aria-current': 'page', on: { click: (event) => { event.preventDefault(); close(); } } } : {}) },
        logo(id), el('span', { class: 'switcher-text' }, el('strong', { text: name }), el('span', { text: openName(id) ?? about })), id === here ? el('span', { class: 'badge', text: 'Here now' }) : lineIcon('right'))),
    el('div', { class: 'row' }, el('a', { class: 'button', id: 'app-start', href: '/', text: 'Start screen' }), button({ text: 'Open a file', line: 'open', id: 'app-open', onClick: () => pickFile() })));
  document.body.append(veil, list);
  document.addEventListener('keydown', onKey, true);
  list.querySelector('a').focus();
}

/** Any file of ours, or a picture: it goes to the tool it belongs to. */
export function pickFile() {
  const input = el('input', { type: 'file', accept: 'image/*,.json,application/json', on: { change: () => input.files[0] && openAnywhere(input.files[0]) } });
  input.click();
}

export function openAnywhere(file) {
  const tool = toolOfFile(file);
  if (tool) return sendFile(tool, file);
  if (!file.type.startsWith('image/')) return showNote('That is not a picture or a Scriptorium file', `“${file.name}” cannot be opened here.`);
  const shown = modal({ id: 'choice-overlay', label: 'What is this picture for?', inside: [
    el('h2', { text: 'What is this picture for?' }),
    el('div', { class: 'answers' }, [['terrain', 'Raise it into 3D', 'Opens it in Terrain'], ['diorama', 'Cut it into layers', 'Opens it in Diorama']].map(([id, text, about], i) =>
      el('button', { type: 'button', class: `answer${i ? '' : ' is-main'}`, id: `choice-${id}`, on: { click: () => sendFile(id, file) } }, el('strong', { text }), el('span', { text: about })))),
  ] });
  return shown;
}

function showNote(title, text) {
  const shown = modal({ label: title, inside: [el('h2', { text: title }), note(text), button({ text: 'Fine', main: true, onClick: () => shown.close() })] });
}

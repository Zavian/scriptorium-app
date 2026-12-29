/**
 * frame.js -- what is round the picture in every tool: the tool switcher, the name and
 * whether it is saved, undo, the menu, the main button, and the bar of tools with the line
 * that says what the chosen one does. A page says what goes in; where it goes is here.
 */

import { inWords } from './status-label.js';
import { drawn, lineIcon, logo } from './drawn.js';
import { el } from './dom.js';
import { attachMenu } from './menu.js';
import { button, chips, createSync, modal, note, roundButton } from './parts.js';
import { PAGES, noteOpen, openName, sendFile, toolOfFile } from './recent.js';
import { SIZES, setUiSize, uiSize } from './size.js';
import { openKeyWindow } from './zaes-key.js';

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
 * @param {Array<?Object>} options.menu Items for the menu: id, text, line (its icon), key. Null is a line.
 * @param {Array<[string, Array<[string, string]>]>} options.keys The keys, in groups.
 */
export function createFrame({ tool, main, also = null, menu, keys, name = '' }) {
  const app = APPS.find(({ id }) => id === tool);
  const sync = createSync();
  const title = el('strong', { id: 'open-name', text: name || app.name });
  const status = el('span', { id: 'save-status', class: 'save-status', text: 'Saves as you work' });
  const left = el('header', { class: 'floating top-left' },
    el('button', { type: 'button', class: 'switch-button', id: 'app-button', title: 'Switch tool', 'aria-label': `${app.name}. Switch tool`, 'aria-haspopup': 'true', on: { click: () => openSwitcher(tool) } }, logo(tool)),
    el('span', { class: 'top-name' }, title, status));

  const list = el('div', { class: 'floating menu-list', hidden: true },
    menu.map((item) => (item === null ? el('div', { class: 'menu-line' }) : el('button', { type: 'button', class: 'menu-item', id: item.id, title: item.title, disabled: item.disabled }, lineIcon(item.line), el('span', { text: item.text }), item.key && el('span', { class: 'key', text: item.key })))),
    el('div', { class: 'menu-line' }),
    el('button', { type: 'button', class: 'menu-item', id: 'menu-zaes', title: 'For putting pictures online, so your players see them', on: { click: () => openKeyWindow() } }, lineIcon('unlock'), 'zaes.dev key'),
    el('button', { type: 'button', class: 'menu-item', id: 'menu-keys', on: { click: () => showKeys(keys) } }, lineIcon('keys'), 'Keys'));
  const size = el('div', { class: 'block', style: { padding: '0.6rem' } }, el('span', { class: 'name', text: 'Size of the buttons and text' }), chips({ watch: sync.watch, id: 'ui-size', label: 'Size', items: SIZES, read: uiSize, write: (value) => { setUiSize(value); sync.update(); } }));
  // A choice in the menu closes it, but trying sizes should not.
  size.addEventListener('click', (event) => event.stopPropagation());
  list.append(size);
  const cog = roundButton({ line: 'cog', label: 'File and settings' });
  cog.classList.add('menu-button');
  const menuBox = el('div', { class: 'menu', id: 'file-menu' }, cog, list);
  const undo = roundButton({ line: 'undo', label: 'Undo', title: 'Undo (Ctrl+Z)', id: 'tool-undo', disabled: true });
  const redo = roundButton({ line: 'redo', label: 'Redo', title: 'Redo (Ctrl+Shift+Z)', id: 'tool-redo', disabled: true });
  const mainButton = main instanceof Node ? main : button({ ...main, main: true });
  const right = el('div', { class: 'floating top-right' }, undo, redo, menuBox, also instanceof Node ? also : also && button(also), mainButton);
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

/**
 * The bar of tools at the foot of the window.
 * @param {Array<{id: string, icon: string, name: string, key?: string, title?: string}>} options.tools
 * @param {(id: string) => boolean} options.isOn
 * @param {() => string} options.hint What the line over the bar says; the bold part is the tool's name.
 */
export function createToolBar({ watch, tools, isOn, pick, hint, isOff = () => false }) {
  const say = el('p', { class: 'say hint-line' });
  const status = el('p', { class: 'say', id: 'status-line', role: 'status' });
  const bar = el('div', { class: 'floating tool-bar', role: 'toolbar', 'aria-label': 'Tools' },
    tools.map(({ id, icon, name, key, title, apart }, i) => {
      const node = el('button', { type: 'button', class: `tool${apart ? ' is-apart' : ''}`, id: `tool-${id}`, title: `${title ?? name} (${(i + 1) % 10}${key ? ` or ${key}` : ''})`, 'aria-label': name, on: { click: () => pick(id) } }, drawn(icon), el('span', { class: 'tool-key', text: String((i + 1) % 10) }));
      watch(() => {
        node.classList.toggle('is-on', isOn(id));
        node.setAttribute('aria-pressed', String(isOn(id)));
        node.disabled = isOff(id);
      });
      return node;
    }));
  watch(() => {
    const [name, text] = hint();
    say.replaceChildren(el('strong', { text: name ? `${name}. ` : '' }), text);
  });
  const foot = el('div', { class: 'foot' }, status, say, bar);
  document.body.append(foot);
  return {
    element: foot,
    ids: tools.map(({ id }) => id),
    /** The tool a number key stands for: 1 is the first, 0 the tenth. Null for any other key. */
    byNumber(event) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !/^\d$/.test(event.key)) return null;
      return tools[(Number(event.key) + 9) % 10]?.id ?? null;
    },
  };
}

function showKeys(keys) {
  const list = el('div', { class: 'shortcuts' }, keys.map(([name, rows]) => [el('h3', { text: name }), ...rows.map(([key, text]) => el('div', { class: 'shortcut' }, el('kbd', { text: key }), el('span', { text })))]).flat());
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

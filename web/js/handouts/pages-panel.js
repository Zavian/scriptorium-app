/** pages-panel.js -- every page of the project, as it looks. Press one to go to it. */

import { el } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { button, note } from '../ui/parts.js';
import { renameInPlace } from '../ui/rename.js';
import { pageThumb } from './page-thumb.js';

const THUMB_WIDTH = 46;
/** Pages are drawn again this long after the last change, so typing stays quick. */
const QUIET_MS = 350;

export function createPagesPanel({ store, getScenes, onGo, onAdd, onCopy }) {
  const list = el('div', { class: 'layers', id: 'panel-pages' });
  const element = el('div', { class: 'panel-inside' }, list, button({ id: 'page-add', text: 'New page', line: 'plus', onClick: onAdd }));
  let timer = null;

  const rowButton = (line, extra, title, onClick) => el('button', { type: 'button', class: `row-button ${extra}`, title, 'aria-label': title, on: { click: (event) => {
    event.stopPropagation();
    onClick();
  } } }, lineIcon(line));

  function row(scene) {
    const { handout } = scene;
    const here = handout.id === store.activeHandoutId;
    return el('div', { class: `layer-row page-row${here ? ' is-selected is-primary' : ''}`, dataset: { handoutId: handout.id }, on: { click: () => onGo(handout.id) } },
      pageThumb(scene, THUMB_WIDTH),
      el('div', { class: 'layer-main' }, el('span', { class: 'layer-name', text: handout.name, title: `${handout.name}. Double-click to rename` }), el('span', { class: 'layer-meta', text: `${handout.size.width} × ${handout.size.height}` })),
      rowButton('copy', 'page-copy', 'Copy this page', () => onCopy(handout.id)),
      rowButton('close', 'page-remove', 'Delete this page', () => store.removeHandout(handout.id)));
  }

  function draw() {
    timer = null;
    if (!element.checkVisibility() || list.querySelector('.inline-input')) return;
    list.replaceChildren(...(getScenes().length ? getScenes().map(row) : [note('No pages yet.')]));
  }

  list.addEventListener('dblclick', (event) => {
    const name = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-handout-id] .layer-name');
    if (!name || !list.contains(name)) return;
    const { handoutId } = name.closest('.layer-row').dataset;
    renameInPlace(name, name.textContent, (value) => store.updateHandout(handoutId, { name: value }, 'rename handout'));
  });

  return {
    element,
    draw,
    update() {
      clearTimeout(timer);
      timer = setTimeout(draw, QUIET_MS);
    },
  };
}

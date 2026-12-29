/** paper-window.js -- the papers a page can be made of, and what can have happened to it. Press one to add it. */

import { el } from '../ui/dom.js';
import { createSync, modal, note, roundButton, tabs, toggle } from '../ui/parts.js';
import { addOverlayLayer, addPaperLayer, loadLibrary } from '../model/papers.js';

export function createPaperWindow({ store, getScene, onChange }) {
  let shown = null;

  async function open() {
    if (shown) return;
    let over = false;
    let busy = false;
    const say = note('', { id: 'paper-say', role: 'status' });
    const { watch } = createSync();
    const papers = el('div', { class: 'papers', id: 'papers' });
    const wear = el('div', { class: 'papers', id: 'overlays' });
    const about = note();
    const top = toggle({ watch, label: 'Over the writing too', id: 'paper-over', title: 'The grain crosses the ink as well', read: () => over, write: (on) => (over = on) });
    const bar = tabs({ items: [['paper', 'Paper', papers], ['wear', 'Wear and stains', wear]], onShow: (id) => {
      about.textContent = id === 'paper' ? 'Fills the page, under the writing.' : 'Goes on top. Drag, turn and resize it, and add it as often as you like.';
      top.hidden = id !== 'paper';
    } });
    shown = modal({ id: 'paper-window', label: 'Paper and wear', width: '96rem', onClose: () => {
      shown = null;
      onChange();
    }, inside: [
      el('div', { class: 'between' }, el('h2', { text: 'Paper and wear' }), roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
      el('div', { class: 'papers-top' }, bar.element, about, top),
      el('div', { class: 'papers-body' }, papers, wear), say,
    ] });
    onChange();

    const add = async (texture, run) => {
      if (busy) return;
      if (!getScene()) return (say.textContent = 'Make a page first, so it has something to go on.');
      busy = true;
      const result = await run();
      busy = false;
      if (result.ok) shown?.close();
      else say.textContent = result.reason;
    };
    const card = (texture, run) => el('button', { type: 'button', class: 'paper-card', id: `paper-${texture.id}`, title: texture.note, on: { click: () => add(texture, run) } },
      el('img', { src: texture.thumbUrl, alt: '', loading: 'lazy', on: { error: (event) => event.target.src.endsWith(texture.url) || (event.target.src = texture.url) } }), el('span', { text: texture.label }));
    const library = await loadLibrary();
    if (library.error) say.textContent = library.error;
    papers.append(...library.papers.map((paper) => card(paper, () => addPaperLayer({ store, scene: getScene(), paper, placement: over ? 'overlay' : 'background' }))));
    wear.append(...library.overlays.map((overlay) => card(overlay, () => addOverlayLayer({ store, scene: getScene(), overlay }))));
  }

  return { open, close: () => shown?.close(), list: loadLibrary, get isOpen() { return Boolean(shown); } };
}

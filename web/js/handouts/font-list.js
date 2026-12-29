/**
 * font-list.js -- the fonts over the text settings, each writing the words that are selected.
 *
 * TWO WAYS TO CHOOSE. A click is a choice, and one undo step. Browsing (F, or a click in the
 * search box) is trying on: the arrow keys change the page itself, Enter keeps the font, and
 * Escape puts back the one it had. While trying on, the list has the whole height of the window
 * (`onTrying`), and a click keeps it so: the next font is one click or one arrow key away.
 */

import { el } from '../ui/dom.js';
import { note } from '../ui/parts.js';
import { createFontQueue, fontOfFace } from '../font-loader.js';
import { createVirtualList } from '../ui/virtual-list.js';
import { fonts, loadFonts, onFontsChange, pickOf, showInFont } from '../ui/font-library.js';
import { isFavouriteFamily, noteFamilyUsed, onPrefsChange, prefs } from '../storage/prefs.js';

/** Between a key and the page changing, so holding one down stays quick. */
const PREVIEW_DELAY_MS = 70;
const RECENT = 4;
const HEIGHT = { group: 2.6, family: 6.3 };
/** How many pixels one rem is, which the size of the interface changes. */
const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);

/**
 * @param {() => ?string} options.currentFace The font of the selected text.
 * @param {() => string} options.words What the rows write.
 * @param {HTMLElement} options.browseAll The button that opens all of them, beside the search box.
 * @param {(node: ?Node) => boolean} options.isPart Whether pressing something keeps the list open.
 */
export function createFontList({ canApply, currentFace, words, onPreview, onChoose, onCancel, onLeave, onTrying, browseAll, isPart = () => false }) {
  const search = el('input', { type: 'search', class: 'box', id: 'font-search', placeholder: 'Find a font', 'aria-label': 'Find a font', autocomplete: 'off', spellcheck: false });
  const listBox = el('div', { class: 'font-list', tabindex: -1 });
  const status = note('', { class: 'note font-status' });
  const element = el('div', { class: 'font-pick', id: 'panel-fonts', dataset: { ownsKeys: '' } }, el('div', { class: 'font-find' }, search, browseAll), listBox, status);

  let rows = [];
  let at = -1;
  let browsing = false;
  let trying = false;
  let openedOn = null;
  let timer = null;
  let shownWords = '';

  const queue = createFontQueue((row) => row.family && fontOfFace(pickOf(row.family).faceId));
  const list = createVirtualList({ onNear: queue.want, container: listBox, rowHeight: (row) => HEIGHT[row.kind] * rem(), renderRow });

  function renderRow(row, index) {
    if (row.kind === 'group') return el('div', { class: 'font-group note', text: row.label });
    const sample = el('span', { class: 'font-sample', text: words() });
    showInFont(sample, pickOf(row.family).faceId);
    return el('div', { class: 'font-slot' },
      el('button', { type: 'button', tabindex: -1, class: `font-row${index === at ? ' is-on' : ''}`, dataset: { familyId: row.family.id }, title: row.family.name, on: { click: () => pressed(index) } },
        sample, el('span', { class: 'font-name', text: row.family.name })));
  }

  function rebuild() {
    const query = search.value.trim().toLowerCase();
    const all = fonts().families;
    const families = all.filter((family) => family.name.toLowerCase().includes(query));
    const group = (label, some) => (some.length ? [{ kind: 'group', label }, ...some.map((family) => ({ kind: 'family', family }))] : []);
    const recent = query ? [] : prefs().recentFamilies.map((id) => fonts().byId.get(id)).filter(Boolean).slice(0, RECENT);
    const kept = query ? [] : all.filter((family) => isFavouriteFamily(family.id) && !recent.includes(family));
    rows = [...group('Used lately', recent), ...group('Kept', kept), ...(recent.length || kept.length ? group('All', families) : families.map((family) => ({ kind: 'family', family })))];
    status.textContent = all.length && !families.length ? `No font is called “${search.value.trim()}”.` : '';
    list.setRows(rows);
    mark(rowOf(currentFace()));
  }

  const rowOf = (faceId) => {
    const family = fonts().byFace.get(faceId);
    return family ? rows.findIndex((row) => row.family === family) : -1;
  };

  function mark(index) {
    const before = at;
    at = index;
    list.invalidate(before);
    list.invalidate(at);
  }

  const picked = () => (rows[at]?.family ? pickOf(rows[at].family) : null);

  function preview(now) {
    clearTimeout(timer);
    if (!canApply()) return;
    const run = () => picked() && onPreview(picked());
    if (now) run();
    else timer = setTimeout(run, PREVIEW_DELAY_MS);
  }

  function pressed(index) {
    mark(index);
    keep(trying);
    if (trying) search.focus({ preventScroll: true });
  }

  function keep(stay = false) {
    clearTimeout(timer);
    const pick = picked();
    if (!pick) return;
    onChoose(pick);
    if (!stay) close();
    noteFamilyUsed(pick.familyId);
  }

  function setTrying(on) {
    if (trying === on) return;
    trying = on;
    onTrying(on);
    // The list is another height now, and what is chosen should still be in it.
    requestAnimationFrame(() => at >= 0 && list.scrollToIndex(at));
  }

  function step(by) {
    const way = Math.sign(by);
    let next = at === -1 && way < 0 ? rows.length : at;
    for (let left = Math.abs(by); left > 0; left -= 1) {
      let to = next + way;
      while (rows[to]?.kind === 'group') to += way;
      if (!rows[to]) break;
      next = to;
    }
    if (next === at || !rows[next]) return;
    mark(next);
    list.scrollToIndex(at);
    preview(false);
  }

  function close() {
    browsing = false;
    setTrying(false);
    if (element.contains(document.activeElement)) document.activeElement.blur();
  }

  element.addEventListener('keydown', (event) => {
    const act = {
      ArrowDown: () => step(1),
      ArrowUp: () => step(-1),
      PageDown: () => step(8),
      PageUp: () => step(-8),
      Enter: () => keep(),
      Escape: () => {
        clearTimeout(timer);
        onCancel();
        close();
      },
    }[event.key];
    if (!act) return;
    event.preventDefault();
    event.stopPropagation();
    act();
  });
  // The keyboard stays in the search box, or a row that is drawn again takes it away with it.
  listBox.addEventListener('mousedown', (event) => event.preventDefault());
  element.addEventListener('focusin', () => (browsing = true));
  element.addEventListener('focusout', (event) => {
    if (element.contains(event.relatedTarget) || isPart(event.relatedTarget)) return;
    clearTimeout(timer);
    browsing = false;
    setTrying(false);
    onLeave();
  });
  search.addEventListener('focus', () => setTrying(true));
  search.addEventListener('input', () => {
    rebuild();
    mark(rows.findIndex((row) => row.family));
    preview(false);
  });
  onFontsChange(rebuild);
  // Not for the ones used lately: a row would move away from under the pointer that chose it.
  let kept = '';
  onPrefsChange(({ favouriteFamilies }) => {
    if (kept === (kept = favouriteFamilies.join())) return;
    rebuild();
  });
  const ready = loadFonts().catch((error) => {
    status.textContent = 'The fonts could not be read.';
    console.error('[fonts]', error);
  });

  return {
    element,
    ready,
    /** Starts browsing from a font, with the keyboard in the list. */
    async open(faceId = currentFace()) {
      await ready;
      browsing = true;
      setTrying(true);
      openedOn = faceId;
      if (search.value) {
        search.value = '';
        rebuild();
      }
      mark(rowOf(faceId));
      if (at >= 0) list.scrollToIndex(at, { align: 'centre' });
      search.focus({ preventScroll: true });
    },
    close,
    step,
    update() {
      if (words() !== shownWords) {
        shownWords = words();
        list.refresh();
      }
      if (!browsing && rowOf(currentFace()) !== at && rows[at]?.family !== fonts().byFace.get(currentFace())) mark(rowOf(currentFace()));
    },
    get isOpen() { return browsing; },
    get highlightedPick() { return picked(); },
    get rowCount() { return rows.length; },
    get mountedRows() { return list.mountedRange; },
    get openingFaceId() { return openedOn; },
  };
}

/**
 * fonts-window.js -- every font on a card, large, in words of your own: the ones on this PC,
 * those of Google Fonts, and more free ones. Under the words is what there is to know about it.
 * The ones kept with the star are set next to each other at the right.
 *
 * The internet is only asked while the free ones are on screen. Adding one saves it on the PC.
 */

import { el } from '../ui/dom.js';
import { lineIcon, logo } from '../ui/drawn.js';
import { button, chips, createSync, note, showStatus, slider, smallButton, statusButton } from '../ui/parts.js';
import { createFontQueue, fontOfFace } from '../font-loader.js';
import { createVirtualList } from '../ui/virtual-list.js';
import { CLASS_RAIL, classLabel, familyMatchesClass } from '../ui/font-classes.js';
import { fonts, loadFonts, onFontsChange, pickOf, setClass, showFont, showInFont } from '../ui/font-library.js';
import { addFont, fetchMoreFonts } from '../api.js';
import { isFavouriteFamily, noteFamilyUsed, onPrefsChange, prefs, toggleFavouriteFamily, updatePrefs } from '../storage/prefs.js';

const COMPARED = 3;
/** Of a card, in rem: the narrowest it gets, what is under and around the words, and the least for those. */
const CARD = { width: 42, around: 9.4, words: 5.1 };
const PLACES = [['pc', 'On this PC'], ['google', 'Google Fonts'], ['other', 'More free fonts']];
const FROM = { system: 'Windows', user: 'Installed by you', added: 'Added here', google: 'Google Fonts', other: 'Fontsource' };
/** The shelves of the free library, and where an added font goes when its own file does not say. */
const ONLINE = { serif: ['Serif', 'serif'], 'sans-serif': ['Sans', 'sans'], handwriting: ['Handwritten', 'handwritten'], display: ['Decorative', 'decorative'], monospace: ['Mono', 'mono'] };

const nearest = (weights, to) => weights.reduce((best, weight) => (Math.abs(weight - to) < Math.abs(best - to) ? weight : best));
/** What a font of the free library is called once it is on the PC: its name, as in families.rs. */
const familyIdOf = ({ name }) => name.trim().split(/\s+/).join(' ').toLowerCase();
const styleCount = (count) => `${count} ${count === 1 ? 'style' : 'styles'}`;
const facts = (...all) => all.filter(Boolean).join(' · ');

/** Which of its styles are saved. The same choice as `faces` in more.rs. */
function savedOf({ weights, styles }) {
  const all = weights.length * styles.length;
  const chosen = new Set([400, 700].map((to) => nearest(weights, to))).size;
  const saved = chosen * styles.length;
  return saved === all ? 'Saves it' : `Saves ${saved} of its ${styleCount(all)}${chosen > 1 ? ', regular and bold,' : ''}`;
}

/** A font of the free library, straight from where it comes from. */
function onlineFont(font, files) {
  const weight = nearest(font.weights, 400);
  return { name: `online-${font.id}`, url: `${files}/${font.id}@latest/${font.subset}-${weight}-${font.styles.includes('normal') ? 'normal' : 'italic'}.woff2` };
}

/**
 * @param {() => ?Object} options.textLayer What "Use it" is for; without one there is no such button.
 * @param {() => ?Object} options.page What the fonts at the right are set on.
 */
export function createFontsWindow({ textLayer, page, onUse }) {
  let element = null;
  let close = () => {};
  /** Kept between openings: where you were looking. */
  const state = { shelf: 'all', query: '', at: null, more: null, place: 'pc' };

  function open({ more = false } = {}) {
    if (element) return;
    const back = document.activeElement;
    const sync = createSync();
    const { watch } = sync;
    const online = () => state.place !== 'pc';
    const offered = () => (state.more?.fonts ?? []).filter((font) => font.from === state.place);
    let rows = [];
    /** Font id -> `{ remove, failed }`, while it is being added or taken off, and when that failed. */
    const working = new Map();
    const size = () => prefs().fontPreviewSize;

    // --- the top ---------------------------------------------------------------
    const words = el('input', { type: 'text', class: 'fonts-words', id: 'fonts-words', 'aria-label': 'Your own words', spellcheck: false, value: prefs().fontSample, on: { input: () => {
      updatePrefs({ fontSample: words.value });
      list.refresh();
    } } });
    const top = el('header', { class: 'floating fonts-top' }, logo('handouts'),
      el('label', { class: 'fonts-say' }, note('Type your own words'), words),
      slider({ watch, label: 'Size', id: 'fonts-size', min: 14, max: 90, read: size, write: (fontPreviewSize) => {
        updatePrefs({ fontPreviewSize });
        element.style.setProperty('--sample', `${fontPreviewSize / 10}rem`);
        list.setRows(rows);
        sync.update();
      } }),
      button({ id: 'fonts-close', text: 'Back to the page', line: 'left', onClick: () => close() }));

    // --- the shelves -------------------------------------------------------------
    const shelves = el('nav', { class: 'fonts-shelves', 'aria-label': 'Kinds of fonts' });
    const say = note('', { id: 'fonts-say', role: 'status' });
    const shelfOf = (id, text, count) => el('button', { type: 'button', class: `shelf${state.shelf === id ? ' is-on' : ''}`, dataset: { shelf: id }, 'aria-pressed': String(state.shelf === id), on: { click: () => {
      state.shelf = id;
      paint();
    } } }, el('span', { text }), el('span', { class: 'shelf-count', text: String(count) }));
    function paintShelves() {
      const families = fonts().families;
      const free = offered();
      const items = online()
        ? [shelfOf('all', 'All', free.length), shelfOf('favourites', classLabel('favourites'), free.filter(isKept).length), ...Object.entries(ONLINE).map(([id, [text]]) => shelfOf(id, text, free.filter((font) => font.kind === id).length))]
        : CLASS_RAIL.map(({ id, label }) => [id, label, families.filter((family) => familyMatchesClass(id, family, isFavouriteFamily)).length]).filter(([id, , count]) => count || id === 'all' || id === 'favourites').map((shelf) => shelfOf(...shelf));
      shelves.replaceChildren(...items, online() ? '' : el('div', { class: 'is-apart shelf-end' },
        button({ id: 'fonts-look', text: 'Look again', title: 'Finds fonts installed since the app started', onClick: async () => {
          say.textContent = 'Looking through the fonts on this PC';
          await loadFonts({ refresh: true });
          say.textContent = '';
        } })));
    }

    // --- the list ------------------------------------------------------------------
    const search = el('input', { type: 'search', class: 'box fonts-search', id: 'fonts-search', placeholder: 'Find a font by name', 'aria-label': 'Find a font by name', value: state.query, spellcheck: false, on: { input: () => {
      state.query = search.value;
      paint();
    } } });
    const places = chips({ watch, id: 'fonts-place', label: 'Where the fonts are from', items: PLACES, read: () => state.place, write: (place) => place !== state.place && go(place) });
    const listBox = el('div', { class: 'fonts-list', tabindex: 0 });
    const fontOf = (row) => (online() ? onlineFont(row, state.more.files) : fontOfFace(pickOf(row).faceId));
    const queue = createFontQueue(fontOf);
    const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
    const list = createVirtualList({ onNear: queue.want, container: listBox, columns: () => Math.floor(listBox.clientWidth / (CARD.width * rem())), rowHeight: () => (Math.max(CARD.words, size() / 10 * 1.5) + CARD.around) * rem(), renderRow });
    const none = note('', { class: 'note fonts-none' });
    const keyOf = (row) => row?.id ?? null;
    const mark = (index) => {
      const before = rows.findIndex((row) => keyOf(row) === state.at);
      state.at = keyOf(rows[index]);
      list.invalidate(before);
      list.invalidate(index);
    };
    const use = (family) => {
      if (!textLayer()) return;
      onUse(pickOf(family));
      noteFamilyUsed(family.id);
      close();
    };

    /** The family an added font became. One in eight has another name in its file than in the
     *  library, so it goes by the file, which starts with its id. */
    const ownOf = ({ id }) => fonts().families.find((family) => family.faces.some(({ file }) => file.source === 'added' && file.name.startsWith(`${id}_`)));
    /** What a free font is kept as: what it is on this PC, or else its name. */
    const freeIdOf = (font) => (isAdded(font) && ownOf(font)?.id) || familyIdOf(font);
    const keptIdOf = (row) => (online() ? freeIdOf(row) : row.id);
    const isKept = (row) => isFavouriteFamily(keptIdOf(row));

    function star(row) {
      const node = el('button', { type: 'button', class: 'round-button fonts-keep', 'aria-label': `Keep ${row.name}`, on: { click: (event) => {
        event.stopPropagation();
        toggleFavouriteFamily(keptIdOf(row));
        show();
      } } }, lineIcon('star'));
      const show = () => {
        const kept = isKept(row);
        node.classList.toggle('is-on', kept);
        node.setAttribute('aria-pressed', String(kept));
        node.title = kept ? 'Kept. Press to let it go' : 'Keep it, to see it next to the others';
      };
      show();
      return node;
    }

    /** The card of a font: your words in it, the star, and under the line what it is and what to do with it. */
    function renderRow(row, index) {
      const sample = el('span', { class: 'fonts-sample', text: words.value || row.name });
      const foot = el('div', { class: 'fonts-foot' }, ...(online() ? aboutFree(row) : aboutOwn(row)));
      const node = el('div', { class: `fonts-row${keyOf(row) === state.at ? ' is-here' : ''}`, dataset: { font: row.id }, on: { click: () => mark(index) } }, sample, star(row), foot);
      showFont(sample, fontOf(row));
      if (!online()) node.addEventListener('dblclick', () => use(row));
      return el('div', { class: 'fonts-slot' }, node);
    }

    const aboutOf = (name, ...inside) => el('div', { class: 'fonts-about' }, el('strong', { text: name, title: name }), el('div', { class: 'fonts-facts' }, inside));

    function aboutFree(row) {
      const about = aboutOf(row.name, note(facts(ONLINE[row.kind]?.[0] ?? 'Other', styleCount(row.weights.length * row.styles.length), row.variable && 'Variable', FROM[row.from])));
      // Installed in Windows: nothing to add, and not ours to take off.
      if (!isAdded(row) && !working.has(row.id) && fonts().byId.has(familyIdOf(row))) return [about, note('On this PC', { class: 'note fonts-here' })];
      return [about, statusButton({ ...lookOf(row), class: 'fonts-add', onClick: (event) => {
        // Choosing the card too would make it again, with this button in it.
        event.stopPropagation();
        add(row);
      } })];
    }

    function aboutOwn(row) {
      const guess = (row.guessed || row.handSplitGuessed || row.category === 'unknown') && !row.overridden;
      const kind = el('select', { class: `fonts-kind${guess ? ' is-guess' : ''}`, title: 'What kind it is. A choice of yours is kept', 'aria-label': `What kind ${row.name} is`, on: { click: (event) => event.stopPropagation(), change: () => setClass(row, kind.value).catch((error) => (say.textContent = error.message)) } },
        fonts().categories.map(({ id, label }) => el('option', { value: id, text: label })));
      kind.value = row.category;
      if (guess && row.category !== 'unknown') kind.options[kind.selectedIndex].textContent = `${classLabel(row.category)}, a guess`;
      return [aboutOf(row.name, kind, note(facts(styleCount(row.faceCount), row.isVariable && 'Variable', FROM[row.sources[0]]))),
        textLayer() ? button({ text: 'Use it', main: keyOf(row) === state.at, class: 'fonts-use', onClick: () => use(row) }) : ''];
    }

    const isAdded = ({ id }) => state.more.added.includes(id);
    function lookOf(font) {
      const now = working.get(font.id);
      if (now?.failed) return { status: 'failed', text: 'Try again', title: now.failed };
      if (now) return { status: 'busy', text: now.remove ? 'Removing' : 'Adding', title: '' };
      if (isAdded(font)) return { status: 'done', text: 'Added', title: 'On this PC. Press to take it off again' };
      return { status: 'idle', text: 'Add', title: `${savedOf(font)} on this PC, to use without internet. Licence: ${font.license}` };
    }

    /** What is going on with a font is shown on its own button, and what went wrong at the right. */
    function tell(font, now) {
      if (now) working.set(font.id, now);
      else working.delete(font.id);
      const shown = listBox.querySelector(`[data-font="${CSS.escape(font.id)}"] .fonts-add`);
      if (shown && online()) showStatus(shown, lookOf(font));
      problems.querySelector(`[data-problem="${CSS.escape(font.id)}"]`)?.remove();
      if (!now?.failed) return;
      problems.prepend(el('div', { class: 'problem', dataset: { problem: font.id } }, el('strong', { text: `${font.name} could not be ${now.remove ? 'taken off' : 'added'}` }),
        smallButton({ line: 'close', label: 'Close this message', onClick: () => tell(font) }), el('p', { text: now.failed })));
    }

    async function add(font) {
      const before = working.get(font.id);
      if (before && !before.failed) return;
      const remove = isAdded(font);
      const starred = freeIdOf(font);
      tell(font, { remove });
      try {
        const { family: name } = await addFont(font.id, { remove });
        state.more.added = remove ? state.more.added.filter((id) => id !== font.id) : [...state.more.added, font.id];
        await loadFonts({ again: true });
        // Its star goes along when it has another name from here on.
        const now = freeIdOf(font);
        if (now !== starred && isFavouriteFamily(starred)) await updatePrefs({ favouriteFamilies: [...new Set(prefs().favouriteFamilies.map((id) => (id === starred ? now : id)))] });
        const family = name && fonts().families.find((one) => one.name === name);
        if (family && !family.overridden && (family.guessed || family.category === 'unknown') && ONLINE[font.kind]) await setClass(family, ONLINE[font.kind][1]);
        tell(font);
      } catch (error) {
        tell(font, { remove, failed: error.message });
      }
    }

    async function go(place) {
      state.place = place;
      state.shelf = 'all';
      state.at = null;
      say.textContent = '';
      sync.update();
      paint();
      if (!online() || state.more) return;
      say.textContent = 'Getting the list of free fonts';
      try {
        state.more = await fetchMoreFonts();
        say.textContent = '';
      } catch (error) {
        say.textContent = `${error.message} The fonts on this PC still work.`;
      }
      if (element) paint();
    }

    function paint({ stay = false } = {}) {
      const query = state.query.trim().toLowerCase();
      const onShelf = (font) => state.shelf === 'all' || (state.shelf === 'favourites' ? isKept(font) : font.kind === state.shelf);
      const all = online() ? offered().filter(onShelf) : fonts().families.filter((family) => familyMatchesClass(state.shelf, family, isFavouriteFamily));
      rows = all.filter(({ name }) => name.toLowerCase().includes(query));
      const from = listBox.scrollTop;
      list.setRows(rows);
      listBox.scrollTop = stay ? from : 0;
      if (stay) list.refresh();
      none.textContent = rows.length || (online() && !state.more) ? '' : query ? 'No font here has that name' : 'Nothing here yet';
      paintShelves();
      paintKept();
    }

    // --- the ones that were kept ------------------------------------------------------
    const compared = el('div', { class: 'body' });
    const problems = el('div', { class: 'fonts-problems', role: 'alert' });
    const side = el('aside', { class: 'floating fonts-kept' }, problems, el('div', { class: 'head' }, el('div', { class: 'head-text' }, el('h2', { text: 'Next to each other' }), note('The ones you kept'))), compared);
    function paintKept() {
      const free = new Map(state.more?.fonts.map((font) => [familyIdOf(font), font]));
      const kept = prefs().favouriteFamilies.map((id) => fonts().byId.get(id) ?? free.get(id)).filter(Boolean).slice(-COMPARED).reverse();
      const layer = textLayer();
      const title = layer?.text.split('\n')[0].slice(0, 60) || words.value;
      const cards = kept.map((family) => {
        const sample = el('div', { class: 'kept-sample', text: title, style: { background: page()?.background ?? '#e8d9b5', color: layer?.style.colour ?? '#38260f' } });
        const isOwn = Boolean(family.faces);
        if (isOwn) showInFont(sample, pickOf(family).faceId);
        else showFont(sample, onlineFont(family, state.more.files));
        return el('div', { class: 'block' }, sample, el('div', { class: 'between' }, el('span', { class: 'name', text: family.name }), layer && isOwn && button({ text: 'Use it', onClick: () => use(family) })));
      });
      if (kept.length < COMPARED) cards.push(el('div', { class: 'kept-empty', text: `Press the star on ${['a font', 'a second one', 'a third one'][kept.length]}` }));
      compared.replaceChildren(...cards);
    }

    element = el('div', { class: 'fonts-window', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Fonts', dataset: { ownsKeys: '' } }, top, shelves, el('section', { class: 'fonts-middle' }, el('div', { class: 'fonts-find' }, places, search), say, none, listBox), side);
    element.style.setProperty('--sample', `${size() / 10}rem`);
    const onKey = (event) => {
      if (event.key === 'Escape') close();
      if (event.target.closest?.('.fonts-top, select')) return;
      const line = list.columns;
      // Left and right belong to the words while you type.
      const aside = event.target.matches?.('input') ? {} : { ArrowRight: 1, ArrowLeft: -1 };
      const way = { ArrowDown: line, ArrowUp: -line, PageDown: 4 * line, PageUp: -4 * line, ...aside }[event.key];
      if (way && rows.length) {
        event.preventDefault();
        const now = rows.findIndex((row) => keyOf(row) === state.at);
        const next = now < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, now + way));
        mark(next);
        list.scrollToIndex(next);
      }
      const here = rows.find((row) => keyOf(row) === state.at);
      if (event.key === 'Enter' && here && !online() && !event.target.matches('button')) use(here);
      event.stopPropagation();
    };
    document.addEventListener('keydown', onKey, true);
    // The rows of the free library do not change by it, and rebuilding them would stop their buttons halfway.
    const again = () => {
      if (!online() || state.shelf === 'favourites') return paint({ stay: true });
      paintShelves();
      paintKept();
    };
    const stops = [onFontsChange(again)];
    let kept = prefs().favouriteFamilies.join();
    stops.push(onPrefsChange(({ favouriteFamilies }) => kept !== (kept = favouriteFamilies.join()) && again()));
    close = () => {
      document.removeEventListener('keydown', onKey, true);
      stops.forEach((stop) => stop());
      element.remove();
      element = null;
      close = () => {};
      back?.focus?.();
    };
    document.body.append(element);
    go(more ? 'google' : 'pc');
    loadFonts().then(() => element && paint());
    search.focus();
  }

  return { open, close: () => close(), get isOpen() { return Boolean(element); } };
}

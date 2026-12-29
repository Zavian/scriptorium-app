/**
 * font-panel.js -- browsing the machine's fonts by feel.
 *
 * THE POINT OF THIS PANEL is the arrow keys. With a text layer selected, moving
 * the highlight down the list applies each font to the canvas as you pass it,
 * so four hundred families can be judged by looking at the handout rather than
 * by knowing the name. Everything else here -- search, the class rail,
 * favourites, the per-row sample -- exists to narrow the list you then walk
 * through. It replaces the stage 2 type-ahead, which required you to already
 * know what you wanted.
 *
 * PREVIEW IS A REAL EDIT, NOT A SEPARATE RENDERING PATH. Walking the list writes
 * the font to the selected layers inside one store transaction; Enter commits
 * it, Escape rolls the transaction back. That means the preview is exactly what
 * you will get -- same resolver, same renderer, same wrapping -- and the whole
 * browse is one undo step. A parallel "preview style" would be a second source
 * of truth and would eventually disagree with the first.
 *
 * WHERE IT WRITES. The selected layers, as a style override. The user has said
 * he works layer by layer, so the panel does not consult the inspector's
 * preset/layer scope switch; if that changes, route `onChoose` through the
 * inspector's `applyStyle` instead of the store directly.
 *
 * THE LIST IS VIRTUALISED (ui/virtual-list.js) because it holds 423 families
 * and 1,036 faces and has to stay smooth while the arrow key is held down.
 *
 * THE CLASS DROPDOWN ON EACH ROW writes to the stage 1 override layer
 * (data/font-overrides.json) through POST /api/fonts/override. 179 families here
 * have no classification metadata at all, and this is where a person who can see
 * the font on screen fixes that permanently. It used to be a dev-only affordance
 * on the stage 1 browser page; it belongs in the panel where the fonts are
 * actually being looked at.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { createVirtualList } from './virtual-list.js';
import { fetchFontLibrary, setFamilyCategory } from '../api.js';
import { cssFamilyFor, ensureFaceLoaded, faceFailed } from '../font-loader.js';
import { CLASS_RAIL, familyMatchesClass, assignableClasses, classLabel } from './font-classes.js';
import {
  prefs,
  loadPrefs,
  isFavouriteFamily,
  toggleFavouriteFamily,
  noteFamilyUsed,
  updatePrefs,
} from '../storage/prefs.js';

/** Row heights, in px. The list needs them before a row exists, so they are constants. */
const ROW_HEIGHT = { group: 24, family: 50, face: 28 };

/**
 * How long the highlight must rest on a row before the canvas is updated.
 *
 * Zero feels right until you hold the arrow key down: every repeat then fetches
 * a font binary and re-resolves every scene, and the list falls behind the key
 * repeat. At ~70ms the canvas still tracks a deliberate walk exactly, and a fast
 * scroll through thirty families costs one update instead of thirty.
 */
const PREVIEW_DELAY_MS = 70;

/** Sample rendering is deferred the same way, so fast scrolling fetches nothing. */
const SAMPLE_DELAY_MS = 120;

/**
 * @param {Object} options
 * @param {HTMLElement} options.container
 * @param {() => boolean} options.canApply True when applying a font would do something.
 * @param {(pick: {faceId: string, label: string, familyId: string}) => void} options.onPreview
 * @param {(pick: {faceId: string, label: string, familyId: string}) => void} options.onChoose
 * @param {() => void} options.onCancel Rolls back whatever preview is in flight.
 * @param {() => void} [options.onClose]
 */
export function createFontPanel({ container, canApply, onPreview, onChoose, onCancel, onClose = () => {} }) {
  /** @type {Array} families from /api/fonts, with categories mutated in place by overrides. */
  let families = [];
  let categories = [];
  let familyById = new Map();
  /** faceId -> family, so `setValue` can find the family a layer is already using. */
  let familyByFaceId = new Map();

  let classFilter = 'all';
  let searchText = '';
  const expanded = new Set();
  /** Index into `rows`, or -1. The row the arrow keys are on. */
  let highlight = -1;
  /** The face the selected layer had when the panel opened, for Escape. */
  let openingFaceId = null;
  let previewTimer = null;
  let panelOpen = false;

  /** @type {Array<{kind: string, family?: Object, face?: Object, label?: string}>} */
  let rows = [];

  // --- chrome --------------------------------------------------------------

  const search = el('input', {
    type: 'search',
    class: 'font-search',
    placeholder: 'Search fonts…',
    autocomplete: 'off',
    spellcheck: false,
  });

  const rail = el('div', { class: 'font-rail' });
  const listBox = el('div', { class: 'font-list', tabindex: '-1' });
  const status = el('p', { class: 'hint font-status', text: 'Loading fonts…' });

  const sampleInput = el('input', {
    type: 'text',
    class: 'font-sample-input',
    title: 'The text drawn in each row, in that font',
    placeholder: 'Sample text',
  });

  const closeButton = el(
    'button',
    {
      type: 'button',
      class: 'icon-button',
      title: 'Close the font panel (Esc)',
      on: { click: () => cancel() },
    },
    icon('close'),
  );

  render(
    container,
    el(
      'div',
      { class: 'font-panel-head' },
      search,
      closeButton,
    ),
    el('div', { class: 'font-panel-body' }, rail, listBox),
    el('div', { class: 'font-panel-foot' }, sampleInput, status),
  );

  const list = createVirtualList({
    container: listBox,
    rowHeight: (row) => ROW_HEIGHT[row.kind] ?? ROW_HEIGHT.family,
    renderRow: (row, index) => buildRow(row, index),
  });

  // --- data ----------------------------------------------------------------

  async function load() {
    await loadPrefs();
    sampleInput.value = prefs().fontSample;
    buildRail();
    try {
      const library = await fetchFontLibrary();
      families = library.families;
      categories = assignableClasses(library.categories ?? []);
      familyById = new Map(families.map((family) => [family.id, family]));
      familyByFaceId = new Map();
      for (const family of families) {
        for (const face of family.faces) familyByFaceId.set(face.id, family);
      }
      buildRail();
      rebuild();
      status.textContent = summaryLine();
    } catch (error) {
      status.textContent = 'Font service unavailable — is the server running?';
      console.error('[fonts]', error);
    }
  }

  function summaryLine() {
    const unclassified = families.filter((family) => family.category === 'unknown').length;
    return `${families.length} families · ${unclassified} unclassified`;
  }

  /** How many families each rail entry would show. Counting is cheap and the rail is short. */
  function countFor(classId) {
    return families.filter((family) => familyMatchesClass(classId, family, isFavouriteFamily)).length;
  }

  function buildRail() {
    render(
      rail,
      CLASS_RAIL.map((entry) =>
        el('button', {
          type: 'button',
          class: `font-rail-item${classFilter === entry.id ? ' is-on' : ''}`,
          title: entry.hint,
          dataset: { classId: entry.id },
          on: {
            click: () => {
              classFilter = entry.id;
              buildRail();
              rebuild();
            },
          },
        },
        el('span', { class: 'font-rail-label', text: entry.label }),
        families.length > 0 ? el('span', { class: 'font-rail-count', text: String(countFor(entry.id)) }) : null),
      ),
    );
  }

  // --- rows ----------------------------------------------------------------

  /**
   * Rebuilds the flat row list from the filter, the search and what is expanded.
   *
   * The "Recent" group is pinned at the top, and only when nothing is filtering
   * the list: a recent font that also matches the current search would otherwise
   * appear twice, and a recent font that does not match would contradict the
   * filter the user just set.
   */
  function rebuild({ keepHighlight = true } = {}) {
    const previous = highlight >= 0 ? rows[highlight] : null;
    const query = searchText.trim().toLowerCase();
    const matches = families.filter(
      (family) =>
        familyMatchesClass(classFilter, family, isFavouriteFamily) &&
        (query === '' || family.name.toLowerCase().includes(query)),
    );

    const next = [];
    if (query === '' && classFilter === 'all') {
      const recent = prefs()
        .recentFamilies.map((id) => familyById.get(id))
        .filter(Boolean);
      if (recent.length > 0) {
        next.push({ kind: 'group', label: 'Recently used' });
        for (const family of recent) next.push({ kind: 'family', family });
        next.push({ kind: 'group', label: 'All fonts' });
      }
    }

    for (const family of matches) {
      next.push({ kind: 'family', family });
      if (expanded.has(family.id)) {
        for (const face of family.faces) next.push({ kind: 'face', family, face });
      }
    }

    rows = next;
    list.setRows(rows);

    if (keepHighlight && previous) {
      const at = rows.findIndex((row) => sameRow(row, previous));
      highlight = at;
      if (at >= 0) list.scrollToIndex(at, { align: 'centre' });
    } else {
      highlight = -1;
    }
    if (matches.length === 0) {
      status.textContent = query ? `Nothing matches “${searchText.trim()}”.` : 'Nothing in this class yet.';
    } else {
      status.textContent = `${matches.length} of ${families.length} families${
        classFilter === 'unknown' ? ' · set a class on a row to fix it for good' : ''
      }`;
    }
  }

  function sameRow(a, b) {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'face') return a.face.id === b.face.id;
    if (a.kind === 'family') return a.family.id === b.family.id;
    return a.label === b.label;
  }

  function buildRow(row, index) {
    if (row.kind === 'group') return el('div', { class: 'font-group', text: row.label });
    if (row.kind === 'face') return buildFaceRow(row, index);
    return buildFamilyRow(row, index);
  }

  function buildFamilyRow(row, index) {
    const { family } = row;
    const isOpen = expanded.has(family.id);
    const defaultFace = family.faces.find((face) => face.id === family.defaultFaceId) ?? family.faces[0];

    // ONE STAR IN TWO COLOURS, where this used to be ★ / ☆. The vendored icon
    // subset is the FILL=0 instance of Material Symbols, so it has an outlined star
    // and not a filled one, and shipping a second 900 KB font for one filled glyph
    // is not worth it. `.font-star.is-on` already existed and already carried the
    // accent colour, so the state was always being signalled twice; now it is
    // signalled once, by the thing the rest of the app uses.
    const star = el(
      'button',
      {
        type: 'button',
        class: `font-star${isFavouriteFamily(family.id) ? ' is-on' : ''}`,
        title: 'Favourite',
        on: {
          click: async (event) => {
            event.stopPropagation();
            await toggleFavouriteFamily(family.id);
            buildRail();
            // Un-starring inside the Favourites class removes the row, so the
            // whole list has to be rebuilt rather than just repainted.
            if (classFilter === 'favourites') rebuild();
            else list.invalidate(index);
          },
        },
      },
      icon('favourite'),
    );

    const twisty = el(
      'button',
      {
        type: 'button',
        class: 'font-twisty',
        title: `${family.faceCount} face${family.faceCount === 1 ? '' : 's'}`,
        on: {
          click: (event) => {
            event.stopPropagation();
            toggleExpanded(family);
          },
        },
      },
      icon(isOpen ? 'expanded' : 'collapsed'),
    );

    const sample = el('div', {
      class: 'font-sample',
      text: prefs().fontSample || 'Handgloves',
    });
    queueSample(sample, defaultFace);

    const node = el(
      'div',
      {
        class: `font-row font-row-family${index === highlight ? ' is-highlight' : ''}`,
        dataset: { familyId: family.id },
        on: {
          click: () => {
            setHighlight(index, { immediate: true });
            listBox.focus({ preventScroll: true });
          },
          dblclick: () => commit(),
        },
      },
      el(
        'div',
        { class: 'font-row-line' },
        star,
        el('span', { class: 'font-name', text: family.name, title: family.name }),
        badges(family),
        el('span', { class: 'font-format', text: formatLabel(defaultFace) }),
        twisty,
      ),
      el('div', { class: 'font-row-line font-row-sample-line' }, sample, classSelect(family, index)),
    );
    return node;
  }

  function buildFaceRow(row, index) {
    const { family, face } = row;
    const sample = el('div', { class: 'font-sample font-sample-small', text: prefs().fontSample || 'Handgloves' });
    queueSample(sample, face);
    return el(
      'div',
      {
        class: `font-row font-row-face${index === highlight ? ' is-highlight' : ''}`,
        dataset: { faceId: face.id },
        on: {
          click: () => {
            setHighlight(index, { immediate: true });
            listBox.focus({ preventScroll: true });
          },
          dblclick: () => commit(),
        },
      },
      el('span', {
        class: 'font-face-name',
        text: `${face.subfamily} · ${face.style.weightName}${face.style.italic ? ' italic' : ''}`,
      }),
      sample,
    );
  }

  /**
   * Badges. Only ever shown when the pipeline has something to admit to --
   * a guess, a conflict, or a human correction. Silence means the binary said so.
   */
  function badges(family) {
    const marks = [];
    if (family.overridden) marks.push(['ok', 'set by you', `Class set by hand: ${classLabel(family.category)}`]);
    else if (family.guessed) marks.push(['warn', 'name guess', 'No usable metadata; the name decided this class']);
    else if (family.conflicted) marks.push(['warn', 'conflict', 'PANOSE and sFamilyClass disagreed']);
    // Narrower than "name guess": the binary was sure this is a hand and only
    // the Script/Handwritten half of the answer came from the name.
    else if (family.handSplitGuessed) {
      marks.push([
        'warn',
        'which kind?',
        'Definitely a hand, but the font file did not say whether it is a script or ' +
          'a print hand. Set the class here to settle it for good.',
      ]);
    }
    if (faceFailed(family.defaultFaceId)) marks.push(['bad', 'broken', 'This font file would not load']);
    return marks.map(([tone, text, title]) => el('span', { class: `font-badge is-${tone}`, text, title }));
  }

  function formatLabel(face) {
    // face.format comes from the sfnt version tag, not the file extension, so a
    // .ttf holding CFF outlines is still reported as OpenType.
    return face?.format === 'opentype' ? 'OpenType' : 'TrueType';
  }

  function classSelect(family, index) {
    return el(
      'select',
      {
        class: 'font-class-select compact',
        title: 'Set this family’s class. Saved to data/font-overrides.json — it sticks.',
        value: family.category,
        on: {
          click: (event) => event.stopPropagation(),
          change: async (event) => {
            const chosen = event.target.value;
            const previous = family.category;
            family.category = chosen;
            family.overridden = true;
            // A hand-set class is the last word, so the pipeline's caveats about
            // how it guessed no longer apply to this family.
            family.guessed = false;
            family.handSplitGuessed = false;
            let message;
            try {
              await setFamilyCategory(family.name, chosen);
              message = `“${family.name}” is now ${classLabel(chosen)}.`;
            } catch (error) {
              family.category = previous;
              family.overridden = false;
              message = `Could not save that class: ${error.message}`;
            }
            buildRail();
            // The row usually leaves the list it is in, so rebuild rather than
            // repaint -- and keep the highlight on it if it is still there.
            if (classFilter === 'all' || classFilter === 'favourites') list.invalidate(index);
            else rebuild();
            // Last, because `rebuild` writes the count line into the same
            // element. Confirming the change is worth more than the count here:
            // the row has just vanished from the list and the user needs to see
            // where it went.
            status.textContent = message;
          },
        },
      },
      categories.map((category) => el('option', { value: category.id, text: category.label })),
    );
  }

  function toggleExpanded(family) {
    if (expanded.has(family.id)) expanded.delete(family.id);
    else expanded.add(family.id);
    rebuild();
  }

  // --- font samples --------------------------------------------------------

  /**
   * Loads a face and renders the sample in it, but only for rows that are still
   * on screen when the timer fires. Scrolling past forty families therefore
   * fetches nothing: the elements have been unmounted by then.
   */
  function queueSample(element, face) {
    if (!face) return;
    setTimeout(() => {
      if (!element.isConnected) return;
      ensureFaceLoaded(face.id).then((ok) => {
        if (!element.isConnected) return;
        if (ok) element.style.fontFamily = `"${cssFamilyFor(face.id)}"`;
        else element.classList.add('is-broken');
      });
    }, SAMPLE_DELAY_MS);
  }

  // --- the highlight, and the live preview ---------------------------------

  function selectableAt(index, direction) {
    let at = index;
    while (at >= 0 && at < rows.length && rows[at].kind === 'group') at += direction;
    return at >= 0 && at < rows.length ? at : -1;
  }

  function setHighlight(index, { immediate = false } = {}) {
    const at = Math.max(-1, Math.min(rows.length - 1, index));
    if (at === highlight) return;
    const before = highlight;
    highlight = at;
    if (before >= 0) list.invalidate(before);
    if (at >= 0) {
      list.scrollToIndex(at);
      list.invalidate(at);
    }
    schedulePreview(immediate);
  }

  function move(delta) {
    const from = highlight === -1 ? (delta > 0 ? -1 : rows.length) : highlight;
    const target = selectableAt(from + delta, delta > 0 ? 1 : -1);
    if (target !== -1) setHighlight(target);
  }

  function currentPick() {
    const row = rows[highlight];
    if (!row) return null;
    if (row.kind === 'face') {
      return {
        faceId: row.face.id,
        label: `${row.family.name} ${row.face.subfamily}`,
        familyId: row.family.id,
      };
    }
    if (row.kind === 'family') {
      const face =
        row.family.faces.find((entry) => entry.id === row.family.defaultFaceId) ?? row.family.faces[0];
      return face ? { faceId: face.id, label: `${row.family.name} ${face.subfamily}`, familyId: row.family.id } : null;
    }
    return null;
  }

  function schedulePreview(immediate) {
    if (previewTimer) clearTimeout(previewTimer);
    if (!canApply()) return;
    const run = () => {
      previewTimer = null;
      const pick = currentPick();
      if (pick) onPreview(pick);
    };
    if (immediate) run();
    else previewTimer = setTimeout(run, PREVIEW_DELAY_MS);
  }

  function commit() {
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    const pick = currentPick();
    if (!pick) return;
    noteFamilyUsed(pick.familyId);
    onChoose(pick);
    close();
  }

  function cancel() {
    if (previewTimer) {
      clearTimeout(previewTimer);
      previewTimer = null;
    }
    onCancel();
    close();
  }

  // --- keys ----------------------------------------------------------------

  /**
   * Arrow keys browse. Handled on the panel and stopped here, so they never
   * reach interact/keyboard.js and nudge the layer the user is previewing on.
   */
  function onKeyDown(event) {
    const handlers = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      PageDown: () => move(10),
      PageUp: () => move(-10),
      Home: () => setHighlight(selectableAt(0, 1)),
      End: () => setHighlight(selectableAt(rows.length - 1, -1)),
      Enter: () => commit(),
      Escape: () => cancel(),
      ArrowRight: () => {
        const row = rows[highlight];
        if (row?.kind === 'family' && !expanded.has(row.family.id)) toggleExpanded(row.family);
      },
      ArrowLeft: () => {
        const row = rows[highlight];
        if (row?.kind === 'face') {
          expanded.delete(row.family.id);
          rebuild({ keepHighlight: false });
          setHighlight(rows.findIndex((entry) => entry.kind === 'family' && entry.family.id === row.family.id));
        } else if (row?.kind === 'family' && expanded.has(row.family.id)) {
          toggleExpanded(row.family);
        }
      },
    };
    const handler = handlers[event.key];
    if (!handler) return;
    // In the search box, only the keys that mean "leave the box" are ours;
    // Home/End/arrows sideways belong to the text caret.
    if (event.target === search && !['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    handler();
  }

  container.addEventListener('keydown', onKeyDown);

  search.addEventListener('input', () => {
    searchText = search.value;
    rebuild({ keepHighlight: false });
    // Land on the first match so Enter takes it -- type three letters, press
    // Enter, done, without touching the mouse.
    setHighlight(selectableAt(0, 1));
  });

  sampleInput.addEventListener('change', () => {
    updatePrefs({ fontSample: sampleInput.value });
    list.refresh();
  });

  // --- the panel's own lifecycle -------------------------------------------

  function close() {
    if (!panelOpen) return;
    panelOpen = false;
    container.classList.remove('is-open');
    onClose();
  }

  const ready = load();

  return {
    /** The DOM node, for tests and for the layout to size. */
    element: container,

    get isOpen() {
      return panelOpen;
    },

    /** Resolves once the font library has been fetched. Tests await it. */
    ready,

    /**
     * Shows the panel and points it at whatever face the selection already uses,
     * so browsing starts from where the layer is rather than from the top of
     * the alphabet.
     */
    async open(currentFaceId = null) {
      await ready;
      panelOpen = true;
      openingFaceId = currentFaceId;
      container.classList.add('is-open');
      if (currentFaceId) {
        const family = familyByFaceId.get(currentFaceId);
        if (family) {
          // Reveal it even if a filter would hide it: the font a layer is using
          // is never the wrong answer to "where am I".
          if (!familyMatchesClass(classFilter, family, isFavouriteFamily)) {
            classFilter = 'all';
            buildRail();
          }
          rebuild({ keepHighlight: false });
          const at = rows.findIndex((row) => row.kind === 'family' && row.family.id === family.id);
          if (at >= 0) {
            highlight = at;
            list.invalidate(at);
            list.scrollToIndex(at, { align: 'centre' });
          }
        }
      }
      search.focus({ preventScroll: true });
      search.select();
    },

    close,

    /** Called when the selection changes under the panel. */
    refresh() {
      list.refresh();
    },

    /** For tests: the row the arrow keys are on. */
    get highlightedPick() {
      return currentPick();
    },
    get rowCount() {
      return rows.length;
    },
    get mountedRows() {
      return list.mountedRange;
    },
    get openingFaceId() {
      return openingFaceId;
    },
    /** For tests and for the keyboard: drive the highlight without a real key. */
    step(delta) {
      move(delta);
    },
  };
}

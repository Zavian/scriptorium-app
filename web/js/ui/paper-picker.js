/**
 * paper-picker.js -- choosing a texture: the paper the handout is made of, or a
 * mark to put on top of it.
 *
 * TWO GROUPS, AND THE DIVISION IS THE INFORMATION. A paper and an overlay
 * behave completely differently once they are on the page -- one is the page,
 * the other is something that happened to it -- and a single grid of nineteen
 * tiles would hide that, leaving the user to discover it by inserting one. So
 * the two are separate sections with their own heading and their own one-line
 * explanation, and the controls differ: a paper offers under/over the ink,
 * while an overlay says where it lands and that it can then be dragged
 * anywhere. CLAUDE.md decision 37.
 *
 * THUMBNAILS, NOT A DROPDOWN. The whole question here is "which of these looks
 * like the sheet I want", and that is not a question a list of words can
 * answer -- "Parchment" and "Foxed parchment" are indistinguishable until you
 * see them. The thumbnail is the generated small copy where there is one and
 * the full texture where there is not, so a texture that is missing or corrupt
 * shows as a broken tile in the picker rather than as an empty layer after the
 * click.
 *
 * AN OVERLAY'S THUMBNAIL IS COMPOSITED, NOT RAW. `make-textures.js` renders it
 * over a flat parchment through its own default blend mode, because a
 * hard-light crease on its own is an almost invisible grey smudge -- a
 * thumbnail that does not look like the result is worse than none, since the
 * user chooses from it.
 *
 * It takes its whole contents from `model/papers.js`, which takes them from
 * `web/assets/papers/manifest.json`. Nothing in this file names a texture, and
 * adding one must never require touching it.
 *
 * It is a plain element, not <dialog>, for the same reason the export dialog is
 * not: the editor already owns Escape and focus, and <dialog>'s modality fights
 * the canvas's pointer handling.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { loadLibrary, addPaperLayer, addOverlayLayer } from '../model/papers.js';

/** Where a paper lands in the stack, and what each choice is for. */
const PLACEMENTS = [
  {
    value: 'background',
    label: 'Under the ink',
    hint: 'The sheet the handout is printed on. The default.',
  },
  {
    value: 'overlay',
    label: 'Over everything',
    hint: 'Tints the whole sheet — the grain crosses the writing too.',
  },
];

/**
 * @param {Object} options
 * @param {HTMLElement} options.container A positioned host; the dialog fills it.
 * @param {() => ?Object} options.getScene The active `{handout, resolved}`.
 * @param {Object} options.store
 */
export function createPaperPicker({ container, getScene, store }) {
  let papers = [];
  let overlays = [];
  let loadError = null;
  /** Per-paper, because the manifest's preselection differs between textures. */
  let placements = new Map();
  let busyId = null;
  let message = null;
  let open = false;

  // `paper-dialog` widens it past the 460px the other dialogs use: this one is a
  // grid of pictures rather than a column of fields, and at the shared width the
  // cards squeezed the placement buttons onto three lines each.
  const body = el('div', { class: 'dialog paper-dialog' });
  render(container, body);
  container.hidden = true;

  function placementOf(paper) {
    return placements.get(paper.id) ?? paper.placement;
  }

  function thumb(texture) {
    return el('img', {
      class: `paper-thumb${texture.kind === 'overlay' ? ' is-overlay' : ''}`,
      src: texture.thumbUrl,
      alt: '',
      // Decorative: the label right below says the same thing, and a screen
      // reader does not want "a picture of beige".
      loading: 'lazy',
      on: {
        // A generated thumbnail is optional (model/papers.js), so a missing one
        // falls back to the full texture rather than leaving a broken tile.
        // Guarded against a loop in case the texture itself is the thing that
        // is missing, which must still show as broken -- that is the diagnosis.
        error: (event) => {
          if (event.target.dataset.fellBack) return;
          event.target.dataset.fellBack = '1';
          event.target.src = texture.url;
        },
      },
    });
  }

  function addButton(texture, onClick) {
    return el('button', {
      type: 'button',
      class: 'button primary',
      text: busyId === texture.id ? 'Adding…' : 'Add',
      disabled: busyId !== null,
      on: { click: onClick },
    });
  }

  function paperCard(paper) {
    const placement = placementOf(paper);
    return el(
      'div',
      { class: 'paper-card' },
      thumb(paper),
      el('span', { class: 'paper-name', text: paper.label }),
      paper.note ? el('span', { class: 'hint', text: paper.note }) : null,
      el(
        'div',
        { class: 'segmented paper-placement' },
        PLACEMENTS.map((option) =>
          el('button', {
            type: 'button',
            class: `segment${placement === option.value ? ' is-on' : ''}`,
            text: option.label,
            title: option.hint,
            on: {
              click: () => {
                placements.set(paper.id, option.value);
                update();
              },
            },
          }),
        ),
      ),
      addButton(paper, () => add(paper, () => addPaperLayer({ store, scene: getScene(), paper, placement: placementOf(paper) }))),
    );
  }

  function overlayCard(overlay) {
    return el(
      'div',
      { class: 'paper-card' },
      thumb(overlay),
      el('span', { class: 'paper-name', text: overlay.label }),
      overlay.note ? el('span', { class: 'hint', text: overlay.note }) : null,
      // No placement switch: an overlay always goes on top, and the thing worth
      // saying instead is how big it arrives, because that is what tells the
      // user whether to expect a full-page crease or a mark to drag into a
      // corner.
      el('span', {
        class: 'hint paper-size',
        text: overlay.scale >= 0.99 ? 'Arrives full page' : `Arrives at ${Math.round(overlay.scale * 100)}% of the page width`,
      }),
      addButton(overlay, () => add(overlay, () => addOverlayLayer({ store, scene: getScene(), overlay }))),
    );
  }

  function section({ title, blurb, cards }) {
    if (cards.length === 0) return null;
    return el(
      'section',
      { class: 'paper-section' },
      el('h3', { text: title }),
      el('p', { class: 'hint', text: blurb }),
      el('div', { class: 'paper-grid' }, cards),
    );
  }

  function update() {
    render(
      body,
      el(
        'div',
        { class: 'dialog-head' },
        el('h2', { text: 'Paper and wear' }),
        el('button', { type: 'button', class: 'icon-button', title: 'Close (Esc)', on: { click: close } }, icon('close')),
      ),
      loadError ? el('p', { class: 'warning', text: loadError }) : null,
      message ? el('p', { class: message.tone === 'bad' ? 'warning' : 'hint', text: message.text }) : null,
      el(
        'div',
        { class: 'paper-sections scroll' },
        section({
          title: 'Paper',
          blurb: 'The surface itself: full page, under the ink. Its blend mode and opacity are in the Properties panel afterwards, like any other layer.',
          cards: papers.map(paperCard),
        }),
        section({
          title: 'Wear and damage',
          blurb: 'Goes on top, and you can put it anywhere — drag, resize and rotate it like any other layer, and add the same one more than once.',
          cards: overlays.map(overlayCard),
        }),
      ),
      el('p', {
        class: 'hint',
        // The feature is meant to grow by dropping files in, so the screen says
        // where. Otherwise the next texture goes in by asking somebody.
        text: 'More textures: drop a file in web/assets/papers/ and add a line to its manifest.json.',
      }),
    );
  }

  /** The shared half of adding either kind: the guard, the busy state, the result. */
  async function add(texture, run) {
    if (!getScene()) {
      message = { tone: 'bad', text: 'Make a handout first — a texture needs a sheet to sit on.' };
      update();
      return;
    }
    busyId = texture.id;
    message = null;
    update();
    const result = await run();
    busyId = null;
    if (!result.ok) {
      message = { tone: 'bad', text: result.reason };
      update();
      return;
    }
    // The layer is selected and the Properties panel is now showing its blend
    // mode, so getting out of the way IS the next step of the task.
    close();
  }

  // No keydown listener of its own: `editor.js`'s `dismiss` action owns Escape
  // for every floating surface and closes this one before it deselects, which
  // is what gives the three surfaces a defined order instead of three handlers
  // racing. (A half-written one lived here through stage 4 -- `close()` removed
  // a listener that `open()` never added. It was harmless because the editor
  // was already doing the job; it is gone so the next reader does not take it
  // for the mechanism.)
  function close() {
    if (!open) return;
    open = false;
    container.hidden = true;
  }

  return {
    get isOpen() {
      return open;
    },
    close,
    /** For the harness: the library as the picker sees it. */
    list: () => loadLibrary(),

    async open() {
      open = true;
      message = null;
      busyId = null;
      container.hidden = false;
      update();

      const loaded = await loadLibrary();
      if (!open) return;
      papers = loaded.papers;
      overlays = loaded.overlays;
      loadError = loaded.error;
      placements = new Map();
      update();
    },
  };
}

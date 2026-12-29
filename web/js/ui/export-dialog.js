/**
 * export-dialog.js -- choosing what to export, and saying what happened.
 *
 * A checkbox per artboard rather than a "current / selected / all" mode switch.
 * The three modes the user asked for are then just three states of one list --
 * and "these four of my nine sheets" comes free, which is the case a mode
 * switch cannot express at all. The current sheet is ticked when the dialog
 * opens, so the common case is still one click.
 *
 * IT REPORTS FONT TROUBLE BEFORE AND AFTER. `ensureFontsReady` is asked up
 * front so the dialog can warn while there is still a decision to make, and the
 * result of the export is shown afterwards rather than assumed. An export that
 * quietly substituted a default face would look fine in the dialog and wrong in
 * the file, which is the whole risk this screen exists to manage.
 *
 * It is a plain element, not <dialog>: the editor already handles Escape and
 * focus, and <dialog>'s modality would fight the canvas's pointer handling.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { EXPORT_SCALES, ensureFontsReady } from '../export/render-artboard.js';
import { exportScenesToPng, fileNameFor } from '../export/export-png.js';
import { isTranslucent } from '../util/colour.js';

/**
 * @param {Object} options
 * @param {HTMLElement} options.container A positioned host; the dialog fills it.
 * @param {() => Array<{handout: Object, resolved: Object}>} options.getScenes
 * @param {() => ?string} options.getActiveHandoutId
 */
export function createExportDialog({ container, getScenes, getActiveHandoutId }) {
  let chosen = new Set();
  let scale = 1;
  let transparent = false;
  let busy = false;
  let message = null;
  let open = false;

  const body = el('div', { class: 'dialog' });
  render(container, body);
  container.hidden = true;

  function scenes() {
    return getScenes();
  }

  function selectedScenes() {
    return scenes().filter((scene) => chosen.has(scene.handout.id));
  }

  /** The pixel size a sheet will be written at -- the question people actually have. */
  function sizeLabel(handout) {
    return `${Math.round(handout.size.width * scale)}×${Math.round(handout.size.height * scale)}`;
  }

  function artboardRow(scene) {
    const { handout } = scene;
    const id = `export-${handout.id}`;
    return el(
      'label',
      { class: 'export-row', for: id },
      el('input', {
        type: 'checkbox',
        id,
        checked: chosen.has(handout.id),
        on: {
          change: (event) => {
            if (event.target.checked) chosen.add(handout.id);
            else chosen.delete(handout.id);
            update();
          },
        },
      }),
      el(
        'span',
        { class: 'export-row-main' },
        el('span', { class: 'export-row-name', text: handout.name }),
        el('span', { class: 'export-row-meta', text: `${sizeLabel(handout)} px · ${fileNameFor(handout.name, scale)}` }),
      ),
    );
  }

  function update() {
    const all = scenes();
    const picked = selectedScenes();
    const translucentPages = picked.filter((scene) => isTranslucent(scene.resolved.page.background));

    render(
      body,
      el(
        'div',
        { class: 'dialog-head' },
        el('h2', { text: 'Export PNG' }),
        el('button', { type: 'button', class: 'icon-button', title: 'Close (Esc)', on: { click: close } }, icon('close')),
      ),

      el(
        'div',
        { class: 'panel-row' },
        el('button', {
          type: 'button',
          class: 'button',
          text: 'This artboard',
          on: {
            click: () => {
              chosen = new Set([getActiveHandoutId()].filter(Boolean));
              update();
            },
          },
        }),
        el('button', {
          type: 'button',
          class: 'button',
          text: 'All',
          on: {
            click: () => {
              chosen = new Set(all.map((scene) => scene.handout.id));
              update();
            },
          },
        }),
        el('button', {
          type: 'button',
          class: 'button',
          text: 'None',
          on: {
            click: () => {
              chosen = new Set();
              update();
            },
          },
        }),
      ),

      el('div', { class: 'export-list scroll' }, all.map(artboardRow)),

      el(
        'label',
        { class: 'field' },
        el('span', { text: 'Scale' }),
        el(
          'select',
          {
            class: 'compact',
            value: String(scale),
            on: {
              change: (event) => {
                scale = Number(event.target.value);
                update();
              },
            },
          },
          EXPORT_SCALES.map((entry) => el('option', { value: String(entry.value), text: entry.label })),
        ),
      ),

      el(
        'label',
        { class: 'export-check' },
        el('input', {
          type: 'checkbox',
          checked: transparent,
          on: {
            change: (event) => {
              transparent = event.target.checked;
              update();
            },
          },
        }),
        el('span', { text: 'Transparent background' }),
      ),
      el('p', {
        class: 'hint',
        text: transparent
          ? 'The page colour is left out entirely. Anything drawn on it still exports.'
          : translucentPages.length > 0
            ? `${translucentPages.length} of these pages already has a see-through background; that comes through as PNG alpha.`
            : 'The page colour is painted in. Tick the box above, or give the page a background with alpha, for transparency.',
      }),

      message ? el('p', { class: message.tone === 'bad' ? 'warning' : 'hint', text: message.text }) : null,

      el(
        'div',
        { class: 'panel-row dialog-actions' },
        el('span', {
          class: 'hint',
          text:
            picked.length === 0
              ? 'Nothing ticked.'
              : `${picked.length} file${picked.length === 1 ? '' : 's'}${
                  picked.length > 1 ? ' — your browser may ask to allow several downloads' : ''
                }`,
        }),
        el('button', {
          type: 'button',
          class: 'button primary',
          text: busy ? 'Exporting…' : 'Export',
          disabled: busy || picked.length === 0,
          on: { click: () => run() },
        }),
      ),
    );
  }

  async function run() {
    const picked = selectedScenes();
    if (picked.length === 0 || busy) return;
    busy = true;
    message = { tone: 'ok', text: 'Loading fonts…' };
    update();

    try {
      const result = await exportScenesToPng(picked, {
        scale,
        transparent,
        onProgress: ({ done, total, name }) => {
          message = { tone: 'ok', text: `Writing ${done + 1} of ${total}: ${name}` };
          update();
        },
      });
      const missing = result.unavailableFonts;
      message = missing.length
        ? {
            tone: 'bad',
            text:
              `Wrote ${result.files.length} file(s), but ${missing.length} font(s) could not be loaded and ` +
              `were drawn in a fallback face: ${missing.map((entry) => entry.label).join(', ')}.`,
          }
        : { tone: 'ok', text: `Wrote ${result.files.join(', ')}.` };
    } catch (error) {
      message = { tone: 'bad', text: `Export failed: ${error.message}` };
    } finally {
      busy = false;
      update();
    }
  }

  function close() {
    if (!open) return;
    open = false;
    container.hidden = true;
    document.removeEventListener('keydown', onKeyDown, true);
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape' || busy) return;
    event.stopPropagation();
    close();
  }

  return {
    get isOpen() {
      return open;
    },
    close,
    /** For tests: run an export without the dialog's buttons. */
    exportNow: (sceneList, options) => exportScenesToPng(sceneList, options),
    checkFonts: () => ensureFontsReady(scenes()),

    async open() {
      open = true;
      message = null;
      busy = false;
      const active = getActiveHandoutId();
      chosen = new Set(active ? [active] : []);
      container.hidden = false;
      update();
      document.addEventListener('keydown', onKeyDown, true);

      // Asked after the dialog is up: it fetches font binaries and the user
      // should not be looking at a blank screen while it does.
      const { unavailable } = await ensureFontsReady(scenes());
      if (!open) return;
      if (unavailable.length > 0) {
        message = {
          tone: 'bad',
          text: `${unavailable.length} font(s) this document uses will not load and would export in a fallback face: ${unavailable
            .map((entry) => entry.label)
            .join(', ')}.`,
        };
        update();
      }
    },
  };
}

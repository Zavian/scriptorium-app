/**
 * swatches-panel.js -- the Swatches tab: saved swatches and recent colours as a
 * surface of their own, always there, the way Photoshop's Swatches panel is.
 *
 * The gap it closes (docs/ui-handoff.md §1): swatches and recents existed, but
 * only inside the colour picker popover, reachable only by clicking a colour
 * field first. Here they are one click from the selection.
 *
 * SAME DATA AS THE PICKER, NOT A COPY. Both read and write `storage/prefs.js`,
 * and both re-render on `onPrefsChange`, so a swatch kept in the picker appears
 * here and one alt-clicked away here disappears there. Alt-click to remove is
 * housekeeping exactly as it is in the picker (decision 14): it changes the
 * palette, not the selection.
 *
 * WHAT A CLICK DOES. There is no foreground colour in this app, so a swatch
 * click applies straight to what is selected: the ink of the selected TEXT
 * layers (through the shared style scope, so the inspector's "this layer /
 * every title" switch means the same thing here), or the page background when
 * nothing is selected. Image layers have no ink, so a selection of only images
 * is told so rather than silently ignored.
 */

import { el, render } from './dom.js';
import { prefs, loadPrefs, onPrefsChange, noteColourUsed, saveSwatch, removeSwatch } from '../storage/prefs.js';
import { applyStyleTo } from './style-scope.js';

/**
 * @param {{container: HTMLElement, store: Object, getScene: () => ?Object}} options
 */
export function createSwatchesPanel({ container, store, getScene }) {
  const target = el('p', { class: 'hint swatch-target' });
  const savedRow = el('div', { class: 'swatch-grid', id: 'swatches-saved' });
  const recentRow = el('div', { class: 'swatch-grid', id: 'swatches-recent' });
  const keep = el('button', {
    type: 'button',
    class: 'button compact-button',
    text: '+ Keep current',
    title: 'Keep the selection’s colour (or the page colour) as a swatch',
    on: {
      click: () => {
        const colour = currentColour();
        if (colour) saveSwatch(colour);
      },
    },
  });

  render(
    container,
    target,
    el('div', { class: 'swatch-head' }, el('h3', { text: 'Swatches' }), keep),
    savedRow,
    el('h3', { text: 'Recent' }),
    recentRow,
    el('p', { class: 'hint', text: 'Click to apply. Alt-click a swatch to remove it.' }),
  );

  /** What a click would colour, so the panel can say it before you click. */
  function destination() {
    const scene = getScene();
    if (!scene) return { kind: 'none' };
    const layers = scene.resolved.layers.filter((layer) => store.isSelected(layer.id));
    if (layers.length === 0) return { kind: 'page', scene };
    const text = layers.filter((layer) => layer.type === 'text' && !layer.locked);
    if (text.length === 0) return { kind: 'no-ink', scene };
    return { kind: 'ink', scene, layers: text };
  }

  function currentColour() {
    const where = destination();
    if (where.kind === 'ink') return where.layers[0].style.colour;
    if (where.kind === 'page') return where.scene.resolved.page.background;
    return null;
  }

  function applyColour(colour) {
    const where = destination();
    if (where.kind === 'ink') {
      applyStyleTo(store, where.scene, where.layers, { colour }, 'change colour');
    } else if (where.kind === 'page') {
      store.setPageOverride(where.scene.handout.id, { background: colour });
    } else {
      return;
    }
    noteColourUsed(colour);
  }

  function swatch(colour, { removable }) {
    return el(
      'button',
      {
        type: 'button',
        class: 'cp-swatch swatch-big',
        title: removable ? `${colour} — alt-click to remove` : colour,
        dataset: { colour },
        on: {
          click: (event) => {
            if (removable && event.altKey) {
              removeSwatch(colour);
              return;
            }
            applyColour(colour);
          },
        },
      },
      el('span', { class: 'colour-ink', style: { background: colour } }),
    );
  }

  function renderRows() {
    const { savedSwatches, recentColours } = prefs();
    render(
      savedRow,
      savedSwatches.length === 0
        ? el('span', { class: 'hint', text: 'None kept yet.' })
        : savedSwatches.map((colour) => swatch(colour, { removable: true })),
    );
    render(
      recentRow,
      recentColours.length === 0
        ? el('span', { class: 'hint', text: 'None yet.' })
        : recentColours.map((colour) => swatch(colour, { removable: false })),
    );
  }

  loadPrefs().then(renderRows);
  onPrefsChange(renderRows);

  return {
    update() {
      const where = destination();
      keep.disabled = !currentColour();
      target.textContent =
        where.kind === 'ink'
          ? `Applies to the ink of ${where.layers.length === 1 ? where.layers[0].name : `${where.layers.length} text layers`}.`
          : where.kind === 'page'
            ? 'Nothing selected: applies to the page colour.'
            : where.kind === 'no-ink'
              ? 'The selection has no text, so there is no ink to colour.'
              : 'Create a handout to begin.';
      // The swatches stay clickable even when a click has nowhere to go:
      // alt-click to remove has to keep working with nothing selected.
      container.classList.toggle('is-inert', where.kind === 'none' || where.kind === 'no-ink');
    },
  };
}

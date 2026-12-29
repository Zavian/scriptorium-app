/**
 * artboards-panel.js -- the list of handouts on the canvas.
 *
 * Also the place variants are made, because that is where the user is thinking
 * about whole sheets. Two buttons that look similar and are not:
 *
 *   Duplicate  a new sheet with a COPY of the content. Independent from now on.
 *   Variant    a new sheet sharing the SAME content under another preset. Fix a
 *              typo in either and both change.
 *
 * The difference is the point of the whole data model, so the buttons say which
 * is which in their tooltips rather than leaving the user to find out.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { PAGE_SIZES } from '../model/handout.js';

/**
 * @param {{container: HTMLElement, store: Object, onFocusHandout: (id: string) => void}} options
 */
export function createArtboardsPanel({ container, store, onFocusHandout }) {
  const sizeSelect = el(
    'select',
    { class: 'compact' },
    PAGE_SIZES.map((size) => el('option', { value: size.id, text: size.label })),
  );

  const addButton = el('button', {
    type: 'button',
    class: 'button',
    text: 'New handout',
    on: {
      click: () => {
        const handout = store.addHandout({ sizeId: sizeSelect.value, withSampleContent: true });
        onFocusHandout(handout.id);
      },
    },
  });

  const list = el('div', { class: 'artboard-list' });
  render(container, el('div', { class: 'panel-row' }, sizeSelect, addButton), list);

  function variantMenu(handout) {
    const select = el(
      'select',
      {
        class: 'compact',
        title: 'Create another sheet with the SAME content under a different preset',
        on: {
          change: (event) => {
            const presetId = event.target.value;
            event.target.value = '';
            if (!presetId) return;
            const variant = store.createVariant(handout.id, presetId);
            if (variant) onFocusHandout(variant.id);
          },
        },
      },
      el('option', { value: '', text: 'Variant…' }),
      store.presets.map((preset) => el('option', { value: preset.id, text: preset.name })),
    );
    return select;
  }

  function row(handout) {
    const isActive = handout.id === store.activeHandoutId;
    const preset = store.getPreset(handout.presetId);
    const siblings = store.variantsOf(handout.id).length;

    const name = el('span', {
      class: 'artboard-name',
      text: handout.name,
      title: 'Double-click to rename',
    });
    name.addEventListener('dblclick', () => {
      const input = el('input', {
        type: 'text',
        value: handout.name,
        class: 'inline-input',
        on: {
          keydown: (event) => {
            if (event.key === 'Enter') input.blur();
            if (event.key === 'Escape') {
              input.value = handout.name;
              input.blur();
            }
          },
          blur: () => store.updateHandout(handout.id, { name: input.value.trim() || handout.name }, 'rename handout'),
        },
      });
      name.replaceWith(input);
      input.focus();
      input.select();
    });

    return el(
      'div',
      {
        class: `artboard-row${isActive ? ' is-active' : ''}`,
        on: {
          click: () => {
            store.setActiveHandout(handout.id);
            onFocusHandout(handout.id);
          },
        },
      },
      el(
        'div',
        { class: 'artboard-main' },
        name,
        el('span', {
          class: 'artboard-meta',
          text: `${handout.size.width}×${handout.size.height} · ${preset?.name ?? 'no preset'}${
            siblings > 1 ? ` · ${siblings} variants` : ''
          }`,
        }),
      ),
      el(
        'div',
        { class: 'artboard-actions' },
        variantMenu(handout),
        // U+29C9 WAS HERE TOO. The diorama maker's duplicate button was fixed in
        // stage 2 after a screenshot showed it as a tofu box; this one, the
        // original, was never noticed. Both are the icon font now -- which is the
        // reason to have one: a rule about which Unicode blocks are safe only
        // protects the code somebody remembers to apply it to.
        el(
          'button',
          {
            type: 'button',
            class: 'icon-button',
            title: 'Duplicate — a new sheet with its own copy of the content',
            on: {
              click: (event) => {
                event.stopPropagation();
                const copy = store.duplicateHandout(handout.id);
                if (copy) onFocusHandout(copy.id);
              },
            },
          },
          icon('duplicate'),
        ),
        el(
          'button',
          {
            type: 'button',
            class: 'icon-button danger',
            title: 'Delete this handout',
            on: {
              click: (event) => {
                event.stopPropagation();
                store.removeHandout(handout.id);
              },
            },
          },
          icon('remove'),
        ),
      ),
    );
  }

  return {
    update() {
      render(
        list,
        store.handouts.length === 0
          ? el('p', { class: 'hint', text: 'No handouts yet.' })
          : store.handouts.map(row),
      );
    },
  };
}

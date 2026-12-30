/**
 * group-row.js -- a group's header row in a layer list, and the colour-label
 * swatch row. SHARED BY BOTH WORKSPACES' LAYER PANELS (decision 41).
 *
 * Both panels already build their rows the same way -- `.layer-row`, an eye
 * button, a `.layer-main` with name and meta -- so the group header is built
 * once, here, and each panel hands it callbacks. The panels differ in what a
 * layer IS; they do not differ in what a group header does.
 *
 * THE COLOUR CONTROL IS A ROW OF EIGHT NAMED SWATCHES and nothing else: no hex
 * field, no picker (model/layer-groups.js says why). Clicking the chip on the
 * header opens the row inline under it; picking one closes it, because a
 * discrete choice is the gesture that ends (decision 14's rule).
 */

import { withKey } from './bindings.js';
import { el } from './dom.js';
import { drawn, lineIcon } from './drawn.js';
import { GROUP_COLOURS, groupColourHex } from '../model/layer-groups.js';

/**
 * The row of named colours. `value` is a palette id.
 * @param {{value: string, onPick: (id: string) => void}} options
 */
export function groupColourRow({ value, onPick }) {
  return el(
    'div',
    { class: 'group-colour-row', role: 'radiogroup', 'aria-label': 'Group colour' },
    GROUP_COLOURS.map((colour) =>
      el('button', {
        type: 'button',
        class: `group-colour${colour.id === value ? ' is-on' : ''}${colour.hex ? '' : ' is-none'}`,
        title: colour.label,
        role: 'radio',
        'aria-checked': String(colour.id === value),
        dataset: { colour: colour.id },
        style: colour.hex ? { background: colour.hex } : {},
        on: {
          click: (event) => {
            event.stopPropagation();
            onPick(colour.id);
          },
        },
      }),
    ),
  );
}

/**
 * Gives a row its group's colour as `--group-colour`, which ui.css paints
 * into the row's eye column -- Photoshop's place for a layer colour -- so a
 * layer's group is visible even when the header has scrolled away. Nothing for
 * "none". (A custom property cannot go through `el`'s `style`, which is
 * Object.assign and ignores names with dashes.)
 */
export function setGroupColour(node, colourId) {
  const hex = groupColourHex(colourId);
  if (hex) {
    node.style.setProperty('--group-colour', hex);
    node.classList.add('has-group-colour');
  }
}

/**
 * @param {{
 *   group: {id: string, name: string, colour: string, collapsed: boolean},
 *   count: number, anyVisible: boolean, isolated: boolean, selected: boolean,
 *   onSelect: (event: MouseEvent) => void, onToggleCollapsed: () => void,
 *   onRename: (name: string) => void, onColour: (id: string) => void,
 *   onToggleVisible: () => void, onIsolate: () => void, onUngroup: () => void,
 * }} options
 * @returns {HTMLElement} the header; the caller attaches its drag handlers.
 */
export function groupHeaderRow(options) {
  const { group, count } = options;
  const hex = groupColourHex(group.colour);
  let colourRow = null;

  const name = el('span', {
    class: 'layer-name',
    text: group.name,
    title: `${group.name}: double-click to rename`,
  });
  name.addEventListener('dblclick', (event) => {
    event.stopPropagation();
    const input = el('input', {
      type: 'text',
      class: 'inline-input',
      value: group.name,
      on: {
        click: (e) => e.stopPropagation(),
        keydown: (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') input.blur();
          if (e.key === 'Escape') {
            input.dataset.cancelled = 'yes';
            input.blur();
          }
        },
        blur: () => {
          const value = input.value.trim();
          if (input.dataset.cancelled !== 'yes' && value && value !== group.name) options.onRename(value);
          else input.replaceWith(name);
        },
      },
    });
    name.replaceWith(input);
    input.focus();
    input.select();
  });

  const chip = el('button', {
    type: 'button',
    class: `group-chip${hex ? '' : ' is-none'}`,
    title: 'Colour label',
    style: hex ? { background: hex } : {},
    on: {
      click: (event) => {
        event.stopPropagation();
        if (colourRow) {
          colourRow.remove();
          colourRow = null;
          return;
        }
        colourRow = groupColourRow({ value: group.colour, onPick: (id) => options.onColour(id) });
        node.after(colourRow);
      },
    },
  });

  const button = (icon, title, onClick, extra = '') =>
    el(
      'button',
      {
        type: 'button',
        class: `row-button${extra}`,
        title,
        'aria-label': title,
        on: {
          click: (event) => {
            event.stopPropagation();
            onClick();
          },
        },
      },
      icon,
    );

  const node = el(
    'div',
    {
      class: [
        'layer-row',
        'group-row',
        options.selected ? 'is-selected' : '',
        options.anyVisible ? '' : 'is-hidden',
        options.isolated ? 'is-isolated' : '',
      ]
        .filter(Boolean)
        .join(' '),
      draggable: true,
      dataset: { groupId: group.id },
      on: { click: (event) => options.onSelect(event) },
    },
    // Eye FIRST, so it sits in the same column as every layer row's eye --
    // Photoshop's layout, and what makes the column read as one strip.
    button(
      lineIcon(options.anyVisible ? 'eye' : 'hidden'),
      options.anyVisible ? 'Hide every layer in this group' : 'Show every layer in this group',
      options.onToggleVisible,
      options.anyVisible ? ' is-on layer-eye' : ' layer-eye',
    ),
    button(
      lineIcon(group.collapsed ? 'right' : 'down'),
      group.collapsed ? 'Expand' : 'Collapse',
      options.onToggleCollapsed,
      ' group-twisty',
    ),
    chip,
    el(
      'div',
      { class: 'layer-main' },
      name,
      el('span', { class: 'layer-meta', text: `${count} layer${count === 1 ? '' : 's'}` }),
    ),
    button(
      drawn('only'),
      withKey(options.isolated ? 'Stop isolating' : 'Isolate this group: dim everything else on the canvas', 'isolate'),
      options.onIsolate,
      options.isolated ? ' is-on group-isolate' : ' group-isolate',
    ),
    button(lineIcon('close'), 'Ungroup. The layers stay where they are', options.onUngroup, ' group-ungroup'),
  );
  setGroupColour(node, group.colour);
  return node;
}

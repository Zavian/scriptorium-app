/**
 * layers-panel.js -- the layer stack for the active handout.
 *
 * Listed top-first, Photoshop's order, because that is the mental model the
 * user arrives with: the row at the top of the list is the thing drawn on top.
 * The renderer wants the opposite order, so exactly one place reverses -- here.
 *
 * Reordering writes explicit stacking values for every layer on the sheet (see
 * resolve.js): a sheet that has been reordered by hand stops taking its order
 * from the preset's roles, which is what dragging a row means.
 *
 * GROUPS (2026-10-08, decision 41). A group is drawn where its topmost member
 * is, with its members under it, and the order this panel WRITES is always the
 * display order -- so a group is contiguous in the stack after any reorder, as
 * it is in Photoshop. The layout rule is `displayOrder` in model/layer-groups.js
 * and the header row is ui/group-row.js, both shared with the diorama panel.
 * Dropping a layer next to a group member puts it in that group; next to an
 * ungrouped layer takes it out. A dragged group header moves its whole block.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { zValuesForOrder } from '../model/resolve.js';
import { roleInfo } from '../model/content.js';
import { displayOrder } from '../model/layer-groups.js';
import { groupHeaderRow, setGroupColour } from './group-row.js';
import { nextLayerSelection } from './layer-selection.js';
import { maskThumb } from './mask-thumb.js';

/**
 * @param {{container: HTMLElement, store: Object, getScene: () => ?Object,
 *          onEditText: (blockId: string) => void,
 *          isolatedGroupId?: () => ?string, onIsolateGroup?: (groupId: string) => void}} options
 */
export function createLayersPanel({
  container,
  store,
  getScene,
  onEditText,
  isolatedGroupId = () => null,
  onIsolateGroup = () => {},
  onPaintMask = () => {},
}) {
  /** `{kind: 'layer' | 'group', id}` while a row is being dragged. */
  let dragging = null;
  /** The current layout, so drop handlers and the harness work from one place. */
  let layout = { entries: [], order: [] };
  /** The last row clicked, which Shift+click ranges from (ui/layer-selection.js). */
  let anchor = null;

  /** A row click, by Photoshop's rules: plain, Ctrl to toggle, Shift for a range. */
  function clickRow(blockId, event) {
    const next = nextLayerSelection({
      order: layout.order.map((layer) => layer.id),
      current: [...store.selection],
      anchor,
      clicked: blockId,
      event,
    });
    anchor = next.anchor;
    store.select(next.ids);
  }

  const handoutId = () => store.activeHandoutId;
  const groupIdOf = (layer) => store.groupOfBlock(handoutId(), layer.id);

  function writeOrder(topFirstIds) {
    const bottomFirst = [...topFirstIds].reverse();
    store.setLayerOrder(handoutId(), zValuesForOrder(bottomFirst));
  }

  /** The stack as units: a whole group, or one ungrouped layer. Top-first. */
  function units() {
    return layout.entries.map((entry) =>
      entry.kind === 'group'
        ? { key: `g:${entry.group.id}`, ids: entry.members.map((layer) => layer.id) }
        : { key: `l:${entry.item.id}`, ids: [entry.item.id] },
    );
  }

  /**
   * Moves the dragged thing beside a target row, as ONE undo step even when it
   * also changes which group a layer is in. Exposed for the harness for the same
   * reason the diorama panel exposes `dropBeside`: HTML drag-and-drop cannot be
   * synthesised honestly over the DevTools protocol, so the test drives the
   * function the drop handler calls rather than a parallel one.
   *
   * @param {{kind: 'layer'|'group', id: string}} moving
   * @param {{kind: 'layer'|'group', id: string}} target
   * @param {boolean} above
   */
  function dropBeside(moving, target, above) {
    if (moving.kind === target.kind && moving.id === target.id) return false;
    const hid = handoutId();
    store.begin('reorder layers');
    try {
      if (moving.kind === 'group') {
        // A group moves as a block, and lands beside the target's whole block.
        const all = units();
        const movingKey = `g:${moving.id}`;
        const targetGroup = target.kind === 'group' ? target.id : store.groupOfBlock(hid, target.id);
        const targetKey = targetGroup ? `g:${targetGroup}` : `l:${target.id}`;
        if (targetKey === movingKey) return false;
        const block = all.find((unit) => unit.key === movingKey);
        const rest = all.filter((unit) => unit.key !== movingKey);
        const at = rest.findIndex((unit) => unit.key === targetKey);
        if (!block || at === -1) return false;
        rest.splice(above ? at : at + 1, 0, block);
        writeOrder(rest.flatMap((unit) => unit.ids));
        return true;
      }

      // A layer. Its new group is decided by where it lands.
      let joinGroup;
      let order = layout.order.map((layer) => layer.id).filter((id) => id !== moving.id);
      if (target.kind === 'group') {
        const members = order.filter((id) => store.groupOfBlock(hid, id) === target.id);
        if (above) {
          // Above the header: outside the group, above its block.
          joinGroup = null;
          const first = members[0];
          const at = first ? order.indexOf(first) : 0;
          order.splice(at, 0, moving.id);
        } else {
          // Below the header: into the group, at the top of it.
          joinGroup = target.id;
          const at = members[0] ? order.indexOf(members[0]) : order.length;
          order.splice(at, 0, moving.id);
        }
      } else {
        joinGroup = store.groupOfBlock(hid, target.id);
        const at = order.indexOf(target.id);
        if (at === -1) return false;
        order.splice(above ? at : at + 1, 0, moving.id);
      }
      if (store.groupOfBlock(hid, moving.id) !== joinGroup) store.setGroupMembership(hid, [moving.id], joinGroup);
      writeOrder(order);
      return true;
    } finally {
      store.commit();
    }
  }

  function dragHandlers(node, self) {
    node.addEventListener('dragstart', (event) => {
      event.stopPropagation();
      dragging = self;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', self.id);
      node.classList.add('is-dragging');
    });
    node.addEventListener('dragend', () => {
      dragging = null;
      node.classList.remove('is-dragging', 'drop-above', 'drop-below');
    });
    node.addEventListener('dragover', (event) => {
      if (!dragging || (dragging.kind === self.kind && dragging.id === self.id)) return;
      event.preventDefault();
      const above = isAbove(event, node);
      node.classList.toggle('drop-above', above);
      node.classList.toggle('drop-below', !above);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-above', 'drop-below'));
    node.addEventListener('drop', (event) => {
      event.preventDefault();
      node.classList.remove('drop-above', 'drop-below');
      if (dragging) dropBeside(dragging, self, isAbove(event, node));
    });
  }

  const isAbove = (event, node) => {
    const box = node.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2;
  };

  /**
   * `iconName` / `offIconName` rather than `symbol` / `offSymbol`: the pictures come
   * from the vendored icon font now, not from Unicode characters whose presence
   * depends on the machine's installed fonts. The lock pair in particular was 🔒/🔓,
   * which are emoji -- so they rendered in colour, at the wrong weight, and
   * differently on every machine. See web/js/ui/icons.js.
   */
  function toggleButton({ on, iconName, offIconName, title, onClick, extraClass = '' }) {
    return el(
      'button',
      {
        type: 'button',
        class: `icon-button${on ? ' is-on' : ''}${extraClass ? ` ${extraClass}` : ''}`,
        title,
        on: {
          click: (event) => {
            event.stopPropagation();
            onClick();
          },
        },
      },
      icon(on ? iconName : offIconName),
    );
  }

  function row(layer, group) {
    const selected = store.isSelected(layer.id);
    const role = roleInfo(layer.role);

    const name = el('span', { class: 'layer-name', text: layer.name, title: 'Double-click to rename' });
    name.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      const input = el('input', {
        type: 'text',
        class: 'inline-input',
        value: layer.name,
        on: {
          keydown: (e) => {
            if (e.key === 'Enter') input.blur();
            if (e.key === 'Escape') {
              input.value = '';
              input.blur();
            }
          },
          blur: () => store.setBlockLabel(handoutId(), layer.id, input.value.trim()),
        },
      });
      name.replaceWith(input);
      input.focus();
      input.select();
    });

    const node = el(
      'div',
      {
        class: [
          'layer-row',
          group ? 'in-group' : '',
          group && group.colour !== 'none' ? 'has-group-colour' : '',
          selected ? 'is-selected' : '',
          layer.hidden ? 'is-hidden' : '',
          layer.locked ? 'is-locked' : '',
        ]
          .filter(Boolean)
          .join(' '),
        draggable: true,
        dataset: { blockId: layer.id },
        on: {
          click: (event) => clickRow(layer.id, event),
          dblclick: () => {
            if (layer.type === 'text' && !layer.locked) onEditText(layer.id);
          },
        },
      },
      toggleButton({
        extraClass: 'layer-eye',
        on: !layer.hidden,
        iconName: 'visible',
        offIconName: 'hidden',
        title: layer.hidden ? 'Show this layer' : 'Hide this layer',
        onClick: () => store.setLayerState(handoutId(), layer.id, { hidden: !layer.hidden }),
      }),
      toggleButton({
        on: layer.locked,
        iconName: 'locked',
        offIconName: 'unlocked',
        title: layer.locked ? 'Unlock' : 'Lock — stops it being grabbed on the canvas',
        onClick: () => store.setLayerState(handoutId(), layer.id, { locked: !layer.locked }),
      }),
      // The mask's picture beside the layer, where Photoshop shows it. Click it to
      // paint the mask; Shift+click switches it off and on (Photoshop's gesture).
      layer.mask ? maskThumbButton(layer) : null,
      el(
        'div',
        { class: 'layer-main' },
        name,
        el('span', {
          class: 'layer-meta',
          text: [
            role?.label ?? layer.role,
            layer.type === 'image' ? 'image' : null,
            layer.frameSource === 'override' ? 'placed' : null,
            layer.overriddenKeys.length > 0 ? `${layer.overriddenKeys.length} override${layer.overriddenKeys.length === 1 ? '' : 's'}` : null,
          ]
            .filter(Boolean)
            .join(' · '),
        }),
      ),
    );
    // The group's colour paints this row's eye column, as Photoshop does; see
    // shell.css. Set here because el()'s style cannot take a custom property.
    if (group) setGroupColour(node, group.colour);
    dragHandlers(node, { kind: 'layer', id: layer.id });
    return node;
  }

  function maskThumbButton(layer) {
    const thumb = maskThumb(layer, { size: 22, className: `mask-thumb row-mask-thumb${layer.mask.enabled ? '' : ' is-off'}` });
    thumb.title = layer.mask.enabled
      ? 'Layer mask — click to paint it, Shift+click to switch it off'
      : 'Layer mask, switched off — Shift+click to switch it back on';
    thumb.addEventListener('click', (event) => {
      event.stopPropagation();
      if (event.shiftKey) {
        store.setLayerMask(handoutId(), layer.id, { enabled: !layer.mask.enabled }, layer.mask.enabled ? 'disable mask' : 'enable mask');
        return;
      }
      store.select(layer.id);
      onPaintMask();
    });
    return thumb;
  }

  function header(group, members) {
    const ids = members.map((layer) => layer.id);
    const anyVisible = members.length === 0 || members.some((layer) => !layer.hidden);
    const node = groupHeaderRow({
      group,
      count: members.length,
      anyVisible,
      isolated: isolatedGroupId() === group.id,
      selected: ids.length > 0 && ids.every((id) => store.isSelected(id)),
      // Clicking a group selects its layers: that is what makes Blend, Opacity,
      // nudging and Delete act on "this group" with no group-level code.
      onSelect: (event) => {
        anchor = ids[0] ?? anchor;
        store.select(ids, { additive: event.shiftKey || event.ctrlKey || event.metaKey });
      },
      onToggleCollapsed: () => store.setGroupCollapsed(handoutId(), group.id, !group.collapsed),
      onRename: (name) => store.updateGroup(handoutId(), group.id, { name }),
      onColour: (colour) => store.updateGroup(handoutId(), group.id, { colour }),
      onToggleVisible: () => {
        if (ids.length > 0) store.setLayerState(handoutId(), ids, { hidden: anyVisible });
      },
      onIsolate: () => onIsolateGroup(group.id),
      onUngroup: () => store.ungroup(handoutId(), group.id),
    });
    dragHandlers(node, { kind: 'group', id: group.id });
    return node;
  }

  return {
    update() {
      const scene = getScene();
      if (!scene) {
        render(container, el('p', { class: 'hint', text: 'No handout selected.' }));
        return;
      }
      const topFirst = [...scene.resolved.layers].reverse();
      layout = displayOrder(topFirst, groupIdOf, store.groupsOf(scene.handout.id));
      const rows = [];
      for (const entry of layout.entries) {
        if (entry.kind === 'item') {
          rows.push(row(entry.item, null));
          continue;
        }
        rows.push(header(entry.group, entry.members));
        if (!entry.group.collapsed) for (const layer of entry.members) rows.push(row(layer, entry.group));
      }
      render(
        container,
        rows.length === 0 ? el('p', { class: 'hint', text: 'No layers yet. Press T for a text layer.' }) : rows,
      );
    },
    dropBeside,
  };
}

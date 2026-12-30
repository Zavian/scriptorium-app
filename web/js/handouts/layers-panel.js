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

import { withKey } from '../ui/bindings.js';
import { el, render } from '../ui/dom.js';
import { lineIcon } from '../ui/drawn.js';
import { zValuesForOrder } from '../model/resolve.js';
import { roleInfo } from '../model/content.js';
import { displayOrder } from '../model/layer-groups.js';
import { groupHeaderRow, setGroupColour } from '../ui/group-row.js';
import { nextLayerSelection } from '../ui/layer-selection.js';
import { maskThumb } from './mask-thumb.js';
import { getAsset } from '../model/assets.js';
import { note } from '../ui/parts.js';
import { renameInPlace } from '../ui/rename.js';
import { showInFont } from '../ui/font-library.js';

/**
 * @param {{container: HTMLElement, store: Object, getScene: () => ?Object,
 *          onEditText: (blockId: string) => void,
 *          isolatedGroupId?: () => ?string, onIsolateGroup?: (groupId: string) => void}} options
 */
export function createLayersPanel({
  container,
  store,
  getScene,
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

  const rowButton = (line, extra, title, onClick) => el('button', { type: 'button', class: `row-button ${extra}`, title, 'aria-label': title, on: { click: (event) => {
    event.stopPropagation();
    onClick();
  } } }, lineIcon(line));

  /** What a row is a picture of: the picture itself, or two letters in the text's own font and ink. */
  function thumbOf(layer, page) {
    if (layer.type === 'image') return el('span', { class: 'layer-thumb is-picture', style: { backgroundImage: getAsset(layer.assetId) ? `url("${getAsset(layer.assetId).url}")` : '' } });
    const node = el('span', { class: 'layer-thumb is-letters', text: [...layer.text.replace(/[^\p{L}\p{N}]/gu, '')].slice(0, 2).join('') || 'Aa', style: { color: layer.style.colour, background: page.background } });
    showInFont(node, layer.style.fontFaceId);
    return node;
  }

  function row(layer, group, page) {
    const selected = store.isSelected(layer.id);
    const name = el('span', { class: 'layer-name', text: layer.name, title: `${layer.name}. Double-click to rename` });
    const node = el('div', {
      class: ['layer-row', group && 'in-group', selected && 'is-selected is-primary', layer.hidden && 'is-hidden', layer.locked && 'is-locked'].filter(Boolean).join(' '),
      draggable: true,
      dataset: { blockId: layer.id },
      on: { click: (event) => clickRow(layer.id, event) },
    },
      thumbOf(layer, page),
      rowButton(layer.hidden ? 'hidden' : 'eye', 'layer-eye', withKey(layer.hidden ? 'Show it' : 'Hide it, also in the picture you save', 'hide'), () => store.setLayerState(handoutId(), layer.id, { hidden: !layer.hidden })),
      rowButton(layer.locked ? 'lock' : 'unlock', 'layer-keep', withKey(layer.locked ? 'Unlock it' : 'Lock it, so it cannot be grabbed on the page', 'lock'), () => store.setLayerState(handoutId(), layer.id, { locked: !layer.locked })),
      el('div', { class: 'layer-main' }, name, el('span', { class: 'layer-meta', text: roleInfo(layer.role)?.label ?? layer.role })),
      layer.mask && maskThumbButton(layer));
    if (group) setGroupColour(node, group.colour);
    dragHandlers(node, { kind: 'layer', id: layer.id });
    return node;
  }

  function maskThumbButton(layer) {
    const thumb = maskThumb(layer, { size: 36, className: `mask-thumb row-mask-thumb${layer.mask.enabled ? '' : ' is-off'}` });
    thumb.title = layer.mask.enabled
      ? 'Where it is worn away. Click to paint, Shift+click to leave it out'
      : 'The wear is left out. Shift+click to bring it back';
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

  // Listened for here and not on each name: the first click selects the row, which makes it anew.
  container.addEventListener('dblclick', (event) => {
    const name = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-block-id] .layer-name');
    if (!name || !container.contains(name)) return;
    const { blockId } = name.closest('.layer-row').dataset;
    renameInPlace(name, name.textContent, (value) => store.setBlockLabel(handoutId(), blockId, value));
  });

  return {
    update() {
      if (container.querySelector('.inline-input')) return;
      const scene = getScene();
      if (!scene) {
        render(container, note('No page yet. Add one with 6.'));
        return;
      }
      const topFirst = [...scene.resolved.layers].reverse();
      layout = displayOrder(topFirst, groupIdOf, store.groupsOf(scene.handout.id));
      const rows = [];
      for (const entry of layout.entries) {
        if (entry.kind === 'item') {
          rows.push(row(entry.item, null, scene.resolved.page));
          continue;
        }
        rows.push(header(entry.group, entry.members));
        if (!entry.group.collapsed) for (const layer of entry.members) rows.push(row(layer, entry.group, scene.resolved.page));
      }
      render(
        container,
        rows.length === 0 ? note('Nothing on this page yet. 2 adds a text, 4 a paper.') : rows,
      );
    },
    dropBeside,
  };
}

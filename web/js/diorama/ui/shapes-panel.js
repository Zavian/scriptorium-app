/**
 * shapes-panel.js -- the layer list: every polygon on the map, and everything you
 * do to one without touching the canvas.
 *
 * Same classes as `handouts/layers-panel.js` (`.layer-row` and friends, in
 * css/ui.css), so the two workspaces look like one app rather than two. What
 * it does not share is the code: a handout layer row carries hide/lock driven by
 * the handout store's per-sheet layer state, and a shape row carries a height, a
 * vertex count and a duplicate button. Reusing the tokens and the class names is
 * the reuse that pays; reusing the module would mean parameterising it on a store
 * interface the two documents do not actually have in common.
 *
 * TOP-FIRST, and this file is the ONLY place the order is reversed. `doc.shapes`
 * is bottom-first because that is the order the renderer wants (see the note in
 * model/store.js); "the row at the top of the list is the thing on top" is the
 * order the user arrives with. Exactly one reversal, in the place that faces the
 * user, is what keeps the two from drifting.
 *
 * ROWS ARE REBUILT WHOLESALE on change, which is fine at a dozen shapes and is
 * why there is no diffing here -- except for two things a wholesale rebuild
 * destroys, and both are handled rather than accepted:
 *
 *   - An open rename box. `update()` returns early while one has focus, for the
 *     same reason and by the same mechanism as the inspector's number fields:
 *     hold the rebuild against the ELEMENT, never a boolean, so a hold that
 *     somehow outlives its element self-heals (CLAUDE.md decision 14).
 *   - The scroll position. A duplicated or renamed layer whose row scrolled out
 *     of view reads as "nothing happened" -- and a fresh duplicate sits exactly
 *     under its original on the canvas, so the row is the ONLY feedback the
 *     action produces. The panel scrolls the selected row into view.
 *
 * ============================================================================
 * STAGE 5.3: THE BACKGROUND ROW, WHICH IS A ROW AND NOT A LAYER.
 * ============================================================================
 *
 * "can we make it so that the base image is in a background locked layer?"
 *
 * The map is now the bottom row of this list, and it is PINNED THERE rather than
 * being an entry in `store.shapes` -- the reasoning for that, and why it matters, is
 * at the top of `model/store.js`. What it means here is that the list is built in two
 * parts: the shape rows, reversed as always, and then one row rendered from
 * `store.source`. Nothing about the drag-and-drop, the summary or the reversal
 * changed, because the map was never in the array they operate on.
 *
 * WHAT "LOCKED" LOOKS LIKE IS WHAT THE ROW DOES NOT HAVE. No drag handle, no bin, no
 * duplicate, no rename, and clicking it selects nothing. The lock is a BADGE and not
 * a toggle: there is no command in the store that could unlock it, so a control that
 * offered to would be a control that does nothing, which is worse than no control.
 * The two things it does have are the two things the request asked for -- the eye,
 * which works exactly as a layer's eye does, and Replace, which is the point.
 *
 * It is at the BOTTOM because this list is top-first and the backdrop is underneath
 * everything. A reader who has learned "the row at the top is the thing on top" gets
 * the right answer from where this row sits without being told.
 */

import { withKey } from '../../ui/bindings.js';
import { el, render } from '../../ui/dom.js';
import { lineIcon } from '../../ui/drawn.js';
import { displayOrder } from '../../model/layer-groups.js';
import { groupHeaderRow, setGroupColour } from '../../ui/group-row.js';
import { nextLayerSelection } from '../../ui/layer-selection.js';
import { thumbnail } from './thumbnail.js';

/**
 * @param {Object} options
 * @param {HTMLElement} options.host
 * @param {Object} options.store
 * @param {(shapeId: string) => void} options.onZoomTo
 * @param {() => void} [options.onReplaceSource] Opens the file picker for a
 *   replacement background image. Passed in because choosing a file, asking what to
 *   do about a dimension mismatch and reporting the result all belong to the
 *   workspace; this panel offers the button.
 * @param {() => void} [options.onFitSource] Frames the whole map, so the background
 *   row has the same "take me to it" affordance every shape row has.
 */
export function createShapesPanel({
  host,
  store,
  getSource,
  onZoomTo,
  onReplaceSource = null,
  onFitSource = null,
  isolatedGroupId = () => null,
  onIsolateGroup = () => {},
}) {
  /** Rows are rebuilt on every change, their pictures only when the layer itself changed. */
  const thumbs = new Map();
  function thumbOf(shape, bright) {
    const source = getSource();
    if (!source) return null;
    const key = `${shape?.id ?? 'map'}${bright}`;
    const kept = thumbs.get(key);
    const same = kept && kept.image === source.image && kept.points === JSON.stringify([shape?.points, shape?.holes]);
    if (!same) thumbs.set(key, { image: source.image, points: JSON.stringify([shape?.points, shape?.holes]), canvas: thumbnail(source, shape, bright) });
    return thumbs.get(key).canvas;
  }

  /** The rename box the panel is not allowed to rebuild under. */
  let renaming = null;

  /*
   * ON THE LIST, NOT ON EACH NAME. The first click of a double-click selects the row,
   * which rebuilds the list; when that lands between the second press and its release,
   * the browser sends `dblclick` to the list itself and a handler on the name never
   * hears it. So the list listens and asks what is under the pointer now.
   */
  host.addEventListener('dblclick', (event) => {
    const under = document.elementFromPoint(event.clientX, event.clientY);
    const nameNode = under?.closest('.layer-row[data-shape-id] .layer-name');
    if (!nameNode || !host.contains(nameNode)) return;
    const shape = store.shapes.find((entry) => entry.id === nameNode.closest('.layer-row').dataset.shapeId);
    if (shape) startRename(shape, nameNode);
  });
  /** The row id being dragged, so every other row can offer a drop target. */
  let draggingId = null;
  /** The selection the last rebuild scrolled to, so it does not fight the user. */
  let scrolledTo = null;
  /** The current group layout; see `displayOrder` in model/layer-groups.js. */
  let layout = { entries: [], order: [] };
  /** The group header being dragged, if it is a group rather than a layer. */
  let draggingGroupId = null;
  /** The last row clicked, which Shift+click ranges from (ui/layer-selection.js). */
  let anchor = null;

  /**
   * A row click by Photoshop's rules (decision 44). The clicked row becomes the
   * PRIMARY -- the shape whose vertices are editable -- unless the click took it
   * out of the set, in which case the last one left is.
   */
  function clickRow(shapeId, event) {
    const next = nextLayerSelection({
      order: layout.order.map((shape) => shape.id),
      current: store.selectedShapeIds,
      anchor,
      clicked: shapeId,
      event,
    });
    anchor = next.anchor;
    if (next.ids.length === 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      store.select(shapeId, null);
      return;
    }
    store.selectShapes(next.ids, next.ids.includes(shapeId) ? shapeId : null);
  }

  function update() {
    if (renaming && host.contains(renaming) && document.activeElement === renaming) return;
    renaming = null;

    // The background row shows whenever there is a map, INCLUDING on an empty
    // workspace -- which is the one case where the old early return would have
    // hidden it. "I have loaded a map and the layer list says I have nothing" is
    // true of the polygons and a lie about the panel's subject.
    const background = store.source ? backgroundRow(store.source) : null;

    if (store.shapes.length === 0) {
      render(
        host,
        el('p', { class: 'note', text: 'No layers yet. Draw one (2) or detect one (3).' }),
        background,
      );
      return;
    }

    // Bottom-first in the model, top-first on screen. The one reversal.
    // Groups (decision 41): laid out by the same rule as the handout editor's
    // panel, in model/layer-groups.js, and headed by the same row, ui/group-row.js.
    const topFirst = [...store.shapes].reverse();
    layout = displayOrder(topFirst, (shape) => shape.groupId ?? null, store.groups);
    const rows = [];
    for (const entry of layout.entries) {
      if (entry.kind === 'item') {
        rows.push(row(entry.item, null));
        continue;
      }
      rows.push(groupRow(entry.group, entry.members));
      if (!entry.group.collapsed) for (const shape of entry.members) rows.push(row(shape, entry.group));
    }
    render(
      host,
      rows,
      background,
    );

    if (store.selectedShapeId && store.selectedShapeId !== scrolledTo) {
      scrolledTo = store.selectedShapeId;
      host.querySelector('.layer-row.is-primary')?.scrollIntoView({ block: 'nearest' });
    } else if (!store.selectedShapeId) {
      scrolledTo = null;
    }
  }

  /**
   * The source map's row: the locked backdrop at the bottom of the stack.
   *
   * SAME CLASSES AS A SHAPE ROW, plus `is-background`, because it IS a layer row as
   * far as the user is concerned and giving it its own look would make it read as
   * chrome rather than as part of the stack. The two differences are stated in the
   * header: no drag, no bin, no rename, no selection; an eye and a Replace button.
   *
   * It carries no `draggable` attribute at all rather than `draggable: false`. The
   * drop handlers are attached per row in `attachDragHandlers` and this row never
   * gets them, so a shape dragged over it finds no drop target and lands nowhere --
   * which is the correct outcome for "below the background".
   */
  function backgroundRow(source) {
    return el(
      'div',
      {
        class: ['layer-row', 'is-background', 'is-locked', source.hidden ? 'is-hidden' : ''].filter(Boolean).join(' '),
        dataset: { background: 'yes' },
      },
      thumbOf(null, false),
      el('button', { type: 'button', class: `row-button layer-eye${source.hidden ? '' : ' is-on'}`, id: 'background-hide', title: source.hidden ? 'Show the map' : 'Hide the map while you look at the layers', 'aria-label': 'Show or hide the map', on: { click: () => store.setSourceHidden(!source.hidden) } }, lineIcon(source.hidden ? 'hidden' : 'eye')),
      el('div', { class: 'layer-main' },
        el('span', { class: 'layer-name', text: 'The map', title: source.name }),
        el('span', { class: 'layer-meta', text: `${source.width} × ${source.height}` })),
      onFitSource && el('button', { type: 'button', class: 'row-button', id: 'background-fit', title: 'See the whole map (Home)', 'aria-label': 'See the whole map', on: { click: onFitSource } }, lineIcon('fit')),
      onReplaceSource && el('button', { type: 'button', class: 'row-button', id: 'background-replace', title: 'Change the picture and keep every layer', 'aria-label': 'Change the picture', on: { click: onReplaceSource } }, lineIcon('swap')),
      // A badge, not a button: nothing can unlock it, so nothing offers to.
      el('span', { class: 'layer-lock', id: 'background-lock', title: 'The map stays at the bottom', 'aria-label': 'Locked' }, lineIcon('lock')),
    );
  }

  /**
   * A group's header. Clicking it selects the group's topmost layer: a diorama
   * selection is ONE shape (every vertex command takes one shape id, decision
   * 34), so "select the group" has nothing to mean beyond "go to it".
   */
  function groupRow(group, members) {
    const anyVisible = members.length === 0 || members.some((shape) => !shape.hidden);
    const node = groupHeaderRow({
      group,
      count: members.length,
      anyVisible,
      isolated: isolatedGroupId() === group.id,
      selected: members.length > 0 && members.every((shape) => store.isShapeSelected(shape.id)),
      // Clicking a group selects ALL its layers (decision 44), with the topmost as
      // the one whose vertices are editable. Ctrl or Shift adds them to the set.
      onSelect: (event) => {
        if (!members[0]) return;
        const ids = members.map((shape) => shape.id);
        const add = event.ctrlKey || event.metaKey || event.shiftKey;
        anchor = ids[0];
        store.selectShapes(add ? [...new Set([...store.selectedShapeIds, ...ids])] : ids, ids[0]);
      },
      onToggleCollapsed: () => store.setGroupCollapsed(group.id, !group.collapsed),
      onRename: (name) => store.updateGroup(group.id, { name }),
      onColour: (colour) => store.updateGroup(group.id, { colour }),
      onToggleVisible: () => {
        if (members.length === 0) return;
        store.begin(anyVisible ? 'hide group' : 'show group');
        for (const shape of members) store.updateShape(shape.id, { hidden: anyVisible });
        store.end();
      },
      onIsolate: () => onIsolateGroup(group.id),
      onUngroup: () => store.ungroup(group.id),
    });
    node.addEventListener('dragstart', (event) => {
      draggingGroupId = group.id;
      draggingId = null;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', group.id);
      node.classList.add('is-dragging');
    });
    node.addEventListener('dragend', () => {
      draggingGroupId = null;
      node.classList.remove('is-dragging', 'drop-above', 'drop-below');
    });
    node.addEventListener('dragover', (event) => {
      if ((!draggingId && !draggingGroupId) || draggingGroupId === group.id) return;
      event.preventDefault();
      const above = isAbove(event, node);
      node.classList.toggle('drop-above', above);
      node.classList.toggle('drop-below', !above);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-above', 'drop-below'));
    node.addEventListener('drop', (event) => {
      event.preventDefault();
      node.classList.remove('drop-above', 'drop-below');
      const above = isAbove(event, node);
      if (draggingGroupId) dropGroupBeside(draggingGroupId, { groupId: group.id }, above);
      else if (draggingId) dropOnGroupHeader(draggingId, group.id, above);
    });
    return node;
  }

  function row(shape, group = null) {
    // Every layer in the set is drawn selected; the primary also carries
    // `is-primary`, the one whose vertices the canvas is editing.
    const selected = store.isShapeSelected(shape.id);
    const primary = shape.id === store.selectedShapeId;

    const name = el('span', {
      class: 'layer-name',
      text: shape.name,
      title: `${shape.name}. Double-click to rename`,
    });
    const node = el(
      'div',
      {
        class: [
          'layer-row',
          group ? 'in-group' : '',
          selected ? 'is-selected' : '',
          primary ? 'is-primary' : '',
          shape.hidden ? 'is-hidden' : '',
        ]
          .filter(Boolean)
          .join(' '),
        draggable: true,
        dataset: { shapeId: shape.id },
        on: { click: (event) => clickRow(shape.id, event) },
      },
      thumbOf(shape, selected),
      el('button', { type: 'button', class: `row-button layer-eye${shape.hidden ? '' : ' is-on'}`, title: withKey(shape.hidden ? 'Hidden here, and still exported' : 'Hide it while you draw underneath. It is still exported', 'hide'), 'aria-label': shape.hidden ? 'Show' : 'Hide', on: { click: (event) => {
        event.stopPropagation();
        store.updateShape(shape.id, { hidden: !shape.hidden }, shape.hidden ? 'show layer' : 'hide layer');
      } } }, lineIcon(shape.hidden ? 'hidden' : 'eye')),
      el('div', { class: 'layer-main' }, name),
      el('button', { type: 'button', class: 'row-button layer-fit', title: 'Zoom to it', 'aria-label': 'Zoom to it', on: { click: (event) => {
        event.stopPropagation();
        onZoomTo(shape.id);
      } } }, lineIcon('fit')),
      el('span', { class: 'layer-height', text: String(Number(shape.height.toFixed(2))), title: 'Its height in TTS' }),
    );

    // The drag handlers need the node, which does not exist until `el` returns, so
    // they are attached after rather than passed in above.
    if (group) setGroupColour(node, group.colour);
    attachDragHandlers(node, shape);
    return node;
  }

  function startRename(shape, nameNode) {
    const input = el('input', {
      type: 'text',
      class: 'inline-input',
      value: shape.name,
      on: {
        // Stop the row's own click handler seeing clicks in the text box, or
        // selecting a word would count as clicking the row.
        click: (event) => event.stopPropagation(),
        keydown: (event) => {
          if (event.key === 'Enter') input.blur();
          if (event.key === 'Escape') {
            input.dataset.cancelled = 'yes';
            input.blur();
          }
          // The workspace's shortcuts check for a focused text field, but a
          // Delete pressed here would otherwise also reach the canvas action.
          event.stopPropagation();
        },
        blur: () => {
          renaming = null;
          const cancelled = input.dataset.cancelled === 'yes';
          const value = input.value.trim();
          // An empty name is refused rather than saved: it goes into the exported
          // filename, and `layerFileName` would fall back to "layer" for every
          // nameless layer, which is the thirteen-identical-files problem again.
          if (!cancelled && value && value !== shape.name) {
            store.updateShape(shape.id, { name: value }, 'rename layer');
          } else {
            update();
          }
        },
      },
    });
    renaming = input;
    nameNode.replaceWith(input);
    input.focus();
    input.select();
  }

  /**
   * Drag to reorder.
   *
   * The drop target is a HALF of a row -- above its midpoint means "put it above
   * this row", below means below -- which is what makes dropping at the very top
   * or bottom of the list reachable at all. `ui/layers-panel.js` does the same and
   * the CSS (`.drop-above` / `.drop-below`) is already there.
   *
   * The new order is computed as a list of ids top-first, reversed once, and
   * handed to `store.setShapeOrder`, which refuses anything that is not a
   * permutation. Computing an index and calling "move up N times" is the version
   * that is off by one when dragging downwards.
   */
  function attachDragHandlers(node, shape) {
    node.addEventListener('dragstart', (event) => {
      draggingId = shape.id;
      event.dataTransfer.effectAllowed = 'move';
      // Firefox refuses to start a drag without data on the transfer.
      event.dataTransfer.setData('text/plain', shape.id);
      node.classList.add('is-dragging');
    });
    node.addEventListener('dragend', () => {
      draggingId = null;
      node.classList.remove('is-dragging', 'drop-above', 'drop-below');
    });
    node.addEventListener('dragover', (event) => {
      if (draggingGroupId) {
        event.preventDefault();
        const above = isAbove(event, node);
        node.classList.toggle('drop-above', above);
        node.classList.toggle('drop-below', !above);
        return;
      }
      if (!draggingId || draggingId === shape.id) return;
      event.preventDefault();
      const above = isAbove(event, node);
      node.classList.toggle('drop-above', above);
      node.classList.toggle('drop-below', !above);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-above', 'drop-below'));
    node.addEventListener('drop', (event) => {
      event.preventDefault();
      node.classList.remove('drop-above', 'drop-below');
      if (draggingGroupId) {
        dropGroupBeside(draggingGroupId, { shapeId: shape.id }, isAbove(event, node));
        return;
      }
      if (!draggingId || draggingId === shape.id) return;
      dropBeside(draggingId, shape.id, isAbove(event, node));
    });
  }

  const isAbove = (event, node) => {
    const box = node.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2;
  };

  /**
   * Moves `movingId` next to `targetId` in the TOP-FIRST list, then reverses once
   * to get the bottom-first order the store keeps.
   *
   * Exposed on the returned object because a drag is the one gesture a test
   * harness cannot synthesise honestly -- the HTML drag-and-drop API needs a real
   * `DataTransfer` that the DevTools protocol will not produce -- so the harness
   * drives this instead, and it is the same function the drop handler calls rather
   * than a parallel implementation that could be right while the UI is wrong.
   */
  function dropBeside(movingId, targetId, above) {
    // The DISPLAY order, not the raw stack: with groups the two can differ until
    // the next write, and the write is what makes every group contiguous again.
    const topFirst = displayedIds();
    const without = topFirst.filter((id) => id !== movingId);
    const at = without.indexOf(targetId);
    if (at === -1) return false;
    without.splice(above ? at : at + 1, 0, movingId);
    // Landing next to a group member puts the layer in that group; next to an
    // ungrouped layer takes it out. One undo step for both halves.
    const joinGroup = store.shapeById(targetId)?.groupId ?? null;
    // `setShapeOrder` refuses anything that is not a permutation; check first, so
    // a refused drop does not leave an empty step on the undo stack.
    if (without.length !== store.shapes.length) return false;
    store.begin('reorder shapes');
    try {
      if ((store.shapeById(movingId)?.groupId ?? null) !== joinGroup) store.setShapeGroup(movingId, joinGroup);
      return store.setShapeOrder(without.reverse());
    } finally {
      store.end();
    }
  }

  /** A layer dropped on a group's header: above it is outside, below it is in. */
  function dropOnGroupHeader(movingId, groupId, above) {
    const topFirst = displayedIds().filter((id) => id !== movingId);
    const members = topFirst.filter((id) => store.shapeById(id)?.groupId === groupId);
    const at = members[0] ? topFirst.indexOf(members[0]) : 0;
    topFirst.splice(at, 0, movingId);
    store.begin('reorder shapes');
    try {
      store.setShapeGroup(movingId, above ? null : groupId);
      return store.setShapeOrder(topFirst.reverse());
    } finally {
      store.end();
    }
  }

  /** A whole group moved as a block, landing beside the target's whole block. */
  function dropGroupBeside(groupId, target, above) {
    const units = layout.entries.map((entry) =>
      entry.kind === 'group'
        ? { key: `g:${entry.group.id}`, ids: entry.members.map((shape) => shape.id) }
        : { key: `s:${entry.item.id}`, ids: [entry.item.id] },
    );
    const targetGroup = target.groupId ?? store.shapeById(target.shapeId)?.groupId ?? null;
    const targetKey = targetGroup ? `g:${targetGroup}` : `s:${target.shapeId}`;
    const movingKey = `g:${groupId}`;
    if (targetKey === movingKey) return false;
    const block = units.find((unit) => unit.key === movingKey);
    const rest = units.filter((unit) => unit.key !== movingKey);
    const at = rest.findIndex((unit) => unit.key === targetKey);
    if (!block || at === -1) return false;
    rest.splice(above ? at : at + 1, 0, block);
    return store.setShapeOrder(rest.flatMap((unit) => unit.ids).reverse());
  }

  function displayedIds() {
    return displayOrder([...store.shapes].reverse(), (shape) => shape.groupId ?? null, store.groups).order.map(
      (shape) => shape.id,
    );
  }

  return { update, dropBeside, dropGroupBeside };
}

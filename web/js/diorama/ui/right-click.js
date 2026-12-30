/** right-click.js -- the right mouse button in Diorama: on a layer, its points and sides, a group, or the map. */

import { keyOf } from '../../ui/bindings.js';
import { renameRow } from '../../ui/rename.js';

export function dioramaMenu({ canvas, store, tool, actions, hasMap, isolated, onSee, onStatus }) {
  function onLayers({ inList }) {
    const ids = store.selectedShapeIds;
    const chosen = ids.map((id) => store.shapeById(id)).filter(Boolean);
    const shape = store.selectedShape;
    if (!shape) return null;
    const one = ids.length === 1;
    const cut = actions.cutCandidate();
    const grouped = chosen.some((each) => each.groupId);
    /** To the top or bottom of the stack, in the order they are in now. */
    const orderTo = (up) => () => {
      const all = store.shapes.map(({ id }) => id);
      const moving = all.filter((id) => ids.includes(id));
      const rest = all.filter((id) => !ids.includes(id));
      store.setShapeOrder(up ? [...rest, ...moving] : [...moving, ...rest]);
    };
    return [
      one && inList && { id: 'rename', text: 'Rename', run: () => renameRow(`[data-shape-id="${shape.id}"]`) },
      { id: 'duplicate', text: 'Duplicate', key: 'Ctrl+D', run: () => actions.duplicateSelection() },
      one && { id: 'hole', text: 'Cut a hole in it', run: () => actions.drawHole(shape.id) },
      cut && { id: 'cut', text: `Cut “${cut.inner.name}” out of it`, run: () => actions.cutHole(cut) },
      '-',
      // A group stays together in the stack, so its layers are moved in the list.
      !grouped && { id: 'front', text: 'Bring to the top', run: orderTo(true) },
      !grouped && { id: 'back', text: 'Send to the bottom', run: orderTo(false) },
      '-',
      { id: 'group', text: 'Group', key: 'Ctrl+G', run: () => actions.groupSelection() },
      { id: 'hide', text: 'Hidden', key: keyOf('hide'), on: chosen.every((each) => each.hidden), run: () => actions.toggleSelectionHidden() },
      one && { id: 'only', text: 'Show only this', key: keyOf('isolate'), on: isolated(), run: () => actions.toggleIsolate() },
      one && { id: 'zoom', text: 'Zoom to it', run: () => actions.zoomToShape(shape.id) },
      '-',
      { id: 'delete', text: one ? 'Delete the layer' : `Delete all ${ids.length}`, key: 'Del', run: () => store.removeShapes([...ids]) },
    ];
  }

  function onPoint(shapeId, index) {
    const chosen = store.isVertexSelected(index) ? [...store.selectedVertices] : [index];
    return { id: 'delete-point', text: chosen.length > 1 ? `Delete these ${chosen.length} points` : 'Delete this point', key: 'Del', run: () => {
      if (!store.removeVertices(shapeId, chosen)) onStatus(store.removalProblem(shapeId, chosen));
    } };
  }

  function onGroup(id) {
    const members = store.shapes.filter((shape) => shape.groupId === id);
    if (members.length) store.selectShapes(members.map((shape) => shape.id), members.at(-1).id);
    return [
      { id: 'rename', text: 'Rename', run: () => renameRow(`[data-group-id="${id}"]`) },
      { id: 'only', text: 'Show only this', key: keyOf('isolate'), run: () => actions.toggleIsolateGroup(id) },
      members.length > 0 && { id: 'hide', text: 'Hidden', key: keyOf('hide'), on: members.every((shape) => shape.hidden), run: () => actions.toggleSelectionHidden() },
      { id: 'ungroup', text: 'Ungroup', run: () => store.ungroup(id) },
      '-',
      members.length > 0 && { id: 'delete', text: 'Delete with its layers', key: 'Del', run: () => store.removeShapes(members.map((shape) => shape.id)) },
    ];
  }

  const onMap = ({ inList }) => [
    !inList && { id: 'draw', text: 'Draw a layer', key: keyOf('draw'), run: () => tool.startDrawing() },
    !inList && { id: 'detect', text: 'Find a layer', key: keyOf('detect'), run: () => tool.startDetecting() },
    inList && { id: 'replace', text: 'Change the picture', run: () => actions.pickReplacementMap() },
    inList && { id: 'hide', text: 'Hidden', on: Boolean(store.source?.hidden), run: () => store.setSourceHidden(!store.source.hidden) },
    '-',
    { id: 'fit', text: 'See the whole map', key: 'Home', run: () => actions.fitMap() },
    { id: 'see', text: 'See it in 3D', key: keyOf('model'), off: !store.shapes.length, run: onSee },
    '-',
    !inList && { id: 'undo', text: 'Undo', key: 'Ctrl+Z', off: !store.canUndo, run: () => actions.undoStep() },
    !inList && { id: 'redo', text: 'Redo', key: 'Ctrl+Shift+Z', off: !store.canRedo, run: () => actions.redoStep() },
  ];

  return (event) => {
    const row = event.target.closest?.('.layer-row')?.dataset;
    if (row?.background) return onMap({ inList: true });
    if (row?.groupId) return onGroup(row.groupId);
    if (row?.shapeId) {
      if (!store.isShapeSelected(row.shapeId)) store.select(row.shapeId, null);
      return onLayers({ inList: true });
    }
    if (event.target !== canvas || !hasMap()) return null;
    if (tool.mode === 'draw') return [
      { id: 'close-shape', text: 'Close the shape', key: 'Enter', off: tool.draftLength < 3, run: () => tool.closeDraft() },
      { id: 'back-point', text: 'Take back the last point', key: 'Backspace', off: !tool.draftLength, run: () => tool.removeLastDraftVertex() },
      '-',
      { id: 'stop', text: 'Stop drawing', key: 'Esc', run: () => tool.cancelDraft() },
    ];
    const hit = tool.mode === 'edit' ? tool.under(event) : null;
    if (!hit) return onMap({ inList: false });
    if (!store.isShapeSelected(hit.shapeId)) store.select(hit.shapeId, null);
    return [
      hit.kind === 'vertex' && onPoint(hit.shapeId, hit.index),
      hit.kind === 'edge' && { id: 'add-point', text: 'Add a point here', run: () => store.insertVertex(hit.shapeId, hit.index + 1, hit.point) },
      '-',
      ...onLayers({ inList: false }),
    ];
  };
}

/** right-click.js -- the right mouse button in Handouts: on a layer, a page, a group, or beside them. */

import { handoutAt, topLayerAt } from '../interact/hit-test.js';
import { keyOf } from '../ui/bindings.js';
import { renameRow } from '../ui/rename.js';
import { sendItems } from '../ui/send-button.js';

export function handoutsMenu({ canvas, camera, store, getScenes, getTool, actions, onSave }) {
  const layerOf = (id) => getScenes().flatMap((scene) => scene.resolved.layers).find((layer) => layer.id === id);

  function onLayers({ inList }) {
    const chosen = store.selection.map(layerOf).filter(Boolean);
    const [layer] = chosen;
    if (!layer) return null;
    const one = chosen.length === 1;
    const page = store.activeHandoutId;
    const group = chosen.map(({ id }) => store.groupOfBlock(page, id)).find(Boolean);
    return [
      one && layer.type === 'text' && { id: 'write', text: 'Change the text', key: 'Enter', off: layer.locked, run: actions.editSelection },
      one && layer.type === 'image' && { id: 'picture', text: 'Change the picture', off: layer.locked, run: () => actions.choosePicture() },
      one && inList && { id: 'rename', text: 'Rename', run: () => renameRow(`[data-block-id="${layer.id}"]`) },
      { id: 'duplicate', text: 'Duplicate', key: 'Ctrl+D', run: actions.duplicateSelection },
      '-',
      { id: 'forward', text: 'Bring forward', key: 'Ctrl+]', run: () => actions.nudgeOrder(1) },
      { id: 'backward', text: 'Send backward', key: 'Ctrl+[', run: () => actions.nudgeOrder(-1) },
      !group && { id: 'front', text: 'Bring to front', run: () => actions.orderTo(1) },
      !group && { id: 'back', text: 'Send to back', run: () => actions.orderTo(-1) },
      '-',
      { id: 'group', text: 'Group', key: 'Ctrl+G', run: actions.groupSelection },
      group && { id: 'ungroup', text: 'Ungroup', key: 'Ctrl+Shift+G', run: actions.ungroupSelection },
      { id: 'hide', text: 'Hidden', key: keyOf('hide'), on: chosen.every((each) => each.hidden), run: actions.toggleHidden },
      { id: 'lock', text: 'Locked', key: keyOf('lock'), on: chosen.every((each) => each.locked), run: actions.toggleLocked },
      { id: 'zoom', text: 'Zoom to it', key: keyOf('full') && `Shift+${keyOf('full')}`, run: actions.zoomToSelection },
      '-',
      { id: 'delete', text: one ? 'Delete' : `Delete all ${chosen.length}`, key: 'Del', run: actions.deleteSelection },
    ];
  }

  const onPage = (id, { inList }) => [
    ...(inList ? [
      { id: 'go', text: 'Go to this page', run: () => actions.goToPage(id) },
      { id: 'rename', text: 'Rename', run: () => renameRow(`[data-handout-id="${id}"]`) },
    ] : [
      { id: 'add-text', text: 'Add a text', key: keyOf('text'), run: actions.addText },
      { id: 'add-picture', text: 'Add a picture', run: () => actions.choosePicture({ add: true }) },
      { id: 'paper', text: 'Paper and wear', key: keyOf('paper'), run: actions.addPaper },
      '-',
      { id: 'all', text: 'Select all', key: 'Ctrl+A', run: actions.selectAll },
      { id: 'zoom', text: 'Zoom to the page', run: actions.zoomToHandout },
    ]),
    '-',
    { id: 'duplicate-page', text: 'Duplicate the page', run: () => actions.copyPage(id) },
    ...sendItems((to) => {
      store.setActiveHandout(id);
      document.getElementById('tool-send').press(to);
    }, 'Send to TTS: '),
    { id: 'save', text: 'Save as a picture', key: 'Ctrl+E', run: () => {
      store.setActiveHandout(id);
      onSave();
    } },
    '-',
    { id: 'delete-page', text: 'Delete the page', run: () => store.removeHandout(id) },
  ];

  function onGroup(id) {
    const page = store.activeHandoutId;
    const group = store.groupsOf(page).find((one) => one.id === id);
    const members = getScenes().find((scene) => scene.handout.id === page).resolved.layers.filter((layer) => store.groupOfBlock(page, layer.id) === id);
    if (!group) return null;
    store.select(members.map((layer) => layer.id));
    return [
      { id: 'rename', text: 'Rename', run: () => renameRow(`[data-group-id="${id}"]`) },
      { id: 'only', text: 'Show only this', key: keyOf('isolate'), run: () => actions.toggleIsolateGroup(id) },
      { id: 'hide', text: 'Hidden', key: keyOf('hide'), on: members.length > 0 && members.every((layer) => layer.hidden), run: actions.toggleHidden },
      { id: 'ungroup', text: 'Ungroup', key: 'Ctrl+Shift+G', run: () => store.ungroup(page, id) },
      '-',
      { id: 'delete', text: 'Delete with its layers', key: 'Del', run: actions.deleteSelection },
    ];
  }

  return (event) => {
    const row = event.target.closest?.('.layer-row')?.dataset;
    if (row?.groupId) return onGroup(row.groupId);
    if (row?.handoutId) return onPage(row.handoutId, { inList: true });
    if (row?.blockId) {
      if (!store.isSelected(row.blockId)) store.select(row.blockId);
      return onLayers({ inList: true });
    }
    if (event.target !== canvas) return null;
    const { left, top } = canvas.getBoundingClientRect();
    const point = { x: event.clientX - left, y: event.clientY - top };
    const page = handoutAt(point, getScenes(), camera);
    if (!page) return [
      { id: 'new-page', text: 'New page', run: actions.addHandout },
      { id: 'zoom-all', text: 'See every page', key: 'Home', run: actions.zoomToFit },
      '-',
      { id: 'undo', text: 'Undo', key: 'Ctrl+Z', off: !store.canUndo, run: actions.undo },
      { id: 'redo', text: 'Redo', key: 'Ctrl+Shift+Z', off: !store.canRedo, run: actions.redo },
    ];
    if (page.id !== store.activeHandoutId) store.setActiveHandout(page.id);
    const scene = getScenes().find((one) => one.handout.id === page.id);
    // What is locked as well, or there would be no unlocking it from here; but only after the rest.
    const layer = getTool() !== 'brush' && (topLayerAt(point, scene.resolved, page, camera) ?? topLayerAt(point, scene.resolved, page, camera, { includeLocked: true }));
    if (!layer) {
      store.clearSelection();
      return onPage(page.id, { inList: false });
    }
    if (!store.isSelected(layer.id)) store.select(layer.id);
    return onLayers({ inList: false });
  };
}

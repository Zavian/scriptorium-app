/**
 * right-click.js -- the right mouse button in Terrain, when it was pressed and not dragged: a
 * drag turns the map. On an outline it has what can be done to that one.
 */

import { keyOf } from '../ui/bindings.js';
import { sendItems } from '../ui/send-button.js';

export function terrainMenu({ canvas, state, areas, actions, drawing, showsAreas, changesAreas, onArea, change, heightAt, view }) {
  function onOutline(point) {
    const area = areas.selected;
    const many = areas.ids.length;
    if (many > 1) return [
      { id: 'duplicate', text: `Duplicate ${many} outlines`, key: 'Ctrl+D', run: actions.duplicateArea },
      { id: 'match', text: 'Same height as another', key: keyOf('match'), run: actions.matchArea },
      '-',
      ...onMap(null).slice(1),
      '-',
      { id: 'delete', text: `Delete ${many} outlines`, key: 'Del', run: actions.deleteArea },
    ];
    const pieces = actions.pieces();
    if (pieces) return [
      actions.wallLean() !== undefined && { id: 'flip', text: 'Change its side of the line', key: keyOf('flip'), run: actions.flipWall },
      { id: 'wall-remove', text: `${pieces.gone ? 'Put back' : 'Remove'} ${pieces.count > 1 ? `these ${pieces.count} pieces` : 'this piece'}`, key: 'Del', run: actions.togglePieces },
      { id: 'wall-same', text: 'Like the rest', off: !pieces.own, run: () => actions.setPieces(null) },
      '-',
      ...onMap(null).slice(1),
    ];
    return [
      point && { id: 'delete-point', text: areas.picked.count > 1 ? `Delete these ${areas.picked.count} points` : 'Delete this point', key: 'Del', run: actions.deletePoint },
      '-',
      { id: 'duplicate', text: 'Duplicate, one higher', key: 'Ctrl+D', run: actions.duplicateArea },
      { id: 'stand', text: 'Stand it on a face', key: keyOf('stand'), run: actions.placeArea },
      { id: 'match', text: 'Same height as another', key: keyOf('match'), run: actions.matchArea },
      { id: 'raise', text: 'Bring over the others', run: actions.raiseArea },
      { id: 'walls', text: 'With walls and rooms', on: actions.isWalled(), run: () => actions.wallArea(!actions.isWalled()) },
      { id: 'crown', text: 'Battlements', on: Boolean(area.crown), run: () => actions.crownArea(!area.crown) },
      { id: 'clear', text: 'Take the painting off it', run: actions.clearPaint },
      '-',
      ...onMap(null).slice(1),
      '-',
      { id: 'delete', text: 'Delete the outline', key: 'Del', run: actions.deleteArea },
    ];
  }

  const onMap = (height) => [
    height !== null && { id: 'height', text: `Use this height, ${height}`, run: () => change({ height }) },
    { id: 'fit', text: 'See the whole map', key: 'Home', run: view.fit },
    { id: 'tilt', text: 'Look from the side', key: keyOf('tilt'), run: view.tilt },
    { id: 'see', text: 'See the 3D model', key: keyOf('model'), run: actions.seeModel },
    '-',
    ...sendItems(actions.pressSend, 'Send to TTS: '),
  ];

  return (event) => {
    if (event.target !== canvas || !actions.hasMap()) return null;
    const now = drawing();
    if (now?.wall) return [{ id: 'stop', text: 'Stop drawing', key: 'Esc', run: now.stop }];
    if (now) return [
      { id: 'finish', text: 'Finish the outline', key: 'Enter', off: !now.canFinish, run: now.finish },
      now.back && { id: 'back-point', text: 'Take back the last point', key: 'Backspace', run: now.back },
      '-',
      { id: 'stop', text: 'Stop drawing', key: 'Esc', run: now.stop },
    ];
    const { left, top } = canvas.getBoundingClientRect();
    const [sx, sy] = [event.clientX - left, event.clientY - top];
    if (changesAreas()) {
      // A point of the selected outline first, as with the left button.
      const near = areas.selected && areas.hover(sx, sy, false);
      if (['wall', 'end'].includes(near?.kind) && areas.walls.chosen.length < 2) {
        areas.press(sx, sy);
        areas.release();
        change({});
      }
      const id = near ? areas.selected.id : areas.under(sx, sy);
      if (!areas.ids.includes(id)) onArea(id);
      if (id) return onOutline(near?.kind === 'point');
    }
    const under = changesAreas() ? null : areas.under(sx, sy);
    return [
      under && { id: 'edit', text: 'Edit this outline', run: () => {
        change({ tool: 'edit' });
        onArea(under);
      } },
      ...onMap(showsAreas() && areas.selected ? null : heightAt(sx, sy)),
      '-',
      { id: 'undo', text: 'Undo', key: 'Ctrl+Z', off: !actions.canUndo(), run: actions.undo },
    ];
  };
}

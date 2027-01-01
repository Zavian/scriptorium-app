/**
 * panel.js -- the card at the left of Terrain: what the tool in hand, or the outline that is
 * selected, can be set to (CLAUDE.md decision 60), and the Light panel. All of it is made of
 * the shared parts, built once and then only told what changed.
 */

import { SIDES } from '../diorama/model/surface.js';
import { closePicker, createColourField, isPickerOpenFor, opaqueHex } from '../ui/colour-picker.js';
import { keyOf, nameOf, numberOf, withKey } from '../ui/bindings.js';
import { el } from '../ui/dom.js';
import { falloff, shapeIcon, solid } from '../ui/drawn.js';
import { apart, block, box, button, chips, choice, doubling, note, slider, smallButton, setText, tileSwitch, tiles, toggle } from '../ui/parts.js';
import { sunDial } from './sun-dial.js';
import { createVariablePicker } from './variable-picker.js';
import { INSET_MAX, INWARD, SIZE } from './variables.js';
import { CORNERS, CROWN, RISE, TREAD, PRESETS, hasArrow } from './shapes.js';
import { MAX_HEIGHT } from './field.js';
import { HIGH, NAME, THICK, WALL_SIDES } from './rooms.js';

/**
 * `uses` is which settings each has, and `changes` that it works on a selected outline. Names and keys are in ui/bindings.js.
 */
export const TOOLS = Object.freeze({
  edit: { icon: 'select', changes: true, uses: ['area', 'magnet', 'height', 'inset', 'inward', 'form', 'rise', 'tread', 'crown', 'sides'], about: 'Click a part of the map to change it', hint: 'Click a part to change it, or drag a box round several' },
  outline: { icon: 'outline', uses: ['preset', 'magnet', 'height', 'inset', 'sides'], about: 'Draws round a part and raises it', hint: 'Click round an area, then press Enter' },
  walls: { icon: 'walls', changes: true, uses: ['height', 'sides', 'magnet'], about: 'Click an outline to put walls round it', hint: 'Click an outline to put walls round it, and rooms in it' },
  brush: { icon: 'brush', uses: ['tip', 'edge', 'height', 'size', 'fade', 'sides'], about: 'Paints a height', hint: 'Drag to paint. Alt and a right drag change the size' },
  erase: { icon: 'erase', uses: ['edge', 'size', 'fade'], about: 'Takes painting off outlines', hint: 'Rub off painting, and the outlines under it come back' },
  slope: { icon: 'slope', uses: ['edge', 'size', 'fade', 'sides'], about: 'Joins low ground to high ground', hint: 'Drag from low ground to high ground' },
  smooth: { icon: 'smooth', uses: ['size', 'fade'], about: 'Evens out steps and bumps', hint: 'Rub over steps and bumps' },
  sides: { icon: 'sides', uses: ['sides', 'size'], about: 'Rock, blocks or plain, heights stay', hint: 'Rub over any cliff to change what it is made of' },
});
const PRESET_HINTS = {
  box: 'Click one corner, then the one opposite',
  circle: 'Click the middle, move out, click again',
  polygon: 'Click the middle, move out, click again. The wheel adds corners',
};

const PART_HINTS = {
  points: () => ['Points', 'Drag one, or a box round several. Shift adds one. Press on a line for a new one'],
  lines: () => ['Lines', 'Click a side and drag it. Shift adds another side'],
  guide: () => ['Guide', 'Drag to draw a line that is only there to snap to. Click one and press Delete to remove it'],
  solid: () => ['Walls', 'This one is solid. Choose With walls at the left'],
  walls: () => ['Walls', `Click where a wall starts, then where it ends.${keyOf('flip') ? ` ${keyOf('flip')} changes its side of the line.` : ''} Esc stops`],
  portals: () => ['Portal', 'Click a wall where the opening starts, then where it ends. Esc stops'],
  walled: (room) => (room ? ['Room', 'Set its floor at the left. Esc brings back all walls'] : ['Select', 'Click a wall or a room to change it. Drag points, walls and their ends. Shift adds more']),
};

export const EDGES = Object.freeze({ soft: { name: 'Soft', fade: 100, inset: 200 }, standard: { name: 'Standard', fade: 40, inset: 60 }, hard: { name: 'Hard', fade: 0, inset: 0 } });
export const OVERLAYS = Object.freeze([['off', 'Off'], ['numbers', 'Numbers'], ['colours', 'Colours'], ['both', 'Both']]);
const TOPS = [['flat', 'Flat'], ['ramp', 'Ramp'], ['stairs', 'Stairs'], ['hip', 'Hip roof'], ['gable', 'Gable roof']];

export function createPanel({ host, state, change, actions, sync }) {
  const { watch } = sync;
  const tool = () => TOOLS[state.tool];
  const chosen = () => actions.selectedArea();
  /** A ramp or a roof has slopes of its own, so Slope and the edge are not asked. */
  const formed = () => tool().uses.includes('form') && state.form !== 'flat';
  /** The pieces of wall that are chosen, or null. */
  const pieces = () => (walled() ? actions.pieces() : null);
  /** Whether it is about a part of the walls. */
  const onPart = () => pieces() !== null || actions.portal() !== null;
  /** With the selected outline: what of it is worked on, and whether it has walls. */
  const changes = () => Boolean(tool().changes);
  const single = () => changes() && chosen() !== null && !several();
  const walled = () => single() && actions.isWalled();
  const inPart = (...parts) => single() && parts.includes(actions.part());
  /** The floor of the room the outline is in, while its height is asked for. */
  const hallFloor = () => (uses('height') && single() ? actions.hallFloor() : null);
  const ON_WALLS = ['height', 'sides', 'magnet'];
  const NOT_WALLED = ['inset', 'inward', 'rise', 'tread'];
  const fitsPart = (name) => {
    if (!single()) return true;
    if (inPart('solid') || actions.room()) return false;
    if (pieces()) return ['sides', 'magnet'].includes(name);
    if (inPart('walls')) return ON_WALLS.includes(name);
    return !(walled() && NOT_WALLED.includes(name));
  };
  const fits = { rise: formed, tread: () => state.form === 'stairs', inset: () => !formed(), edge: () => !formed() };
  const round = () => tool().uses.includes('preset') && ['circle', 'polygon'].includes(state.preset);
  /** With Select there is nothing to set until an outline is. */
  const several = () => state.tool === 'edit' && actions.howMany() > 1;
  const FOR_SEVERAL = ['height', 'sides', 'inset', 'magnet'];
  const toolUses = (name) => fitsPart(name) && (!several() || FOR_SEVERAL.includes(name)) && (fits[name]?.() ?? true) && tool().uses.includes(name) && (name === 'area' || !changes() || chosen() !== null);
  const uses = (name) => (name === 'radius' ? round() : name === 'corners' ? round() && state.preset === 'polygon' : name === 'aim' ? toolUses('form') && hasArrow(state.form) && !walled() : toolUses(name));
  /** A part that is only there while the tool has a use for it. */
  const forTool = (name, node) => {
    watch(() => (node.hidden = !uses(name)));
    return node;
  };
  const picker = createVariablePicker({ host, actions, sync });
  const measure = ({ key, id, variable = key, ...options }) => forTool(key, slider({ watch, id: `terrain-${id ?? key}`, read: () => state[key], write: (value) => change({ [key]: value }), link: variable && picker.forSetting(variable, options.label), ...options }));

  // --- the name at the top -----------------------------------------------------
  const heading = el('h2', {});
  const name = el('input', { type: 'text', class: 'head-name', id: 'area-name', maxlength: 60, spellcheck: false, title: 'Click to rename it', 'aria-label': 'Name of this outline', on: {
    change: () => actions.nameArea(name.value.trim()),
    keydown: (event) => ['Enter', 'Escape'].includes(event.key) && name.blur(),
  } });
  const about = el('span', { class: 'note', id: 'terrain-area' });
  const copy = smallButton({ icon: 'copy', id: 'area-duplicate', label: 'Duplicate', title: 'The same outline again, 1 higher, for the next level of a cliff (Ctrl+D)', onClick: actions.duplicateArea });
  const bin = smallButton({ icon: 'bin', id: 'area-delete', label: 'Delete', title: 'Delete this outline (Delete)', onClick: actions.deleteArea });
  watch(() => {
    const area = changes() || state.tool === 'outline' ? chosen() : null;
    const many = area && actions.howMany() > 1;
    for (const node of [copy, bin]) node.hidden = !area || state.tool === 'walls';
    name.hidden = !area || many;
    heading.hidden = !name.hidden;
    heading.textContent = many ? `${actions.howMany()} outlines` : state.tool === 'edit' ? 'Nothing selected' : nameOf(state.tool);
    if (area) {
      if (document.activeElement !== name) name.value = area.name;
      name.placeholder = actions.nameOf(area);
      about.textContent = many ? 'Height, sides and slope go to all of them' : `Outline, ${area.rings.flat().length} points`;
    } else about.textContent = changes() && !actions.areas() ? `No outlines yet. Draw one with Outline (${numberOf('outline')})` : tool().about;
  });

  // --- what it is ------------------------------------------------------------------
  const areaTool = () => tool().uses.includes('inset');
  const edgeNow = () => Object.keys(EDGES).find((key) => (areaTool() ? EDGES[key].inset === state.inset : EDGES[key].fade === state.fade)) ?? null;
  const heights = chips({ watch, id: 'terrain-heights', label: 'Heights on this map', read: () => state.height, write: (height) => change({ height }), items: () => [...new Set([0, ...actions.heights()])].slice(0, 8).map((height) => [height, String(height)]) });
  const edges = tiles({ watch, id: 'terrain-edge', label: 'Edge', low: true, items: Object.entries(EDGES).map(([key, edge]) => [key, edge.name, falloff(key)]), read: edgeNow, write: (key) => change(areaTool() ? { inset: EDGES[key].inset } : { fade: EDGES[key].fade }) });
  const presets = tiles({ watch, id: 'terrain-preset', label: 'Draw it as', low: true, wide: true, columns: 2, items: Object.entries(PRESETS).map(([key, text]) => [key, text, shapeIcon(key)]), read: () => state.preset, write: (preset) => change({ preset }) });
  const tips = tiles({ watch, id: 'terrain-tip', label: 'Brush', low: true, wide: true, columns: 2, items: [['round', 'Round', shapeIcon('circle')], ['square', 'Square', shapeIcon('square')]], read: () => state.tip, write: (tip) => change({ tip }) });
  const tops = tiles({ watch, id: 'terrain-form', label: 'Top', items: TOPS.map(([top, text]) => [top, text, solid({ top })]), read: () => state.form, write: (form) => change({ form }) });
  // Walls have no top of their own to shape, only battlements.
  for (const node of [...tops.children]) watch(() => (node.hidden = walled()));
  tops.append(tileSwitch({ watch, id: 'terrain-crown', text: 'Battlements', art: solid({ crown: true }), read: () => state.crown !== null, write: actions.crownArea }));
  const crown = forTool('crown', el('div', { class: 'block' }, Object.entries({ height: 'Raised by', thick: 'Thickness', gap: 'Gap' }).map(([key, label]) =>
    slider({ watch, label, id: `crown-${key}`, read: () => state.crown?.[key] ?? CROWN[key].min, write: (value) => actions.changeCrown({ [key]: value }), ...CROWN[key], step: key === 'height' ? 0.1 : 1, unit: key === 'height' ? '' : 'px', link: picker.forSetting(`crown${key[0].toUpperCase()}${key.slice(1)}`, label) }))));
  watch(() => (crown.hidden = !uses('crown') || !state.crown));
  const aim = button({ id: 'terrain-aim', text: 'Draw which way is up', title: 'Then drag across the outline, from low to high', onClick: actions.aimArea });
  watch(() => {
    aim.classList.toggle('is-on', actions.aiming());
    aim.setAttribute('aria-pressed', String(actions.aiming()));
  });
  const stand = button({ id: 'area-stand', text: 'Stand it on…', line: 'stand', onClick: actions.placeArea });
  watch(() => {
    const on = actions.placing() === 'stand';
    stand.title = withKey('Then click a face, and it goes on top of it', 'stand');
    stand.classList.toggle('is-on', on);
    stand.setAttribute('aria-pressed', String(on));
    setText(stand, on ? 'Click a face' : 'Stand it on…');
  });
  const steps = note('', { id: 'terrain-steps' });
  watch(() => {
    const count = actions.steps();
    steps.hidden = !count || !uses('tread');
    if (count) steps.textContent = `${count} ${count === 1 ? 'step' : 'steps'}, each ${Number((state.rise / (count + 1)).toFixed(2))} high`;
  });

  // What the outline is, and what of it is worked on.
  const kind = chips({ watch, id: 'area-kind', label: 'What it is', items: [['solid', 'Solid'], ['walls', 'With walls']], read: () => (walled() ? 'walls' : 'solid'), write: (value) => actions.wallArea(value === 'walls') });
  const picks = chips({ watch, id: 'area-pick', label: 'What to drag', items: [['points', 'Points'], ['lines', 'Lines'], ['guide', 'Guide']], read: () => actions.part(), write: (part) => change({ part }) });
  const straight = button({ id: 'area-straight', text: 'Make straight', title: 'Every line that is nearly level or upright becomes exactly that', onClick: actions.straighten });

  // The walls: all of them, or the pieces that are chosen.
  const which = el('span', { class: 'name', id: 'wall-which' });
  watch(() => {
    const now = pieces();
    which.textContent = actions.portal() ? 'This portal' : actions.room() ? 'This room' : !now ? 'All walls' : now.count === 1 ? 'This piece of wall' : `These ${now.count} pieces of wall`;
  });
  const remove = button({ id: 'wall-remove', text: 'Remove', title: 'Leaves an opening (Delete)', onClick: actions.togglePieces });
  watch(() => setText(remove, pieces()?.gone ? 'Put back' : 'Remove'));
  const same = button({ id: 'wall-same', text: 'Like the rest', title: 'As high and as thick as the other walls', onClick: () => actions.setPieces(null) });
  watch(() => (same.disabled = !pieces()?.own));
  const mixed = (key) => {
    const node = el('span', { class: 'note', text: 'Mixed' });
    watch(() => (node.hidden = !pieces() || pieces()[key] !== null));
    const { beside, below } = picker.forSetting(...(key === 'high' ? ['pieceHigh', 'Height'] : ['pieceThick', 'Thickness']));
    return { beside: el('span', { class: 'beside-number' }, node, beside), below };
  };
  const ofPiece = (key, options) => watchHidden(slider({ watch, id: `wall-${key}`, read: () => { const now = pieces(); return now ? Math.round((now[key] ?? now.first[key]) * 10) / 10 : options.min; }, write: (value) => actions.setPieces({ [key]: value }), link: mixed(key), ...options }), () => !pieces());
  const wallHigh = watchHidden(slider({ watch, label: 'Wall height', id: 'walls-high', read: () => state.walls?.high ?? HIGH.default, write: (high) => change({ walls: { ...state.walls, high } }), min: HIGH.min, max: HIGH.max, step: 0.1, title: 'Counted up from the floor. Between two rooms it is the higher floor', link: picker.forSetting('wallHigh', 'Wall height') }), () => !walled() || inPart('guide') || actions.room() || onPart());
  const wallThick = watchHidden(slider({ watch, label: 'Thickness', id: 'walls-thick', read: () => state.walls?.thick ?? THICK.min, write: (thick) => change({ walls: { ...state.walls, thick } }), ...THICK, curve: doubling(THICK.min, THICK.max), unit: 'px', title: 'In pixels of the map', link: picker.forSetting('wallThick', 'Thickness') }), () => !walled() || inPart('guide') || actions.room() || onPart());
  const wallSide = watchHidden(block('Side of the line', chips({ watch, id: 'walls-side', label: 'Side of the line', items: WALL_SIDES, read: () => state.walls?.side, write: (side) => change({ walls: { ...state.walls, side } }) })), () => !walled() || inPart('guide') || actions.room() || onPart());
  const portalWide = watchHidden(slider({ watch, label: 'Width', id: 'portal-wide', read: () => Math.round(actions.portal()?.wide ?? THICK.min), write: actions.setPortalWide, min: 1, max: 1000, curve: doubling(4, 1000), unit: 'px', title: 'In pixels of the map' }), () => !actions.portal());
  const unPortal = watchHidden(button({ id: 'portal-remove', text: 'Remove', title: 'Closes the wall again (Delete)', onClick: actions.removePortal }), () => !actions.portal());
  const lean = watchHidden(block('Side of the line', chips({ watch, id: 'wall-lean', label: 'Side of the line', items: [['1', 'One side'], ['0', 'Middle'], ['-1', 'Other side']], read: () => String(actions.wallLean()), write: (value) => actions.setWallLean(Number(value)) })), () => !walled() || actions.wallLean() === undefined);

  // The room that is picked.
  const roomName = watchHidden(el('input', { type: 'text', class: 'box', id: 'room-name', maxlength: NAME, spellcheck: false, placeholder: 'Name this room', 'aria-label': 'Name of this room', on: {
    change: () => actions.nameRoom(roomName.value.trim()),
    keydown: (event) => ['Enter', 'Escape'].includes(event.key) && roomName.blur(),
  } }), () => !actions.room());
  watch(() => {
    if (document.activeElement !== roomName) roomName.value = actions.room()?.name ?? '';
  });
  const floor = watchHidden(slider({ watch, label: 'Floor', id: 'room-floor', read: () => actions.room()?.level ?? 0, write: actions.setFloor, min: 0, max: MAX_HEIGHT, step: 0.1, title: 'How high the floor of this room is. The walls go up from there', link: picker.forSetting('floor', 'Floor') }), () => !actions.room());
  const likeAll = watchHidden(button({ id: 'room-own', text: 'Like the outline', title: 'The floor of the whole outline again', onClick: () => actions.setFloor(null) }), () => !actions.room() || actions.room().floor === null);
  const ground = watchHidden(button({ id: 'room-ground', text: 'As the ground is', title: 'No floor: it shows what is under it', onClick: actions.openRoom }), () => !actions.room() || actions.room().open);
  const forAll = watchHidden(button({ id: 'room-all', text: 'Same in all rooms', title: 'Gives every room of this outline this floor, with its variable', onClick: actions.floorForAll }), () => !actions.room()?.unlike);

  // The colour of the cliffs: worked out from the map, or one of your own.
  // Of an outline with walls it is the floor, and the walls go up from there.
  const height = measure({ key: 'height', label: 'Height', min: 0, max: MAX_HEIGHT, step: 0.1, title: '1 is 1 in Tabletop Simulator' });
  watch(() => setText(height.querySelector('label'), walled() ? 'Floor' : 'Height'));
  let ownTint = '#8a7a66';
  const own = createColourField({ value: ownTint, allowAlpha: false, title: 'The colour of the sides', onChange: (value) => change({ tint: opaqueHex(value) }) });
  own.element.id = 'terrain-tint-own';
  watch(() => {
    if (state.tint) ownTint = state.tint;
    own.element.hidden = !state.tint;
    if (isPickerOpenFor(own.element)) {
      if (!state.tint || !uses('sides')) closePicker();
    } else own.setValue(ownTint);
  });
  const snaps = () => {
    // One that was chosen stays on the list when its last ledge goes.
    const all = [...new Set([...actions.levels(), ...(typeof state.magnet === 'number' ? [state.magnet] : [])])].sort((a, b) => a - b);
    return [['any', 'Any ledge or line'], ...all.map((height) => [String(height), `Ledges at ${height}`]), ['off', 'Nothing']];
  };

  const size = doubling(SIZE.min, SIZE.max);
  const card = box({ place: 'card', id: 'terrain-panel', title: el('div', {}, heading, name), about, actions: [copy, bin], inside: [
    forTool('preset', presets),
    forTool('tip', tips),
    watchHidden(kind, () => !single() || inPart('guide')),
    watchHidden(el('div', { class: 'block' }, picks, straight), () => !inPart('points', 'lines', 'guide')),
    measure({ key: 'radius', label: 'Radius', ...SIZE, unit: 'px', curve: size, title: 'From the middle to its edge, for the next one' }),
    measure({ key: 'corners', label: 'Corners', variable: null, ...CORNERS, title: 'How many the next polygon has' }),
    height,
    watchHidden(slider({ watch, label: 'Above the floor', id: 'terrain-step', read: () => Math.round((state.height - (hallFloor() ?? 0)) * 10) / 10, write: (step) => change({ height: Math.min(MAX_HEIGHT, Math.max(0, Math.round((hallFloor() + step) * 10) / 10)) }), min: -5, max: 5, step: 0.1, title: 'Counted from the floor of the room it is in. Under 0 is a pit' }), () => hallFloor() === null),
    watchHidden(toggle({ watch, id: 'terrain-cut', label: 'Cuts through walls', read: () => state.cut, write: (cut) => change({ cut }), title: 'Off, a wall that is higher stays standing. On, it opens the wall, for a gate or stairs' }), () => !uses('height') || !single() || !actions.crossesWalls()),
    watchHidden(which, () => !walled() || inPart('guide')),
    portalWide, unPortal,
    roomName, floor, forAll, likeAll, ground,
    ofPiece('high', { label: 'Height', min: 0, max: MAX_HEIGHT, step: 0.1 }),
    ofPiece('thick', { label: 'Thickness', ...THICK, curve: doubling(THICK.min, THICK.max), unit: 'px' }),
    lean,
    watchHidden(el('div', { class: 'row' }, same, remove), () => !pieces()),
    wallHigh, wallThick, wallSide,
    watchHidden(block('', note('Heights on this map'), heights), () => !uses('height') || changes()),
    measure({ key: 'rise', label: 'Rise', min: RISE.min, max: RISE.max, step: 0.1, title: 'How far the top is above the bottom' }),
    measure({ key: 'size', label: 'Size', ...SIZE, unit: 'px', curve: size, title: 'In pixels of the map ( [ and ] )' }),
    measure({ key: 'fade', label: 'Fade', variable: null, min: 0, max: 100, unit: '%', title: 'How much of the brush slopes. 0 leaves a cliff ( { and } )' }),
    forTool('edge', block('Edge', edges)),
    watchHidden(stand, () => !chosen() || !tool().uses.includes('inset') || several() || inPart('walls') || actions.room() || onPart()),
    forTool('form', block('Top', tops)),
    forTool('aim', aim),
    forTool('tread', block('', measure({ key: 'tread', label: 'Step depth', min: TREAD.min, max: TREAD.max, unit: 'px', title: 'How deep each step is, in map pixels' }), steps)),
    crown,
    forTool('sides', block('Sides', tiles({ watch, id: 'terrain-sides', label: 'Sides', items: SIDES.map(([side, text]) => [side, side === 'blocks' ? 'Blocks' : text, solid({ sides: side })]), read: () => state.sides, write: (sides) => change({ sides }) }))),
    forTool('sides', block('', choice({ watch, label: 'Colour', id: 'terrain-tint', title: 'From the map takes it from the top of the cliff', items: [['auto', 'From the map'], ['own', 'My own']], read: () => (state.tint ? 'own' : 'auto'), write: (value) => change({ tint: value === 'own' ? ownTint : null }) }), own.element)),
    measure({ key: 'inset', label: 'Slope', min: 0, max: INSET_MAX, unit: 'px', title: 'How far in from the edge it slopes. 0 leaves a cliff.' }),
    measure({ key: 'inward', label: 'Step in', ...INWARD, step: 0.1, title: 'How far its whole edge is pulled in. 0 is as it was drawn.' }),
    forTool('magnet', choice({ watch, label: 'Snap to', id: 'terrain-magnet', title: 'What points and outlines snap to (M). Hold Ctrl to place one freely.', items: snaps, read: () => String(state.magnet), write: (value) => change({ magnet: Number(value) || value }) })),
    apart(watchHidden(el('div', { class: 'row' },
      button({ id: 'area-raise', text: 'Bring to top', title: 'Over the outlines and painting that cover it', onClick: actions.raiseArea }),
      button({ id: 'area-clear', text: 'Clear painting', title: 'Takes off everything painted over this outline', onClick: actions.clearPaint })), () => !inPart('points', 'lines', 'guide') || onPart() || actions.room() !== null)),
  ] });
  // An empty body is only a gap.
  watch(() => (card.lastChild.hidden = changes() && !chosen()));

  // --- light -------------------------------------------------------------------------
  const light = (key) => ({ watch, id: `light-${key}`, read: () => state.light[key], write: (value) => change({ light: { ...state.light, [key]: value } }) });
  const sunRows = el('div', { class: 'block' },
    sunDial(light('angle')),
    slider({ ...light('sun'), label: 'Sun height', min: 10, max: 80, unit: '°', title: 'A low sun throws long shadows.' }),
    slider({ ...light('strength'), label: 'Shadows', min: 0, max: 100, unit: '%' }),
    slider({ ...light('crevice'), label: 'Dark corners', min: 0, max: 100, unit: '%', title: 'Darkens the foot of cliffs and narrow gaps.' }));
  watch(() => (sunRows.hidden = !state.light.on));
  const raise = toggle({ watch, id: 'terrain-raised', label: 'Raise the map', read: () => state.raised, write: (raised) => change({ raised }) });
  watch(() => (raise.title = keyOf('flat') ? `Hold ${keyOf('flat')} to see it flat for a moment` : ''));
  const lightPanel = box({ place: 'panel', id: 'light-panel', title: 'Light', onClose: () => showLight(false), inside: [
    toggle({ ...light('on'), label: 'Sun and shadows' }),
    sunRows,
    apart(block('Show heights on the map', chips({ watch, id: 'terrain-overlay', label: 'Show heights on the map', items: OVERLAYS, read: () => state.overlay, write: (overlay) => change({ overlay }) }))),
    watchHidden(slider({ watch, label: 'How strong', id: 'terrain-opacity', read: () => state.opacity, write: (opacity) => change({ opacity }), min: 0, max: 100, unit: '%' }), () => state.overlay === 'off'),
    raise,
  ] });
  lightPanel.hidden = true;
  function showLight(on = lightPanel.hidden) {
    lightPanel.hidden = !on;
    sync.update();
  }

  function watchHidden(node, hidden) {
    watch(() => (node.hidden = hidden()));
    return node;
  }

  host.append(card, lightPanel);
  return {
    element: card,
    lightPanel,
    showLight,
    isLightOpen: () => !lightPanel.hidden,
    toggleVariables: picker.toggle,
    variablesOpen: picker.isManaging,
    closeVariables: picker.close,
  };
}

/** The line over the tools: the tool's name and what to do with it. */
export function hintFor(state, area, { many = 0, placing = null, part = 'points', room = false, walled = false } = {}) {
  const tool = TOOLS[state.tool];
  if (tool.uses.includes('preset') && PRESET_HINTS[state.preset]) return [nameOf(state.tool), PRESET_HINTS[state.preset]];
  if (placing === 'match') return ['Same height', 'Click the outline or floor to take the height of. Esc stops'];
  if (placing) return ['Stand it on', 'Click the face it should stand on. Esc stops'];
  if (state.tool === 'edit' && many > 1) return [nameOf(state.tool), 'Drag one and they all move. Shift and a click adds one or takes it out'];
  if (tool.changes && area) return PART_HINTS[walled && part === 'points' ? 'walled' : walled && part === 'walls' && state.portals ? 'portals' : part](room);
  return [nameOf(state.tool), tool.hint];
}

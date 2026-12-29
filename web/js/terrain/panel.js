/**
 * panel.js -- the card at the left of Terrain: what the tool in hand, or the outline that is
 * selected, can be set to (CLAUDE.md decision 60), and the Light panel. All of it is made of
 * the shared parts, built once and then only told what changed.
 */

import { SIDES } from '../diorama/model/surface.js';
import { closePicker, createColourField, isPickerOpenFor, opaqueHex } from '../ui/colour-picker.js';
import { el } from '../ui/dom.js';
import { falloff, shapeIcon, solid } from '../ui/drawn.js';
import { apart, block, box, button, chips, choice, doubling, note, slider, smallButton, setText, tileSwitch, tiles, toggle } from '../ui/parts.js';
import { sunDial } from './sun-dial.js';
import { createVariablePicker } from './variable-picker.js';
import { INSET_MAX, INWARD, SIZE } from './variables.js';
import { CORNERS, CROWN, RISE, TREAD, PRESETS, hasArrow } from './shapes.js';
import { MAX_HEIGHT } from './field.js';

/**
 * In the order of the bar, which is also their number key. `key` is the letter that does the
 * same, `uses` which settings each has.
 */
export const TOOLS = Object.freeze({
  edit: { icon: 'select', name: 'Select', key: 'V', uses: ['area', 'magnet', 'height', 'inset', 'inward', 'form', 'rise', 'tread', 'crown', 'sides'], about: 'Click a part of the map to change it', hint: 'Click a part to change it, or drag a box round several' },
  outline: { icon: 'outline', name: 'Outline', key: 'P', uses: ['preset', 'magnet', 'height', 'inset', 'sides'], about: 'Draws round a part and raises it', hint: 'Click round an area, then press Enter' },
  round: { icon: 'round', name: 'Round brush', key: 'B', uses: ['edge', 'height', 'size', 'fade', 'sides'], about: 'Paints a height', hint: 'Drag to paint. Alt and a right drag change the size' },
  square: { icon: 'square', name: 'Square brush', key: 'S', uses: ['edge', 'height', 'size', 'fade', 'sides'], about: 'Paints a height, good for buildings', hint: 'Drag to paint. Alt and a right drag change the size' },
  erase: { icon: 'erase', name: 'Eraser', key: 'X', uses: ['edge', 'size', 'fade'], about: 'Takes painting off outlines', hint: 'Rub off painting, and the outlines under it come back' },
  slope: { icon: 'slope', name: 'Slope', key: 'R', uses: ['edge', 'size', 'fade', 'sides'], about: 'Joins low ground to high ground', hint: 'Drag from low ground to high ground' },
  smooth: { icon: 'smooth', name: 'Smooth', key: 'E', uses: ['size', 'fade'], about: 'Evens out steps and bumps', hint: 'Rub over steps and bumps' },
  sides: { icon: 'sides', name: 'Change sides', key: 'C', uses: ['sides', 'size'], about: 'Rock, blocks or plain, heights stay', hint: 'Rub over any cliff to change what it is made of' },
  pick: { icon: 'pick', name: 'Pick a height', key: 'I', uses: ['height'], about: 'Takes a height from the map', hint: 'Click the map to take the height there' },
});
const PRESET_HINTS = {
  box: 'Click one corner, then the one opposite',
  circle: 'Click the middle, move out, click again',
  polygon: 'Click the middle, move out, click again. The wheel adds corners',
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
  const fits = { rise: formed, tread: () => state.form === 'stairs', inset: () => !formed(), edge: () => !formed() };
  const round = () => tool().uses.includes('preset') && ['circle', 'polygon'].includes(state.preset);
  /** With Select there is nothing to set until an outline is. */
  const several = () => state.tool === 'edit' && actions.howMany() > 1;
  const FOR_SEVERAL = ['height', 'sides', 'inset', 'magnet'];
  const toolUses = (name) => (!several() || FOR_SEVERAL.includes(name)) && (fits[name]?.() ?? true) && tool().uses.includes(name) && (name === 'area' || state.tool !== 'edit' || chosen() !== null);
  const uses = (name) => (name === 'radius' ? round() : name === 'corners' ? round() && state.preset === 'polygon' : name === 'aim' ? toolUses('form') && hasArrow(state.form) : toolUses(name));
  /** A part that is only there while the tool has a use for it. */
  const forTool = (name, node) => {
    watch(() => (node.hidden = !uses(name)));
    return node;
  };
  const picker = createVariablePicker({ host, state, actions, sync });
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
    const area = state.tool === 'edit' || state.tool === 'outline' ? chosen() : null;
    const many = area && actions.howMany() > 1;
    for (const node of [copy, bin]) node.hidden = !area;
    name.hidden = !area || many;
    heading.hidden = !name.hidden;
    heading.textContent = many ? `${actions.howMany()} outlines` : state.tool === 'edit' ? 'Nothing selected' : tool().name;
    if (area) {
      if (document.activeElement !== name) name.value = area.name;
      name.placeholder = actions.nameOf(area);
      about.textContent = many ? 'Height, sides and slope go to all of them' : `Outline, ${area.rings.flat().length} points`;
    } else about.textContent = state.tool === 'edit' && !actions.areas() ? 'No outlines yet. Draw one with Outline (2)' : tool().about;
  });

  // --- what it is ------------------------------------------------------------------
  const areaTool = () => tool().uses.includes('inset');
  const edgeNow = () => Object.keys(EDGES).find((key) => (areaTool() ? EDGES[key].inset === state.inset : EDGES[key].fade === state.fade)) ?? null;
  const heights = chips({ watch, id: 'terrain-heights', label: 'Heights on this map', read: () => state.height, write: (height) => change({ height }), items: () => [...new Set([0, ...actions.heights()])].slice(0, 8).map((height) => [height, String(height)]) });
  const edges = tiles({ watch, id: 'terrain-edge', label: 'Edge', low: true, items: Object.entries(EDGES).map(([key, edge]) => [key, edge.name, falloff(key)]), read: edgeNow, write: (key) => change(areaTool() ? { inset: EDGES[key].inset } : { fade: EDGES[key].fade }) });
  const presets = tiles({ watch, id: 'terrain-preset', label: 'Draw it as', low: true, wide: true, columns: 2, items: Object.entries(PRESETS).map(([key, text]) => [key, text, shapeIcon(key)]), read: () => state.preset, write: (preset) => change({ preset }) });
  const tops = tiles({ watch, id: 'terrain-form', label: 'Top', items: TOPS.map(([top, text]) => [top, text, solid({ top })]), read: () => state.form, write: (form) => change({ form }) });
  tops.append(tileSwitch({ watch, id: 'terrain-crown', text: 'Battlements', art: solid({ crown: true }), read: () => state.crown !== null, write: actions.crownArea }));
  const crown = forTool('crown', el('div', { class: 'block' }, Object.entries({ height: 'Raised by', thick: 'Thickness', gap: 'Gap' }).map(([key, label]) =>
    slider({ watch, label, id: `crown-${key}`, read: () => state.crown?.[key] ?? CROWN[key].min, write: (value) => actions.changeCrown({ [key]: value }), ...CROWN[key], step: key === 'height' ? 0.1 : 1, unit: key === 'height' ? '' : 'px', link: picker.forSetting(`crown${key[0].toUpperCase()}${key.slice(1)}`, label) }))));
  watch(() => (crown.hidden = !uses('crown') || !state.crown));
  const aim = button({ id: 'terrain-aim', text: 'Draw which way is up', title: 'Then drag across the outline, from low to high', onClick: actions.aimArea });
  watch(() => {
    aim.classList.toggle('is-on', actions.aiming());
    aim.setAttribute('aria-pressed', String(actions.aiming()));
  });
  const stand = button({ id: 'area-stand', text: 'Stand it on…', line: 'stand', title: 'Then click a face, and it goes on top of it (A)', onClick: actions.placeArea });
  watch(() => {
    const on = actions.placing() === 'stand';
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

  // The colour of the cliffs: worked out from the map, or one of your own.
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
    measure({ key: 'radius', label: 'Radius', ...SIZE, unit: 'px', curve: size, title: 'From the middle to its edge, for the next one' }),
    measure({ key: 'corners', label: 'Corners', variable: null, ...CORNERS, title: 'How many the next polygon has' }),
    measure({ key: 'height', label: 'Height', min: 0, max: MAX_HEIGHT, step: 0.1, title: '1 is 1 in Tabletop Simulator' }),
    watchHidden(block('', note('Heights on this map'), heights), () => !uses('height') || state.tool === 'edit'),
    measure({ key: 'rise', label: 'Rise', min: RISE.min, max: RISE.max, step: 0.1, title: 'How far the top is above the bottom' }),
    measure({ key: 'size', label: 'Size', ...SIZE, unit: 'px', curve: size, title: 'In pixels of the map ( [ and ] )' }),
    measure({ key: 'fade', label: 'Fade', variable: null, min: 0, max: 100, unit: '%', title: 'How much of the brush slopes. 0 leaves a cliff ( { and } )' }),
    forTool('edge', block('Edge', edges)),
    watchHidden(stand, () => !chosen() || !tool().uses.includes('inset') || several()),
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
      button({ id: 'area-clear', text: 'Clear painting', title: 'Takes off everything painted over this outline', onClick: actions.clearPaint })), () => state.tool !== 'edit' || !chosen() || several())),
  ] });
  // An empty body is only a gap.
  watch(() => (card.lastChild.hidden = state.tool === 'edit' && !chosen()));

  // --- light -------------------------------------------------------------------------
  const light = (key) => ({ watch, id: `light-${key}`, read: () => state.light[key], write: (value) => change({ light: { ...state.light, [key]: value } }) });
  const sunRows = el('div', { class: 'block' },
    sunDial(light('angle')),
    slider({ ...light('sun'), label: 'Sun height', min: 10, max: 80, unit: '°', title: 'A low sun throws long shadows.' }),
    slider({ ...light('strength'), label: 'Shadows', min: 0, max: 100, unit: '%' }),
    slider({ ...light('crevice'), label: 'Dark corners', min: 0, max: 100, unit: '%', title: 'Darkens the foot of cliffs and narrow gaps.' }));
  watch(() => (sunRows.hidden = !state.light.on));
  const lightPanel = box({ place: 'panel', id: 'light-panel', title: 'Light', onClose: () => showLight(false), inside: [
    toggle({ ...light('on'), label: 'Sun and shadows' }),
    sunRows,
    apart(block('Show heights on the map', chips({ watch, id: 'terrain-overlay', label: 'Show heights on the map', items: OVERLAYS, read: () => state.overlay, write: (overlay) => change({ overlay }) }))),
    watchHidden(slider({ watch, label: 'How strong', id: 'terrain-opacity', read: () => state.opacity, write: (opacity) => change({ opacity }), min: 0, max: 100, unit: '%' }), () => state.overlay === 'off'),
    toggle({ watch, id: 'terrain-raised', label: 'Raise the map', title: 'Hold F to see it flat for a moment', read: () => state.raised, write: (raised) => change({ raised }) }),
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
export function hintFor(state, area, { many = 0, placing = null } = {}) {
  const tool = TOOLS[state.tool];
  if (tool.uses.includes('preset') && PRESET_HINTS[state.preset]) return [tool.name, PRESET_HINTS[state.preset]];
  if (placing === 'match') return ['Same height', 'Click the outline to take the height of. Esc stops'];
  if (placing) return ['Stand it on', 'Click the face it should stand on. Esc stops'];
  if (state.tool === 'edit' && many > 1) return [tool.name, 'Drag one and they all move. Shift and a click adds one or takes it out'];
  if (state.tool === 'edit' && area) return [tool.name, 'Drag its points or its arrow. Press on a line to add a point'];
  return [tool.name, tool.hint];
}

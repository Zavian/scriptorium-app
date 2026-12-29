/**
 * panel.js -- the floating panel of the Terrain tab (CLAUDE.md decision 60). Laid out
 * after Parallax Pro's, which is what was asked for: tools, brush edge, height, size and
 * fade in one narrow column over the map, nothing further than one click away.
 *
 * Built once and then only told what changed, so a slider is never replaced under the
 * hand that is dragging it.
 */

import { el } from '../ui/dom.js';
import { MODEL_LIMITS, SIDES } from '../diorama/model/surface.js';
import { MAX_COLOUR_TOLERANCE } from '../diorama/detect/region.js';
import { closePicker, createColourField, isPickerOpenFor, opaqueHex } from '../ui/colour-picker.js';
import { DETAIL } from './model.js';
import { numberBox } from './number-box.js';
import { createVariableList, createVariablePicker } from './variable-picker.js';
import { INSET_MAX, INWARD, SIZE } from './variables.js';
import { CORNERS, CROWN, FORMS, RISE, TREAD, PRESETS, hasArrow } from './shapes.js';
import { MAX_HEIGHT } from './field.js';

/** Which controls each tool uses. `edge` is Soft, Standard, Hard. */
export const TOOLS = Object.freeze({
  edit: { name: 'Edit outlines', key: 'V', uses: ['area', 'magnet', 'height', 'inset', 'inward', 'form', 'rise', 'tread', 'crown', 'sides'], hint: 'Click a filled outline. Drag its points, press on a line to add one, Delete takes one out.' },
  round: { name: 'Round brush', key: 'B', uses: ['edge', 'height', 'size', 'fade', 'sides'], hint: 'Drag to paint this height.' },
  square: { name: 'Square brush', key: 'S', uses: ['edge', 'height', 'size', 'fade', 'sides'], hint: 'Drag to paint this height. Good for buildings.' },
  erase: { name: 'Eraser', key: 'X', uses: ['edge', 'size', 'fade'], hint: 'Rub off painting, so the outlines under it show their own height again.' },
  outline: { name: 'Outline and fill', key: 'P', uses: ['preset', 'area', 'magnet', 'height', 'inset', 'sides'], hint: 'Click round an area, then press Enter.' },
  detect: { name: 'Detect and fill', key: 'D', uses: ['edge', 'height', 'inset', 'sides', 'tolerance'], hint: 'Click a patch of one colour, like water or a roof, to fill it.' },
  slope: { name: 'Slope', key: 'R', uses: ['edge', 'size', 'fade', 'sides'], hint: 'Drag from low ground to high ground. It joins the two.' },
  smooth: { name: 'Smooth', key: 'E', uses: ['size', 'fade'], hint: 'Rub to even out steps and bumps.' },
  sides: { name: 'Change sides', key: 'C', uses: ['sides', 'size'], hint: 'Rub over any cliff to make it rock, stone blocks or plain. Heights stay as they are.' },
  pick: { name: 'Pick a height', key: 'I', uses: ['height'], hint: 'Click the map to take the height there.' },
});

const SHAPES = {
  edit: '<path d="M6 3.5 18.5 12l-5.7 1.2L10.5 19z"/>',
  round: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2.5"/>',
  square: '<rect x="4.5" y="4.5" width="15" height="15"/><rect x="9.5" y="9.5" width="5" height="5"/>',
  erase: '<path d="M4 15.5 13.5 5l6 5.5L10.5 20H7.5z"/><path d="M8.5 10.5l6 5.5M13 20h7"/>',
  outline: '<path d="M5 9.5 11 4.5l8 5-2.5 9.5H7z"/><circle cx="5" cy="9.5" r="1.6"/><circle cx="11" cy="4.5" r="1.6"/><circle cx="19" cy="9.5" r="1.6"/><circle cx="16.5" cy="19" r="1.6"/><circle cx="7" cy="19" r="1.6"/>',
  detect: '<path d="M4.5 19.5 14 10"/><path d="M17 3.5v4M15 5.5h4M19.5 11v3M18 12.5h3M9.5 4v3M8 5.5h3"/>',
  slope: '<path d="M3.5 18.5h5l7-10h5"/><path d="M3.5 21.5h17"/>',
  smooth: '<path d="M3 15c3 0 3.5-7 7-7s3.5 7 6 7 2.5-2 5-2"/><path d="M3 19.5h18"/>',
  sides: '<path d="M3.5 5.5h17v13h-17zM3.5 12h17M9 5.5V12M15.5 5.5V12M12 12v6.5M6.5 12v6.5M17.5 12v6.5"/>',
  pick: '<circle cx="12" cy="12" r="4.5"/><path d="M12 3v4.5M12 16.5V21M3 12h4.5M16.5 12H21"/>',
};

const PRESET_SHAPES = {
  free: SHAPES.outline,
  box: '<rect x="4" y="6" width="16" height="12"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  polygon: '<path d="M7.7 4.5h8.6L20.5 12l-4.200 7.5H7.7L3.5 12z"/>',
};
const PRESET_HINTS = {
  box: 'Click one corner, then the one opposite.',
  circle: 'Click the middle, move out, click again. Two clicks on one spot make the same size again.',
  polygon: 'Click the middle, move to size and turn it, click again. The wheel adds and removes corners.',
};

export const EDGES = Object.freeze({ soft: { name: 'Soft', fade: 100, inset: 200 }, standard: { name: 'Standard', fade: 40, inset: 60 }, hard: { name: 'Hard', fade: 0, inset: 0 } });
export const OVERLAYS = Object.freeze([['both', 'Colours and numbers'], ['numbers', 'Numbers'], ['colours', 'Colours'], ['off', 'Off']]);

export function createPanel({ host, state, change, actions }) {
  const sync = [];
  const watch = (fn) => {
    sync.push(fn);
    fn();
  };
  /** A ramp or a roof has slopes of its own, so Slope and the edge are not asked. */
  const formed = () => TOOLS[state.tool].uses.includes('form') && state.form !== 'flat';
  const fits = { rise: formed, tread: () => state.form === 'stairs', inset: () => !formed(), edge: () => !formed() };
  /** With Edit outlines there is nothing to set until one is selected. */
  const round = () => TOOLS[state.tool].uses.includes('preset') && ['circle', 'polygon'].includes(state.preset);
  const uses = (name) => (name === 'radius' ? round() : name === 'corners' ? round() && state.preset === 'polygon' : name === 'aim' ? toolUses('form') && hasArrow(state.form) : toolUses(name));
  const toolUses = (name) => (fits[name]?.() ?? true) && TOOLS[state.tool].uses.includes(name) && (name === 'area' || name === 'magnet' || state.tool !== 'edit' || actions.selectedArea() !== null);
  /** A row that is only there while the tool has a use for it. */
  const forTool = (name, node) => {
    watch(() => (node.hidden = !uses(name)));
    return node;
  };

  const picker = createVariablePicker({ state, actions, watch });

  /** A name, a slider and its number: the same row for everything measured. */
  function slider({ label, id, read, write, min, max, step = 1, suffix = '', curve = null, title = '', variable = null }) {
    const to = curve?.to ?? ((value) => value);
    const from = curve?.from ?? ((value) => value);
    const range = el('input', { type: 'range', id, title, 'aria-label': label, min: curve ? 0 : min, max: curve ? 1000 : max, step: curve ? 1 : step, on: { input: () => write(from(Number(range.value))) } });
    const number = numberBox({ id: `${id}-number`, 'aria-label': `${label}, as a number`, read, write, min, max, step });
    watch(() => {
      range.value = to(read());
      number.update();
      range.style.setProperty('--at', `${((range.value - range.min) / (range.max - range.min)) * 100}%`);
    });
    const link = variable && picker.forSetting(variable, label);
    return el('div', { class: 'tp-row' }, el('span', { class: 'tp-label', text: label }), range, el('span', { class: 'tp-number' }, link?.button ?? '', number.box, suffix && el('span', { text: suffix })), link?.name ?? '');
  }

  function segments(items, { read, write, idFor, label }) {
    const group = el('div', { class: 'tp-segments', role: 'group', 'aria-label': label });
    for (const [value, text, ornament] of items) {
      const button = el('button', { type: 'button', id: idFor(value), on: { click: () => write(value) } }, ornament, text);
      watch(() => {
        const on = read() === value;
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
      });
      group.append(button);
    }
    return group;
  }

  function toggle(label, id, read, write) {
    const box = el('input', { type: 'checkbox', role: 'switch', id, on: { change: () => write(box.checked) } });
    watch(() => (box.checked = read()));
    return el('label', { class: 'tp-switch' }, el('span', { text: label }), box);
  }

  const areaTool = () => TOOLS[state.tool].uses.includes('inset');
  const edgeNow = () => Object.keys(EDGES).find((key) => (areaTool() ? EDGES[key].inset === state.inset : EDGES[key].fade === state.fade)) ?? null;
  const heading = (text, side) => el('h3', {}, el('span', { text }), side);

  // --- Sculpt -----------------------------------------------------------------
  const toolName = el('span', { class: 'tp-now' });
  const toolHint = el('p', { class: 'tp-hint' });
  watch(() => {
    toolName.textContent = TOOLS[state.tool].name;
    toolHint.textContent = (TOOLS[state.tool].uses.includes('preset') && PRESET_HINTS[state.preset]) || TOOLS[state.tool].hint;
  });
  const tools = el('div', { class: 'tp-tools', role: 'group', 'aria-label': 'Tool' });
  for (const [id, { name, key }] of Object.entries(TOOLS)) {
    const button = el('button', { type: 'button', id: `tool-${id}`, title: `${name} (${key})`, 'aria-label': name, html: `<svg viewBox="0 0 24 24" aria-hidden="true">${SHAPES[id]}</svg>`, on: { click: () => change({ tool: id }) } });
    watch(() => {
      button.classList.toggle('is-on', state.tool === id);
      button.setAttribute('aria-pressed', String(state.tool === id));
    });
    tools.append(button);
  }
  const quick = el('div', { class: 'tp-quick', role: 'group', 'aria-label': 'Heights' });
  for (const value of [0, 1, 2, 3, 4, 6, 8, 10]) {
    const button = el('button', { type: 'button', text: String(value), on: { click: () => change({ height: value }) } });
    watch(() => button.classList.toggle('is-on', state.height === value));
    quick.append(button);
  }
  const overlay = el('select', { id: 'terrain-overlay', on: { change: () => change({ overlay: overlay.value }) } }, OVERLAYS.map(([value, text]) => el('option', { value, text })));
  watch(() => (overlay.value = state.overlay));
  const magnet = el('select', { id: 'terrain-magnet', title: 'What points and outlines snap to (M). Hold Ctrl to place one freely.', on: { change: () => change({ magnet: Number(magnet.value) || magnet.value }) } });
  let listed = null;
  watch(() => {
    // One that was chosen stays on the list when its last ledge goes.
    const heights = [...new Set([...actions.levels(), ...(typeof state.magnet === 'number' ? [state.magnet] : [])])].sort((a, b) => a - b);
    if (listed !== heights.join()) {
      listed = heights.join();
      magnet.replaceChildren(...[['any', 'Nearest ledge or line'], ...heights.map((height) => [height, `Only ledges at ${height}`]), ['off', 'Nothing']].map(([value, text]) => el('option', { value, text })));
    }
    magnet.value = state.magnet;
  });
  const sides = el('select', { id: 'terrain-sides', title: 'What the cliffs are made of', on: { change: () => change({ sides: sides.value }) } }, SIDES.map(([value, text]) => el('option', { value, text })));
  watch(() => (sides.value = state.sides));
  const sidesRow = forTool('sides', el('label', { class: 'tp-row is-wide' }, el('span', { class: 'tp-label', text: 'Sides' }), sides));
  const form = el('select', { id: 'terrain-form', title: 'What the outline is on top', on: { change: () => change({ form: form.value }) } }, FORMS.map(([value, text]) => el('option', { value, text })));
  watch(() => {
    form.value = state.form;
  });
  const formRow = forTool('form', el('label', { class: 'tp-row is-wide' }, el('span', { class: 'tp-label', text: 'Shape' }), form));
  const aim = el('button', { type: 'button', class: 'button', id: 'terrain-aim', text: 'Draw which way is up', title: 'Then drag across the outline, from low to high', on: { click: actions.aimArea } });
  watch(() => aim.setAttribute('aria-pressed', String(actions.aiming())));
  const stepCount = el('p', { class: 'tp-hint', id: 'terrain-steps' });
  watch(() => {
    const steps = actions.steps();
    stepCount.hidden = !steps || !uses('tread');
    if (steps) stepCount.textContent = `${steps} ${steps === 1 ? 'step' : 'steps'}, each ${Number((state.rise / (steps + 1)).toFixed(2))} high.`;
  });
  const crownRows = el('div', { class: 'tp-crown' }, Object.entries({ height: 'Raised by', thick: 'Thickness', gap: 'Gap' }).map(([key, label]) =>
    slider({ label, id: `crown-${key}`, read: () => state.crown?.[key] ?? CROWN[key].min, write: (value) => actions.changeCrown({ [key]: value }), ...CROWN[key], step: key === 'height' ? 0.1 : 1, variable: `crown${key[0].toUpperCase()}${key.slice(1)}` })));
  watch(() => (crownRows.hidden = !state.crown));
  const crownBlock = forTool('crown', el('div', {}, toggle('Battlements', 'terrain-crown', () => state.crown !== null, actions.crownArea), crownRows));
  // The colour of the cliffs: worked out from the map, or one of your own.
  let ownTint = '#8a7a66';
  const tint = el('select', { id: 'terrain-tint', title: 'Automatic takes it from the top of the cliff', on: { change: () => change({ tint: tint.value === 'own' ? ownTint : null }) } }, el('option', { value: 'auto', text: 'Automatic' }), el('option', { value: 'own', text: 'My own' }));
  const own = createColourField({ value: ownTint, allowAlpha: false, title: 'The colour of the cliffs', onChange: (value) => change({ tint: opaqueHex(value) }) });
  own.element.id = 'terrain-tint-own';
  const tintRow = forTool('sides', el('div', { class: 'tp-row is-wide' }, el('label', { class: 'tp-label', for: 'terrain-tint', text: 'Colour' }), tint, own.element));
  watch(() => {
    if (state.tint) ownTint = state.tint;
    tint.value = state.tint ? 'own' : 'auto';
    own.element.hidden = !state.tint;
    if (isPickerOpenFor(own.element)) {
      if (!state.tint || !uses('sides')) closePicker();
    } else own.setValue(ownTint);
  });
  const magnetRow = forTool('magnet', el('label', { class: 'tp-row is-wide' }, el('span', { class: 'tp-label', text: 'Snap to' }), magnet));
  const opacity = slider({ label: 'Opacity', id: 'terrain-opacity', read: () => state.opacity, write: (value) => change({ opacity: value }), min: 0, max: 100, suffix: '%' });
  watch(() => (opacity.hidden = state.overlay === 'off'));
  const undo = el('button', { type: 'button', class: 'button', id: 'terrain-undo', text: 'Undo', title: 'Undo (Ctrl+Z)', on: { click: actions.undo } });
  const reset = el('button', { type: 'button', class: 'button', id: 'terrain-reset', text: 'Flatten all', title: 'Put the whole map back to 0. You can undo it.', on: { click: actions.flatten } });
  watch(() => {
    undo.disabled = !actions.canUndo();
    reset.disabled = !actions.hasTerrain();
  });
  const log = { to: (value) => (Math.log(value / SIZE.min) / Math.log(SIZE.max / SIZE.min)) * 1000, from: (at) => Math.round(SIZE.min * (SIZE.max / SIZE.min) ** (at / 1000)) };

  const areaText = el('span', {});
  const areaButtons = el('div', { class: 'tp-pair is-grid' },
    el('button', { type: 'button', class: 'button', id: 'area-duplicate', text: 'Duplicate', title: 'The same outline again, 1 higher, for the next level of a cliff (Ctrl+D)', on: { click: actions.duplicateArea } }),
    el('button', { type: 'button', class: 'button', id: 'area-raise', text: 'Bring to top', title: 'Over the outlines and painting that cover it', on: { click: actions.raiseArea } }),
    el('button', { type: 'button', class: 'button', id: 'area-clear', text: 'Clear painting', title: 'Takes off everything painted over this outline', on: { click: actions.clearPaint } }),
    el('button', { type: 'button', class: 'button', id: 'area-delete', text: 'Delete', title: 'Delete this outline (Delete)', on: { click: actions.deleteArea } }),
  );
  const areaBlock = el('div', { class: 'tp-stack', id: 'terrain-area' }, el('p', { class: 'tp-hint' }, areaText), areaButtons);
  watch(() => {
    const [count, chosen] = [actions.areas(), actions.selectedArea()];
    areaBlock.hidden = !uses('area') || (state.tool !== 'edit' && !chosen);
    areaButtons.hidden = !chosen;
    areaText.textContent = chosen
      ? `Selected: ${chosen.rings.flat().length} points. The settings below change this outline.`
      : count ? `${count} filled outline${count === 1 ? '' : 's'} on this map.` : 'No outlines yet. Draw one with Outline and fill (P).';
  });
  const measures = (node) => {
    watch(() => (node.hidden = !['height', 'size'].some(uses)));
    return node;
  };

  const sculpt = [
    el('section', {},
      heading('Tool', toolName),
      tools,
      forTool('edge', segments(Object.entries(EDGES).map(([key, { name }]) => [key, name, el('i', { class: `tp-dot is-${key}`, 'aria-hidden': 'true' })]), {
        read: edgeNow, write: (key) => change(areaTool() ? { inset: EDGES[key].inset } : { fade: EDGES[key].fade }), idFor: (key) => `edge-${key}`, label: 'Edge' })),
      forTool('preset', el('div', { class: 'tp-presets' }, segments(Object.entries(PRESETS).map(([key, name]) => [key, name, el('span', { class: 'tp-preset', html: `<svg viewBox="0 0 24 24" aria-hidden="true">${PRESET_SHAPES[key]}</svg>` })]), {
        read: () => state.preset, write: (preset) => change({ preset }), idFor: (key) => `preset-${key}`, label: 'Draw it as' }))),
      toolHint,
      forTool('radius', slider({ label: 'Radius', id: 'terrain-radius', read: () => state.radius, write: (value) => change({ radius: value }), ...SIZE, suffix: 'px', curve: log, variable: 'radius', title: 'From the middle to its edge, for the next one' })),
      forTool('corners', slider({ label: 'Corners', id: 'terrain-corners', read: () => state.corners, write: (value) => change({ corners: value }), ...CORNERS, title: 'How many the next polygon has' })),
      magnetRow,
      areaBlock,
    ),
    measures(el('section', {},
      heading('Height and brush', el('span', { class: 'tp-aside', text: '1 = 1 in TTS' })),
      forTool('height', slider({ label: 'Height', id: 'terrain-height', read: () => state.height, write: (value) => change({ height: value }), min: 0, max: MAX_HEIGHT, step: 0.1, variable: 'height' })),
      forTool('height', quick),
      forTool('size', slider({ label: 'Size', id: 'terrain-size', read: () => state.size, write: (value) => change({ size: value }), ...SIZE, suffix: 'px', curve: log, variable: 'size', title: 'In pixels of the map ( [ and ] )' })),
      forTool('fade', slider({ label: 'Fade', id: 'terrain-fade', read: () => state.fade, write: (value) => change({ fade: value }), min: 0, max: 100, suffix: '%', title: 'How much of the brush slopes. 0 leaves a cliff.' })),
      forTool('inset', slider({ label: 'Slope', id: 'terrain-inset', read: () => state.inset, write: (value) => change({ inset: value }), min: 0, max: INSET_MAX, suffix: 'px', variable: 'inset', title: 'How far in from the edge it slopes. 0 leaves a cliff.' })),
      forTool('inward', slider({ label: 'Step in', id: 'terrain-inward', read: () => state.inward, write: (value) => change({ inward: value }), ...INWARD, step: 0.1, variable: 'inward', title: 'How far its whole edge is pulled in, in TTS units. 0 is as it was drawn.' })),
      formRow,
      forTool('aim', aim),
      forTool('rise', slider({ label: 'Rise', id: 'terrain-rise', read: () => state.rise, write: (value) => change({ rise: value }), min: RISE.min, max: RISE.max, step: 0.1, variable: 'rise', title: 'How far the top is above the bottom' })),
      forTool('tread', el('div', {}, slider({ label: 'Step depth', id: 'terrain-tread', read: () => state.tread, write: (value) => change({ tread: value }), min: TREAD.min, max: TREAD.max, variable: 'tread', title: 'How deep each step is, in map pixels' }), stepCount)),
      crownBlock,
      sidesRow,
      tintRow,
      forTool('tolerance', slider({ label: 'Colours', id: 'terrain-tolerance', read: () => state.tolerance, write: (value) => change({ tolerance: value }), min: 1, max: MAX_COLOUR_TOLERANCE, title: 'How different a colour may be and still count as the same patch' })),
    )),
    el('section', {},
      heading('View'),
      toggle('Raise the map', 'terrain-raised', () => state.raised, (raised) => change({ raised })),
      el('div', { class: 'tp-row is-wide' }, el('span', { class: 'tp-label', text: 'Overlay' }), overlay),
      opacity,
    ),
    el('section', { class: 'tp-pair' }, undo, reset),
    el('p', { class: 'tp-hint' }, keys('Alt'), ' and a right drag sizes the brush', el('br'), keys('Shift'), ' paints 0, hold ', keys('F'), ' to see it flat'),
  ];

  // --- Light ------------------------------------------------------------------
  const light = (key, value) => change({ light: { ...state.light, [key]: value } });
  const lightRow = (label, key, min, max, suffix, title) => slider({ label, id: `light-${key}`, read: () => state.light[key], write: (value) => light(key, value), min, max, suffix, title });
  const lightRows = el('div', { class: 'tp-stack' },
    lightRow('Direction', 'angle', 0, 359, '°', 'Which way shadows fall. 0 is right, 90 is down.'),
    lightRow('Sun height', 'sun', 10, 80, '°', 'A low sun throws long shadows.'),
    lightRow('Shadows', 'strength', 0, 100, '%'),
    lightRow('Corners', 'crevice', 0, 100, '%', 'Darkens the foot of cliffs and narrow gaps.'),
  );
  watch(() => (lightRows.hidden = !state.light.on));
  const lights = [
    el('section', {}, toggle('Sun and shadows', 'light-on', () => state.light.on, (on) => light('on', on)), lightRows),
    el('p', { class: 'tp-hint', text: 'What you see here is painted into the saved model. If the map already has its own shadows, match their direction.' }),
  ];

  // --- Model ------------------------------------------------------------------
  const model = (key, value) => change({ model: { ...state.model, [key]: value } });
  const size = el('p', { class: 'tp-hint' });
  watch(() => (size.textContent = actions.describeSize()));
  const models = [
    el('section', {},
      slider({ label: 'Width', id: 'terrain-width', read: () => state.model.width, write: (value) => model('width', value), min: MODEL_LIMITS.minWidth, max: 200, title: 'How wide the map is in TTS units' }),
      slider({ label: 'Height ×', id: 'terrain-scale', read: () => state.model.heightScale, write: (value) => model('heightScale', value), min: 0.1, max: 5, step: 0.1, title: 'Makes all of it taller or flatter' }),
      slider({ label: 'Points', id: 'terrain-points', read: () => state.points, write: (value) => change({ points: value }), min: DETAIL.min, max: DETAIL.max, step: 500, title: 'More points follow your edges more closely. TTS advises under 25,000.' }),
      size,
    ),
    el('section', { class: 'tp-pair' }, el('button', { type: 'button', class: 'button', id: 'terrain-see-model', text: 'Check the model', title: 'Look round exactly what is saved (4)', on: { click: actions.seeModel } })),
    el('p', { class: 'tp-hint', text: 'Saves one .glb with the map, light and rock inside. In TTS, lock it and tick Non-Convex, or minis float beside the cliffs. Width sets how big it arrives.' }),
  ];

  // --- the frame --------------------------------------------------------------
  const tabs = [['sculpt', 'Sculpt', sculpt], ['light', 'Light', lights], ['variables', 'Variables', createVariableList({ actions, watch })], ['model', 'Model', models]];
  const show = (id) => {
    for (const [key] of tabs) {
      const on = key === id;
      panel.querySelector(`#tab-${key}`).setAttribute('aria-selected', String(on));
      panel.querySelector(`#pane-${key}`).hidden = !on;
    }
  };
  const under = el('span', { class: 'tp-under', id: 'terrain-under', text: '' });
  const save = el('button', { type: 'button', class: 'button is-primary', id: 'terrain-save', text: 'Save 3D model', on: { click: actions.saveModel } });
  const bar = el('div', { class: 'tp-tabs', role: 'tablist' }, tabs.map(([id, text]) => el('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `pane-${id}`, text, on: { click: () => show(id) } })));
  const panel = el('aside', { class: 'terrain-panel', id: 'terrain-panel', 'aria-label': 'Terrain tools' },
    bar,
    tabs.map(([id, , content]) => el('div', { class: 'tp-pane', id: `pane-${id}`, role: 'tabpanel', 'aria-labelledby': `tab-${id}` }, content)),
    el('div', { class: 'tp-foot' }, under, save),
  );
  host.append(panel);
  show('sculpt');

  function update() {
    for (const fn of sync) fn();
  }

  return {
    element: panel,
    update,
    setUnder: (height) => (under.textContent = height === null ? '' : `Height here: ${height.toFixed(1)}`),
    setSaving: (on) => {
      save.disabled = on;
      save.textContent = on ? 'Saving…' : 'Save 3D model';
    },
  };
}

const keys = (text) => el('kbd', { text });

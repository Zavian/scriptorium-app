/**
 * shape-inspector.js -- the card at the left: the settings of the tool in use, or of the
 * selected layers, or of the whole map when nothing is selected.
 *
 * Built once from ui/parts.js and told what changed, so nothing is replaced under a hand.
 * The settings that are hard to picture have a picture, drawn from their value
 * (param-diagrams.js): the last one touched shows its own at the top of the card.
 */

import { el } from '../../ui/dom.js';
import { drawn } from '../../ui/drawn.js';
import { box, body, button, choice, note, part, slider, smallButton, tile, toggle } from '../../ui/parts.js';
import { SHADOW_DIRECTIONS, SHADOW_LIMITS } from '../export/shadows.js';
import { CLIMBS, normaliseSurface, SIDES, SURFACE_LIMITS, TOPS } from '../model/surface.js';
import { TERRACE_LIMITS } from '../model/terraces.js';
import { DIAGRAMS } from './param-diagrams.js';
import { BORDER_LIMITS, allVertices } from '../model/shape.js';
import { createColourField, opaqueHex } from '../../ui/colour-picker.js';

/** What Solid starts at: an earth brown, the commonest cliff colour on a battlemap. */
const DEFAULT_BORDER_COLOUR = '#6b5a45';
const GROUND = 'ground';

/** What each setting does, under its picture. The numbers were measured: decisions 26, 27 and 32. */
const EXPLAINED = {
  'detect-snap-tolerance': 'Points jump to a line this close. Black ink wins over soft colour changes. Hold Ctrl for no snapping.',
  'detect-lasso-slack': 'How far your stroke may be from the real edge, as a part of its size.',
  'detect-refine-tolerance': 'Pulls the edge that was found onto drawn lines.',
  'detect-colour-tolerance': 'For clicking. Low on flat art, high where there is texture.',
  'detect-vertex-budget': 'Fewer is easier to change, more follows the edge closer.',
  'export-bleed': 'How far a layer reaches under the one beside it, so no gap shows.',
  'export-sample-inset': 'How far inside the edge the colour of the sides is taken from.',
};

/** The picture of whichever of these settings was touched last. */
export function explainer({ watch, first, read }) {
  let shown = first;
  const picture = el('div', { class: 'explain-picture' });
  const words = note();
  const paint = () => {
    const html = DIAGRAMS[shown](read(shown));
    if (picture.innerHTML !== html) picture.innerHTML = html;
    words.textContent = EXPLAINED[shown];
  };
  watch(paint);
  return {
    element: el('div', { class: 'explain' }, picture, words),
    on(node, id) {
      const show = () => { shown = id; paint(); };
      node.addEventListener('pointerenter', show);
      node.addEventListener('focusin', show);
      return node;
    },
  };
}

export function createShapeInspector({
  host, sync, store, getSource, getToolMode,
  isDrawingHole = () => false,
  getExportSettings, setExportSettings, getDetectSettings, setDetectSettings,
  getTerracePlan, onMakeTerraces, onOpenModel, onDuplicate, onDrawHole, onCloseShape, canClose,
  cutCandidate, onCutHole, describeHoles, onPickParent, pickingParentFor, onSitsOnRefused,
}) {
  const { watch } = sync;
  const shape = () => store.selectedShape;
  const ids = () => (store.selectedShapeIds.length ? store.selectedShapeIds : shape() ? [shape().id] : []);
  const chosen = () => ids().map((id) => store.shapeById(id)).filter(Boolean);
  const many = () => ids().length > 1;
  const mode = () => (getToolMode() === 'draw' || getToolMode() === 'detect' ? getToolMode() : shape() ? 'layer' : 'map');
  const when = (is, ...inside) => part({ watch, when: () => mode() === is }, ...inside);

  /** One undo step for a whole drag of a slider. */
  const oneStep = (label, set) => {
    let open = false;
    return {
      write(value) {
        if (!open) store.begin(label);
        open = true;
        set(value);
      },
      done() {
        if (open) store.end();
        open = false;
      },
    };
  };
  const layerSlider = (label, set, options) => slider({ watch, min: 0, ...options, ...oneStep(label, set) });

  // --- the tools -----------------------------------------------------------------

  const detectSlider = (help, label, id, key, min, max, unit = '') =>
    help.on(slider({ watch, label, id, min, max, unit, read: () => getDetectSettings()[key], write: (value) => setDetectSettings({ [key]: value }) }), id);
  const detectValue = (id) => {
    const { snapTolerance, lassoSlackPercent, refineTolerance, colourTolerance, vertexBudget } = getDetectSettings();
    return { 'detect-snap-tolerance': snapTolerance, 'detect-lasso-slack': lassoSlackPercent, 'detect-refine-tolerance': refineTolerance, 'detect-colour-tolerance': colourTolerance, 'detect-vertex-budget': vertexBudget }[id];
  };

  const drawHelp = explainer({ watch, first: 'detect-snap-tolerance', read: detectValue });
  const closeButton = button({ id: 'tool-close-shape', text: 'Close the shape', main: true, onClick: onCloseShape });
  watch(() => (closeButton.disabled = !canClose()));
  const drawing = when('draw', drawHelp.element, detectSlider(drawHelp, 'Snap to lines', 'detect-snap-tolerance', 'snapTolerance', 0, 40, 'px'), closeButton);

  const detectHelp = explainer({ watch, first: 'detect-lasso-slack', read: detectValue });
  const detecting = when('detect',
    detectHelp.element,
    detectSlider(detectHelp, 'Slack', 'detect-lasso-slack', 'lassoSlackPercent', 1, 25, '%'),
    detectSlider(detectHelp, 'Snap to lines', 'detect-refine-tolerance', 'refineTolerance', 0, 40, 'px'),
    detectSlider(detectHelp, 'Colours', 'detect-colour-tolerance', 'colourTolerance', 2, 120),
    detectSlider(detectHelp, 'Points', 'detect-vertex-budget', 'vertexBudget', 12, 2000),
    toggle({ watch, label: 'Keep all but what I click', id: 'detect-invert', title: 'Click the water, get the island. A rough stroke does not need it.', read: () => getDetectSettings().invert, write: (invert) => setDetectSettings({ invert }) }));

  // --- the map as a whole ----------------------------------------------------------

  const setShadows = (patch) => setExportSettings({ shadows: { ...getExportSettings().shadows, ...patch } });
  const shadowSlider = (label, key, unit) => slider({ watch, label, id: `shadows-${key}`, min: 0, max: SHADOW_LIMITS[key], unit, read: () => getExportSettings().shadows[key], write: (value) => setShadows({ [key]: value }) });
  const wholeMap = when('map',
    toggle({ watch, label: 'Paint shadows in', id: 'shadows-on', title: 'Taller layers darken the lower ones beside them, here and in what you export.', read: () => getExportSettings().shadows.on, write: (on) => setShadows({ on }) }),
    part({ watch, when: () => getExportSettings().shadows.on },
      shadowSlider('Strength', 'strength', '%'),
      choice({ watch, label: 'Fall', id: 'shadows-angle', title: 'Match the shadows already on the map', items: SHADOW_DIRECTIONS, read: () => getExportSettings().shadows.angle, write: (angle) => setShadows({ angle: Number(angle) }) }),
      shadowSlider('Length', 'length', 'px'),
      shadowSlider('Softness', 'softness', 'px')));

  // --- the selected layers ------------------------------------------------------------

  const border = () => shape()?.border ?? { width: 0, colour: null };
  const setBorder = (patch, label = 'set side border') => store.setBorder(ids(), patch, label);
  const colourStep = oneStep('side border colour', (colour) => setBorder({ colour }, 'side border colour'));
  const borderColour = createColourField({
    value: DEFAULT_BORDER_COLOUR, allowAlpha: false, title: 'Colour of the sides',
    onChange: (value, live) => {
      colourStep.write(opaqueHex(value));
      if (!live) colourStep.done();
    },
    onClose: () => colourStep.done(),
  });
  borderColour.element.id = 'shape-border-colour';
  watch(() => border().colour && borderColour.setValue(border().colour));
  const borderNote = note('', { id: 'shape-border-note' });
  watch(() => {
    const mixed = chosen().some(({ border: other }) => (other?.width ?? 0) !== border().width || (other?.colour ?? null) !== (border().colour ?? null));
    borderNote.textContent = mixed ? 'These layers have different borders. A change here sets it on all of them.' : '';
    borderNote.hidden = !mixed;
  });

  /** Names repeat, so a name that does also says which one it is from the bottom. */
  const parents = () => {
    const shapes = store.shapes;
    const label = ({ id, name }) => (shapes.filter((other) => other.name === name).length > 1 ? `${name} (#${store.indexOf(id) + 1})` : name);
    return [[GROUND, 'The ground'], ...[...shapes].reverse().filter(({ id }) => id !== shape()?.id).map((one) => [one.id, label(one)])];
  };
  const sitsOn = choice({ watch, label: 'Sits on', id: 'shape-sits-on', title: 'What it stands on in TTS', items: parents, read: () => shape()?.sitsOn ?? GROUND, write: (id) => {
    const result = store.setSitsOn(shape().id, id === GROUND ? null : id, 'set sits on');
    if (!result.ok) onSitsOnRefused(result.reason);
    sync.update();
  } });
  const pick = smallButton({ icon: 'height', label: 'Pick', title: 'Then click the layer it stands on, on the map or in the stack', id: 'shape-sits-on-pick', onClick: () => onPickParent(pickingParentFor() === shape().id ? null : shape().id) });
  watch(() => pick.classList.toggle('is-on', Boolean(shape()) && pickingParentFor() === shape().id));
  sitsOn.append(pick);

  const layerHeight = layerSlider('set height', (height) => ids().forEach((id) => store.updateShape(id, { height })), { label: 'Height', id: 'shape-height', title: 'Its thickness in TTS: 1 here is 1 there', max: 5, limit: 999, step: 0.1, read: () => shape()?.height ?? 0 });

  let beside = null;
  const showBeside = (id) => {
    beside = beside === id ? null : id;
    sync.update();
  };
  const opens = (id, text, icon, props) => {
    const node = tile({ text, art: drawn(icon), onClick: () => showBeside(id), ...props });
    watch(() => node.classList.toggle('is-on', beside === id));
    return node;
  };
  const single = () => Boolean(shape()) && !many();
  const cutButton = button({ id: 'hole-cut-layer', onClick: () => onCutHole(cutCandidate()), text: ' ' });
  watch(() => {
    const candidate = cutCandidate();
    cutButton.hidden = !candidate;
    if (!candidate) return;
    cutButton.querySelector('span').textContent = `Cut “${candidate.inner.name}” out`;
    cutButton.title = `Makes a hole of it in “${candidate.outer.name}”. Both layers are kept.`;
  });

  const layer = when('layer',
    layerHeight,
    el('div', { class: 'part side-border-block' },
      layerSlider('set side border', (width) => setBorder({ width }), { label: 'Side border', id: 'shape-border-width', title: 'One even colour round the edge, so the sides are smooth in TTS', unit: 'px', max: BORDER_LIMITS.maxWidth, read: () => border().width }),
      part({ watch, when: () => border().width > 0 },
        choice({ watch, label: 'Colour', id: 'shape-border-mode', items: [['smooth', 'From the edge'], ['solid', 'One colour']], read: () => (border().colour ? 'solid' : 'smooth'), write: (to) => setBorder({ colour: to === 'solid' ? border().colour ?? DEFAULT_BORDER_COLOUR : null }, 'side border colour') }),
        part({ watch, when: () => Boolean(border().colour) }, borderColour.element)),
      borderNote),
    part({ watch, when: single },
      sitsOn,
      layerSlider('set y', (y) => store.updateShape(shape().id, { y }), { label: 'Gap under it', id: 'shape-y', title: 'Space between it and what it stands on, in TTS', min: -5, max: 5, limit: 999, step: 0.1, read: () => shape()?.y ?? 0 })),
    cutButton,
    el('div', { class: 'tiles layer-more' },
      tile({ text: 'Cut a hole', art: drawn('hole'), id: 'hole-draw', title: 'Click round the courtyard or pit inside this layer', onClick: () => onDrawHole(shape().id) }),
      opens('terraces', 'Terraces', 'terraces', { id: 'open-terraces', title: 'Turn it into a hill of smaller layers' }),
      opens('surface', '3D sides', 'solid', { id: 'open-surface', title: 'Its top and sides in the 3D model' })),
    holeList());

  /** One block for each hole. TTS fills holes in, so each is exported cut through (decision 47). */
  function holeList() {
    const list = el('div', { class: 'part', id: 'holes' });
    const pieces = note('', { id: 'holes-pieces' });
    const rows = el('div', { class: 'part' });
    list.append(pieces, rows);
    const count = () => (single() ? shape().holes?.length ?? 0 : 0);
    const seam = (i) => (i < count() ? describeHoles(shape())?.seams?.[i] : null);
    let made = 0;
    watch(() => {
      list.hidden = !count();
      if (!count()) return;
      pieces.textContent = `TTS fills in holes, so this is saved as ${describeHoles(shape())?.pieces ?? 2} pieces, cut along the red line.`;
      for (; made < count(); made += 1) rows.append(holeRow(made));
      [...rows.children].forEach((row, i) => (row.hidden = i >= count()));
    });
    return list;

    function holeRow(i) {
      const auto = button({ text: 'Best cut', id: `hole-auto-${i}`, title: 'The shortest cut, under a higher layer if it can', onClick: () => store.setSeamAngle(shape().id, i, null, 'automatic cut') });
      watch(() => (auto.hidden = seam(i)?.auto !== false));
      return el('div', { class: 'part is-apart', dataset: { hole: String(i) } },
        el('div', { class: 'between' }, el('span', { class: 'name', text: `Hole ${i + 1}` }), el('span', { class: 'row' },
          smallButton({ icon: 'select', label: 'Select its points', title: 'Selects its points, to move the whole hole', id: `hole-select-${i}`, onClick: () => {
            const start = allVertices({ points: shape().points, holes: shape().holes.slice(0, i) }).length;
            store.selectVertices(shape().id, shape().holes[i].map((_, at) => start + at));
          } }),
          smallButton({ icon: 'bin', label: 'Remove the hole', id: `hole-remove-${i}`, onClick: () => store.removeHole(shape().id, i) }))),
        layerSlider('move cut', (angle) => store.setSeamAngle(shape().id, i, angle), { label: 'Cut at', id: `hole-angle-${i}`, unit: '°', max: 179, read: () => Math.round(seam(i)?.angle ?? 0) }),
        auto);
    }
  }

  // --- the card ------------------------------------------------------------------------

  const heading = el('h2');
  const name = el('input', { type: 'text', class: 'head-name', id: 'shape-name', 'aria-label': 'Name of the layer', title: 'Its name, also in the file it becomes', spellcheck: false, on: {
    // An empty name would make nameless files, so it goes back to what it was.
    change: () => { if (name.value.trim() && shape()) store.updateShape(shape().id, { name: name.value.trim() }, 'rename layer'); name.value = shape()?.name ?? ''; },
    keydown: (event) => event.key === 'Enter' && name.blur(),
  } });
  const about = note();
  const duplicate = smallButton({ icon: 'copy', label: 'Duplicate', title: 'Duplicate (Ctrl+D)', id: 'tool-duplicate', onClick: onDuplicate });
  const bin = smallButton({ icon: 'bin', label: 'Delete', title: 'Delete the layer', id: 'shape-delete', onClick: () => store.removeShapes([...ids()]) });
  watch(() => {
    const now = mode();
    name.hidden = !(now === 'layer' && single());
    heading.hidden = !name.hidden;
    duplicate.hidden = name.hidden;
    bin.hidden = now !== 'layer';
    if (!name.hidden && document.activeElement !== name) name.value = shape().name;
    heading.textContent = { draw: isDrawingHole() ? 'Cut a hole' : 'Draw a layer', detect: 'Detect', map: 'The whole map', layer: `${ids().length} layers` }[now];
    about.textContent = { draw: 'Click round it', detect: 'Finds the edge for you', map: 'Click a layer to change it', layer: many() ? 'Changes go to all of them' : `Layer, ${shape()?.points.length} points` }[now];
  });
  const card = el('aside', { class: 'floating card', id: 'panel-inspector', 'aria-label': 'Settings' },
    el('div', { class: 'head' }, el('div', { class: 'head-text' }, heading, name, about), duplicate, bin),
    body(drawing, detecting, wholeMap, layer));
  watch(() => (card.hidden = !getSource()));
  host.append(card);

  // --- beside it -----------------------------------------------------------------------

  /** What the next press makes. `rise` null means the layer's own height. */
  const plan = { steps: 3, ledge: 60, rise: null, roughness: 50 };
  const planSlider = (label, id, key, options) => slider({ watch, label, id, min: 0, ...options, read: () => plan[key] ?? shape()?.height ?? 0, write: (value) => { plan[key] = value; sync.update(); } });
  const terraceNote = note('', { id: 'terrace-note' });
  const makeButton = button({ id: 'terrace-make', main: true, icon: 'terraces', text: 'Make terraces', onClick: () => onMakeTerraces({ steps: plan.steps, ledge: plan.ledge, rise: plan.rise ?? shape().height, roughness: plan.roughness / 100 }) });
  watch(() => {
    const now = getTerracePlan();
    makeButton.disabled = Boolean(now.error);
    terraceNote.textContent = now.error || (now.top ? `Fills the slope from “${now.footprint.name}” up to “${now.top.name}”.` : 'Smaller layers stacked on this one. To choose where it peaks, draw the top too and select both.');
  });
  const surface = () => normaliseSurface(shape()?.surface);
  const setSurface = (patch, label) => store.setSurface(ids(), patch, label);
  for (const [id, node] of [
    ['terraces', box({ place: 'beside', id: 'terraces', title: 'Terraces', onClose: () => showBeside(null), inside: [
      terraceNote,
      planSlider('Steps', 'terrace-steps', 'steps', { min: 1, max: TERRACE_LIMITS.steps }),
      planSlider('Height of each', 'terrace-rise', 'rise', { min: 0.1, max: 5, limit: 999, step: 0.1 }),
      part({ watch, when: () => !getTerracePlan().top }, planSlider('Ledge', 'terrace-ledge', 'ledge', { min: 4, max: TERRACE_LIMITS.ledge, unit: 'px' })),
      planSlider('Roughness', 'terrace-roughness', 'roughness', { max: 100, unit: '%' }),
      makeButton,
    ] })],
    ['surface', box({ place: 'beside', id: 'surface', title: 'In the 3D model', about: 'The layers themselves stay flat', onClose: () => showBeside(null), inside: [
      choice({ watch, label: 'Top', id: 'surface-top', items: TOPS, read: () => surface().top, write: (top) => setSurface({ top }, 'set top') }),
      part({ watch, when: () => surface().top === 'ramp' }, choice({ watch, label: 'Climbs', id: 'surface-angle', items: CLIMBS, read: () => surface().angle, write: (angle) => setSurface({ angle: Number(angle) }, 'set ramp direction') })),
      part({ watch, when: () => surface().top === 'hill' }, layerSlider('set slope width', (width) => setSurface({ width }, 'set slope width'), { label: 'Slope', id: 'surface-width', unit: 'px', title: 'From the edge to the flat top', min: SURFACE_LIMITS.minWidth, max: SURFACE_LIMITS.maxWidth, step: 10, read: () => surface().width })),
      choice({ watch, label: 'Sides', id: 'surface-side', items: SIDES, read: () => surface().side, write: (side) => setSurface({ side }, 'set sides') }),
      button({ id: 'surface-open-model', text: 'See the 3D model', icon: 'solid', onClick: onOpenModel }),
    ] })],
  ]) {
    host.append(node);
    watch(() => (node.hidden = beside !== id || mode() !== 'layer'));
  }

  return { element: card, update: sync.update };
}

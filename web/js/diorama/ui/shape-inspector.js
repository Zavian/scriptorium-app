/**
 * shape-inspector.js -- the right-hand panel: the controls for whatever you are
 * doing right now.
 *
 * ============================================================================
 * THE STAGE 4 REWRITE: IT WAS INVISIBLE, AND IT TALKED TOO MUCH.
 * ============================================================================
 *
 * Emanuele, after using the tool on a real map: "the properties on the right while
 * drawing were absolutely not obvious, I just looked at them because u mentioned
 * it. also there is SO MUCH text... perhaps we summarize a bit more, and also u
 * could create some previews with SVGs/GIFs so that i can understand better what
 * each parameter does."
 *
 * Three separate problems, and they want three different fixes:
 *
 *   1. HE DID NOT KNOW THE PANEL WAS RELEVANT WHILE DRAWING. The old panel showed
 *      every control at once, in a fixed order, under a heading that said
 *      "Properties" — so nothing on screen connected "I am drawing" to "the snap
 *      strength is a field over there". The fix is that THE ACTIVE TOOL'S CONTROLS
 *      COME FIRST AND ARE MARKED AS ACTIVE, and everything else collapses. A panel
 *      whose top is always about the thing you are doing is one you learn to look
 *      at. The status line over the canvas says the same thing from the other end
 *      (`MODE_HINTS` in interact/polygon-tool.js), because the first place anyone
 *      looks when a mode starts is the thing they just clicked.
 *
 *   2. TOO MUCH PROSE. Every field carried two or three sentences of reasoning,
 *      which is the right amount for a maintainer and far too much for someone
 *      trying to cut a map. Each field now has ONE short line. The reasoning is not
 *      deleted — it is behind a "Why this number" disclosure on the fields that have
 *      a story, because the stories are what stops a future session changing a
 *      measured default on a hunch. Hidden, not lost.
 *
 *   3. THE SPATIAL PARAMETERS NEEDED PICTURES. Bleed, sample inset and snap
 *      tolerance are distances; colour tolerance and the vertex budget are
 *      trade-offs. `ui/param-diagrams.js` draws each one as a small inline SVG FROM
 *      THE CURRENT VALUE, so the picture moves when the number does and cannot drift
 *      from what the control actually does.
 *
 * WHAT DID NOT CHANGE, because it was right: the export summary still states the
 * numbers next to the button (the export rules are invisible in the output — you
 * cannot see from a PNG where its edge colour was sampled, and the symptom of
 * getting it wrong only appears in Tabletop Simulator as muddy cliff faces), and
 * "Export all" is still the primary action with the single-layer button secondary.
 *
 * THE FOCUS GUARD IS STILL LOAD-BEARING. See `update()`.
 */

import { el, render } from '../../ui/dom.js';
import { DEFAULT_BLEED, DEFAULT_SAMPLE_INSET, IMAGE_BORDER } from '../export/layer-png.js';
import { SHADOW_DIRECTIONS, SHADOW_LIMITS } from '../export/shadows.js';
import { CLIMBS, normaliseSurface, SIDES, SURFACE_LIMITS, TOPS } from '../model/surface.js';
import { TERRACE_LIMITS } from '../model/terraces.js';
import { DIAGRAMS } from './param-diagrams.js';
import { BORDER_LIMITS, allVertices } from '../model/shape.js';
import { createColourField, isPickerOpenFor, opaqueHex } from '../../ui/colour-picker.js';

/** What Solid starts at: an earth brown, the commonest cliff colour on a battlemap. */
const DEFAULT_BORDER_COLOUR = '#6b5a45';

export function createShapeInspector({
  host,
  store,
  getSource,
  getToolMode,
  getExportSettings,
  setExportSettings,
  getDetectSettings,
  setDetectSettings,
  getDestinationLabel,
  getTerracePlan = () => ({ error: '' }),
  onMakeTerraces = () => {},
  onOpenModel = () => {},
  onExport,
  onExportAll,
  onDrawHole = () => {},
  cutCandidate = () => null,
  onCutHole = () => {},
  describeHoles = () => null,
  onPickParent = () => {},
  pickingParentFor = () => null,
  onSitsOnRefused = () => {},
}) {
  /** The element the panel is not allowed to rebuild under: see `update()`. */
  let focusedField = null;
  /**
   * The colour swatch the shared picker is anchored to, while it is open. The
   * panel rebuilds on every store change and a rebuild would destroy the anchor
   * mid-drag (decision 14); held as the ELEMENT, so a stale hold self-heals.
   */
  let pickerAnchor = null;
  /** The Terraces form: what the next press makes. Rise null means "the layer's own height". */
  const terraces = { open: false, steps: 3, ledge: 60, rise: null, roughness: 50 };

  let surfaceOpen = false;

  function update() {
    const source = getSource();
    if (!source) {
      render(host, el('p', { class: 'hint', text: 'Load a battlemap to begin.' }));
      return;
    }

    // Rebuilding the panel while a number input has focus destroys the element the
    // user is typing into and swallows the keystroke. The handout editor hit the
    // same class of bug with the colour picker (CLAUDE.md decision 14) and the fix
    // there was to hold the rebuild against the ANCHOR ELEMENT rather than a
    // boolean, so a stale hold self-heals. Same trick, same reason.
    if (focusedField && host.contains(focusedField) && document.activeElement === focusedField) return;
    focusedField = null;
    if (pickerAnchor) {
      if (isPickerOpenFor(pickerAnchor)) return;
      pickerAnchor = null;
    }

    const mode = getToolMode();

    // THE ORDER IS THE FEATURE. The group belonging to the active tool is first and
    // open; the others follow, collapsed. Nothing is removed — a control you cannot
    // find is only marginally better than one that is not there, and a control that
    // moves around is worse than either.
    const groups = [
      { id: 'draw', active: mode === 'draw', build: drawGroup },
      { id: 'detect', active: mode === 'detect', build: detectGroup },
      { id: 'layer', active: mode === 'edit', build: layerGroup },
    ];
    groups.sort((a, b) => Number(b.active) - Number(a.active));

    render(
      host,
      el(
        'div',
        {},
        el('p', { class: 'hint panel-map-line', text: `${source.name} · ${source.width} × ${source.height}` }),
        groups.map((group) => group.build(group.active)),
        shadowGroup(),
        exportGroup(source),
      ),
    );
  }

  // --- the three tool groups -------------------------------------------------

  /**
   * One group of controls: expanded and marked when its tool is in use, collapsed
   * to a single line when it is not.
   *
   * COLLAPSING THE INACTIVE ONES IS NOT TIDINESS, IT IS WHAT MAKES THE PANEL FIT.
   * With a diagram under every field, three expanded groups plus the export block
   * run well past the height of the sidebar — and the first thing to fall off the
   * bottom is the primary "Export all" button, which is the exact defect this
   * project already shipped once in stage 2 and found in a screenshot. Collapsed,
   * every group is one line and the whole panel fits with the export button in
   * view. Nothing is removed; the summary says what is inside and one click opens
   * it.
   *
   * A `<details>` rather than a custom toggle, for the reason the shortcuts panel in
   * diorama.html is one: the browser already owns the open/closed state, the
   * keyboard behaviour and the disclosure triangle, and a hand-rolled version of
   * those is three bugs waiting.
   *
   * @param {boolean} active Whether this is the tool in use right now.
   * @param {string} id
   * @param {string} title
   * @param {string} when One short line saying when the group matters.
   */
  function group(active, id, title, when, ...children) {
    const body = [el('p', { class: 'hint param-group-when', text: when }), ...children];
    if (!active) {
      return el(
        'details',
        { class: 'param-group is-collapsed', id: `group-${id}` },
        el('summary', { text: title }),
        ...body,
      );
    }
    return el(
      'section',
      { class: 'param-group is-active', id: `group-${id}` },
      el('h3', {}, title, el('span', { class: 'param-group-badge', text: 'active' })),
      ...body,
    );
  }

  function drawGroup(active) {
    const settings = getDetectSettings();
    return group(
      active,
      'draw',
      'Drawing',
      active ? 'Click to place vertices; Enter closes.' : 'Press P to draw a shape by hand.',
      numberField('Edge snap', settings.snapTolerance, (value) => setDetectSettings({ snapTolerance: value }), {
        id: 'detect-snap-tolerance',
        min: 0,
        max: 40,
        suffix: 'px',
        hint: '0 is off · hold Ctrl to suppress',
        why:
          'Map pixels, not screen pixels, so it means the same at every zoom. Black ink outlines win over grey ' +
          'tonal transitions: the snap looks for the centre of a drawn line first and falls back to the strongest ' +
          'gradient only where there is no linework. Measured — see CLAUDE.md decision 27.',
      }),
    );
  }

  function detectGroup(active) {
    const settings = getDetectSettings();
    return group(
      active,
      'detect',
      'Detect region',
      active ? 'Drag a rough blob, or click a flat region.' : 'Press D to lasso or click a region.',
      // THE LASSO'S FIELDS COME FIRST INSIDE THE GROUP, because the lasso is now the
      // gesture that works on more of the map — the click cannot do architecture at
      // all (decision 26) and a rough stroke can. Ordering inside a group is the same
      // argument as ordering the groups themselves (see `update`): the top of the
      // panel should be about the thing you are most likely to be doing.
      numberField('Lasso slack', settings.lassoSlackPercent, (value) => setDetectSettings({ lassoSlackPercent: value }), {
        id: 'detect-lasso-slack',
        min: 1,
        max: 25,
        suffix: '% of the blob',
        hint: 'How far your stroke may stray from the real edge.',
        why:
          'The stroke is grown and shrunk by this much: the grown version is the furthest the result may reach, ' +
          'the shrunk version is what is certainly inside. So it is also the limit on how rough you can be — a ' +
          'stroke that strays further than this takes the real boundary out of reach. A percentage rather than a ' +
          'pixel count because the best value scales with what you are drawing round: measured against the ' +
          'hand-cut layers, 80px was the island’s best value and the fort section’s worst. 5% lands on the top of ' +
          'both curves. The table is printed by diorama-smoke.js.',
      }),
      numberField('Snap to linework', settings.refineTolerance, (value) => setDetectSettings({ refineTolerance: value }), {
        id: 'detect-refine-tolerance',
        min: 0,
        max: 40,
        suffix: 'px',
        hint: '0 is off. Pulls the traced edge onto drawn outlines.',
        why:
          'The same ink-ridge detector the pen snaps to, run along the whole traced boundary instead of one vertex ' +
          'at a time. It lands on a drawn line 92% of the time, so on inked art — walls, roofs, towers — the ' +
          'traced edge ends up on the line rather than near it. On a painted coastline there is no line and it ' +
          'falls back to the strongest tonal change.',
      }),
      numberField('Colour tolerance', settings.colourTolerance, (value) => setDetectSettings({ colourTolerance: value }), {
        id: 'detect-colour-tolerance',
        min: 2,
        max: 120,
        hint: 'Low on flat art, high on textured.',
        why:
          'How far from the clicked colour a pixel may be and still count as the same region, compared by colour ' +
          'rather than brightness. 36 was measured against the hand-cut ground truth. Organic boundaries only: ' +
          'walls and courtyard floor are the same grey on a real map and no value separates them.',
      }),
      numberField('Vertex budget', settings.vertexBudget, (value) => setDetectSettings({ vertexBudget: value }), {
        id: 'detect-vertex-budget',
        min: 12,
        max: 2000,
        hint: 'Fewer is easier to edit, more is more faithful.',
        why:
          'A traced coastline is tens of thousands of pixel steps. The simplifier searches for the tolerance that ' +
          'lands nearest this count, because a vertex count is something you can picture and a Douglas-Peucker ' +
          'epsilon is not.',
      }),
      checkboxField('Trace everything except the click', settings.invert, (value) => setDetectSettings({ invert: value }), {
        id: 'detect-invert',
        hint: 'Click only. On for an island: click the water, get the land.',
        why:
          'Water is one flat colour and fills cleanly; land is grass, trees, rock and a castle and fills as a dozen ' +
          'fragments. So the honest route to a coastline is to select the sea and take everything else. The lasso ' +
          'does not need this: drawing a blob round the island already says which side you mean.',
      }),
      el('p', { class: 'hint', text: 'Either way the result is an ordinary layer — drag its vertices like any other.' }),
      el('p', { class: 'hint', text: 'Press I to see the selected layer on its own, with the rest of the map dimmed.' }),
    );
  }

  function layerGroup(active) {
    const shape = store.selectedShape;
    if (!shape) {
      return group(active, 'layer', 'Layer', 'Select a layer, on the canvas or in the list.');
    }
    return group(
      active,
      'layer',
      'Layer',
      `${shape.points.length} vertices · ${store.indexOf(shape.id) + 1} of ${store.shapes.length} from the bottom`,
      textField('Name', shape.name, (value) => store.updateShape(shape.id, { name: value }, 'rename layer'), {
        id: 'shape-name',
        hint: 'Goes into the exported filename.',
      }),
      numberField('Height', shape.height, (value) => store.updateShape(shape.id, { height: value }, 'set height'), {
        id: 'shape-height',
        min: 0,
        max: 999,
        step: 0.1,
        hint: 'The TTS token thickness, as typed: 1 here is 1 in game, 0.1 is 0.1.',
        // D3: ordering comes from the workflow, not from the image. Saying so here
        // is what stops a future session reaching for height inference.
        why:
          'Typed, never guessed from the image. Inferring elevation from a 2D painting is unreliable on real art ' +
          'and would produce a number you have to check every time — at which point you may as well type it.',
      }),
      sitsOnBlock(shape),
      terraceBlock(shape),
      surfaceBlock(shape),
      checkboxField('Hide on the canvas', shape.hidden, (value) => store.updateShape(shape.id, { hidden: value }, value ? 'hide layer' : 'show layer'), {
        id: 'shape-hidden',
        hint: 'Gets it out of the way while you draw underneath. Still exported.',
      }),
      holesBlock(shape),
      sideBorderBlock(shape),
    );
  }

  /**
   * TERRACES (decision 55): the steps between a hill's footprint and its top. With one
   * layer selected they come in from its edge by the ledge width; with two, one inside
   * the other, they fill the space between, so there is no ledge to ask for.
   */
  function terraceBlock(shape) {
    const plan = getTerracePlan();
    const rise = terraces.rise ?? shape.height;
    return el(
      'details',
      { class: 'holes-block param-details', id: 'terraces', open: terraces.open, on: { toggle: (event) => { terraces.open = event.target.open; } } },
      el('summary', { text: 'Terraces' }),
      el('p', {
        class: 'hint',
        id: 'terrace-note',
        text: plan.error || (plan.top
          ? `Fills the slope from “${plan.footprint.name}” up to “${plan.top.name}”.`
          : 'Turns this layer into a hill: smaller layers stacked on it. Draw the top as well and select both to choose where it peaks.'),
      }),
      el(
        'div',
        { class: 'field-row' },
        numberField('Steps', terraces.steps, (value) => { terraces.steps = Math.max(1, Math.round(value)); }, { id: 'terrace-steps', min: 1, max: TERRACE_LIMITS.steps }),
        numberField('Height of each', rise, (value) => { if (value > 0) terraces.rise = value; }, { id: 'terrace-rise', min: 0, step: 0.1 }),
      ),
      !plan.top && numberField('Ledge width', terraces.ledge, (value) => { terraces.ledge = Math.max(4, value); }, { id: 'terrace-ledge', min: 4, max: TERRACE_LIMITS.ledge, suffix: 'map px' }),
      sliderField('Roughness', terraces.roughness, (value) => { terraces.roughness = value; }, { id: 'terrace-roughness', max: 100, suffix: '%' }),
      el('button', {
        type: 'button',
        class: 'button compact-button',
        id: 'terrace-make',
        text: 'Make terraces',
        disabled: Boolean(plan.error),
        on: { click: () => onMakeTerraces({ steps: terraces.steps, ledge: terraces.ledge, rise, roughness: terraces.roughness / 100 }) },
      }),
    );
  }

  /**
   * THE 3D MODEL'S TOP AND SIDES (decision 59), on every selected layer like the side
   * border. The PNG layers ignore it, which is why it is a block of its own.
   */
  function surfaceBlock(shape) {
    const ids = store.selectedShapeIds.length ? store.selectedShapeIds : [shape.id];
    const surface = normaliseSurface(shape.surface);
    const set = (patch, label) => store.setSurface(ids, patch, label);
    const choice = (label, id, value, options, commit) =>
      el(
        'label',
        { class: 'field' },
        el('span', { text: label }),
        el('select', { id, value: String(value), on: { change: (event) => commit(event.target.value) } }, options.map(([key, text]) => el('option', { value: String(key), text }))),
      );
    return el(
      'details',
      { class: 'holes-block param-details', id: 'surface', open: surfaceOpen, on: { toggle: (event) => { surfaceOpen = event.target.open; } } },
      el('summary', { text: ids.length > 1 ? `In the 3D model · ${ids.length} layers` : 'In the 3D model' }),
      choice('Top', 'surface-top', surface.top, TOPS, (top) => set({ top }, 'set top')),
      surface.top === 'ramp' && choice('Climbs towards', 'surface-angle', surface.angle, CLIMBS, (angle) => set({ angle: Number(angle) }, 'set ramp direction')),
      surface.top === 'hill' &&
        numberField('Slope width', surface.width, (value) => set({ width: value }, 'set slope width'), {
          id: 'surface-width',
          min: SURFACE_LIMITS.minWidth,
          max: SURFACE_LIMITS.maxWidth,
          step: 10,
          suffix: 'map px',
          hint: 'From the edge to the flat top. Wider is gentler.',
        }),
      choice('Sides', 'surface-side', surface.side, SIDES, (side) => set({ side }, 'set sides')),
      el('p', { class: 'hint', text: 'Only the 3D model uses these. The PNG layers stay flat.' }),
      el('button', { type: 'button', class: 'button compact-button', id: 'surface-open-model', text: 'See the 3D model', on: { click: () => onOpenModel() } }),
    );
  }

  /** SHADOWS (decision 54): one setting for the whole map, seen on the canvas as it will export. */
  function shadowGroup() {
    const { shadows } = getExportSettings();
    const set = (patch) => setExportSettings({ shadows: { ...getExportSettings().shadows, ...patch } });
    return el(
      'section',
      { class: 'param-group', id: 'group-shadows' },
      el('h3', { text: 'Shadows' }),
      checkboxField('Paint shadows into the layers', shadows.on, (value) => set({ on: value }), {
        id: 'shadows-on',
        hint: 'Taller layers darken the lower ones beside them. The map itself is exported with them too.',
      }),
      shadows.on && [
        sliderField('Strength', shadows.strength, (value) => set({ strength: value }), { id: 'shadows-strength', max: SHADOW_LIMITS.strength, suffix: '%' }),
        el(
          'label',
          { class: 'field' },
          el('span', { text: 'Falls' }),
          el(
            'select',
            { id: 'shadows-angle', value: String(shadows.angle), on: { change: (event) => set({ angle: Number(event.target.value) }) } },
            SHADOW_DIRECTIONS.map(([angle, label]) => el('option', { value: String(angle), text: label })),
          ),
          el('span', { class: 'hint', text: 'Match the shadows already painted on the map.' }),
        ),
        sliderField('Length', shadows.length, (value) => set({ length: value }), { id: 'shadows-length', max: SHADOW_LIMITS.length, suffix: 'px', hint: 'For the tallest layer; lower ones are shorter in proportion.' }),
        sliderField('Softness', shadows.softness, (value) => set({ softness: value }), { id: 'shadows-softness', max: SHADOW_LIMITS.softness, suffix: 'px' }),
      ],
    );
  }

  /**
   * SITS ON (decision 49, Zavian/scriptorium#5): what this layer stands on in the
   * TTS Diorama Stacker, and the gap above it. A dropdown AND a pick button, as in
   * the stacker: arm it, then click the parent's row or its polygon.
   *
   * Duplicate names are labelled with their position from the bottom, because
   * "wall" twice in a dropdown is a coin toss.
   */
  function sitsOnBlock(shape) {
    const shapes = store.shapes;
    const counts = new Map();
    for (const entry of shapes) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
    const label = (entry) => (counts.get(entry.name) > 1 ? `${entry.name} (#${store.indexOf(entry.id) + 1})` : entry.name);
    const picking = pickingParentFor() === shape.id;
    const select = el(
      'select',
      {
        class: 'compact',
        id: 'shape-sits-on',
        value: shape.sitsOn ?? '',
        title: 'What this layer stands on in TTS',
        on: {
          change: (event) => {
            const result = store.setSitsOn(shape.id, event.target.value || null, event.target.value ? 'set sits on' : 'put on the ground');
            if (!result.ok) {
              onSitsOnRefused(result.reason);
              event.target.value = shape.sitsOn ?? '';
            }
          },
        },
      },
      el('option', { value: '', text: 'the ground' }),
      [...shapes].reverse().filter((entry) => entry.id !== shape.id).map((entry) => el('option', { value: entry.id, text: label(entry) })),
    );
    const pick = el('button', {
      type: 'button',
      class: `button compact-button${picking ? ' is-on' : ''}`,
      id: 'shape-sits-on-pick',
      text: picking ? 'Click the layer…' : 'Pick',
      title: 'Then click the layer this one stands on — its row or its shape. Esc cancels.',
      on: { click: () => onPickParent(picking ? null : shape.id) },
    });
    const y = el('input', {
      type: 'number',
      class: 'compact',
      id: 'shape-y',
      step: 0.1,
      value: shape.y ?? 0,
      title: shape.sitsOn ? 'Gap above the top of the layer it sits on, in TTS units' : 'Base above the ground, in TTS units',
      on: {
        focus: (event) => {
          focusedField = event.target;
        },
        change: (event) => {
          const value = Number(event.target.value);
          if (Number.isFinite(value)) store.updateShape(shape.id, { y: value }, 'set y');
        },
      },
    });
    return el(
      'div',
      { class: 'field sits-on-field' },
      el('span', { text: 'Sits on' }),
      el('div', { class: 'hole-row' }, select, pick, el('span', { class: 'hint', text: shape.sitsOn ? '+ y' : 'y' }), y),
      el('p', {
        class: 'hint',
        text: shape.sitsOn
          ? 'In TTS this layer stands on that one’s top; y is the gap above it, same units as height.'
          : 'In TTS this layer stands on the ground; y lifts its base, same units as height.',
      }),
    );
  }

  /**
   * SIDE BORDER (decision 48). TTS colours a token's sides from its edge pixels,
   * so painted art extrudes as streaks; this paints the outer few pixels one even
   * colour. Smoothed follows the layer's own colours round its edge; Solid is one
   * colour all the way round.
   *
   * IT APPLIES TO EVERY SELECTED LAYER (decision 50): shift-clicked on the
   * canvas, Ctrl/Shift-clicked in the list, or every layer of a group whose
   * header was clicked. One undo step for the lot. The fields show the primary
   * layer's values and say when the others differ.
   *
   * The colour is the app's own picker (ui/colour-picker.js), the one the handout
   * inspector uses -- not the OS dialog `<input type="color">` opens.
   */
  function sideBorderBlock(shape) {
    const targets = (store.selectedShapeIds.length ? store.selectedShapeIds : [shape.id]).map((id) => store.shapeById(id)).filter(Boolean);
    const border = shape.border ?? { width: 0, colour: null };
    const ids = targets.map((target) => target.id);
    const set = (patch, label) => store.setBorder(ids, patch, label);
    const same = (key) => targets.every((target) => (target.border?.[key] ?? null) === (border[key] ?? null));
    const mixed = targets.length > 1 && !(same('width') && same('colour'));

    const width = el('input', {
      type: 'number',
      class: 'compact',
      id: 'shape-border-width',
      min: 0,
      max: BORDER_LIMITS.maxWidth,
      step: 1,
      value: border.width,
      title: 'Pixels of even colour round the edge. 0 is off.',
      on: {
        focus: (event) => {
          focusedField = event.target;
        },
        change: (event) => {
          const value = Number(event.target.value);
          if (Number.isFinite(value)) set({ width: value }, value > 0 ? 'set side border' : 'remove side border');
        },
      },
    });
    const mode = el(
      'select',
      {
        class: 'compact',
        id: 'shape-border-mode',
        value: border.colour ? 'solid' : 'smooth',
        disabled: border.width === 0,
        on: { change: (event) => set({ colour: event.target.value === 'solid' ? border.colour ?? DEFAULT_BORDER_COLOUR : null }, 'side border colour') },
      },
      el('option', { value: 'smooth', text: 'Edge colour, smoothed' }),
      el('option', { value: 'solid', text: 'Solid colour' }),
    );
    let colour = null;
    if (border.colour && border.width > 0) {
      // One drag of the picker is one undo step: open a transaction on the first
      // live change, close it when the gesture ends or the picker goes away --
      // the handout inspector's `colourInput`, for the same reasons.
      let open = false;
      const endGesture = () => {
        if (!open) return;
        open = false;
        store.end();
      };
      const field = createColourField({
        value: border.colour,
        allowAlpha: false,
        title: 'The colour of the sides',
        onChange: (value, live) => {
          if (live && !open) {
            store.begin('side border colour');
            open = true;
          }
          set({ colour: opaqueHex(value) }, 'side border colour');
          if (!live) endGesture();
        },
        onOpen: () => {
          pickerAnchor = field.element;
        },
        onClose: () => {
          endGesture();
          if (pickerAnchor === field.element) pickerAnchor = null;
          update();
        },
      });
      field.element.id = 'shape-border-colour';
      colour = field.element;
    }
    return el(
      'div',
      { class: 'holes-block side-border-block' },
      el('h4', { text: targets.length > 1 ? `Side border · ${targets.length} layers` : 'Side border' }),
      el('div', { class: 'hole-row' }, width, el('span', { class: 'hint', text: 'px' }), mode, colour),
      el('p', {
        class: 'hint',
        id: 'shape-border-note',
        text: mixed
          ? `The ${targets.length} selected layers have different borders; a change here sets it on all of them.`
          : targets.length > 1
            ? `Applies to all ${targets.length} selected layers.`
            : border.width > 0
              ? 'The outer edge is one even colour, so the token’s sides in TTS are smooth. From above it shows as a thin outline.'
              : 'Off. TTS colours the token’s sides from its edge pixels; a few px here makes them even instead of streaked.',
      }),
    );
  }

  /**
   * HOLES (stage 6, decision 47). Tabletop Simulator fills in any hole in a
   * token, so a layer with a courtyard is exported as hole-free pieces; this is
   * where holes are made, where the cut through each one can be turned, and where
   * the panel says how many files the layer will become.
   */
  function holesBlock(shape) {
    const holes = shape.holes ?? [];
    const info = holes.length ? describeHoles(shape) : null;
    const candidate = cutCandidate();
    const rows = holes.map((_, index) => {
      const seam = info?.seams?.[index];
      const angle = el('input', {
        type: 'number',
        class: 'compact',
        id: `hole-angle-${index}`,
        min: 0,
        max: 179,
        step: 1,
        value: Math.round(seam?.angle ?? 0),
        title: 'The angle of the cut through this hole, in degrees',
        on: {
          focus: (event) => {
            focusedField = event.target;
          },
          change: (event) => {
            const value = Number(event.target.value);
            if (Number.isFinite(value)) store.setSeamAngle(shape.id, index, ((value % 180) + 180) % 180);
          },
        },
      });
      return el(
        'div',
        { class: 'hole-row', dataset: { hole: String(index) } },
        el('span', { class: 'hole-name', text: `Hole ${index + 1}` }),
        el('span', { class: 'hint', text: 'cut at' }),
        angle,
        el('span', { class: 'hint', text: seam?.auto === false ? '°, set by you' : '°, automatic' }),
        el('span', { class: 'hole-break' }),
        seam?.auto === false
          ? el('button', {
              type: 'button',
              class: 'button compact-button',
              id: `hole-auto-${index}`,
              text: 'Auto',
              title: 'Let the tool choose: the shortest cut, preferring one hidden under a higher layer',
              on: { click: () => store.setSeamAngle(shape.id, index, null, 'automatic cut') },
            })
          : null,
        el('button', {
          type: 'button',
          class: 'button compact-button',
          id: `hole-select-${index}`,
          text: 'Select',
          title: 'Select all of its points: drag one, or use the arrow keys, to move the whole hole',
          on: {
            click: () => {
              const start = allVertices({ points: shape.points, holes: holes.slice(0, index) }).length;
              store.selectVertices(shape.id, holes[index].map((_, i) => start + i));
            },
          },
        }),
        el('button', {
          type: 'button',
          class: 'button compact-button',
          id: `hole-remove-${index}`,
          text: 'Remove',
          on: { click: () => store.removeHole(shape.id, index) },
        }),
      );
    });
    return el(
      'div',
      { class: 'holes-block' },
      el('h4', { text: 'Holes' }),
      holes.length
        ? el('p', {
            class: 'hint',
            id: 'holes-pieces',
            text: `Exports as ${info?.pieces ?? '…'} hole-free pieces — TTS fills in holes in a token. The dashed red lines on the map are the cuts. Edit a hole’s points on the map, like the outline’s.`,
          })
        : el('p', { class: 'hint', text: 'None. A courtyard, pit or moat inside this layer is a hole.' }),
      ...rows,
      el(
        'div',
        { class: 'panel-row' },
        el('button', {
          type: 'button',
          class: 'button compact-button',
          id: 'hole-draw',
          text: 'Draw a hole',
          title: 'Click round the courtyard or pit inside this layer, then close it',
          on: { click: () => onDrawHole(shape.id) },
        }),
        candidate
          ? el('button', {
              type: 'button',
              class: 'button compact-button',
              id: 'hole-cut-layer',
              text: `Cut “${candidate.inner.name}” out`,
              title: `Make “${candidate.inner.name}” a hole in “${candidate.outer.name}”. Both layers are kept.`,
              on: { click: () => onCutHole(candidate) },
            })
          : null,
      ),
    );
  }

  // --- export ----------------------------------------------------------------

  function exportGroup(source) {
    const settings = getExportSettings();
    const count = store.shapes.length;
    const hidden = store.shapes.filter((entry) => entry.hidden).length;
    const changed = settings.bleed !== DEFAULT_BLEED || settings.sampleInset !== DEFAULT_SAMPLE_INSET;

    return el(
      'section',
      { class: 'param-group', id: 'group-export' },
      el('h3', { text: 'Export' }),
      // The primary action. Named with the count, because "export all" on a map you
      // half remember is a question, and "export all 13 layers" is an answer.
      el('button', {
        type: 'button',
        class: 'button',
        id: 'export-all',
        text: count === 0 ? 'Export all — no layers yet' : `Export all ${count} layer${count === 1 ? '' : 's'}…`,
        disabled: count === 0,
        on: { click: () => count > 0 && onExportAll() },
      }),
      el('p', { class: 'hint', id: 'export-destination-line', text: `Goes to ${getDestinationLabel()}` }),
      hidden > 0 &&
        el('p', {
          class: 'hint',
          // Stated rather than assumed. Hiding is for drawing underneath, so a
          // hidden layer is still part of the map.
          text: `${hidden} hidden layer${hidden === 1 ? ' is' : 's are'} included.`,
        }),
      el('button', {
        type: 'button',
        class: 'button',
        id: 'export-shape',
        text: store.selectedShape ? `Export just “${store.selectedShape.name}”` : 'Export one — select a layer first',
        disabled: !store.selectedShape,
        on: { click: () => store.selectedShape && onExport(store.selectedShape.id) },
      }),
      // COLLAPSED, because these two are set once per map and then left alone — and
      // both were confirmed in game on 2026-09-30, so the common case is not
      // touching them. Open by default if they have been changed, so a non-default
      // value is never hidden.
      el(
        'details',
        { class: 'param-details', id: 'export-settings', open: changed },
        el('summary', { text: `PNG settings — bleed ${settings.bleed}px, sample inset ${settings.sampleInset}px` }),
        numberField('Bleed', settings.bleed, (value) => setExportSettings({ bleed: value }), {
          id: 'export-bleed',
          min: 0,
          max: 40,
          suffix: 'px',
          hint: 'How far a layer reaches under its neighbour.',
          why: '4px was checked in game on a 3600px map: no seam, no overhang. Confirmed, not guessed.',
        }),
        numberField('Sample inset', settings.sampleInset, (value) => setExportSettings({ sampleInset: value }), {
          id: 'export-sample-inset',
          min: 0,
          max: 40,
          suffix: 'px',
          hint: 'Where the cliff-face colour is taken from.',
          why:
            'On the boundary it would be a blend of both sides. 3px was checked in game: the sides read like the ' +
            'ground rather than washed-out grey.',
        }),
        el('p', {
          class: 'hint',
          text: `Every layer is ${source.width} × ${source.height} with a ${IMAGE_BORDER}px transparent border, always.`,
        }),
        changed &&
          el('button', {
            type: 'button',
            class: 'reset-badge',
            text: 'back to the confirmed defaults',
            on: { click: () => setExportSettings({ bleed: DEFAULT_BLEED, sampleInset: DEFAULT_SAMPLE_INSET }) },
          }),
      ),
    );
  }

  // --- fields ----------------------------------------------------------------

  /**
   * The diagram for a field, if there is one, plus the optional "why".
   *
   * Both are built here rather than at each call site so a field with a picture and
   * a field without one are written the same way, and so adding a diagram is one
   * entry in `DIAGRAMS` rather than an edit in two files.
   */
  function fieldExtras(id, value, hint, why) {
    const diagram = DIAGRAMS[id];
    return [
      hint && el('span', { class: 'hint', text: hint }),
      diagram && el('div', { class: 'param-diagram-wrap', html: diagram(value) }),
      why &&
        el(
          'details',
          { class: 'param-why' },
          el('summary', { text: 'Why this number' }),
          el('p', { class: 'hint', text: why }),
        ),
    ];
  }

  function textField(label, value, commit, { id, hint } = {}) {
    const input = el('input', {
      type: 'text',
      id,
      value,
      on: {
        focus: () => {
          focusedField = input;
        },
        input: () => commit(input.value),
        blur: () => {
          focusedField = null;
        },
      },
    });
    return el('label', { class: 'field' }, el('span', { text: label }), input, hint && el('span', { class: 'hint', text: hint }));
  }

  function numberField(label, value, commit, { id, min, max, step = 1, suffix, hint, why } = {}) {
    const input = el('input', {
      type: 'number',
      id,
      value,
      min,
      max,
      step,
      on: {
        focus: () => {
          focusedField = input;
        },
        input: () => {
          const parsed = Number(input.value);
          if (Number.isFinite(parsed)) commit(clamp(parsed, min, max));
        },
        blur: () => {
          focusedField = null;
        },
      },
    });
    return el(
      'label',
      { class: 'field' },
      el('span', { text: suffix ? `${label} (${suffix})` : label }),
      input,
      ...fieldExtras(id, value, hint, why),
    );
  }

  /** A slider with its value beside it. Held against a rebuild while it has focus, like the boxes. */
  function sliderField(label, value, commit, { id, min = 0, max, suffix = '', hint } = {}) {
    const shown = el('span', { class: 'slider-value', text: `${Math.round(value)}${suffix}` });
    const input = el('input', {
      type: 'range',
      id,
      min,
      max,
      value,
      on: {
        focus: () => {
          focusedField = input;
        },
        input: () => {
          shown.textContent = `${input.value}${suffix}`;
          commit(Number(input.value));
        },
        blur: () => {
          focusedField = null;
        },
      },
    });
    return el('label', { class: 'field slider-field' }, el('span', { text: label }), el('span', { class: 'slider-row' }, input, shown), hint && el('span', { class: 'hint', text: hint }));
  }

  function checkboxField(label, checked, commit, { id, hint, why } = {}) {
    return el(
      'label',
      { class: 'field' },
      el(
        'span',
        {},
        el('input', {
          type: 'checkbox',
          id,
          checked,
          on: { change: (event) => commit(event.target.checked) },
        }),
        ` ${label}`,
      ),
      ...fieldExtras(id, checked, hint, why),
    );
  }

  return { update };
}

function clamp(value, min, max) {
  let result = value;
  if (Number.isFinite(min)) result = Math.max(min, result);
  if (Number.isFinite(max)) result = Math.min(max, result);
  return result;
}

/**
 * inspector.js -- properties of the selection, or of the handout when nothing
 * is selected.
 *
 * THE IMPORTANT CONTROL IN THIS FILE is the scope switch at the top of the style
 * section: "this layer" or "the preset". It is the data model made visible.
 * Editing the preset changes every layer with that role on every sheet using the
 * preset -- which is what the user means by "titles are gold". Editing the layer
 * writes an override, a diff that the sheet keeps while still following its
 * preset for everything else.
 *
 * Without that switch, every style edit would silently become an override, every
 * sheet would drift into a pile of one-off styling, and preset swapping -- the
 * reason this app exists -- would slowly stop working. So the switch is not a
 * power-user nicety; it is the feature.
 */

import { el, render } from './dom.js';
import { ROLES, roleInfo } from '../model/content.js';
import { PAGE_SIZES } from '../model/handout.js';
import { STYLE_DEFAULTS } from '../model/preset.js';
import { styleScope, setStyleScope, applyStyleTo } from './style-scope.js';
import { layoutText } from '../render/text-layout.js';
import { addImageAsset } from '../model/assets.js';
import { createColourField, isPickerOpenFor } from './colour-picker.js';
import { parseColour } from '../util/colour.js';

// Style scope ("this layer" or "every <role>") lives in ui/style-scope.js since
// 2026-10-08, because the layer head and the Swatches tab write styles too and
// must agree with the switch shown here. Default and reasoning: decision 12.

/**
 * Rebuilding this panel while the colour picker is open would be actively
 * wrong, not merely wasteful.
 *
 * `render()` replaces the panel's children, so a rebuild destroys the very
 * swatch button the picker is anchored to and leaves the picker pointing at a
 * detached element — its position stops tracking, clicking that swatch again no
 * longer toggles it, and the field's `setValue` repaints a node nobody can see.
 * And a colour drag fires a store change per pointer move, so without this the
 * panel rebuilds ninety times a second and the hue strip flickers.
 *
 * So rebuilds are held for as long as the picker is open on one of our fields
 * and run once when it closes. The picker is a live control: while it is up,
 * the canvas and the field's own swatch are what the user is reading, and both
 * update themselves.
 *
 * It is the ANCHOR ELEMENT that is held, not a boolean. `update()` then asks the
 * picker whether that element still owns it, so a hold can never outlive the
 * thing it was protecting — a stuck `true` here would freeze the properties
 * panel for the rest of the session, and a boolean gives no way to notice.
 *
 * @type {?HTMLElement}
 */
let pickerAnchor = null;

/**
 * @param {{container: HTMLElement, store: Object, getScene: () => ?Object,
 *          requestRender: () => void, onBrowseFonts: (faceId: ?string) => void}} options
 */
export function createInspector({ container, store, getScene, requestRender, onBrowseFonts = () => {} }) {
  /** Routes a style change to the layer override or to the preset role. */
  function applyStyle(patch, label = 'change style') {
    const scene = getScene();
    if (!scene) return;
    applyStyleTo(store, scene, selectedLayers(scene), patch, label);
  }

  function selectedLayers(scene) {
    return scene.resolved.layers.filter((layer) => store.isSelected(layer.id));
  }

  // --- field helpers -------------------------------------------------------

  /**
   * A labelled control. `commit` fires on change; `live` (optional) fires while
   * dragging a slider, wrapped in one store transaction so it is one undo step.
   */
  function field(label, control, extra = null) {
    return el('label', { class: 'field' }, el('span', { text: label }), control, extra);
  }

  function numberInput({ value, step = 1, min = null, max = null, onCommit }) {
    return el('input', {
      type: 'number',
      value: round(value),
      step,
      min,
      max,
      class: 'compact',
      on: {
        change: (event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) onCommit(next);
        },
      },
    });
  }

  function slider({ value, min, max, step, onCommit, label }) {
    let open = false;
    return el('input', {
      type: 'range',
      value,
      min,
      max,
      step,
      on: {
        input: (event) => {
          if (!open) {
            store.begin(label);
            open = true;
          }
          onCommit(Number(event.target.value));
        },
        change: () => {
          store.commit();
          open = false;
        },
      },
    });
  }

  /**
   * A plain dropdown. The wheel-to-walk behaviour that Blend has is NOT offered
   * here: Blend moved to the layer head (ui/layer-head.js) and was the only
   * caller, and a dropdown that changes when you scroll past it is a way to edit
   * something by accident. ui/wheel-cycle.js says more.
   */
  function select({ value, options, onCommit }) {
    return el(
      'select',
      {
        class: 'compact',
        value,
        on: { change: (event) => onCommit(event.target.value) },
      },
      options.map((option) => el('option', { value: option.value, text: option.label })),
    );
  }

  /**
   * A colour control backed by the app's own picker (ui/colour-picker.js), not
   * by `<input type="color">` and the OS dialog behind it.
   *
   * Dragging in the picker reports `live: true` on every move; the whole drag is
   * wrapped in one store transaction so it is one undo step.
   *
   * `endGesture` is deliberately idempotent and is called from two places: the
   * `live: false` that ends a drag, and `onClose`. Either can come first — a
   * drag ends with a pointerup inside the picker, but a user who types a hex and
   * then clicks the canvas dismisses the picker with the transaction still open.
   * Making it safe to call twice is cheaper than reasoning about the order.
   */
  function colourInput({ value, onCommit, label = 'change colour', allowAlpha = true }) {
    let openTransaction = false;

    function endGesture() {
      if (!openTransaction) return;
      openTransaction = false;
      store.commit();
    }

    const field = createColourField({
      value: sanitiseColour(value),
      allowAlpha,
      onChange: (colour, live) => {
        if (live && !openTransaction) {
          store.begin(label);
          openTransaction = true;
        }
        onCommit(colour);
        if (!live) endGesture();
      },
      onOpen: () => {
        pickerAnchor = field.element;
      },
      onClose: () => {
        endGesture();
        // Only now is it safe to replace this button: see `pickerAnchor`.
        if (pickerAnchor === field.element) pickerAnchor = null;
        update();
      },
    });

    return field.element;
  }

  /** A small "overridden — reset" marker next to a style field. */
  function overrideBadge(layer, key) {
    if (!layer.overriddenKeys.includes(key)) return null;
    return el('button', {
      type: 'button',
      class: 'reset-badge',
      text: 'override ✕',
      title: 'This sheet overrides the preset here. Click to go back to the preset.',
      on: {
        click: () => store.clearStyleOverride(store.activeHandoutId, layer.id, [key]),
      },
    });
  }

  // --- handout (nothing selected) -----------------------------------------

  function handoutSection(scene) {
    const { handout } = scene;
    const preset = store.getPreset(handout.presetId);
    const content = store.getContent(handout.contentId);
    const variants = store.variantsOf(handout.id);
    const backgroundOverridden = handout.page.background !== undefined;

    return [
      el('h3', { text: 'Handout' }),
      field(
        'Name',
        el('input', {
          type: 'text',
          value: handout.name,
          on: {
            change: (event) =>
              store.updateHandout(handout.id, { name: event.target.value.trim() || handout.name }, 'rename handout'),
          },
        }),
      ),
      el(
        'div',
        { class: 'field-row' },
        field(
          'Width',
          numberInput({
            value: handout.size.width,
            min: 64,
            step: 8,
            onCommit: (width) => store.updateHandout(handout.id, { size: { width } }, 'resize handout'),
          }),
        ),
        field(
          'Height',
          numberInput({
            value: handout.size.height,
            min: 64,
            step: 8,
            onCommit: (height) => store.updateHandout(handout.id, { size: { height } }, 'resize handout'),
          }),
        ),
      ),
      field(
        'Preset size',
        select({
          value: '',
          options: [{ value: '', label: 'Choose…' }, ...PAGE_SIZES.map((size) => ({ value: size.id, label: size.label }))],
          onCommit: (sizeId) => {
            const size = PAGE_SIZES.find((entry) => entry.id === sizeId);
            if (size) store.updateHandout(handout.id, { size: { width: size.width, height: size.height } }, 'resize handout');
          },
        }),
      ),
      field(
        'Style preset',
        select({
          value: handout.presetId,
          options: store.presets.map((entry) => ({ value: entry.id, label: entry.name })),
          onCommit: (presetId) => store.updateHandout(handout.id, { presetId }, 'swap preset'),
        }),
        el('span', { class: 'hint', text: 'Swapping this is how a variant changes its look.' }),
      ),
      field(
        'Background',
        colourInput({
          value: scene.resolved.page.background,
          label: 'change page background',
          // A page background with alpha is how a handout exports with
          // transparency, so this is the one colour where alpha is load-bearing.
          onCommit: (background) => store.setPageOverride(handout.id, { background }),
        }),
        backgroundOverridden
          ? el('button', {
              type: 'button',
              class: 'reset-badge',
              text: 'override ✕',
              title: `Back to the ${preset?.name ?? 'preset'} background`,
              on: { click: () => store.setPageOverride(handout.id, { background: undefined }) },
            })
          : el('span', { class: 'hint', text: `from ${preset?.name ?? 'preset'}` }),
      ),
      el('h3', { text: 'Content' }),
      el('p', { class: 'hint', text: `“${content?.title ?? 'untitled'}” · ${content?.blocks.length ?? 0} blocks` }),
      variants.length > 1
        ? el(
            'div',
            { class: 'variant-list' },
            el('span', { class: 'hint', text: 'Sheets sharing this content:' }),
            variants.map((variant) =>
              el('button', {
                type: 'button',
                class: `link-button${variant.id === handout.id ? ' is-current' : ''}`,
                text: variant.name,
                title: `Preset: ${store.getPreset(variant.presetId)?.name ?? 'unknown'}`,
                on: { click: () => store.setActiveHandout(variant.id) },
              }),
            ),
          )
        : el('p', { class: 'hint', text: 'No variants yet. Make one from the handouts panel.' }),
    ];
  }

  // --- layer selection ----------------------------------------------------

  function layerSection(scene, layers) {
    const single = layers.length === 1 ? layers[0] : null;
    const roles = [...new Set(layers.map((layer) => layer.role))];
    const style = (single ?? layers[0]).style;
    const isText = layers.every((layer) => layer.type === 'text');
    const isImage = layers.every((layer) => layer.type === 'image');

    const scopeSwitch = el(
      'div',
      { class: 'scope-switch' },
      el('span', { class: 'hint', text: 'Style edits apply to' }),
      el(
        'div',
        { class: 'segmented' },
        scopeButton('layer', layers.length === 1 ? 'this layer' : `these ${layers.length} layers`),
        scopeButton(
          'preset',
          roles.length === 1
            ? `every “${roleInfo(roles[0])?.label ?? roles[0]}”`
            : 'each role (preset)',
        ),
      ),
    );

    const header = [
      el('h3', { text: layers.length === 1 ? single.name : `${layers.length} layers selected` }),
      field(
        'Role',
        select({
          value: roles.length === 1 ? roles[0] : '',
          options: [
            ...(roles.length > 1 ? [{ value: '', label: 'mixed' }] : []),
            ...ROLES.map((role) => ({ value: role.id, label: role.label })),
          ],
          onCommit: (role) => {
            if (!role) return;
            for (const layer of layers) store.setBlockRole(scene.handout.id, layer.id, role);
          },
        }),
        el('span', { class: 'hint', text: 'The role is what the text is for; the preset decides how it looks.' }),
      ),
      scopeSwitch,
    ];

    const textFields = isText
      ? [
          el('h3', { text: 'Type' }),
          field(
            'Font',
            el('button', {
              type: 'button',
              class: 'button font-open-button',
              // The label of a layer with no face says so rather than showing an
              // empty box; "Choose a font" is also the instruction.
              text: style.fontFaceLabel || 'Choose a font…',
              title: 'Open the font panel (F). Arrow keys browse, and the canvas follows.',
              on: { click: () => onBrowseFonts(style.fontFaceId ?? null) },
            }),
            single ? overrideBadge(single, 'fontFaceId') : null,
          ),
          single?.fontFallback
            ? el('p', {
                class: 'warning',
                text: 'No font chosen — drawing in a fallback face. Open the font panel to pick one.',
              })
            : null,
          el(
            'div',
            { class: 'field-row' },
            field(
              'Size',
              numberInput({ value: style.size, min: 4, step: 1, onCommit: (size) => applyStyle({ size }, 'change size') }),
              single ? overrideBadge(single, 'size') : null,
            ),
            field(
              'Colour',
              colourInput({
                value: style.colour,
                label: 'change colour',
                onCommit: (colour) => applyStyle({ colour }, 'change colour'),
              }),
              single ? overrideBadge(single, 'colour') : null,
            ),
          ),
          el(
            'div',
            { class: 'field-row' },
            field(
              'Align',
              select({
                value: style.align,
                options: [
                  { value: 'left', label: 'Left' },
                  { value: 'center', label: 'Centre' },
                  { value: 'right', label: 'Right' },
                ],
                onCommit: (align) => applyStyle({ align }, 'change alignment'),
              }),
              single ? overrideBadge(single, 'align') : null,
            ),
            field(
              'Vertical',
              select({
                value: style.valign,
                options: [
                  { value: 'top', label: 'Top' },
                  { value: 'middle', label: 'Middle' },
                  { value: 'bottom', label: 'Bottom' },
                ],
                onCommit: (valign) => applyStyle({ valign }, 'change alignment'),
              }),
              single ? overrideBadge(single, 'valign') : null,
            ),
          ),
          el(
            'div',
            { class: 'field-row' },
            field(
              'Line height',
              numberInput({
                value: style.lineHeight,
                step: 0.05,
                min: 0.5,
                onCommit: (lineHeight) => applyStyle({ lineHeight }, 'change line height'),
              }),
              single ? overrideBadge(single, 'lineHeight') : null,
            ),
            field(
              'Tracking',
              numberInput({
                value: style.letterSpacing,
                step: 0.1,
                onCommit: (letterSpacing) => applyStyle({ letterSpacing }, 'change tracking'),
              }),
              single ? overrideBadge(single, 'letterSpacing') : null,
            ),
          ),
        ]
      : [];

    const imageFields = isImage
      ? [
          el('h3', { text: 'Image' }),
          field(
            'File',
            el('input', {
              type: 'file',
              accept: 'image/*',
              class: 'compact',
              on: {
                change: async (event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  const asset = await addImageAsset(file);
                  for (const layer of layers) store.setBlockAsset(scene.handout.id, layer.id, asset.id);
                  requestRender();
                },
              },
            }),
            el('span', { class: 'hint', text: 'Kept with the document — the bytes are saved, not a path.' }),
          ),
          field(
            'Fit',
            select({
              value: style.fit,
              options: [
                { value: 'contain', label: 'Contain' },
                { value: 'cover', label: 'Cover (crop)' },
                { value: 'fill', label: 'Stretch' },
              ],
              onCommit: (fit) => applyStyle({ fit }, 'change fit'),
            }),
            single ? overrideBadge(single, 'fit') : null,
          ),
        ]
      : [];

    const common = [
      el('h3', { text: 'Layer' }),
      // Blend and Opacity are at the head of the Layers tab now (ui/layer-head.js),
      // where Photoshop keeps them. Not repeated here: two copies of one control
      // are two things that can disagree.
      el('p', { class: 'hint', text: 'Blend and opacity are at the top of the Layers tab.' }),
      el(
        'div',
        { class: 'panel-row' },
        el('button', {
          type: 'button',
          class: 'button',
          text: layers.some((layer) => layer.hidden) ? 'Show' : 'Hide',
          on: {
            click: () => {
              const hide = !layers.some((layer) => layer.hidden);
              store.setLayerState(scene.handout.id, layers.map((layer) => layer.id), { hidden: hide });
            },
          },
        }),
        el('button', {
          type: 'button',
          class: 'button',
          text: layers.some((layer) => layer.locked) ? 'Unlock' : 'Lock',
          on: {
            click: () => {
              const lock = !layers.some((layer) => layer.locked);
              store.setLayerState(scene.handout.id, layers.map((layer) => layer.id), { locked: lock });
            },
          },
        }),
        el('button', {
          type: 'button',
          class: 'button danger',
          text: 'Delete',
          title: 'Removes the block from the shared content — every variant loses it too',
          on: { click: () => store.removeBlocks(scene.handout.id, layers.map((layer) => layer.id)) },
        }),
      ),
    ];

    const placement = single
      ? [
          el('h3', { text: 'Placement' }),
          el('p', {
            class: 'hint',
            text:
              single.frameSource === 'override'
                ? 'Placed by hand on this sheet (an override).'
                : single.frameSource === 'preset'
                  ? 'Placed by the preset. Dragging it writes an override.'
                  : 'Auto-placed: the preset has no frame for this role.',
          }),
          el(
            'div',
            { class: 'field-row' },
            field('X', numberInput({ value: single.frame.x, onCommit: (x) => setFrame(single, { x }) })),
            field('Y', numberInput({ value: single.frame.y, onCommit: (y) => setFrame(single, { y }) })),
          ),
          el(
            'div',
            { class: 'field-row' },
            field('Width', numberInput({ value: single.frame.w, min: 12, onCommit: (w) => setFrame(single, { w }) })),
            field('Height', numberInput({ value: single.frame.h, min: 12, onCommit: (h) => setFrame(single, { h }) })),
          ),
          field(
            'Rotation',
            numberInput({
              value: single.frame.rotation,
              step: 0.5,
              onCommit: (rotation) => setFrame(single, { rotation }),
            }),
          ),
          el(
            'div',
            { class: 'panel-row' },
            single.type === 'text'
              ? el('button', {
                  type: 'button',
                  class: 'button',
                  text: 'Fit height to text',
                  on: {
                    click: () => {
                      const height = layoutText(single.text, single.style, single.frame.w).height;
                      setFrame(single, { h: Math.ceil(height) });
                    },
                  },
                })
              : null,
            single.frameSource === 'override'
              ? el('button', {
                  type: 'button',
                  class: 'button',
                  text: 'Reset to preset placement',
                  on: { click: () => store.clearFrame(scene.handout.id, single.id) },
                })
              : null,
          ),
          single.overriddenKeys.length > 0
            ? el('button', {
                type: 'button',
                class: 'button',
                text: `Clear all ${single.overriddenKeys.length} style overrides`,
                on: { click: () => store.clearStyleOverride(scene.handout.id, single.id) },
              })
            : null,
        ]
      : [];

    return [...header, ...textFields, ...imageFields, ...common, ...effectsSection(layers, style, single), ...placement];
  }

  /**
   * LAYER EFFECTS (decision 46): drop shadow and outer glow, Photoshop's two
   * that a handout actually uses. Each is a checkbox that switches it on and,
   * once on, its few numbers. They are style keys like everything else, so the
   * scope switch above decides whether they go on this layer or the preset.
   */
  function effectsSection(layers, style, single) {
    const toggle = (key, label) =>
      el(
        'label',
        { class: 'effect-toggle' },
        el('input', {
          type: 'checkbox',
          id: `effect-${key}`,
          checked: Boolean(style[key]),
          on: { change: (event) => applyStyle({ [key]: event.target.checked }, `toggle ${label}`) },
        }),
        el('span', { text: label }),
        single ? overrideBadge(single, key) : null,
      );
    const percent = (key, label) =>
      field(
        label,
        slider({ value: style[key], min: 0, max: 1, step: 0.01, label: `change ${label.toLowerCase()}`, onCommit: (v) => applyStyle({ [key]: v }) }),
        el('span', { class: 'hint', text: `${Math.round(style[key] * 100)}%` }),
      );
    const number = (key, label, min, max) =>
      field(label, numberInput({ value: style[key], min, max, step: 1, onCommit: (v) => applyStyle({ [key]: Math.min(max, Math.max(min, v)) }) }));
    const blend = (key) =>
      field(
        'Blend',
        select({
          value: style[key],
          options: [
            { value: 'multiply', label: 'Multiply' },
            { value: 'normal', label: 'Normal' },
            { value: 'screen', label: 'Screen' },
          ],
          onCommit: (v) => applyStyle({ [key]: v }),
        }),
      );

    const shadow = style.shadow
      ? [
          el(
            'div',
            { class: 'field-row' },
            field('Colour', colourInput({ value: style.shadowColour, allowAlpha: false, label: 'change shadow colour', onCommit: (v) => applyStyle({ shadowColour: v }) })),
            blend('shadowBlend'),
          ),
          percent('shadowOpacity', 'Opacity'),
          el(
            'div',
            { class: 'field-row' },
            number('shadowAngle', 'Angle °', -180, 360),
            number('shadowDistance', 'Distance', 0, 200),
          ),
          number('shadowSize', 'Size', 0, 100),
        ]
      : [];
    const glow = style.glow
      ? [
          el(
            'div',
            { class: 'field-row' },
            field('Colour', colourInput({ value: style.glowColour, allowAlpha: false, label: 'change glow colour', onCommit: (v) => applyStyle({ glowColour: v }) })),
            blend('glowBlend'),
          ),
          percent('glowOpacity', 'Opacity'),
          number('glowSize', 'Size', 0, 100),
        ]
      : [];

    return [
      el('h3', { text: 'Effects' }),
      toggle('shadow', 'Drop shadow'),
      ...shadow,
      toggle('glow', 'Outer glow'),
      ...glow,
      el('p', {
        class: 'hint',
        text: 'Fill, at the top of the Layers tab, fades the layer but not its effects — for a shadow with no words.',
      }),
    ];
  }

  function scopeButton(value, label) {
    return el('button', {
      type: 'button',
      class: `segment${styleScope() === value ? ' is-on' : ''}`,
      text: label,
      on: {
        click: () => {
          setStyleScope(value);
          update();
        },
      },
    });
  }

  function setFrame(layer, patch) {
    store.setFrame(store.activeHandoutId, layer.id, { ...layer.frame, ...patch }, 'change placement');
  }

  function update() {
    // Held while the colour picker is anchored to one of our swatches, and
    // self-healing: if the picker has moved on, the hold is stale and dropped.
    if (pickerAnchor) {
      if (isPickerOpenFor(pickerAnchor)) return;
      pickerAnchor = null;
    }
    const scene = getScene();
    if (!scene) {
      render(container, el('p', { class: 'hint', text: 'Create a handout to begin.' }));
      return;
    }
    const layers = selectedLayers(scene);
    render(container, layers.length === 0 ? handoutSection(scene) : layerSection(scene, layers));
  }

  return { update };
}

function round(value) {
  return Number.isInteger(value) ? value : Math.round(value * 100) / 100;
}

/**
 * Falls back to the default ink for anything the colour module cannot read.
 * Presets are user data and can be hand-edited, so "the preset says `chartreuse`"
 * has to produce a working picker rather than a black one or a thrown error.
 */
function sanitiseColour(value) {
  return parseColour(value) ? value : STYLE_DEFAULTS.colour;
}

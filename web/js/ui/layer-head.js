/**
 * layer-head.js -- Blend and Opacity at the head of the layer list.
 *
 * Where Photoshop keeps them, and where Emanuele's reference screenshot showed
 * them (docs/ui-handoff.md §1). They moved here from the Properties panel on
 * 2026-10-08 and are no longer in it: one control in two places is two things
 * that can disagree.
 *
 * BUILT ONCE AND UPDATED IN PLACE, unlike the panels around it, which rebuild
 * from scratch. That is deliberate and it is what makes the wheel-scrub safe
 * here without a hold: a rebuild would replace the `<select>` the wheel is over
 * (see ui/wheel-cycle.js), and an opacity drag would lose its slider mid-drag.
 * Controls that are never replaced cannot be pulled out from under the pointer.
 *
 * What it edits is the SELECTION, through the shared style scope
 * (ui/style-scope.js) -- so "this layer" versus "every title" means the same
 * thing here as in the inspector's switch. With nothing selected the controls
 * are disabled rather than hidden: a control that appears and disappears is one
 * nobody learns is there.
 *
 * FILL arrived with shadow and glow (decision 46). Until then it was left out on
 * purpose (decision 36): with no effects, Fill and Opacity would have done the
 * same thing.
 */

import { el, render } from './dom.js';
import { BLEND_MODES } from '../render/blend-modes.js';
import { applyStyleTo } from './style-scope.js';
import { attachWheelCycle, wheelRunActive } from './wheel-cycle.js';
import { icon } from './icons.js';
import { maskThumb } from './mask-thumb.js';
import { maskCanvasFor, invertedMaskCanvas, maskAssetFrom } from '../model/masks.js';

const BLEND_OPTIONS = BLEND_MODES.map((mode) => ({ value: mode.id, label: mode.label }));

/**
 * @param {{container: HTMLElement, store: Object, getScene: () => ?Object}} options
 */
export function createLayerHead({ container, store, getScene, onPaintMask = () => {} }) {
  function selected() {
    const scene = getScene();
    if (!scene) return { scene: null, layers: [] };
    return { scene, layers: scene.resolved.layers.filter((layer) => store.isSelected(layer.id)) };
  }

  function apply(patch, label) {
    const { scene, layers } = selected();
    applyStyleTo(store, scene, layers, patch, label);
  }

  const blend = el(
    'select',
    {
      id: 'layer-blend',
      class: 'compact',
      title: 'Blend mode. Scroll over it to walk the list — the whole walk is one undo step.',
      on: { change: (event) => apply({ blendMode: event.target.value }, 'change blend mode') },
    },
    BLEND_OPTIONS.map((option) => el('option', { value: option.value, text: option.label })),
  );
  attachWheelCycle(blend, BLEND_OPTIONS, (blendMode) => apply({ blendMode }, 'change blend mode'), {
    store,
    label: 'change blend mode',
    onEnd: () => update(),
  });

  // A slider's drag is one undo step: begin on the first input, commit on
  // change -- the same shape as the inspector's sliders.
  let sliding = false;
  function percentSlider(id, key, label, title) {
    const value = el('span', { class: 'layer-head-value' });
    const input = el('input', {
      id,
      type: 'range',
      min: 0,
      max: 1,
      step: 0.01,
      title,
      on: {
        input: (event) => {
          if (!sliding) {
            store.begin(label);
            sliding = true;
          }
          apply({ [key]: Number(event.target.value) }, label);
          value.textContent = `${Math.round(Number(event.target.value) * 100)}%`;
        },
        change: () => {
          store.commit();
          sliding = false;
        },
      },
    });
    return { input, value };
  }
  const { input: opacity, value: percent } = percentSlider('layer-opacity', 'opacity', 'change opacity', 'Opacity: fades the layer AND its effects');
  // FILL (decision 46): fades the layer's own paint and leaves its shadow and
  // glow at full strength. Decision 36 kept it out while there were no effects,
  // because then it would have been Opacity twice; now it is not.
  const { input: fill, value: fillPercent } = percentSlider('layer-fill', 'fill', 'change fill', 'Fill: fades the layer’s own paint, not its shadow or glow');

  const reset = el('button', {
    type: 'button',
    class: 'reset-badge',
    text: 'override ✕',
    title: 'This sheet overrides the preset’s blend mode here. Click to go back to the preset.',
    on: {
      click: () => {
        const { layers } = selected();
        if (layers.length === 1) store.clearStyleOverride(store.activeHandoutId, layers[0].id, ['blendMode']);
      },
    },
  });

  const note = el('p', { class: 'hint layer-head-note' });

  /**
   * THE MASK ROW (decision 45): Photoshop's "add layer mask" button, and once
   * there is a mask, its picture and the three things you do to one -- switch it
   * off to compare, invert it, throw it away. Rebuilt on each update; unlike the
   * Blend box above, nothing in it is ever under a running gesture.
   */
  const maskRow = el('div', { class: 'layer-head-mask', id: 'layer-mask-row' });

  function maskButton(id, iconName, title, onClick, extra = '') {
    return el('button', { type: 'button', id, class: `icon-button${extra}`, title, on: { click: onClick } }, icon(iconName));
  }

  function renderMaskRow(layers) {
    maskRow.replaceChildren();
    if (layers.length !== 1) return;
    const [layer] = layers;
    const hid = store.activeHandoutId;
    const label = el('span', { class: 'layer-head-label', text: 'Mask' });
    if (!layer.mask) {
      maskRow.append(
        label,
        el('button', {
          type: 'button',
          id: 'mask-add',
          class: 'button compact-button',
          text: '+ Add mask',
          title: 'Give this layer a mask that shows everything, ready to paint (Photoshop’s Add layer mask)',
          on: {
            click: async () => {
              const assetId = await maskAssetFrom(maskCanvasFor(layer));
              store.setLayerMask(hid, layer.id, { assetId, enabled: true }, 'add mask');
              onPaintMask();
            },
          },
        }),
        el('span', { class: 'hint', text: 'or just paint with the brush (B)' }),
      );
      return;
    }
    const thumb = maskThumb(layer, { size: 30, className: `mask-thumb${layer.mask.enabled ? '' : ' is-off'}` });
    thumb.title = 'White shows the layer, black hides it. Click to paint.';
    thumb.addEventListener('click', () => onPaintMask());
    maskRow.append(
      label,
      thumb,
      maskButton('mask-paint', 'brush', 'Paint this mask (B)', () => onPaintMask()),
      maskButton(
        'mask-toggle',
        layer.mask.enabled ? 'visible' : 'hidden',
        layer.mask.enabled ? 'Switch the mask off, to compare' : 'Switch the mask back on',
        () => store.setLayerMask(hid, layer.id, { enabled: !layer.mask.enabled }, layer.mask.enabled ? 'disable mask' : 'enable mask'),
        layer.mask.enabled ? ' is-on' : '',
      ),
      maskButton('mask-invert', 'invertMask', 'Invert: hidden becomes shown and shown becomes hidden', async () => {
        const assetId = await maskAssetFrom(invertedMaskCanvas(layer));
        store.setLayerMask(hid, layer.id, { assetId }, 'invert mask');
      }),
      maskButton('mask-delete', 'remove', 'Delete the mask: the whole layer shows again', () => store.removeLayerMask(hid, layer.id), ' danger'),
    );
  }

  render(
    container,
    el(
      'div',
      { class: 'layer-head' },
      el('label', { class: 'layer-head-field' }, el('span', { text: 'Blend' }), blend, reset),
      el('label', { class: 'layer-head-field' }, el('span', { text: 'Opacity' }), opacity, percent),
      el('label', { class: 'layer-head-field' }, el('span', { text: 'Fill' }), fill, fillPercent),
      maskRow,
      note,
    ),
  );

  function update() {
    // Mid-gesture the controls already show what the user is doing; writing the
    // store's value back would only fight them.
    if (sliding || wheelRunActive()) return;
    const { layers } = selected();
    const none = layers.length === 0;
    blend.disabled = none;
    opacity.disabled = none;
    fill.disabled = none;
    renderMaskRow(layers);
    if (none) {
      blend.value = 'normal';
      opacity.value = 1;
      percent.textContent = '—';
      fill.value = 1;
      fillPercent.textContent = '—';
      reset.hidden = true;
      note.textContent = 'Select a layer to set how it blends.';
      return;
    }
    const style = layers[0].style;
    const mixed = layers.some((layer) => layer.style.blendMode !== style.blendMode);
    blend.value = style.blendMode;
    opacity.value = style.opacity;
    percent.textContent = `${Math.round(style.opacity * 100)}%`;
    fill.value = style.fill ?? 1;
    fillPercent.textContent = `${Math.round((style.fill ?? 1) * 100)}%`;
    reset.hidden = !(layers.length === 1 && layers[0].overriddenKeys.includes('blendMode'));
    // The question a Photoshop user has here is "what is it blending WITH" -- and
    // the answer is the one thing this app does differently from a scene-graph
    // editor, so it is said rather than left to be inferred (decision 36).
    note.textContent = mixed
      ? `Mixed blend modes across ${layers.length} layers; choosing one sets them all.`
      : style.blendMode === 'normal'
        ? ''
        : 'Mixed with the page and the layers below it, not the canvas around the sheet. The export is identical.';
  }

  return { update };
}

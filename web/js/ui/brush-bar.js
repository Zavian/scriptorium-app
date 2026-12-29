/**
 * brush-bar.js -- the mask brush's options, in a bar across the top of the
 * canvas while the brush is the tool (decision 45).
 *
 * Photoshop puts a tool's options in a bar above the canvas, and that is where
 * someone reaching for "brush size" will look. It is shown only while the brush
 * is active, so it costs no room the rest of the time.
 *
 * Hide / Reveal is a two-state switch rather than a colour well: a mask has only
 * two paints, and naming them after what they DO is clearer than Photoshop's
 * black and white -- X swaps them, as Photoshop's X swaps its colours.
 */

import { el, render } from './dom.js';
import { icon } from './icons.js';
import { BRUSH_LIMITS } from '../interact/mask-brush.js';

/**
 * @param {{container: HTMLElement, brush: Object, onDone: () => void}} options
 */
export function createBrushBar({ container, brush, onDone }) {
  const hide = el('button', {
    type: 'button',
    class: 'segment',
    id: 'brush-hide',
    text: 'Hide',
    title: 'Paint the layer away (X swaps)',
    on: { click: () => setMode('hide') },
  });
  const reveal = el('button', {
    type: 'button',
    class: 'segment',
    id: 'brush-reveal',
    text: 'Reveal',
    title: 'Paint it back (X swaps)',
    on: { click: () => setMode('reveal') },
  });

  function slider(id, label, min, max, step, read, write, format) {
    const value = el('span', { class: 'brush-value' });
    const input = el('input', {
      id,
      type: 'range',
      min,
      max,
      step,
      on: {
        input: (event) => {
          write(Number(event.target.value));
          value.textContent = format(read());
        },
      },
    });
    return { node: el('label', { class: 'brush-field' }, el('span', { text: label }), input, value), input, value, read, format };
  }

  const size = slider('brush-size', 'Size', BRUSH_LIMITS.minSize, 300, 1, () => brush.settings.size, (v) => brush.set({ size: v }), (v) => `${v}px`);
  const hardness = slider('brush-hardness', 'Hardness', 0, 1, 0.01, () => brush.settings.hardness, (v) => brush.set({ hardness: v }), (v) => `${Math.round(v * 100)}%`);
  const opacity = slider('brush-opacity', 'Opacity', 0.01, 1, 0.01, () => brush.settings.opacity, (v) => brush.set({ opacity: v }), (v) => `${Math.round(v * 100)}%`);

  render(
    container,
    el('span', { class: 'brush-title' }, icon('brush'), el('span', { text: 'Mask brush' })),
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'Paint' }, hide, reveal),
    size.node,
    hardness.node,
    opacity.node,
    el('span', { class: 'hint brush-hint', text: '[ ] size · X swap · V to stop' }),
    el('button', { type: 'button', class: 'button compact-button', id: 'brush-done', text: 'Done', on: { click: () => onDone() } }),
  );

  function setMode(mode) {
    brush.set({ mode });
    update();
  }

  function update() {
    hide.classList.toggle('is-on', brush.settings.mode === 'hide');
    reveal.classList.toggle('is-on', brush.settings.mode === 'reveal');
    for (const field of [size, hardness, opacity]) {
      field.input.value = field.read();
      field.value.textContent = field.format(field.read());
    }
  }

  update();
  return { update };
}

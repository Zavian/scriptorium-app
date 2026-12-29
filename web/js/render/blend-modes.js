/**
 * blend-modes.js -- the blend modes a layer may have, and nothing else.
 *
 * ONE TABLE, so the renderer, the inspector, the paper manifest and the test
 * harness all agree on what "multiply" is called and what it does. A blend mode
 * that exists in the inspector and not in the renderer draws nothing and says
 * nothing; a mode spelled `soft-light` in one place and `softLight` in another
 * silently falls back to Normal. Both are the kind of bug that looks like *a*
 * result, which is why this list is the single source of truth.
 *
 * TWO KINDS OF MODE, and the difference is an implementation detail everywhere
 * except in render/compositor.js:
 *
 *   - `composite` -- Canvas 2D already has it, as a `globalCompositeOperation`
 *     value. Those are the W3C Compositing and Blending spec's separable blend
 *     functions, implemented by the browser's rasteriser. Use them where they
 *     exist: hand-rolling multiply in JavaScript would be slower, and would
 *     differ from the browser in the last bit of every channel.
 *   - `blend` -- a per-channel function Canvas does NOT have. Photoshop's
 *     Linear Light and Divide are the two Emanuele named that fall in this
 *     group, and they are computed pixel by pixel in the compositor.
 *
 * The `blend` functions take and return NON-premultiplied channel values in
 * 0..1 and know nothing about alpha. The compositor applies the spec's alpha
 * compositing around them (see `blendPixels` there), so a hand-rolled mode over
 * a semi-transparent layer behaves exactly as a native one does.
 *
 * NAMING. The ids are the spec's spelling (`soft-light`, `color-dodge`) because
 * for the native modes the id IS the Canvas value, and a second spelling is a
 * second thing to keep in step. The labels are Emanuele's: British spelling,
 * Photoshop's names, because that is the panel he is comparing this against.
 */

/** 0..1 clamp. Blend functions may legitimately leave the range; the spec clamps. */
const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * Every mode, in the order the inspector lists them -- which is Photoshop's
 * grouping (normal, darken, lighten, contrast) rather than alphabetical,
 * because that is the order the muscle memory expects.
 */
export const BLEND_MODES = [
  { id: 'normal', label: 'Normal', composite: 'source-over' },

  // Darken group
  { id: 'darken', label: 'Darken', composite: 'darken' },
  { id: 'multiply', label: 'Multiply', composite: 'multiply' },
  { id: 'color-burn', label: 'Colour burn', composite: 'color-burn' },

  // Lighten group
  { id: 'lighten', label: 'Lighten', composite: 'lighten' },
  { id: 'screen', label: 'Screen', composite: 'screen' },
  { id: 'color-dodge', label: 'Colour dodge', composite: 'color-dodge' },

  // Contrast group
  { id: 'overlay', label: 'Overlay', composite: 'overlay' },
  { id: 'soft-light', label: 'Soft light', composite: 'soft-light' },
  { id: 'hard-light', label: 'Hard light', composite: 'hard-light' },
  {
    id: 'linear-light',
    label: 'Linear light',
    // Linear burn and linear dodge in one: below mid-grey the layer subtracts,
    // above it adds, both linearly. Canvas has neither half, so it is computed.
    blend: (backdrop, source) => clamp01(backdrop + 2 * source - 1),
  },

  // Comparative
  { id: 'difference', label: 'Difference', composite: 'difference' },
  { id: 'exclusion', label: 'Exclusion', composite: 'exclusion' },
  {
    id: 'divide',
    label: 'Divide',
    // Photoshop's Divide: backdrop / source. A source channel of 0 divides by
    // nothing, and Photoshop's answer there is white -- which is also the limit
    // as the divisor approaches zero, so the special case is not a fudge.
    blend: (backdrop, source) => (source <= 0 ? 1 : clamp01(backdrop / source)),
  },
];

export const BLEND_MODE_IDS = BLEND_MODES.map((mode) => mode.id);

const BY_ID = new Map(BLEND_MODES.map((mode) => [mode.id, mode]));

/**
 * The mode record for an id, falling back to Normal.
 *
 * The fallback is deliberate and it is for OLD DOCUMENTS: a project saved
 * before this stage has no `blendMode` at all, and a project hand-edited by
 * Emanuele may name one that does not exist. Drawing such a layer normally is
 * the only answer that keeps the sheet openable; throwing would lose the
 * document, and skipping the layer would lose its content.
 *
 * @param {?string} id
 * @returns {{id: string, label: string, composite?: string, blend?: Function}}
 */
export function blendModeInfo(id) {
  return BY_ID.get(id) ?? BY_ID.get('normal');
}

/** True when a layer can be painted straight onto the page with no grouping. */
export function isNormalBlend(id) {
  return blendModeInfo(id).id === 'normal';
}

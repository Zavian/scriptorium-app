/**
 * handout.js -- one sheet placed on the infinite canvas (an "artboard").
 *
 * A handout is the join between content and presentation, plus everything that
 * is true of *this sheet only*:
 *
 *   contentId / presetId   what it says / how it looks (both shared, by id)
 *   position / size        where it sits on the canvas and how big the page is
 *   frames   [blockId]     placement the user dragged, overriding the preset
 *   styles   [blockId]     style diffs against the preset
 *   z        [blockId]     reordering that differs from the preset's role order
 *   state    [blockId]     hidden / locked -- editor state for this sheet
 *   page                   page-style diffs (its own background)
 *
 * Every one of those maps is an OVERRIDE, stored as a diff and nothing else
 * (docs/data-model.md rule 3). Delete the whole map and the sheet still renders
 * correctly from its preset, just less specifically. That property is what
 * keeps a preset swap working.
 *
 * `state` is the one thing the original design had no home for: whether a layer
 * is hidden or locked is neither content nor a reusable look. It is per-sheet
 * editor state, so it lives here, beside the other per-sheet maps. See
 * CLAUDE.md decision 8.
 */

import { newId } from './ids.js';

/** Handout sizes offered in the UI. Screen pixels; there is no DPI here (decision 4). */
export const PAGE_SIZES = [
  { id: 'letter-portrait', label: 'Letter, portrait', width: 816, height: 1056 },
  { id: 'letter-landscape', label: 'Letter, landscape', width: 1056, height: 816 },
  { id: 'a4-portrait', label: 'A4-ish, portrait', width: 794, height: 1123 },
  { id: 'a5-portrait', label: 'A5-ish, portrait', width: 559, height: 794 },
  { id: 'note', label: 'Torn note', width: 560, height: 420 },
  { id: 'square', label: 'Square', width: 800, height: 800 },
];

/**
 * @param {{name?: string, contentId: string, presetId: string,
 *          position?: {x: number, y: number}, width?: number, height?: number}} spec
 */
export function createHandout({
  name = 'Handout',
  contentId,
  presetId,
  position = { x: 0, y: 0 },
  width = 816,
  height = 1056,
}) {
  return {
    id: newId('ho'),
    name,
    contentId,
    presetId,
    position: { ...position },
    size: { width, height },
    page: {},
    frames: {},
    styles: {},
    z: {},
    state: {},
    /** User-made groups of layers on this sheet: model/layer-groups.js, decision 41. */
    groups: [],
    /** Per-layer masks on this sheet: { [blockId]: { assetId, enabled } }. Decision 45. */
    masks: {},
  };
}

/** The handout's rectangle in world (canvas) coordinates. */
export function handoutBounds(handout) {
  return {
    x: handout.position.x,
    y: handout.position.y,
    width: handout.size.width,
    height: handout.size.height,
  };
}

/** Resolved page style: the preset's page with this sheet's overrides applied. */
export function resolvePage(handout, preset) {
  return { ...preset.page, ...handout.page };
}

/** Per-block instance state, with both flags always present. */
export function layerState(handout, blockId) {
  const state = handout.state[blockId] ?? {};
  return { hidden: Boolean(state.hidden), locked: Boolean(state.locked) };
}

/** Page-coordinate point -> world point, honouring the handout's position. */
export function pageToWorld(handout, x, y) {
  return { x: handout.position.x + x, y: handout.position.y + y };
}

/** World point -> page coordinates (0,0 at the sheet's top-left corner). */
export function worldToPage(handout, x, y) {
  return { x: x - handout.position.x, y: y - handout.position.y };
}

/**
 * A free spot for a new handout: to the right of the rightmost existing one,
 * with a gap. Crude on purpose -- the canvas is infinite and the user drags
 * things where they want them; what matters is never dropping a new sheet on
 * top of an old one.
 */
export function nextHandoutPosition(handouts, width) {
  if (handouts.length === 0) return { x: 0, y: 0 };
  const gap = 80;
  let right = -Infinity;
  let top = 0;
  for (const handout of handouts) {
    const edge = handout.position.x + handout.size.width;
    if (edge > right) {
      right = edge;
      top = handout.position.y;
    }
  }
  return { x: right + gap, y: top };
}

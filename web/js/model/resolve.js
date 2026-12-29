/**
 * resolve.js -- render(content, preset, overrides) -> layers.
 *
 * This is the function docs/data-model.md promises, and it is the only place
 * that knows how content, a preset and a handout's overrides combine. Nothing
 * downstream (renderer, hit-testing, panels, and later export) is allowed to
 * reach past it into the raw model, which is what makes a variant swap a
 * one-line change: point the handout at another preset and re-resolve.
 *
 * A resolved layer is a VALUE, not state. It is rebuilt from the model on every
 * change and never edited in place. Editing text writes to the block; editing a
 * style writes to the preset role or to an explicit override; moving a layer
 * writes a frame override. If you ever find code mutating a resolved layer and
 * expecting it to persist, that is the bug.
 */

import { blockDisplayName, roleFlows } from './content.js';
import { resolveStyle, roleFrame, roleZ } from './preset.js';
import { layerState, resolvePage } from './handout.js';

/** How far each extra un-flowed block of the same role is offset, in px. */
const CASCADE_STEP = 28;

/**
 * @param {Object} options
 * @param {Object} options.handout
 * @param {Object} options.content
 * @param {Object} options.preset
 * @param {(layer: {type: string, text: string, style: Object, width: number, assetId: ?string}) => number} options.measure
 *   Returns the natural height in px of a block's contents at a given width.
 *   Injected because measurement needs a canvas (or an image), and this module
 *   must stay testable and free of the DOM.
 * @returns {{handoutId: string, page: Object, layers: Array}}
 */
export function resolveHandout({ handout, content, preset, measure }) {
  const page = resolvePage(handout, preset);
  const pageWidth = handout.size.width;
  const pageHeight = handout.size.height;
  const pad = (page.padding ?? 0.08) * Math.min(pageWidth, pageHeight);

  /** Cursor for roles that flow: roleId -> next free y inside the role frame. */
  const flowCursor = new Map();
  /** How many blocks of a non-flowing role we have already placed (cascade). */
  const placedCount = new Map();
  /** Fallback column for roles the preset says nothing about. */
  const autoColumn = { x: pad, width: pageWidth - pad * 2, cursorY: pad };

  const layers = content.blocks.map((block, index) => {
    const { style, overriddenKeys, fromPreset } = resolveStyle(preset, block.role, handout.styles[block.id]);
    const state = layerState(handout, block.id);
    const override = handout.frames[block.id] ?? null;
    const normalised = roleFrame(preset, block.role);
    const presetFrame = normalised
      ? {
          x: normalised.x * pageWidth,
          y: normalised.y * pageHeight,
          w: normalised.w * pageWidth,
          h: normalised.h * pageHeight,
          rotation: normalised.rotation ?? 0,
        }
      : null;

    let frame;
    let frameSource;
    let autoHeight = false;

    if (override) {
      frame = {
        x: override.x,
        y: override.y,
        w: override.w,
        h: override.h,
        rotation: override.rotation ?? 0,
      };
      frameSource = 'override';
    } else if (presetFrame) {
      frameSource = 'preset';
      const flows = roleFlows(block.role);
      const seen = placedCount.get(block.role) ?? 0;
      placedCount.set(block.role, seen + 1);

      const x = presetFrame.x + (flows ? 0 : seen * CASCADE_STEP);
      const w = presetFrame.w;
      let y = presetFrame.y + (flows ? 0 : seen * CASCADE_STEP);
      if (flows) {
        y = flowCursor.has(block.role) ? flowCursor.get(block.role) : presetFrame.y;
      }

      let h = presetFrame.h;
      if (block.type === 'text') {
        // Text boxes grow with their text rather than clipping it. For a role
        // that flows, the measured height IS the height; for a single placed
        // role the preset's height is a minimum, so a one-word title still
        // occupies the space the preset designed for it.
        const measured = measure({ type: block.type, text: String(block.value ?? ''), style, width: w });
        h = flows ? measured : Math.max(measured, presetFrame.h);
        autoHeight = true;
      }
      if (flows) flowCursor.set(block.role, y + h + style.paragraphGap * style.size);
      frame = { x, y, w, h, rotation: presetFrame.rotation };
    } else {
      // The preset has no opinion about this role: stack it down the page in a
      // padded column. Visibly plain, which is the honest outcome -- it means
      // the preset needs a frame for this role.
      frameSource = 'auto';
      const w = autoColumn.width;
      const measured =
        block.type === 'text'
          ? measure({ type: block.type, text: String(block.value ?? ''), style, width: w })
          : Math.min(w * 0.6, pageHeight * 0.3);
      autoHeight = block.type === 'text';
      frame = { x: autoColumn.x, y: autoColumn.cursorY, w, h: measured, rotation: 0 };
      autoColumn.cursorY += measured + style.paragraphGap * style.size;
    }

    return {
      id: block.id,
      blockId: block.id,
      handoutId: handout.id,
      contentIndex: index,
      role: block.role,
      type: block.type,
      name: blockDisplayName(block),
      text: block.type === 'text' ? String(block.value ?? '') : null,
      assetId: block.type === 'image' ? (block.value?.assetId ?? null) : null,
      frame,
      frameSource,
      autoHeight,
      style,
      /** Style keys this sheet overrides, so the inspector can say "overridden". */
      overriddenKeys,
      /** The style the preset alone would have produced, for "reset to preset". */
      presetStyle: fromPreset,
      /** Rule 4: a preset naming no font must degrade visibly and say so. */
      fontFallback: block.type === 'text' && !style.fontFaceId,
      z: handout.z[block.id] ?? roleZ(preset, block.role),
      zOverridden: Object.prototype.hasOwnProperty.call(handout.z, block.id),
      hidden: state.hidden,
      locked: state.locked,
      /** `{ assetId, enabled }` or null. Per sheet; see model/masks.js. */
      mask: handout.masks?.[block.id] ?? null,
    };
  });

  // Bottom-first, which is the order the renderer wants. Ties fall back to
  // content order so the result is stable and never flickers between frames.
  layers.sort((a, b) => a.z - b.z || a.contentIndex - b.contentIndex);
  return { handoutId: handout.id, page, layers };
}

/**
 * Explicit z values that reproduce a given bottom-to-top order.
 *
 * Reordering writes a z for *every* layer rather than nudging one, because a
 * sparse set of overrides mixed with role defaults produces orders nobody can
 * predict. The cost is that a reordered sheet stops following its preset's
 * role order -- which is what the user just asked for by dragging.
 */
export function zValuesForOrder(blockIdsBottomFirst) {
  const values = {};
  blockIdsBottomFirst.forEach((blockId, index) => {
    values[blockId] = index * 10;
  });
  return values;
}

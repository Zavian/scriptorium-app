/**
 * content.js -- what a handout SAYS. Never how it looks.
 *
 * This is one half of the core architectural requirement in CLAUDE.md
 * (decision 5) and docs/data-model.md: content and presentation are separate,
 * so the same words can be presented several ways and a variant is a preset
 * swap rather than a rebuild.
 *
 * THE RULE, restated where it is easiest to break: a block must never carry a
 * font, size, colour, position or effect. If you are about to add one here,
 * it belongs in a preset role style (model/preset.js) or, when it is genuinely
 * specific to one sheet, in that handout's overrides (model/handout.js).
 *
 * Blocks are tagged by ROLE -- what the text is for -- never by appearance.
 * `role: 'title'`, never `role: 'big-gold-text'`. The preset decides what a
 * title looks like; that is the entire point.
 */

import { newId } from './ids.js';

/**
 * The roles a block can have. This list is deliberately short and about
 * *purpose*: a preset must be able to style every role it meets, and a role
 * nobody can describe the purpose of is a styling name in disguise.
 *
 * `defaultType` is what "add a <role>" creates. `flows` marks roles where
 * several blocks stack in reading order inside one frame (body paragraphs),
 * as opposed to roles that are single placed objects (a title, a signature).
 */
export const ROLES = [
  /**
   * The sheet's own material: a paper, parchment or vellum texture, blended
   * over the page. Added in stage 4 for the paper picker.
   *
   * It is a role and not a flag on the layer because `paper` is a *purpose* in
   * exactly the sense this list is about -- "what is this layer for" is "it is
   * the stuff the handout is printed on" -- and because being a role is what
   * gets it a default stacking position and a default full-page frame without
   * any special case in the resolver. `role: 'paper'` is the honest name;
   * `role: 'full-page-multiply-image'` would be the styling name in disguise
   * that the header warns about.
   */
  { id: 'paper', label: 'Paper texture', defaultType: 'image', flows: false },
  /**
   * Wear and damage laid over the sheet: a fold crease, a cup ring, a scorch.
   *
   * It is a SEPARATE ROLE from `paper` and that is the whole of the stage 4
   * restructure (CLAUDE.md decision 37). The two differ in the two things a
   * role decides -- where it stacks and what frame it gets -- and they differ
   * in opposite directions on both. A paper is the bottom of the stack and is
   * locked to the page; an overlay is the top of the stack and must be freely
   * placeable, because one crease file is meant to be reused across a page at
   * several sizes and angles. Overloading `paper` with both would have meant a
   * flag on the layer deciding which rules applied to it, which is the
   * "styling name in disguise" this list's header warns about, one level up.
   */
  { id: 'overlay', label: 'Wear overlay', defaultType: 'image', flows: false },
  { id: 'title', label: 'Title', defaultType: 'text', flows: false },
  { id: 'heading', label: 'Heading', defaultType: 'text', flows: true },
  { id: 'body', label: 'Body', defaultType: 'text', flows: true },
  { id: 'signature', label: 'Signature', defaultType: 'text', flows: false },
  { id: 'note', label: 'Margin note', defaultType: 'text', flows: true },
  { id: 'watermark', label: 'Watermark', defaultType: 'image', flows: false },
  { id: 'seal', label: 'Seal / stamp', defaultType: 'image', flows: false },
  { id: 'figure', label: 'Figure', defaultType: 'image', flows: false },
];

export const ROLE_IDS = ROLES.map((role) => role.id);

/** Block types implemented in stage 2. `divider`/`spacer` are model-legal but unrendered. */
export const BLOCK_TYPES = ['text', 'image'];

/** @returns {Object|undefined} */
export function roleInfo(roleId) {
  return ROLES.find((role) => role.id === roleId);
}

/** True when several blocks of this role stack vertically in one frame. */
export function roleFlows(roleId) {
  return Boolean(roleInfo(roleId)?.flows);
}

/**
 * Creates an empty content record.
 *
 * @param {string} title Human label for the content itself ("Baron's letter"),
 *   shared by every variant that presents it. Not rendered.
 */
export function createContent({ title = 'Untitled handout' } = {}) {
  return { id: newId('cnt'), title, blocks: [] };
}

/**
 * Creates a block.
 *
 * @param {{role: string, type?: string, value?: *, label?: string}} spec
 *   value -- for text, the string; for image, `{ assetId }`.
 *   label -- optional user name for the block, shown in the layers panel.
 *            Naming a block says what it *is*, not what it looks like, so it
 *            is content and lives here.
 */
export function createBlock({ role, type, value, label = '' }) {
  const info = roleInfo(role);
  if (!info) throw new Error(`Unknown block role: ${role}`);
  const blockType = type ?? info.defaultType;
  if (!BLOCK_TYPES.includes(blockType)) throw new Error(`Unknown block type: ${blockType}`);
  return {
    id: newId('blk'),
    role,
    type: blockType,
    label,
    value: value ?? (blockType === 'text' ? '' : { assetId: null }),
  };
}

/** @returns {Object|undefined} */
export function findBlock(content, blockId) {
  return content.blocks.find((block) => block.id === blockId);
}

/**
 * A short human label for a block, used by the layers panel and by anything
 * that has to name a layer. Prefers the user's label, then an excerpt of the
 * text, then the role -- the same order of preference Photoshop uses.
 */
export function blockDisplayName(block) {
  if (block.label) return block.label;
  if (block.type === 'text') {
    const firstLine = String(block.value ?? '').split('\n')[0].trim();
    if (firstLine) return firstLine.length > 34 ? `${firstLine.slice(0, 33)}…` : firstLine;
    return `Empty ${roleInfo(block.role)?.label.toLowerCase() ?? block.role}`;
  }
  return roleInfo(block.role)?.label ?? block.role;
}

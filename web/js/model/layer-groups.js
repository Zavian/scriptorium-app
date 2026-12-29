/**
 * layer-groups.js -- user-made groups of layers, and their colour labels.
 * SHARED BY BOTH WORKSPACES (2026-10-08, CLAUDE.md decision 41).
 *
 * The request, in Emanuele's words: *"i want to be able to create groups (and
 * isolate a group if possible) of layers, so that i can organize things for me,
 * adding also colors ... to specific pre decided colors, not a color picker but
 * rather something like 'green' 'red' 'orange' and w/e"*.
 *
 * THE PALETTE IS CLOSED. Seven named colours and "none", here and nowhere else.
 * There is no hex field and no picker on a group, and a saved document naming a
 * colour that is not on this list loads as "none" -- he ruled out arbitrary
 * colours in the same sentence he asked for the feature, and a group colour is a
 * LABEL, like Photoshop's layer colours, not a style.
 *
 * WHY ONE MODULE FOR TWO WORKSPACES. The two stores are deliberately separate
 * (decision 20) and each keeps its groups in its own document shape -- per sheet
 * in the handout editor, per map in the diorama maker. What they share is
 * everything that is not storage: the palette, what a group record is, how a
 * saved one is revived, and how a stack of layers is laid out as groups for a
 * panel. That last one is the piece worth sharing most, because "a group is
 * shown where its topmost member is" is a rule two panels could each get
 * subtly wrong in their own way.
 *
 * A GROUP IS CONTIGUOUS IN THE STACK, the way it is in Photoshop. `displayOrder`
 * lays the panel out with each group's members together under its header, and
 * the panels write THAT order back when anything is reordered -- so the stack
 * and the panel cannot drift apart for longer than one edit.
 */

import { newId } from './ids.js';

/**
 * The closed palette. `hex` is what the panels draw; it is also the hue the
 * diorama canvas uses for a grouped layer's wash and outline (decision 41 says
 * how that keeps decision 31's contrast). The order is the order of the swatch
 * row, Photoshop's order.
 */
export const GROUP_COLOURS = Object.freeze([
  { id: 'none', label: 'None', hex: null },
  { id: 'red', label: 'Red', hex: '#e0564f' },
  { id: 'orange', label: 'Orange', hex: '#e8913a' },
  { id: 'yellow', label: 'Yellow', hex: '#e3c84a' },
  { id: 'green', label: 'Green', hex: '#5fb87a' },
  { id: 'blue', label: 'Blue', hex: '#5b8fe0' },
  { id: 'violet', label: 'Violet', hex: '#a77be0' },
  { id: 'grey', label: 'Grey', hex: '#a0a4b0' },
]);

const BY_ID = new Map(GROUP_COLOURS.map((colour) => [colour.id, colour]));

export function isGroupColour(id) {
  return BY_ID.has(id);
}

/** The hex for a palette id, or null for "none" and for anything off the list. */
export function groupColourHex(id) {
  return BY_ID.get(id)?.hex ?? null;
}

/** "Group 1", "Group 2", ... -- the first unused number, so names stay distinct. */
export function nextGroupName(groups) {
  const taken = new Set(groups.map((group) => group.name));
  for (let n = 1; ; n += 1) {
    if (!taken.has(`Group ${n}`)) return `Group ${n}`;
  }
}

/**
 * A new group record. `members` is used by the handout editor, which keeps
 * membership on the group (its layers are content blocks shared between
 * variants, so a per-sheet fact cannot live on them). The diorama maker keeps
 * membership on the shape instead and simply ignores the field.
 */
export function createGroup({ name, colour = 'none', members = [] }) {
  return {
    id: newId('grp'),
    name,
    colour: isGroupColour(colour) ? colour : 'none',
    collapsed: false,
    members: [...members],
  };
}

/**
 * Rebuilds saved groups through the same defaults the live commands use -- the
 * `reviveShape` argument from the diorama store. A document saved before groups
 * existed has none and gets `[]`; a hand-edited colour off the palette becomes
 * "none" rather than a colour the UI cannot show or choose.
 */
export function reviveGroups(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const groups = [];
  for (const entry of raw) {
    if (!entry || typeof entry.id !== 'string' || seen.has(entry.id)) continue;
    seen.add(entry.id);
    groups.push({
      id: entry.id,
      name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : 'Group',
      colour: isGroupColour(entry.colour) ? entry.colour : 'none',
      collapsed: Boolean(entry.collapsed),
      members: Array.isArray(entry.members) ? entry.members.filter((id) => typeof id === 'string') : [],
    });
  }
  return groups;
}

/**
 * Lays a TOP-FIRST stack out for a layer panel.
 *
 * Each group appears once, at the position of its topmost member, followed by
 * all of its members in their own stacking order; ungrouped items keep their
 * place. Empty groups (every member deleted) are listed at the top, so a group
 * the user just made never silently vanishes.
 *
 * @template T
 * @param {T[]} topFirst
 * @param {(item: T) => ?string} groupIdOf
 * @param {{id: string}[]} groups
 * @returns {{entries: Array<{kind: 'group', group: Object, members: T[]} | {kind: 'item', item: T}>,
 *            order: T[]}} `order` is the flat top-first stack with every group contiguous.
 */
export function displayOrder(topFirst, groupIdOf, groups) {
  const known = new Map(groups.map((group) => [group.id, group]));
  const members = new Map(groups.map((group) => [group.id, []]));
  for (const item of topFirst) {
    const id = groupIdOf(item);
    if (id && members.has(id)) members.get(id).push(item);
  }

  const entries = [];
  const placed = new Set();
  for (const group of groups) {
    if (members.get(group.id).length === 0) entries.push({ kind: 'group', group, members: [] });
  }
  for (const item of topFirst) {
    const id = groupIdOf(item);
    if (id && known.has(id)) {
      if (placed.has(id)) continue;
      placed.add(id);
      entries.push({ kind: 'group', group: known.get(id), members: members.get(id) });
    } else {
      entries.push({ kind: 'item', item });
    }
  }
  const order = entries.flatMap((entry) => (entry.kind === 'group' ? entry.members : [entry.item]));
  return { entries, order };
}

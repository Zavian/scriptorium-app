/**
 * store.js -- the document, and the only way to change it.
 *
 * Every mutation in the app goes through a named command here. Two reasons
 * that is worth the indirection in an app with no framework:
 *
 *  1. Undo is free and correct. A command takes a snapshot first, so nothing
 *     has to remember how to reverse itself, and a new command cannot forget to.
 *  2. There is exactly one place to look for "what can change the document",
 *     which is the difference between a canvas editor you can still reason
 *     about in six months and one you cannot.
 *
 * UNDO IS SNAPSHOT-BASED, not a command log. A whole document here is a few
 * hundred kilobytes of plain objects -- `structuredClone` of it is sub-
 * millisecond, and the alternative (an inverse for every command) is the
 * classic source of undo bugs that corrupt a file. If documents ever grow to
 * the point where this shows up in a profile, the fix is to snapshot per
 * handout rather than to hand-write inverses.
 *
 * Drags call `begin(label)` once and then mutate freely: one snapshot per
 * gesture, not one per mouse move.
 */

import { createContent, createBlock, findBlock } from './content.js';
import { createStarterPresets, STYLE_KEYS } from './preset.js';
import { createHandout, nextHandoutPosition, PAGE_SIZES } from './handout.js';
import { newId } from './ids.js';
import { createGroup, nextGroupName, reviveGroups, isGroupColour } from './layer-groups.js';

const UNDO_LIMIT = 60;

/**
 * Stamped into every saved document and every exported project file.
 *
 * Bump it when a change to the model would make an older save load *wrongly*
 * rather than merely incompletely -- a renamed field, a changed unit, a
 * different meaning for an existing key. Adding a new optional style key does
 * not need a bump: `resolveStyle` fills in anything a save does not mention.
 * `isReadableDocument` below is what decides whether a given version is worth
 * attempting; today it accepts 1 and nothing else.
 */
export const DOCUMENT_FORMAT_VERSION = 1;

/**
 * A cheap shape check, not a schema validator.
 *
 * It exists because the two things it guards -- IndexedDB and a file the user
 * picked off disk -- can both hand back something that is not a document at
 * all, and the failure mode without this is an editor that boots into a blank
 * screen with a stack trace in the console. It checks the version and the three
 * collections every later step indexes into, and trusts the rest.
 */
function isReadableDocument(state) {
  if (!state || typeof state !== 'object') return false;
  if (state.version !== DOCUMENT_FORMAT_VERSION) {
    console.warn(`[store] ignoring a document written by format version ${state.version}`);
    return false;
  }
  return (
    Array.isArray(state.handouts) &&
    state.contents !== null &&
    typeof state.contents === 'object' &&
    state.presets !== null &&
    typeof state.presets === 'object'
  );
}

/** Starter body text. Placeholder content, so the canvas is never blank on open. */
const SAMPLE_BODY =
  'My lord,\n\nThe gate was open when we arrived, and the hall beyond it empty of ' +
  'living men. Whatever passed through Aldermere did so without haste, and took ' +
  'only what it came for.\n\nI await your instruction.';

export function createStore() {
  const presets = createStarterPresets();
  const doc = {
    id: newId('doc'),
    name: 'Untitled project',
    handouts: [],
    contents: {},
    presets: Object.fromEntries(presets.map((preset) => [preset.id, preset])),
  };

  let activeHandoutId = null;
  let selection = [];
  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();
  let transaction = null;

  // --- plumbing ------------------------------------------------------------

  function snapshot() {
    return {
      handouts: structuredClone(doc.handouts),
      contents: structuredClone(doc.contents),
      presets: structuredClone(doc.presets),
      activeHandoutId,
      selection: [...selection],
    };
  }

  function restore(state) {
    doc.handouts = state.handouts;
    doc.contents = state.contents;
    doc.presets = state.presets;
    activeHandoutId = state.activeHandoutId;
    selection = state.selection;
  }

  function notify(kind, label) {
    for (const listener of listeners) listener({ kind, label });
  }

  /**
   * Records an undo point. Inside a transaction the first call records and the
   * rest are no-ops, which is what makes a 300-event drag one undo step.
   */
  function checkpoint(label) {
    if (transaction) {
      if (!transaction.recorded) {
        undoStack.push({ label: transaction.label, state: transaction.state });
        if (undoStack.length > UNDO_LIMIT) undoStack.shift();
        redoStack.length = 0;
        transaction.recorded = true;
      }
      return;
    }
    undoStack.push({ label, state: snapshot() });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
  }

  /** Wraps a mutation: checkpoint, mutate, notify. */
  function change(label, mutate, kind = 'document') {
    checkpoint(label);
    mutate();
    notify(kind, label);
  }

  // --- reads ---------------------------------------------------------------

  const api = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    get document() {
      return doc;
    },
    get handouts() {
      return doc.handouts;
    },
    getHandout(id) {
      return doc.handouts.find((handout) => handout.id === id) ?? null;
    },
    getContent(id) {
      return doc.contents[id] ?? null;
    },
    getPreset(id) {
      return doc.presets[id] ?? null;
    },
    get presets() {
      return Object.values(doc.presets);
    },
    get activeHandoutId() {
      return activeHandoutId;
    },
    get activeHandout() {
      return api.getHandout(activeHandoutId);
    },
    get selection() {
      return selection;
    },
    isSelected(blockId) {
      return selection.includes(blockId);
    },
    get undoLabel() {
      return undoStack.at(-1)?.label ?? null;
    },
    get redoLabel() {
      return redoStack.at(-1)?.label ?? null;
    },

    /** Content and preset for a handout, in one call. */
    contextFor(handout) {
      return {
        content: doc.contents[handout.contentId],
        preset: doc.presets[handout.presetId],
      };
    },

    /** Every handout that presents the same content -- i.e. the variant set. */
    variantsOf(handoutId) {
      const handout = api.getHandout(handoutId);
      if (!handout) return [];
      return doc.handouts.filter((other) => other.contentId === handout.contentId);
    },

    // --- transactions ------------------------------------------------------

    get inTransaction() {
      return transaction !== null;
    },
    /** Starts a gesture: everything until `commit()` is one undo step. */
    begin(label) {
      if (transaction) return;
      transaction = { label, state: snapshot(), recorded: false };
    },
    commit() {
      transaction = null;
    },
    /** Abandons a gesture and puts the document back as it was. */
    rollback() {
      if (!transaction) return;
      const { state, recorded } = transaction;
      transaction = null;
      if (recorded) undoStack.pop();
      restore(state);
      notify('document', 'cancel');
    },

    undo() {
      const entry = undoStack.pop();
      if (!entry) return;
      redoStack.push({ label: entry.label, state: snapshot() });
      restore(entry.state);
      notify('document', `undo ${entry.label}`);
    },
    redo() {
      const entry = redoStack.pop();
      if (!entry) return;
      undoStack.push({ label: entry.label, state: snapshot() });
      restore(entry.state);
      notify('document', `redo ${entry.label}`);
    },

    // --- selection ---------------------------------------------------------

    setActiveHandout(handoutId) {
      if (activeHandoutId === handoutId) return;
      activeHandoutId = handoutId;
      // Selection is scoped to one sheet: selecting across artboards would make
      // "align left" and "move" ambiguous, and Photoshop does not do it either.
      selection = [];
      notify('selection', 'active handout');
    },

    select(blockIds, { additive = false, toggle = false } = {}) {
      const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
      let next;
      if (toggle) {
        next = [...selection];
        for (const id of ids) {
          const at = next.indexOf(id);
          if (at === -1) next.push(id);
          else next.splice(at, 1);
        }
      } else if (additive) {
        next = [...new Set([...selection, ...ids])];
      } else {
        next = [...ids];
      }
      if (next.length === selection.length && next.every((id, i) => id === selection[i])) return;
      selection = next;
      notify('selection', 'select');
    },

    clearSelection() {
      if (selection.length === 0) return;
      selection = [];
      notify('selection', 'deselect');
    },
  };

  // --- handout commands ----------------------------------------------------

  /**
   * Adds a handout. A new handout gets its own content unless `contentId` is
   * given -- passing an existing contentId is how a variant is made.
   */
  api.addHandout = function addHandout({
    name = null,
    sizeId = 'letter-portrait',
    width = null,
    height = null,
    presetId = null,
    contentId = null,
    position = null,
    withSampleContent = false,
  } = {}) {
    const size = PAGE_SIZES.find((entry) => entry.id === sizeId) ?? PAGE_SIZES[0];
    const w = width ?? size.width;
    const h = height ?? size.height;
    let createdContentId = contentId;
    let handout;

    change('add handout', () => {
      if (!createdContentId) {
        const content = createContent({ title: name ?? `Handout ${doc.handouts.length + 1}` });
        if (withSampleContent) {
          content.blocks.push(createBlock({ role: 'title', value: 'A Letter from Aldermere' }));
          content.blocks.push(createBlock({ role: 'body', value: SAMPLE_BODY }));
          content.blocks.push(createBlock({ role: 'signature', value: '— Ser Aldric' }));
        }
        doc.contents[content.id] = content;
        createdContentId = content.id;
      }
      handout = createHandout({
        name: name ?? `Handout ${doc.handouts.length + 1}`,
        contentId: createdContentId,
        presetId: presetId ?? Object.keys(doc.presets)[0],
        position: position ?? nextHandoutPosition(doc.handouts, w),
        width: w,
        height: h,
      });
      doc.handouts.push(handout);
      activeHandoutId = handout.id;
      selection = [];
    });
    return handout;
  };

  /** Patch of `{name, position, size}`. Used by the panel and by dragging. */
  api.updateHandout = function updateHandout(handoutId, patch, label = 'change handout') {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change(label, () => {
      if (patch.name !== undefined) handout.name = patch.name;
      if (patch.position) handout.position = { ...handout.position, ...patch.position };
      if (patch.size) handout.size = { ...handout.size, ...patch.size };
      if (patch.presetId !== undefined) handout.presetId = patch.presetId;
    });
  };

  /** A full copy: new content with the same words, so edits no longer rhyme. */
  api.duplicateHandout = function duplicateHandout(handoutId) {
    const source = api.getHandout(handoutId);
    if (!source) return null;
    let copy;
    change('duplicate handout', () => {
      const sourceContent = doc.contents[source.contentId];
      const content = structuredClone(sourceContent);
      content.id = newId('cnt');
      content.title = `${sourceContent.title} copy`;
      // New block ids, and the override maps re-keyed to match, or the copy
      // would share overrides with the original through stale ids.
      const idMap = new Map();
      for (const block of content.blocks) {
        const fresh = newId('blk');
        idMap.set(block.id, fresh);
        block.id = fresh;
      }
      doc.contents[content.id] = content;

      copy = structuredClone(source);
      copy.id = newId('ho');
      copy.name = `${source.name} copy`;
      copy.contentId = content.id;
      copy.position = nextHandoutPosition(doc.handouts, source.size.width);
      for (const map of ['frames', 'styles', 'z', 'state', 'masks']) {
        copy[map] = Object.fromEntries(
          Object.entries(source[map] ?? {})
            .filter(([blockId]) => idMap.has(blockId))
            .map(([blockId, value]) => [idMap.get(blockId), value]),
        );
      }
      // Groups are copied too -- a duplicate is a full copy -- with fresh ids and
      // their members re-keyed through the same map as everything else.
      copy.groups = (source.groups ?? []).map((group) => ({
        ...structuredClone(group),
        id: newId('grp'),
        members: group.members.filter((id) => idMap.has(id)).map((id) => idMap.get(id)),
      }));
      doc.handouts.push(copy);
      activeHandoutId = copy.id;
      selection = [];
    });
    return copy;
  };

  /**
   * A variant: the same content under another preset.
   *
   * It deliberately copies no overrides. A variant exists to show what the
   * content looks like under a different preset, and inherited frames and
   * colours from the old look would hide exactly that. The content is shared,
   * so fixing a typo in either sheet fixes both -- which is the whole reason
   * the model separates the two.
   */
  api.createVariant = function createVariant(handoutId, presetId) {
    const source = api.getHandout(handoutId);
    if (!source) return null;
    const preset = doc.presets[presetId];
    let variant;
    change('create variant', () => {
      variant = createHandout({
        name: `${source.name}, ${preset?.name ?? 'variant'}`,
        contentId: source.contentId,
        presetId,
        position: nextHandoutPosition(doc.handouts, source.size.width),
        width: source.size.width,
        height: source.size.height,
      });
      doc.handouts.push(variant);
      activeHandoutId = variant.id;
      selection = [];
    });
    return variant;
  };

  api.removeHandout = function removeHandout(handoutId) {
    const index = doc.handouts.findIndex((handout) => handout.id === handoutId);
    if (index === -1) return;
    change('delete handout', () => {
      const [removed] = doc.handouts.splice(index, 1);
      // Content outlives its last handout only if another sheet presents it.
      const stillUsed = doc.handouts.some((handout) => handout.contentId === removed.contentId);
      if (!stillUsed) delete doc.contents[removed.contentId];
      if (activeHandoutId === handoutId) {
        activeHandoutId = doc.handouts[index]?.id ?? doc.handouts.at(-1)?.id ?? null;
        selection = [];
      }
    });
  };

  /** Page-style override on one sheet, e.g. its own background. */
  api.setPageOverride = function setPageOverride(handoutId, patch) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change('change page', () => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete handout.page[key];
        else handout.page[key] = value;
      }
    });
  };

  // --- block (content) commands -------------------------------------------

  api.addBlock = function addBlock(handoutId, spec) {
    const handout = api.getHandout(handoutId);
    if (!handout) return null;
    const content = doc.contents[handout.contentId];
    let block;
    change('add layer', () => {
      block = createBlock(spec);
      content.blocks.push(block);
      selection = [block.id];
    });
    return block;
  };

  /** Editing text writes to the content block -- every variant sees the fix. */
  api.setBlockText = function setBlockText(handoutId, blockId, text) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const block = findBlock(doc.contents[handout.contentId], blockId);
    if (!block || block.type !== 'text' || block.value === text) return;
    change('edit text', () => {
      block.value = text;
    });
  };

  api.setBlockLabel = function setBlockLabel(handoutId, blockId, label) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const block = findBlock(doc.contents[handout.contentId], blockId);
    if (!block) return;
    change('rename layer', () => {
      block.label = label;
    });
  };

  api.setBlockRole = function setBlockRole(handoutId, blockId, role) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const block = findBlock(doc.contents[handout.contentId], blockId);
    if (!block || block.role === role) return;
    change('change role', () => {
      block.role = role;
      // The old frame override was placed for the old role; keeping it would
      // make "change role" look like it did nothing.
      delete handout.frames[blockId];
    });
  };

  api.setBlockAsset = function setBlockAsset(handoutId, blockId, assetId) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const block = findBlock(doc.contents[handout.contentId], blockId);
    if (!block || block.type !== 'image') return;
    change('set image', () => {
      block.value = { ...(block.value ?? {}), assetId };
    });
  };

  /**
   * Removes blocks from the content -- and therefore from every variant that
   * shares it. That is the model working as designed, not a bug, but it is the
   * one command whose reach surprises people, so the UI says so out loud.
   */
  api.removeBlocks = function removeBlocks(handoutId, blockIds) {
    const handout = api.getHandout(handoutId);
    if (!handout || blockIds.length === 0) return;
    const content = doc.contents[handout.contentId];
    change('delete layers', () => {
      content.blocks = content.blocks.filter((block) => !blockIds.includes(block.id));
      for (const handoutEntry of doc.handouts) {
        if (handoutEntry.contentId !== content.id) continue;
        for (const map of ['frames', 'styles', 'z', 'state', 'masks']) {
          for (const blockId of blockIds) if (handoutEntry[map]) delete handoutEntry[map][blockId];
        }
        // A group outlives its last member, the way an empty group does in
        // Photoshop: deleting the layers is not a request to delete the folder.
        for (const group of handoutEntry.groups ?? []) {
          group.members = group.members.filter((id) => !blockIds.includes(id));
        }
      }
      selection = selection.filter((id) => !blockIds.includes(id));
    });
  };

  // --- override commands ---------------------------------------------------

  /** Placement the user dragged: an absolute page-pixel frame on this sheet. */
  api.setFrame = function setFrame(handoutId, blockId, frame, label = 'move layer') {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change(label, () => {
      handout.frames[blockId] = {
        x: frame.x,
        y: frame.y,
        w: Math.max(8, frame.w),
        h: Math.max(8, frame.h),
        rotation: frame.rotation ?? 0,
      };
    });
  };

  /** Hands a layer back to its preset's placement. */
  api.clearFrame = function clearFrame(handoutId, blockId) {
    const handout = api.getHandout(handoutId);
    if (!handout || !handout.frames[blockId]) return;
    change('reset placement', () => {
      delete handout.frames[blockId];
    });
  };

  /**
   * A per-layer style deviation on this sheet. Allowed, and always a diff --
   * the layer still follows its preset for everything else, so a preset swap
   * still works (docs/data-model.md rule 3).
   */
  api.setStyleOverride = function setStyleOverride(handoutId, blockIds, patch, label = 'change style') {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
    change(label, () => {
      for (const blockId of ids) {
        const current = handout.styles[blockId] ?? {};
        for (const [key, value] of Object.entries(patch)) {
          if (!STYLE_KEYS.includes(key)) continue;
          if (value === undefined) delete current[key];
          else current[key] = value;
        }
        if (Object.keys(current).length === 0) delete handout.styles[blockId];
        else handout.styles[blockId] = current;
      }
    });
  };

  api.clearStyleOverride = function clearStyleOverride(handoutId, blockIds, keys = null) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
    change('reset style', () => {
      for (const blockId of ids) {
        if (!handout.styles[blockId]) continue;
        if (!keys) delete handout.styles[blockId];
        else {
          for (const key of keys) delete handout.styles[blockId][key];
          if (Object.keys(handout.styles[blockId]).length === 0) delete handout.styles[blockId];
        }
      }
    });
  };

  /**
   * Edits the preset itself: every layer of that role, on every sheet using the
   * preset, changes at once. This is the command the inspector should reach for
   * when the user is styling "titles", not "this title".
   */
  api.setRoleStyle = function setRoleStyle(presetId, role, patch) {
    const preset = doc.presets[presetId];
    if (!preset?.roles[role]) return;
    change('change preset style', () => {
      for (const [key, value] of Object.entries(patch)) {
        if (!STYLE_KEYS.includes(key)) continue;
        if (value === undefined) delete preset.roles[role].style[key];
        else preset.roles[role].style[key] = value;
      }
    });
  };

  /** Per-sheet layer state: `{hidden, locked}`. */
  api.setLayerState = function setLayerState(handoutId, blockIds, patch) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    const ids = Array.isArray(blockIds) ? blockIds : [blockIds];
    const label = patch.hidden !== undefined ? 'toggle visibility' : 'toggle lock';
    change(label, () => {
      for (const blockId of ids) {
        const current = { ...(handout.state[blockId] ?? {}), ...patch };
        for (const key of Object.keys(current)) if (!current[key]) delete current[key];
        if (Object.keys(current).length === 0) delete handout.state[blockId];
        else handout.state[blockId] = current;
      }
    });
  };

  // --- whole-document commands --------------------------------------------

  /**
   * A plain-object copy of everything worth saving.
   *
   * Deliberately NOT the live objects: the caller (autosave, project export)
   * hands this to IndexedDB or to JSON.stringify, and both would otherwise see
   * whatever the user did in the milliseconds after the snapshot was taken.
   * `structuredClone` is the same primitive undo already relies on, so if it is
   * fast enough for every command it is fast enough once a second.
   *
   * Assets are NOT here. They are binary and they belong to model/assets.js;
   * storage/project.js joins the two back together.
   */
  api.serialise = function serialise() {
    return {
      version: DOCUMENT_FORMAT_VERSION,
      id: doc.id,
      name: doc.name,
      handouts: structuredClone(doc.handouts),
      contents: structuredClone(doc.contents),
      presets: structuredClone(doc.presets),
      activeHandoutId,
    };
  };

  /**
   * Replaces the whole document -- on restore from autosave, or on opening a
   * project file.
   *
   * UNDO HISTORY IS DISCARDED, not extended. "Undo" after opening a file would
   * otherwise walk backwards into the document the user just closed, which is
   * both surprising and a way to lose the file they just opened. Anything the
   * user might want back is in the file they opened it from.
   *
   * @returns {boolean} false when the payload is not a document this code can read.
   */
  api.replaceDocument = function replaceDocument(state) {
    if (!isReadableDocument(state)) return false;
    doc.id = state.id ?? doc.id;
    doc.name = state.name ?? 'Untitled project';
    doc.handouts = structuredClone(state.handouts);
    // Through the same defaults the live commands use: a document saved before
    // groups existed (decision 41) gets `[]`, not `undefined`.
    for (const handout of doc.handouts) {
      handout.groups = reviveGroups(handout.groups);
      // Masks arrived with decision 45; an older document has none.
      handout.masks = handout.masks && typeof handout.masks === 'object' ? handout.masks : {};
    }
    doc.contents = structuredClone(state.contents);
    doc.presets = structuredClone(state.presets);
    activeHandoutId =
      state.activeHandoutId && doc.handouts.some((handout) => handout.id === state.activeHandoutId)
        ? state.activeHandoutId
        : (doc.handouts[0]?.id ?? null);
    selection = [];
    undoStack.length = 0;
    redoStack.length = 0;
    transaction = null;
    notify('document', 'open document');
    return true;
  };

  /**
   * A brand-new, empty document: a new PROJECT (decision 43). Fresh id, the
   * starter presets, no handouts, no history -- the same state `createStore`
   * starts in, which is what "new project" has to mean.
   */
  api.resetDocument = function resetDocument(name = 'Untitled project') {
    doc.id = newId('doc');
    doc.name = name;
    doc.handouts = [];
    doc.contents = {};
    doc.presets = Object.fromEntries(createStarterPresets().map((preset) => [preset.id, preset]));
    activeHandoutId = null;
    selection = [];
    api.clearHistory();
    notify('document', 'new document');
  };

  /** Forgets undo and redo, e.g. after building a new project's first sheet. */
  api.clearHistory = function clearHistory() {
    undoStack.length = 0;
    redoStack.length = 0;
    transaction = null;
  };

  /**
   * Gives the document a new id, keeping everything else. Used when a file is
   * opened whose project is already stored, so opening a saved copy adds a
   * project rather than silently overwriting the one it was saved from.
   */
  api.reidentifyDocument = function reidentifyDocument(name = doc.name) {
    doc.id = newId('doc');
    doc.name = name;
    notify('document', 'reidentify');
  };

  api.renameDocument = function renameDocument(name) {
    change('rename document', () => {
      doc.name = name;
    });
  };

  // --- layer masks (decision 45) -------------------------------------------
  //
  // A mask is per SHEET, like a frame or a style override: it is how this layer
  // looks on this sheet, so it never touches the shared content (decision 5).
  // The mask's pixels are an ASSET, immutable: every brush stroke registers a new
  // one and points the mask at it, so undo is just the snapshot pointing back at
  // the previous asset -- decision 10's snapshot undo needs no help.

  /** Creates or updates a layer's mask. `patch` is `{ assetId?, enabled? }`. */
  api.setLayerMask = function setLayerMask(handoutId, blockId, patch, label = 'paint mask') {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change(label, () => {
      handout.masks = handout.masks ?? {};
      const current = handout.masks[blockId] ?? { assetId: null, enabled: true };
      handout.masks[blockId] = {
        assetId: patch.assetId !== undefined ? patch.assetId : current.assetId,
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
      };
    });
  };

  api.removeLayerMask = function removeLayerMask(handoutId, blockId) {
    const handout = api.getHandout(handoutId);
    if (!handout?.masks?.[blockId]) return;
    change('delete mask', () => {
      delete handout.masks[blockId];
    });
  };

  // --- groups ----------------------------------------------------------------
  //
  // Per-sheet organisation, like hidden and locked: a group is how one person
  // keeps one sheet's layer list navigable, not part of what the handout says or
  // how it looks, so it lives on the HANDOUT and never on the content (decision
  // 5) -- which is also why membership is a list on the group rather than a
  // field on the block: blocks are shared between variants, groups are not.
  // CLAUDE.md decision 41.

  api.groupsOf = function groupsOf(handoutId) {
    return api.getHandout(handoutId)?.groups ?? [];
  };

  api.groupOfBlock = function groupOfBlock(handoutId, blockId) {
    return api.groupsOf(handoutId).find((group) => group.members.includes(blockId))?.id ?? null;
  };

  /** Puts `blockIds` in a new group, taking them out of any group they were in. */
  api.createGroup = function createGroupCommand(handoutId, blockIds, { name = null } = {}) {
    const handout = api.getHandout(handoutId);
    if (!handout) return null;
    let group;
    change('group layers', () => {
      handout.groups = handout.groups ?? [];
      for (const other of handout.groups) other.members = other.members.filter((id) => !blockIds.includes(id));
      group = createGroup({ name: name ?? nextGroupName(handout.groups), members: blockIds });
      handout.groups.push(group);
    });
    return group;
  };

  /** Patch of `{name, colour}`. The colour must be on the closed palette. */
  api.updateGroup = function updateGroup(handoutId, groupId, patch) {
    const group = api.groupsOf(handoutId).find((entry) => entry.id === groupId);
    if (!group) return;
    const label = patch.colour !== undefined ? 'change group colour' : 'rename group';
    change(label, () => {
      if (typeof patch.name === 'string' && patch.name.trim()) group.name = patch.name.trim();
      if (patch.colour !== undefined && isGroupColour(patch.colour)) group.colour = patch.colour;
    });
  };

  /**
   * Folding a group open or shut is NOT an undo step: it changes what the panel
   * shows, not the sheet, and an undo history full of "collapse group" is noise
   * between the user and the edit they actually want back. It is still saved,
   * like Photoshop's, so a reopened file looks the way it was left.
   */
  api.setGroupCollapsed = function setGroupCollapsed(handoutId, groupId, collapsed) {
    const group = api.groupsOf(handoutId).find((entry) => entry.id === groupId);
    if (!group || group.collapsed === Boolean(collapsed)) return;
    group.collapsed = Boolean(collapsed);
    notify('document', 'fold group');
  };

  /** Removes the group; its layers stay exactly where they are in the stack. */
  api.ungroup = function ungroup(handoutId, groupId) {
    const handout = api.getHandout(handoutId);
    if (!handout?.groups?.some((group) => group.id === groupId)) return;
    change('ungroup', () => {
      handout.groups = handout.groups.filter((group) => group.id !== groupId);
    });
  };

  /** Moves `blockIds` into `groupId`, or out of every group with `null`. */
  api.setGroupMembership = function setGroupMembership(handoutId, blockIds, groupId) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change('move into group', () => {
      handout.groups = handout.groups ?? [];
      for (const group of handout.groups) {
        group.members = group.members.filter((id) => !blockIds.includes(id));
        if (group.id === groupId) group.members.push(...blockIds);
      }
    });
  };

  /** Writes explicit stacking for every layer, bottom-first. See resolve.js. */
  api.setLayerOrder = function setLayerOrder(handoutId, zValues) {
    const handout = api.getHandout(handoutId);
    if (!handout) return;
    change('reorder layers', () => {
      handout.z = { ...zValues };
    });
  };

  return api;
}

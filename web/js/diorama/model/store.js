/**
 * store.js -- the diorama document, every command that changes it, and undo.
 *
 * WHY THIS IS NOT `model/store.js`. The handout editor's store is the same shape
 * of thing and was the obvious candidate for reuse, but its commands are
 * handouts, content blocks, presets and style overrides from top to bottom --
 * there is no generic core underneath to share. Generalising it would mean
 * bending the editor's document model around a second document that has nothing
 * in common with it (decision 18 in CLAUDE.md, and the design doc's "the reuse is
 * in the rendering and UI layers, not in model/content.js"). So this is a
 * separate, much smaller store that copies the *pattern* rather than the code.
 *
 * The pattern it copies is decision 10: UNDO IS SNAPSHOTS. Every command clones
 * the document first. A diorama document is a few hundred polygon vertices of
 * plain objects, so cloning is far below a millisecond and cannot be subtly
 * wrong, which hand-written inverse commands routinely are.
 *
 * THE SOURCE BITMAP IS NOT IN THE DOCUMENT. `doc.source` carries the map's name
 * and pixel size -- plain, cloneable data. The decoded image lives outside the
 * store (see model/source-map.js) because an ImageBitmap cannot be
 * structuredCloned, and an undo stack holding a dozen copies of a 3600x5040
 * bitmap would be a memory problem for no benefit.
 *
 * ============================================================================
 * THE MAP IS A LOCKED BACKGROUND LAYER, AND IT IS STILL NOT A SHAPE.
 * ============================================================================
 *
 * "can we make it so that the base image is in a background locked layer? i want to
 * be able to replace it in case for example i do some changes, but maintain the
 * various edits/selections i have made."
 *
 * The obvious reading -- push the map into `doc.shapes` as a special entry -- was
 * rejected, and the reason is worth stating because it is the kind of thing a later
 * session will try again. `doc.shapes` is the EXPORT LIST: `exportAllLayers` walks
 * it, every entry needs `points`, a `height` and a ring the rasteriser can fill, the
 * panel reverses it, hit-testing walks it backwards, and `setShapeOrder` refuses a
 * list that is not a permutation of it. A map has none of those things, so a map in
 * that array would mean a guard in each of those places and a fourteenth PNG in a
 * thirteen-layer export. "It appears in the layer list" is a UI fact; `doc.shapes`
 * is not the UI.
 *
 * So the map stays where it was and gains the two things the request is actually
 * about: `doc.source.hidden`, so it can be turned off like any layer, and
 * `replaceSource`, which swaps the image and KEEPS every polygon. Locked is then the
 * absence of code rather than a flag -- there is no command that moves, deletes or
 * draws on the source, and the panel gives it no controls for those. A `locked: true`
 * field would be a boolean that could be set to false by something that then found
 * no behaviour behind it.
 *
 * `setSource` AND `replaceSource` ARE TWO DOORS AND THE DIFFERENCE IS THE WHOLE
 * FEATURE: one starts a new decomposition (shapes go, because they are pixels of the
 * old map), the other keeps one across a re-exported map. See both below.
 *
 * `doc.shapes` IS THE STACK, BOTTOM-FIRST. Index 0 is the lowest layer. The
 * renderer walks the array forwards so later shapes paint over earlier ones,
 * hit-testing walks it backwards so the topmost shape wins a click, and the panel
 * shows it reversed because "the row at the top is the thing on top" is the mental
 * model everyone arrives with (`ui/layers-panel.js` makes the same call for the
 * handout editor). Exactly one place reverses, and it is the panel.
 *
 * Nothing about export depends on the order -- each layer is its own PNG. The
 * order is for the user's model of the stack, for which shape a click grabs, and
 * for the 3D preview when that exists.
 *
 * VERTEX SELECTION IS A SET, NOT AN INDEX. It was a single `selectedVertex` until
 * stage 6: one index, or null. That could not express "these twelve", which is what
 * pruning an auto-detected polygon actually needs, and a parallel "and also these
 * others" field alongside the single index would have been two sources of truth for
 * the same question. So there is one field, `selectedVertices`, holding ascending
 * indices into the SELECTED shape's ring and nothing else -- a selection that spanned
 * two shapes would have no meaning for a tool whose every vertex command takes one
 * shape id, and the hit-test only ever offers vertices of the selected shape anyway.
 * Selecting a different shape therefore clears it.
 *
 * Indices count through the outline and then the holes (`allVertices`), so ANY command that inserts or removes a
 * vertex has to say what happens to them. `insertVertex` selects the new vertex alone
 * (it is the thing you just made); `removeVertices` clears; `undo` and `redo` go
 * through `clampSelection`, which drops indices past the end of the restored ring.
 *
 * LISTENERS ARE TOLD WHAT KIND OF CHANGE HAPPENED. `notify({kind})` is
 * 'document' for anything undoable and 'selection' for anything that is not,
 * because autosave must not write a file every time the user clicks a row --
 * selection is not work anyone would mourn. This is the same contract
 * `storage/autosave.js` already expects from the handout store, which is what
 * lets that module be shared rather than copied.
 */

import { wouldLoop, sanitiseSitsOn } from './sits-on.js';
import { normaliseSurface } from './surface.js';
import { createShape, copyShape, clampToImage, MIN_VERTICES, normaliseBorder, allVertices, locateVertex } from './shape.js';
import { createGroup, nextGroupName, reviveGroups, isGroupColour } from '../../model/layer-groups.js';
import { holesProblem, validateHole } from './holes.js';

const UNDO_LIMIT = 60;

/**
 * Bumped when the saved shape of a document changes incompatibly, so a project
 * file written by a newer build is refused with a sentence rather than half-read
 * into a document that looks fine and is not.
 */
export const DOCUMENT_VERSION = 2;

/**
 * Version 2 (decision 52): `height` and `y` are TTS thicknesses as typed. Version 1
 * stored ten times the TTS number (height 5 = 0.5 in game), so a v1 document is
 * scaled by 0.1 when it is read; files with no version are v1.
 */
const TENTH = 0.1;
const roundUnit = (value) => Math.round(value * 1e6) / 1e6;

export function createStore() {
  /**
   * `groups` arrived on 2026-10-08 (decision 41) and is optional on disk: a
   * document without it revives to `[]` and nothing else changes, so the format
   * version did not move. Membership lives on the SHAPE (`shape.groupId`), not on
   * the group -- unlike the handout editor, a diorama layer belongs to exactly one
   * document, so there is nothing to keep it off.
   *
   * @type {{version: number, source: ?{name: string, width: number, height: number}, shapes: Array, groups: Array}}
   */
  let doc = { version: DOCUMENT_VERSION, source: null, shapes: [], groups: [] };

  let selectedShapeId = null;
  /** Ascending indices into the selected shape's ring. Empty, never null. */
  let selectedVertices = [];
  /**
   * Every LAYER in the selection, for layer-level actions: group, delete, hide
   * (2026-10-08, decision 44). Always contains `selectedShapeId` when that is set
   * -- the PRIMARY, the one whose vertices are drawn and editable, because every
   * vertex command takes one shape id (decision 34). Ctrl- and Shift-clicking
   * rows in the layer list is the only way to grow it; anything that selects a
   * shape the ordinary way resets it to that one shape.
   */
  let selectedShapeIds = [];

  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();

  /**
   * Depth of the open transaction. A drag is one undo step: `begin` takes the
   * snapshot, the commands inside it take none, `end` closes it. Nesting is
   * counted rather than booleaned so a keyboard action inside a drag cannot
   * close somebody else's transaction.
   */
  let transactionDepth = 0;
  let transactionLabel = null;

  function notify(kind = 'document') {
    for (const listener of listeners) listener({ kind });
  }

  function snapshot(label) {
    if (transactionDepth > 0) return;
    undoStack.push({ label, doc: structuredClone(doc) });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    redoStack.length = 0;
  }

  /** Runs `mutate` as one undoable step and notifies once. */
  function command(label, mutate) {
    snapshot(label);
    mutate();
    notify('document');
  }

  function shapeById(id) {
    return doc.shapes.find((shape) => shape.id === id) ?? null;
  }

  /** The outline and the holes of `shape` as fresh arrays, without `indices`. */
  function ringsWithout(shape, indices = []) {
    const gone = new Set(indices);
    let index = 0;
    return [shape.points, ...(shape.holes ?? [])].map((ring) => ring.filter(() => !gone.has(index++)));
  }

  /**
   * What an edit to `rings` would break about the holes, or null. A layer whose holes
   * ALREADY do not fit is left alone, or there would be no way to edit it back.
   */
  function newHolesProblem(shape, [points, ...holes]) {
    if (holes.length === 0 || holesProblem(shape)) return null;
    return holesProblem({ points, holes });
  }

  /** Changes vertices without changing how many there are, or refuses with a reason. */
  function editRings(shape, label, change) {
    const rings = ringsWithout(shape);
    change(rings);
    const reason = newHolesProblem(shape, rings);
    if (reason) return { ok: false, reason };
    command(label, () => {
      [shape.points, ...shape.holes] = rings;
    });
    return { ok: true };
  }

  function indexOf(id) {
    return doc.shapes.findIndex((shape) => shape.id === id);
  }

  const store = {
    // --- reading ------------------------------------------------------------

    get source() {
      return doc.source;
    },
    /** Bottom-first. See the note at the top of the file. */
    get shapes() {
      return doc.shapes;
    },
    /** User-made groups, in creation order. Never null. Decision 41. */
    get groups() {
      return doc.groups;
    },
    groupById(id) {
      return doc.groups.find((group) => group.id === id) ?? null;
    },
    get selectedShapeId() {
      return selectedShapeId;
    },
    /**
     * A COPY, ascending. Handing out the live array would let a caller mutate the
     * selection without notifying anybody, and the renderer reads this every frame.
     */
    get selectedVertices() {
      return selectedVertices.slice();
    },
    /** True when `index` is in the current vertex selection. */
    isVertexSelected(index) {
      return selectedVertices.includes(index);
    },
    get selectedShape() {
      return shapeById(selectedShapeId);
    },
    /** Every selected layer's id, bottom-first. A copy. */
    get selectedShapeIds() {
      return doc.shapes.filter((shape) => selectedShapeIds.includes(shape.id)).map((shape) => shape.id);
    },
    isShapeSelected(id) {
      return selectedShapeIds.includes(id);
    },
    get undoLabel() {
      return undoStack.at(-1)?.label ?? null;
    },
    get redoLabel() {
      return redoStack.at(-1)?.label ?? null;
    },
    get canUndo() {
      return undoStack.length > 0;
    },
    get canRedo() {
      return redoStack.length > 0;
    },
    shapeById,
    indexOf,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    // --- the map ------------------------------------------------------------

    /**
     * Starts a NEW decomposition on a new map. Existing shapes go with it, because
     * their coordinates are pixels of the map that has just been swapped out and
     * silently keeping them would put every polygon somewhere meaningless. Undo
     * brings both back together.
     *
     * CLAUDE.md recorded that "Load map…" discarding the layers with no warning was
     * a defect. The fix is not here -- this function's behaviour is correct for what
     * it is -- it is that the caller now ASKS which of the two doors the user meant,
     * and `replaceSource` below is the other one. A command that discards work is
     * fine; a button that reaches it without saying so is not.
     */
    setSource(source) {
      command('load map', () => {
        doc = { version: DOCUMENT_VERSION, source: withSourceDefaults(source), shapes: [], groups: [] };
        selectedShapeId = null;
        selectedShapeIds = [];
        selectedVertices = [];
      });
    },

    /**
     * Swaps the image UNDERNEATH an existing decomposition, keeping every layer.
     *
     * This is the request: he re-exports a battlemap with some changes and does not
     * want to retrace thirteen polygons. Names, heights, hidden flags, stack order
     * and ids all survive, because none of them is a property of the image.
     *
     * ==========================================================================
     * THE DIMENSION MISMATCH, WHICH IS THE ONLY HARD PART.
     * ==========================================================================
     *
     * A vertex is a pixel of the map (see render/view.js: world space IS the source
     * map's pixels). So a replacement of a different size makes every coordinate mean
     * something else, and there is no answer that is right in both of the two cases
     * that actually happen:
     *
     *   - SAME PICTURE, DIFFERENT RESOLUTION. He re-exported at 4800x6720 instead of
     *     3600x5040. Every feature is in the same place proportionally, so SCALING
     *     the polygons by width and height puts them back on the art they were traced
     *     from, to the pixel.
     *   - SAME RESOLUTION-ISH, DIFFERENT CONTENT, or a crop. The features have moved
     *     relative to the frame, and scaling would be confidently wrong -- it would
     *     produce polygons that look plausible and are off by a courtyard.
     *
     * So the STORE does not choose. `scale` is a required decision made by the
     * caller, which asks the user in words (`ui/choice-dialog.js`), and the one thing
     * this function refuses to do is pick silently. "Offer something sensible rather
     * than silently producing garbage" was the instruction and a default here would
     * have been the garbage.
     *
     * WHEN THE SIZES MATCH, `scale` IS IGNORED and nothing moves -- the scale factors
     * are 1 either way, and not scaling at all avoids a float round-trip on every
     * vertex for no reason.
     *
     * THE SCALE IS PER-AXIS AND SO CAN DISTORT. A 3600x5040 map replaced by a
     * 3600x4000 one scales y by 0.79 and x by 1, which squashes every polygon. That
     * is the correct thing to do -- the features are squashed in the new image too --
     * and the caller says so in the dialog, because a user who did not expect it
     * would read the result as a bug in the tracing rather than in the input.
     *
     * Scaled points are clamped into the new image, so a vertex that was on the old
     * map's edge cannot land one pixel outside the new one through rounding.
     *
     * @param {{name: string, width: number, height: number}} source The new map.
     * @param {Object} options
     * @param {boolean} options.scale Whether to rescale the polygons when the pixel
     *   dimensions differ. There is no default; see above.
     * @returns {{scaled: boolean, scaleX: number, scaleY: number}}
     */
    replaceSource(source, { scale }) {
      const previous = doc.source;
      const sameSize = Boolean(previous) && previous.width === source.width && previous.height === source.height;
      const scaleX = sameSize || !previous?.width ? 1 : source.width / previous.width;
      const scaleY = sameSize || !previous?.height ? 1 : source.height / previous.height;
      const rescale = !sameSize && scale === true;

      command('replace background image', () => {
        doc.source = withSourceDefaults(source, {
          // The hidden flag belongs to the background LAYER rather than to the image
          // in it, so replacing the picture while the layer is switched off leaves it
          // switched off. The alternative -- a replacement that silently turns the
          // backdrop back on -- is the layer forgetting its own state.
          hidden: previous?.hidden ?? false,
        });
        if (!rescale) return;
        const rescalePoint = (point) => clampToImage({ x: point.x * scaleX, y: point.y * scaleY }, source);
        for (const shape of doc.shapes) {
          shape.points = shape.points.map(rescalePoint);
          // Holes are pixels of the same map; they move with it (decision 47).
          shape.holes = (shape.holes ?? []).map((hole) => hole.map(rescalePoint));
        }
      });
      // Indices survive a scale untouched -- the ring is the same length and in the
      // same order -- so the vertex selection is deliberately NOT cleared. Decision
      // 35's rule applies in spirit: this changes where the anchors are, not which
      // ones the user had picked out.
      return { scaled: rescale, scaleX, scaleY };
    },

    /**
     * Hides or shows the background layer.
     *
     * UNDOABLE, like a shape's `hidden`, and for the same reason: it is a property of
     * the document that the layer list shows, so Ctrl+Z after an accidental click on
     * the eye should put it back. Isolate is the counter-example and the difference is
     * the one decision 35 draws -- isolate changes only what is on screen for a few
     * seconds, this changes a field that is saved and reopened.
     */
    setSourceHidden(hidden) {
      if (!doc.source) return;
      command(hidden ? 'hide background' : 'show background', () => {
        doc.source = { ...doc.source, hidden: Boolean(hidden) };
      });
    },

    // --- shapes -------------------------------------------------------------

    /** Adds on TOP of the stack. @returns {string} the new shape's id. */
    addShape(points, options = {}) {
      // Defaults to the SELECTED layer's group, the way a new Photoshop layer
      // lands in the selected layer's folder. One place for the rule, so drawing,
      // detecting and lassoing all follow it without knowing groups exist.
      const { groupId = shapeById(selectedShapeId)?.groupId ?? null, ...rest } = options;
      const shape = createShape({ points, ...rest });
      // A new layer can be born into a group -- the selected layer's, which is
      // what the hover ghost's colour already promised (diorama.js). It is placed
      // directly above that group's topmost member so the group stays contiguous;
      // anything else goes on top of the stack, as before.
      const group = groupId ? doc.groups.find((entry) => entry.id === groupId) : null;
      if (group) shape.groupId = group.id;
      command('draw shape', () => {
        const top = group ? doc.shapes.map((entry) => entry.groupId).lastIndexOf(group.id) : -1;
        if (top !== -1) doc.shapes.splice(top + 1, 0, shape);
        else doc.shapes.push(shape);
        selectedShapeId = shape.id;
        selectedShapeIds = [shape.id];
        selectedVertices = [];
      });
      return shape.id;
    },

    /**
     * Copies a shape and puts the copy directly above its original.
     *
     * Directly above rather than on top of everything: the copy is a variation of
     * its original (a terrace step, a wall segment next to its neighbour), so its
     * place in the stack is next to the thing it came from. Putting it at the top
     * would reorder the map as a side effect of copying.
     *
     * @returns {?string} the new shape's id, or null when `id` is not a shape.
     */
    duplicateShape(id) {
      const at = indexOf(id);
      if (at === -1) return null;
      const copy = copyShape(doc.shapes[at]);
      command('duplicate shape', () => {
        doc.shapes.splice(at + 1, 0, copy);
        selectedShapeId = copy.id;
        selectedShapeIds = [copy.id];
        selectedVertices = [];
      });
      return copy.id;
    },

    removeShape(id) {
      store.removeShapes([id]);
    },

    /** Several layers in ONE undo step: what Delete does to a multi-selection. */
    removeShapes(ids) {
      if (!ids.some((id) => shapeById(id))) return;
      command(ids.length === 1 ? 'delete shape' : 'delete shapes', () => {
        doc.shapes = doc.shapes.filter((shape) => !ids.includes(shape.id));
        // What stood on a deleted layer goes back to the ground (decision 49), in
        // the same undo step, rather than pointing at nothing.
        for (const shape of doc.shapes) if (ids.includes(shape.sitsOn)) shape.sitsOn = null;
        selectedShapeIds = selectedShapeIds.filter((id) => !ids.includes(id));
        if (ids.includes(selectedShapeId)) {
          selectedShapeId = selectedShapeIds.at(-1) ?? null;
          selectedVertices = [];
        }
      });
    },

    /** Patches name/height/hidden. Not points -- those have their own commands. */
    updateShape(id, patch, label = 'edit shape') {
      const shape = shapeById(id);
      if (!shape) return;
      command(label, () => {
        if (patch.name !== undefined) shape.name = patch.name;
        if (patch.height !== undefined) shape.height = patch.height;
        if (patch.hidden !== undefined) shape.hidden = Boolean(patch.hidden);
        if (patch.border !== undefined) shape.border = normaliseBorder({ ...shape.border, ...patch.border });
        if (patch.y !== undefined && Number.isFinite(patch.y)) shape.y = patch.y;
      });
    },

    /**
     * The side border (decision 48) on SEVERAL layers in one undo step: every
     * selected layer, which after clicking a group header is every layer in the
     * group (decision 50). Each layer keeps whatever the patch does not name, so
     * setting only the width does not reset a colour somebody chose.
     */
    setBorder(ids, patch, label = 'set side border') {
      const shapes = ids.map(shapeById).filter(Boolean);
      if (shapes.length === 0) return;
      command(label, () => {
        for (const shape of shapes) shape.border = normaliseBorder({ ...shape.border, ...patch });
      });
    },

    /** The top and sides in the 3D model (decision 59), on several layers in one undo step like the border. */
    setSurface(ids, patch, label = 'set surface') {
      const shapes = ids.map(shapeById).filter(Boolean);
      if (shapes.length === 0) return;
      command(label, () => {
        for (const shape of shapes) shape.surface = normaliseSurface({ ...shape.surface, ...patch });
      });
    },

    /**
     * Shift+click on a layer's body on the canvas (decision 50): in the layer set
     * if it was out, out if it was in. The list's Ctrl+click, for the canvas,
     * where there is no "between" for a range. Added layers become the primary;
     * removing the primary hands it to the last one left.
     */
    toggleShapeInSet(id) {
      if (!shapeById(id)) return;
      const current = selectedShapeIds.length ? selectedShapeIds : selectedShapeId ? [selectedShapeId] : [];
      if (current.includes(id)) {
        const rest = current.filter((other) => other !== id);
        if (rest.length === 0) {
          store.select(null, null);
          return;
        }
        store.selectShapes(rest, selectedShapeId === id ? rest.at(-1) : selectedShapeId);
        return;
      }
      store.selectShapes([...current, id], id);
    },

    /**
     * Stands `id` on `parentId`, or on the ground with null (decision 49). A loop
     * -- itself, or a chain that comes back round -- is REFUSED here with a
     * sentence, not discovered at export, where the stacker would refuse the whole
     * stack over it.
     *
     * @returns {{ok: true} | {ok: false, reason: string}}
     */
    setSitsOn(id, parentId, label = 'set sits on') {
      const shape = shapeById(id);
      if (!shape) return { ok: false, reason: 'No such layer.' };
      const parent = parentId ? shapeById(parentId) : null;
      if (parentId && !parent) return { ok: false, reason: 'That layer no longer exists.' };
      if (parentId === id) return { ok: false, reason: 'A layer cannot sit on itself.' };
      if (parentId && wouldLoop(doc.shapes, id, parentId)) {
        return { ok: false, reason: `“${parent.name}” already sits on “${shape.name}”, directly or through others, so that would go round in a circle.` };
      }
      if ((shape.sitsOn ?? null) === (parentId ?? null)) return { ok: true };
      command(label, () => {
        shape.sitsOn = parentId ?? null;
      });
      return { ok: true };
    },

    /**
     * Moves one shape to a new position in the bottom-first stack.
     *
     * Takes a target INDEX rather than "up one"/"down one" because the panel's
     * drag-and-drop knows exactly where the row was dropped, and translating that
     * into a number of single steps is a loop that can be off by one in one
     * direction only -- the classic drag-reorder bug, where dragging downwards
     * lands a row one place short because the item was removed before the index
     * was counted. Splicing out first and then clamping is the version that
     * cannot do that.
     *
     * @param {string} id
     * @param {number} toIndex Bottom-first index, in the array AFTER removal.
     */
    moveShapeTo(id, toIndex) {
      const from = indexOf(id);
      if (from === -1) return;
      const clamped = Math.max(0, Math.min(doc.shapes.length - 1, Math.round(toIndex)));
      if (clamped === from) return;
      command('reorder shapes', () => {
        const [shape] = doc.shapes.splice(from, 1);
        doc.shapes.splice(clamped, 0, shape);
      });
    },

    /**
     * Replaces the whole stack order from a list of ids, bottom-first.
     *
     * Refuses a list that is not a permutation of the shapes it already has,
     * rather than doing its best: a partial list would silently drop layers, and
     * a dropped layer in a thirteen-layer map is found in Tabletop Simulator.
     *
     * @returns {boolean} whether the order was applied.
     */
    setShapeOrder(bottomFirstIds) {
      if (bottomFirstIds.length !== doc.shapes.length) return false;
      const byId = new Map(doc.shapes.map((shape) => [shape.id, shape]));
      const next = [];
      for (const id of bottomFirstIds) {
        const shape = byId.get(id);
        if (!shape || next.includes(shape)) return false;
        next.push(shape);
      }
      command('reorder shapes', () => {
        doc.shapes = next;
      });
      return true;
    },

    // --- groups (decision 41) ---------------------------------------------------

    /**
     * Puts `shapeIds` in a new group. Its members are made contiguous in the stack
     * in the same undo step, directly below the topmost of them -- the order the
     * layer panel shows, so the panel and the stack never disagree.
     * @returns {?string} the group's id.
     */
    createGroup(shapeIds, { name = null } = {}) {
      const ids = shapeIds.filter((id) => shapeById(id));
      const group = createGroup({ name: name ?? nextGroupName(doc.groups) });
      command('group layers', () => {
        doc.groups.push(group);
        for (const id of ids) shapeById(id).groupId = group.id;
        gatherGroup(group.id);
      });
      return group.id;
    },

    /** Patch of `{name, colour}`; the colour must be on the closed palette. */
    updateGroup(id, patch) {
      const group = doc.groups.find((entry) => entry.id === id);
      if (!group) return;
      command(patch.colour !== undefined ? 'change group colour' : 'rename group', () => {
        if (typeof patch.name === 'string' && patch.name.trim()) group.name = patch.name.trim();
        if (patch.colour !== undefined && isGroupColour(patch.colour)) group.colour = patch.colour;
      });
    },

    /**
     * Folding is not an undo step -- it changes the panel, not the map -- and is
     * still saved, so a reopened project looks the way it was left. Same call as
     * the handout editor's `setGroupCollapsed`.
     */
    setGroupCollapsed(id, collapsed) {
      const group = doc.groups.find((entry) => entry.id === id);
      if (!group || group.collapsed === Boolean(collapsed)) return;
      group.collapsed = Boolean(collapsed);
      notify('document');
    },

    /** Removes the group; its layers stay exactly where they are. */
    ungroup(id) {
      if (!doc.groups.some((group) => group.id === id)) return;
      command('ungroup', () => {
        doc.groups = doc.groups.filter((group) => group.id !== id);
        for (const shape of doc.shapes) if (shape.groupId === id) delete shape.groupId;
      });
    },

    /** Moves one shape into a group, or out of every group with null. */
    setShapeGroup(shapeId, groupId) {
      const shape = shapeById(shapeId);
      if (!shape) return;
      if (groupId !== null && !doc.groups.some((group) => group.id === groupId)) return;
      if ((shape.groupId ?? null) === groupId) return;
      command('move into group', () => {
        if (groupId) shape.groupId = groupId;
        else delete shape.groupId;
      });
    },

    // --- vertices -----------------------------------------------------------

    // An index here counts through the outline and then the holes; see `allVertices`.
    // Moves answer `{ok, reason}`: one that would leave a hole outside its layer, or
    // over another hole, changes nothing.

    moveVertex(id, index, point, label = 'move vertex') {
      return store.placeVertices(id, [{ index, x: point.x, y: point.y }], label);
    },

    /** Puts several vertices at given positions, as one step. */
    placeVertices(id, places, label = 'move vertices') {
      const shape = shapeById(id);
      if (!shape) return { ok: false, reason: 'No such layer.' };
      return editRings(shape, label, (rings) => {
        for (const { index, x, y } of places) {
          const found = locateVertex(shape, index);
          if (found) rings[found.ring][found.at] = { x, y };
        }
      });
    },

    /** Inserts before `index`, so an edge hit at edge `i` inserts at `i + 1`. */
    insertVertex(id, index, point) {
      const shape = shapeById(id);
      if (!shape) return;
      // Placed AFTER the vertex before it: past the last vertex of a ring, `index`
      // alone would already mean the next ring.
      const before = index > 0 ? locateVertex(shape, index - 1) : { ring: 0, at: -1 };
      if (!before) return;
      command('add vertex', () => {
        const ring = before.ring === 0 ? shape.points : shape.holes[before.ring - 1];
        ring.splice(before.at + 1, 0, { x: point.x, y: point.y });
        selectedShapeId = id;
        if (!selectedShapeIds.includes(id)) selectedShapeIds = [id];
        // The new vertex alone, replacing whatever was selected: it is the thing the
        // user just made, and every other index after it has shifted by one anyway.
        selectedVertices = [index];
      });
    },

    /** One vertex; see `removeVertices`. */
    removeVertex(id, index) {
      return store.removeVertices(id, [index]);
    },

    /** Why these vertices cannot be removed, as a sentence, or null when they can. */
    removalProblem(id, indices) {
      const shape = shapeById(id);
      if (!shape) return 'No such layer.';
      const rings = ringsWithout(shape, indices);
      if (rings[0].length < MIN_VERTICES) {
        return `A shape cannot go below ${MIN_VERTICES} vertices. Use the bin on its row to delete the layer.`;
      }
      if (rings.some((ring) => ring.length < MIN_VERTICES)) {
        return `A hole cannot go below ${MIN_VERTICES} vertices. Remove it under Holes in Properties.`;
      }
      return newHolesProblem(shape, rings);
    },

    /**
     * Removes SEVERAL vertices as ONE undo step.
     *
     * The whole point of the multi-selection: pruning twelve stray anchors off an
     * auto-detected polygon and then changing your mind should cost one Ctrl+Z, not
     * twelve. Calling `removeVertex` in a loop would make twelve snapshots, and
     * wrapping that loop in a transaction would still leave every index after the
     * first one shifted by the deletions before it.
     *
     * ALL OR NOTHING when the ring would drop below `MIN_VERTICES`. Partially honouring
     * the request would leave the user with an arbitrary subset deleted and no way to
     * know which, and "delete these twelve" has no sensible partial reading.
     *
     * @param {string} id
     * @param {number[]} indices Any order; duplicates and out-of-range are ignored.
     * @returns {boolean} false when nothing was removed.
     */
    removeVertices(id, indices) {
      const shape = shapeById(id);
      if (!shape) return false;
      const unique = [...new Set(indices)].filter((index) => locateVertex(shape, index));
      if (unique.length === 0 || store.removalProblem(id, unique)) return false;
      command(unique.length === 1 ? 'delete vertex' : `delete ${unique.length} vertices`, () => {
        [shape.points, ...shape.holes] = ringsWithout(shape, unique);
        selectedVertices = reindexAfterRemoval(selectedVertices, unique);
      });
      return true;
    },

    /**
     * Moves several vertices by the same offset, as one step.
     *
     * Takes a DELTA rather than a list of absolute positions because both callers --
     * the group drag and the arrow-key nudge -- have a delta and would otherwise each
     * have to re-derive the rest, and because a per-vertex clamp against the image is
     * the one thing that must happen afterwards rather than before (clamping the
     * delta instead would stop the whole group the moment one vertex reached an edge).
     *
     * @param {number[]} indices
     * @param {?{width: number, height: number}} [bounds] The source map. Each result
     *   is clamped into it when given; optional so the store stays usable without one.
     */
    translateVertices(id, indices, dx, dy, label = 'move vertices', bounds = null) {
      const shape = shapeById(id);
      if (!shape || indices.length === 0) return { ok: true };
      const vertices = allVertices(shape);
      const places = indices
        .filter((index) => vertices[index])
        .map((index) => {
          const moved = { x: vertices[index].x + dx, y: vertices[index].y + dy };
          return { index, ...(bounds ? clampToImage(moved, bounds) : moved) };
        });
      return store.placeVertices(id, places, label);
    },

    /** Moves every vertex. Used by dragging the shape body and by arrow keys. */
    translateShape(id, dx, dy, label = 'move shape') {
      const shape = shapeById(id);
      if (!shape) return;
      command(label, () => {
        shape.points = shape.points.map((point) => ({ x: point.x + dx, y: point.y + dy }));
        // A layer's holes travel with it; a courtyard does not stay behind.
        shape.holes = (shape.holes ?? []).map((hole) => hole.map((point) => ({ x: point.x + dx, y: point.y + dy })));
      });
    },

    // --- holes (stage 6, decision 47) ---------------------------------------

    /**
     * Cuts `ring` out of the layer as a hole. Refused -- with the reason, for the
     * status line -- when the ring is not wholly inside the layer or overlaps
     * another hole, rather than repaired: there is no right guess.
     * @returns {{ok: boolean, reason?: string}}
     */
    addHole(id, ring, label = 'cut hole') {
      const shape = shapeById(id);
      if (!shape) return { ok: false, reason: 'No such layer.' };
      const clean = ring.map((point) => ({ x: point.x, y: point.y }));
      const verdict = validateHole({ ...shape, holes: shape.holes ?? [] }, clean);
      if (!verdict.ok) return verdict;
      command(label, () => {
        shape.holes = [...(shape.holes ?? []), clean];
        shape.seamAngles = [...(shape.seamAngles ?? []), null];
      });
      return { ok: true };
    },

    removeHole(id, index) {
      const shape = shapeById(id);
      if (!shape?.holes?.[index]) return;
      command('remove hole', () => {
        const start = allVertices({ points: shape.points, holes: shape.holes.slice(0, index) }).length;
        const gone = shape.holes[index].map((_, i) => start + i);
        if (id === selectedShapeId) selectedVertices = reindexAfterRemoval(selectedVertices, gone);
        shape.holes = shape.holes.filter((_, i) => i !== index);
        shape.seamAngles = (shape.seamAngles ?? []).filter((_, i) => i !== index);
      });
    },

    /** A hole's cut angle in degrees, or null to let the heuristic choose. */
    setSeamAngle(id, index, angle, label = 'move cut') {
      const shape = shapeById(id);
      if (!shape?.holes?.[index]) return;
      command(label, () => {
        const angles = [...(shape.seamAngles ?? [])];
        while (angles.length < shape.holes.length) angles.push(null);
        angles[index] = angle === null ? null : Number(angle);
        shape.seamAngles = angles;
      });
    },

    /** Replaces the whole ring in one step -- used when a drag is clamped. */
    setPoints(id, points, label = 'edit shape') {
      const shape = shapeById(id);
      if (!shape) return;
      command(label, () => {
        shape.points = points.map((point) => ({ x: point.x, y: point.y }));
      });
    },

    // --- selection (not undoable) -------------------------------------------

    /**
     * Selection is editor state, not document state, so it is deliberately
     * outside the undo stack: undoing a vertex move should put the vertex back,
     * not also change what is selected. It notifies with kind 'selection', which
     * is what stops autosave writing a file on every click.
     */
    select(shapeId, vertexIndex = null) {
      store.selectVertices(shapeId, vertexIndex === null ? [] : [vertexIndex]);
    },

    /**
     * Replaces, or extends, the vertex selection on one shape.
     *
     * `additive` is what Shift does, and it ADDS rather than toggles -- a shift-drag
     * that re-covers vertices already in the selection should leave them in it, not
     * take them back out, because a rubber band is routinely dragged over the same
     * ground twice while the user adjusts where it ends. Toggling one vertex is a
     * different gesture with its own method below.
     *
     * @param {?string} shapeId Selecting a different shape clears the vertex set;
     *   see the header for why a selection cannot span two shapes.
     * @param {number[]} indices
     * @param {{additive?: boolean}} [options]
     */
    selectVertices(shapeId, indices, { additive = false } = {}) {
      const base = additive && selectedShapeId === shapeId ? selectedVertices : [];
      const next = [...new Set([...base, ...indices])].sort((a, b) => a - b);
      // Working on a layer that is already part of a multi-selection keeps the
      // set (box-selecting its vertices must not quietly drop the other layers);
      // selecting any other layer starts a new one.
      const keepSet = shapeId !== null && selectedShapeIds.includes(shapeId) && selectedShapeId === shapeId;
      const nextSet = shapeId === null ? [] : keepSet ? selectedShapeIds : [shapeId];
      if (selectedShapeId === shapeId && sameIndices(next, selectedVertices) && sameIds(nextSet, selectedShapeIds)) return;
      selectedShapeId = shapeId;
      selectedVertices = next;
      selectedShapeIds = nextSet;
      notify('selection');
    },

    /**
     * Several LAYERS at once (decision 44). `primaryId` becomes the shape whose
     * vertices are editable; it defaults to the last of `ids`. Clears the vertex
     * selection, which belonged to whichever shape was primary before.
     */
    selectShapes(ids, primaryId = null) {
      const known = ids.filter((id, i) => shapeById(id) && ids.indexOf(id) === i);
      const primary = known.includes(primaryId) ? primaryId : (known.at(-1) ?? null);
      selectedShapeIds = known;
      selectedShapeId = primary;
      selectedVertices = [];
      notify('selection');
    },

    /** Shift-click on one vertex: in if it was out, out if it was in. */
    toggleVertex(shapeId, index) {
      const keep = selectedShapeId === shapeId ? selectedVertices : [];
      const next = keep.includes(index) ? keep.filter((other) => other !== index) : [...keep, index].sort((a, b) => a - b);
      if (!selectedShapeIds.includes(shapeId)) selectedShapeIds = [shapeId];
      selectedShapeId = shapeId;
      selectedVertices = next;
      notify('selection');
    },

    // --- transactions -------------------------------------------------------

    begin(label) {
      if (transactionDepth === 0) {
        undoStack.push({ label, doc: structuredClone(doc) });
        if (undoStack.length > UNDO_LIMIT) undoStack.shift();
        redoStack.length = 0;
        transactionLabel = label;
      }
      transactionDepth += 1;
    },

    end() {
      if (transactionDepth === 0) return;
      transactionDepth -= 1;
      if (transactionDepth === 0) transactionLabel = null;
    },

    get transactionLabel() {
      return transactionLabel;
    },

    // --- undo ---------------------------------------------------------------

    undo() {
      const entry = undoStack.pop();
      if (!entry) return false;
      redoStack.push({ label: entry.label, doc: structuredClone(doc) });
      doc = entry.doc;
      clampSelection();
      notify('document');
      return true;
    },

    redo() {
      const entry = redoStack.pop();
      if (!entry) return false;
      undoStack.push({ label: entry.label, doc: structuredClone(doc) });
      doc = entry.doc;
      clampSelection();
      notify('document');
      return true;
    },

    /** What gets persisted, and what the harness and the console read. */
    serialise() {
      return structuredClone(doc);
    },

    /**
     * Puts a saved document back. Used by autosave restore and project import.
     *
     * WHY THIS IS NOT `setSource` FOLLOWED BY COMMANDS. `setSource` deliberately
     * discards every shape, because loading a different map invalidates
     * coordinates that are pixels of the old one. Restoring is the opposite
     * situation -- the shapes and the map belong together and arrived together --
     * so it needs its own door, and going through `setSource` would have wiped
     * the very thing being restored.
     *
     * THE UNDO STACK IS CLEARED, not appended to. "Undo the restore" would have to
     * mean going back to whatever empty document existed a moment before the page
     * finished loading, which is not a state anybody wants to return to and is a
     * very easy Ctrl+Z to press by reflex.
     *
     * @returns {boolean} false when the document is unreadable, so the caller can
     *   say so rather than opening something empty and looking broken.
     */
    replaceDocument(state) {
      if (!state || typeof state !== 'object' || !Array.isArray(state.shapes)) return false;
      if (Number(state.version) > DOCUMENT_VERSION) return false;
      doc = {
        version: DOCUMENT_VERSION,
        // Through the same defaulting the live commands use, so a bundle saved
        // before the background layer existed restores with `hidden: false` rather
        // than with `undefined` -- which would be neither shown nor hidden depending
        // on which `if` read it first. Exactly the `reviveShape` argument below,
        // applied to the one field the source has now gained.
        source: state.source ? withSourceDefaults(state.source) : null,
        shapes: state.shapes.filter(isUsableShape).map((shape) => reviveShape(shape, Number(state.version) >= 2 ? 1 : TENTH)),
        groups: reviveGroups(state.groups),
      };
      // A shape naming a group the file does not have is simply ungrouped, rather
      // than pointing at nothing and being drawn in no colour by one path and
      // grouped by another.
      const known = new Set(doc.groups.map((group) => group.id));
      for (const shape of doc.shapes) if (shape.groupId && !known.has(shape.groupId)) delete shape.groupId;
      sanitiseSitsOn(doc.shapes);
      selectedShapeId = null;
      selectedShapeIds = [];
      selectedVertices = [];
      undoStack.length = 0;
      redoStack.length = 0;
      transactionDepth = 0;
      transactionLabel = null;
      notify('document');
      return true;
    },
  };

  /**
   * A saved shape is usable if it is still a polygon. A ring that has lost
   * vertices to a truncated file is dropped with the rest of the document kept,
   * for the same reason `storage/project.js` keeps a handout whose image failed:
   * one broken layer should cost one layer, not the afternoon.
   */
  function isUsableShape(shape) {
    return Array.isArray(shape?.points) && shape.points.length >= MIN_VERTICES;
  }

  /**
   * Rebuilt through `createShape` rather than trusted as-is, so a document saved
   * before a field existed gains that field's default instead of carrying
   * `undefined` into the renderer -- `hidden` is exactly that case, and an
   * `undefined` there would have made a restored layer neither shown nor hidden
   * depending on which `if` looked at it first.
   *
   * The saved id is then put back over the fresh one: nothing outside the
   * document references an id today, but a project file and the autosave it came
   * from should describe the same layers, and a future feature that does
   * reference one (a terrace remembering its parent) needs them stable.
   */
  function reviveShape(shape, unitScale) {
    const revived = createShape({
      points: shape.points,
      height: Number.isFinite(shape.height) ? roundUnit(shape.height * unitScale) : undefined,
      name: typeof shape.name === 'string' && shape.name.trim() ? shape.name : 'layer',
      hidden: Boolean(shape.hidden),
      border: shape.border,
      surface: shape.surface,
      sitsOn: shape.sitsOn,
      y: Number.isFinite(shape.y) ? roundUnit(shape.y * unitScale) : 0,
    });
    const withId = typeof shape.id === 'string' && shape.id ? { ...revived, id: shape.id } : revived;
    // Holes (decision 47): kept when they are still rings, with an angle slot each.
    // A file from before stage 6 has none and revives with none.
    withId.holes = Array.isArray(shape.holes)
      ? shape.holes.filter((hole) => Array.isArray(hole) && hole.length >= 3).map((hole) => hole.map((p) => ({ x: Number(p.x), y: Number(p.y) })))
      : [];
    withId.seamAngles = withId.holes.map((_, i) => (Number.isFinite(shape.seamAngles?.[i]) ? shape.seamAngles[i] : null));
    if (typeof shape.groupId === 'string' && shape.groupId) withId.groupId = shape.groupId;
    return withId;
  }

  /**
   * Makes a group's members contiguous: each is moved to sit directly below the
   * group's topmost member, keeping their relative order. Called INSIDE a command,
   * so it shares that command's undo step.
   */
  function gatherGroup(groupId) {
    const members = doc.shapes.filter((shape) => shape.groupId === groupId);
    if (members.length < 2) return;
    const top = doc.shapes.lastIndexOf(members.at(-1));
    const before = doc.shapes.slice(0, top + 1).filter((shape) => shape.groupId !== groupId);
    const after = doc.shapes.slice(top + 1);
    doc.shapes = [...before, ...members, ...after];
  }

  /**
   * After an undo the selected shape, or some of the selected vertices, may no
   * longer exist.
   *
   * Out-of-range indices are DROPPED rather than the whole set cleared, so undoing a
   * deletion that took the last two vertices of a ring leaves the rest of the
   * selection intact. A set that silently emptied itself on an unrelated undo would
   * make the next Delete hit the whole layer.
   */
  function clampSelection() {
    selectedShapeIds = selectedShapeIds.filter((id) => shapeById(id));
    const shape = shapeById(selectedShapeId);
    if (!shape) {
      selectedShapeId = selectedShapeIds.at(-1) ?? null;
      selectedVertices = [];
      return;
    }
    if (!selectedShapeIds.includes(shape.id)) selectedShapeIds.push(shape.id);
    selectedVertices = selectedVertices.filter((index) => index < allVertices(shape).length);
  }

  return store;
}

/**
 * The source descriptor with every field the document expects, defaulted.
 *
 * ONE PLACE, called by all four doors into `doc.source` (`setSource`,
 * `replaceSource`, `replaceDocument`, and through it the autosave restore), so a
 * field added here cannot be missing on one of the paths. `hidden` is the first such
 * field and the reason this function exists: a stage-5 bundle has no `hidden` on its
 * source at all, and a `undefined` there is the `reviveShape` trap in a new place.
 *
 * Rebuilt rather than spread-over, so a hand-edited project file cannot smuggle an
 * extra key into the document and have it survive every save from then on.
 */
function withSourceDefaults(source, overrides = {}) {
  if (!source) return null;
  return {
    name: typeof source.name === 'string' && source.name ? source.name : 'map',
    width: Number(source.width) || 0,
    height: Number(source.height) || 0,
    hidden: Boolean(source.hidden),
    ...overrides,
  };
}

/** Two id lists, same contents in the same order? */
function sameIds(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/** Two ascending index lists, same contents? */
function sameIndices(a, b) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * The selection, after `removed` indices have been spliced out of the ring.
 *
 * Every surviving index shifts down by however many removed indices sat BEFORE it,
 * and the removed ones leave. Getting this wrong does not throw -- it leaves the
 * selection pointing at whichever vertices happen to have moved into those slots,
 * so the next Delete takes the wrong anchors and looks like a detector bug.
 */
function reindexAfterRemoval(selection, removed) {
  const gone = new Set(removed);
  return selection
    .filter((index) => !gone.has(index))
    .map((index) => index - removed.filter((other) => other < index).length);
}

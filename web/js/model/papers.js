/**
 * papers.js -- THE TEXTURE LIBRARY: papers, overlays, and turning either one
 * into a layer.
 *
 * TWO KINDS, and the split is the stage 4 restructure (CLAUDE.md decision 37).
 * It came out of one sentence of Emanuele's -- *"perhaps the folded paper is
 * just an overlay that we can put wherever and the actual papers is what
 * actually matters"* -- and it is the right line, because the two kinds want
 * opposite answers to both questions a texture layer has to answer:
 *
 *                   where does it stack?      what frame does it get?
 *   PAPER            bottom                   the whole page, always
 *   OVERLAY          top                      wherever you put it, any size,
 *                                             any angle
 *
 * A paper is the SURFACE: the material the handout is printed on. Full page,
 * opaque, under the ink, and locked to the page because a paper that is not the
 * size of the page is not a paper.
 *
 * An overlay is WEAR AND DAMAGE: a crease, a cup ring, an ink splatter, a
 * scorch. It is transparent outside the mark, it goes over the ink, and above
 * all it is FREELY PLACEABLE -- which is the capability the split exists to
 * buy. One crease file dropped on a page three times at three angles is three
 * different creases; as a locked full-page paper it would have been one, for
 * ever.
 *
 * THE POINT OF THIS MODULE, unchanged from stage 4's first half, is that adding
 * a texture is dropping a file into `web/assets/papers/` and adding an entry to
 * the manifest there. Nothing here names a texture, and the only thing the UI
 * knows is what the manifest said.
 *
 * (The FOLDER is still called `papers/` and so is this file, deliberately: the
 * manifest, the README, the docs and the asset ids in every autosaved document
 * all refer to that path, and renaming it would be churn across all of them to
 * buy a tidier word. The header is the place the distinction is made instead.)
 *
 * EITHER KIND ARRIVES AS AN ORDINARY IMAGE LAYER. Not a special kind of layer,
 * no flag on the handout, and the renderer has never heard of either word -- it
 * is an image block with a role, a frame and a blend mode, and everything that
 * works on a layer therefore works on it: reorder it, hide it, rotate it,
 * change its blend mode, delete it, undo all of that. That was the whole of
 * Emanuele's original request -- "this would just generate a layer so that i
 * can change its blending options" -- and it is also what makes the overlay
 * half nearly free, because "freely placeable" is just "has a real frame".
 *
 * THE ASSET ID IS DERIVED FROM THE TEXTURE ID, deliberately. Picking the same
 * texture on five sheets registers one bitmap and five layers that point at it,
 * so the autosave holds one copy rather than five. The cost is that re-picking
 * a texture after its file on disk has changed reuses the already decoded
 * bitmap for the rest of the session; a reload picks up the new file.
 */

import { restoreImageAsset, getAsset } from './assets.js';
import { zValuesForOrder } from './resolve.js';
import { roleZ } from './preset.js';

const MANIFEST_URL = '/assets/papers/manifest.json';
const TEXTURE_DIR = '/assets/papers/';
/** Where `make-textures.js` puts the picker-sized copies. */
const THUMB_DIR = `${TEXTURE_DIR}thumbs/`;

/** Defaults for any field a manifest entry leaves out. See the manifest's `_comment`. */
const PAPER_DEFAULTS = {
  blendMode: 'multiply',
  opacity: 0.85,
  placement: 'background',
  fit: 'cover',
  note: '',
};

const OVERLAY_DEFAULTS = {
  blendMode: 'multiply',
  opacity: 0.8,
  /** Fraction of the page WIDTH the frame takes when inserted. */
  scale: 0.5,
  rotation: 0,
  // `contain` rather than `cover`: an overlay's frame is created at the image's
  // own aspect ratio, so all three fits agree -- but the moment the user drags
  // a corner they stop agreeing, and `contain` keeps the mark's shape while
  // `cover` would crop it and `fill` would stretch it. A stretched cup ring is
  // an ellipse, which is the one thing a cup cannot leave.
  fit: 'contain',
  note: '',
};

/** Resolved once per page load; the manifest cannot change while the app is open. */
let manifestPromise = null;

/**
 * The whole library, both kinds.
 *
 * Resolves to empty lists rather than throwing when the manifest is missing or
 * malformed. A broken texture folder must leave the editor working with an
 * empty picker and a message, not an app that will not boot -- the same posture
 * storage/idb.js takes for the same reason.
 *
 * @returns {Promise<{papers: Array, overlays: Array, error: ?string}>}
 */
export function loadLibrary() {
  if (!manifestPromise) manifestPromise = fetchManifest();
  return manifestPromise;
}

async function fetchManifest() {
  try {
    const response = await fetch(MANIFEST_URL, { cache: 'no-cache' });
    if (!response.ok) return empty(`The texture manifest returned ${response.status}.`);
    const data = await response.json();
    const papers = normalise(data?.papers, 'paper', PAPER_DEFAULTS);
    const overlays = normalise(data?.overlays, 'overlay', OVERLAY_DEFAULTS);
    if (papers.length === 0 && overlays.length === 0) {
      return empty('The texture manifest lists no usable textures.');
    }
    return { papers, overlays, error: null };
  } catch (error) {
    return empty(`The texture manifest could not be read: ${error.message}`);
  }
}

const empty = (error) => ({ papers: [], overlays: [], error });

function normalise(list, kind, defaults) {
  return (Array.isArray(list) ? list : [])
    .filter((entry) => entry && entry.id && entry.file)
    .map((entry) => ({
      ...defaults,
      ...entry,
      kind,
      label: entry.label || entry.id,
      url: TEXTURE_DIR + entry.file,
      // A thumbnail is a convenience, never a requirement: a hand-added texture
      // has no generated thumb, so the picker is told where to look AND what to
      // fall back to, and decides when the image fails to load. Making the
      // thumb mandatory would break "a file plus a manifest line".
      thumbUrl: entry.thumb ? TEXTURE_DIR + entry.thumb : THUMB_DIR + entry.file,
    }));
}

/** The asset id a given texture always registers under. */
export function textureAssetId(texture) {
  // Papers keep the `ast-paper-` prefix they were given in stage 4's first half:
  // documents autosaved before the split reference it, and changing it would
  // register a second copy of the same bitmap for every one of them.
  return texture.kind === 'overlay' ? `ast-overlay-${texture.id}` : `ast-paper-${texture.id}`;
}

/**
 * Fetches a texture's bytes and registers them as an image asset.
 *
 * THE BYTES, not the URL. The asset registry is what the autosave and the
 * `.scriptorium.json` project file persist, so a texture stored as a link would
 * restore as a missing image the moment the file moved or the project opened on
 * another machine -- the same reasoning as the diorama workspace's map (decision
 * 22). A texture is a few hundred kilobytes and is written once.
 *
 * @param {Object} texture A manifest entry from `loadLibrary`.
 * @returns {Promise<?Object>} the asset, or null if it could not be fetched.
 */
export async function ensureTextureAsset(texture) {
  const id = textureAssetId(texture);
  const existing = getAsset(id);
  if (existing) return existing;
  try {
    const response = await fetch(texture.url, { cache: 'no-cache' });
    if (!response.ok) return null;
    const blob = await response.blob();
    return await restoreImageAsset({ id, name: texture.label, type: blob.type || 'image/png', blob });
  } catch {
    return null;
  }
}

/**
 * Adds a paper to a handout as a layer, and selects it.
 *
 * It writes NO frame. `role: 'paper'` already resolves to the whole page
 * (preset.js's `DEFAULT_ROLE_FRAME`), and leaving the frame to the role is what
 * keeps a paper the size of the page when the sheet is resized afterwards. That
 * is the opposite of `addOverlayLayer`, which must write one.
 *
 * `placement` overrides the manifest's own: the picker offers the choice, and
 * the manifest only decides which of the two is preselected.
 *
 * @param {Object} options
 * @param {Object} options.store
 * @param {Object} options.scene The active `{handout, resolved}`.
 * @param {Object} options.paper A manifest entry.
 * @param {'background'|'overlay'} [options.placement]
 * @returns {Promise<{ok: boolean, reason?: string, blockId?: string}>}
 */
export async function addPaperLayer({ store, scene, paper, placement = paper.placement }) {
  return insert({
    store,
    scene,
    texture: paper,
    role: 'paper',
    label: 'add paper',
    onTop: placement === 'overlay',
  });
}

/**
 * Adds a wear overlay to a handout as a layer, and selects it.
 *
 * THE FRAME IS WRITTEN HERE, and that is the one real difference from a paper.
 * It is centred on the page, sized to `scale` of the page width at the image's
 * own aspect ratio, and rotated by the manifest's `rotation` -- which makes it
 * an ordinary frame override, exactly the kind a drag writes. So the layer
 * arrives movable, resizable and rotatable through the existing transform
 * tools with nothing special added for it: `interact/pointer.js` has no idea
 * this layer came from a manifest.
 *
 * The rotation default is not decoration. A cup ring dropped dead straight on a
 * page looks placed; a few degrees off makes it look spilt, and the user is
 * going to drag it somewhere anyway.
 *
 * @param {Object} options
 * @param {Object} options.store
 * @param {Object} options.scene The active `{handout, resolved}`.
 * @param {Object} options.overlay A manifest entry.
 * @returns {Promise<{ok: boolean, reason?: string, blockId?: string}>}
 */
export async function addOverlayLayer({ store, scene, overlay }) {
  return insert({
    store,
    scene,
    texture: overlay,
    role: 'overlay',
    label: 'add overlay',
    onTop: true,
    frameFor: (handout, asset) => {
      const aspect = asset.height / asset.width || 1;
      const width = handout.size.width * clampScale(overlay.scale);
      const height = width * aspect;
      return {
        x: (handout.size.width - width) / 2,
        y: (handout.size.height - height) / 2,
        w: width,
        h: height,
        rotation: Number(overlay.rotation) || 0,
      };
    },
  });
}

/** 0.05..3: small enough to be a speck, large enough to overhang a sheet deliberately. */
const clampScale = (value) => Math.min(3, Math.max(0.05, Number(value) || OVERLAY_DEFAULTS.scale));

/**
 * The shared insertion: fetch, add the block, apply the manifest's style, place
 * it, stack it -- all inside one transaction.
 *
 * ONE UNDO STEP FOR THE WHOLE INSERTION. Without the transaction the user would
 * undo the stacking, then the frame, then the blend mode, then the layer: four
 * presses to put back one click, which reads as the editor fighting them.
 */
async function insert({ store, scene, texture, role, label, onTop, frameFor = null }) {
  const asset = await ensureTextureAsset(texture);
  if (!asset) return { ok: false, reason: `“${texture.label}” could not be loaded from ${texture.url}.` };

  const { handout } = scene;
  // Part of a larger change (claude.js), which then says itself when it is done.
  const alone = !store.inTransaction;
  store.begin(label);
  try {
    const block = store.addBlock(handout.id, {
      role,
      type: 'image',
      value: { assetId: asset.id },
      label: texture.label,
    });
    if (!block) return { ok: false, reason: 'This handout would not take a new layer.' };

    store.setStyleOverride(
      handout.id,
      [block.id],
      { blendMode: texture.blendMode, opacity: texture.opacity, fit: texture.fit },
      label,
    );
    if (frameFor) store.setFrame(handout.id, block.id, frameFor(handout, asset), label);
    if (onTop) putOnTop({ store, handout, blockId: block.id });
    return { ok: true, blockId: block.id };
  } finally {
    if (alone) store.commit();
  }
}

/**
 * Puts the new layer at the top of the sheet's stack.
 *
 * The bottom case needs no code at all: `paper`'s own role z (-200) is already
 * the bottom, so a background paper keeps following its preset's role order.
 * The top case has to be written, and the editor's rule is that reordering
 * writes a z for EVERY layer (resolve.js: a sparse mix of overrides and role
 * defaults produces orders nobody can predict), so it goes through the same
 * `setLayerOrder` the reorder commands use.
 *
 * An overlay's role z (60) is also already the top, so this is belt and braces
 * for it -- but only until the sheet has two overlays, where what matters is
 * that the NEW one is above the OLD one, and equal role z leaves that to
 * content order.
 */
function putOnTop({ store, handout, blockId }) {
  const order = currentOrder(store, handout);
  const without = order.filter((id) => id !== blockId);
  store.setLayerOrder(handout.id, zValuesForOrder([...without, blockId]));
}

/**
 * The sheet's current bottom-first layer order.
 *
 * Read off the content blocks and their resolved z rather than off a resolved
 * scene, because the layer was added inside this same transaction and the
 * caller's scene is one frame out of date. The sort is resolve.js's, which is
 * the one that decides what the renderer actually does.
 */
function currentOrder(store, handout) {
  const { content, preset } = store.contextFor(handout);
  return content.blocks
    .map((block, index) => ({
      id: block.id,
      index,
      z: handout.z[block.id] ?? roleZ(preset, block.role),
    }))
    .sort((a, b) => a.z - b.z || a.index - b.index)
    .map((entry) => entry.id);
}

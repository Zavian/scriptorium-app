/**
 * diorama-workspace.js -- saving and reloading a diorama workspace.
 *
 * Two destinations, one bundle shape, which is exactly the arrangement
 * `storage/project.js` uses for handouts:
 *
 *   IndexedDB    what autosave writes. The map goes in as a Blob -- no encoding,
 *                no size penalty, and it comes back ready to decode.
 *   A .json file what "Save project" writes, so a map's decomposition is
 *                portable and backed up outside the browser's storage. Here the
 *                map has to become text, so it is a base64 data URL.
 *
 * WHY NOT `storage/project.js` ITSELF. That module is the same *kind* of thing
 * and was the first candidate, but its bundle is a handout document plus the
 * image-asset registry, and its `applyProject` calls `restoreImageAsset` and
 * `store.replaceDocument` on a handout store. A diorama has one image and it is
 * not an asset in that registry -- it is the coordinate space every polygon is
 * expressed in. Parameterising that file on "which store, which asset registry,
 * which document shape" would leave one module doing two jobs with a flag, and
 * there is nothing left in common once the document and the images differ. What
 * IS genuinely shared is reused unchanged and is the expensive part:
 * `storage/idb.js` (every call resolves rather than throws -- decision 16) and
 * `storage/autosave.js` (the debounce, the ceiling, the save-on-hide), which was
 * lifted off the handout document for this.
 *
 * THE MAP IS STORED UNDER ITS OWN KEY, SEPARATELY FROM THE DOCUMENT.
 * A battlemap is megabytes and never changes; the polygons change hundreds of
 * times an hour. Writing them together would re-serialise and re-write the whole
 * map on every debounced autosave -- a few megabytes of disk traffic for moving
 * one vertex. So the document is written on every save and the map only when the
 * map itself changes. `mapId` ties the two together and is checked on restore, so
 * a document can never open on top of a different map than the one its
 * coordinates belong to.
 *
 * EVERY READ TOLERATES NOTHING BEING THERE, and a half-written pair (a document
 * whose map is missing) restores as nothing rather than as polygons floating over
 * a blank canvas. A workspace that opens empty is understandable; one that opens
 * with thirteen layers over no map looks broken and invites the user to "fix" it
 * by deleting them.
 */

import { idbGet, idbSet, idbDelete, STORE_DOCUMENTS } from '../../storage/idb.js';

/**
 * Both keys live in the existing `documents` object store rather than in a new
 * one, deliberately: a new object store means an IndexedDB version bump, and a
 * version bump while another tab holds the old version open fires `onblocked` and
 * leaves storage unavailable for the whole session. Two more keys cost nothing
 * and cannot do that.
 */
const DOCUMENT_KEY = 'diorama-autosave';
const MAP_KEY = 'diorama-autosave-map';

/** What a diorama project file announces itself as. Not the handout kind. */
export const PROJECT_FILE_KIND = 'scriptorium-diorama';

/** Bumped only if the bundle's own shape changes; the document has its own version. */
const BUNDLE_VERSION = 1;

/**
 * @typedef {Object} WorkspaceBundle
 * @property {string} kind
 * @property {number} bundleVersion
 * @property {string} savedAt        ISO timestamp, for the UI and for a human
 *                                   reading the file.
 * @property {Object} document       From `store.serialise()`.
 * @property {?Object} view          Camera state, so reopening looks like leaving.
 * @property {?Object} exportSettings Bleed and sample inset.
 * @property {?Object} detectSettings Snap tolerance, colour tolerance, vertex budget.
 *                                   Saved with the document rather than as a global
 *                                   preference: the right colour tolerance is a
 *                                   property of THIS map's art, not of the user.
 *                                   Absent in a stage-2 bundle, which is why every
 *                                   field is defaulted on restore.
 * @property {?string} projectName   The folder exported layers go into, under
 *                                   `exports/`. Saved with the document for the same
 *                                   reason the detect settings are: it names this
 *                                   decomposition, not the user. Absent before
 *                                   stage 4, hence defaulted on restore.
 * @property {?Object} map           `{id, name, type, blob}` in IndexedDB;
 *                                   `{id, name, type, dataUrl}` in a file.
 */

/**
 * @param {Object} parts
 * @param {Object} parts.store
 * @param {?Object} parts.source A SourceMap, or null when none is loaded.
 * @param {?Object} [parts.view]
 * @param {?Object} [parts.exportSettings]
 * @param {?Object} [parts.detectSettings]
 * @returns {WorkspaceBundle}
 */
export function buildBundle({
  store,
  source,
  view = null,
  exportSettings = null,
  detectSettings = null,
  projectName = null,
}) {
  return {
    kind: PROJECT_FILE_KIND,
    bundleVersion: BUNDLE_VERSION,
    savedAt: new Date().toISOString(),
    document: store.serialise(),
    view,
    exportSettings,
    detectSettings,
    projectName,
    map: source ? { id: mapIdFor(source), name: source.name, type: source.blob?.type || 'image/png', blob: source.blob } : null,
  };
}

/**
 * An identity for a loaded map: its name and its exact pixel size and byte
 * length.
 *
 * Not a content hash. Hashing a 3 MB blob on every autosave is real work to
 * answer a question this already answers: the only thing `mapId` has to do is
 * notice that the map under a saved document is not the map that document was
 * drawn on. Two different battlemaps agreeing on all four of name, width, height
 * and byte count is not a case worth hashing for, and the consequence of a false
 * match would be visible immediately on screen rather than silent.
 */
function mapIdFor(source) {
  return `${source.name}|${source.width}x${source.height}|${source.blob?.size ?? 0}`;
}

// --- IndexedDB (autosave) ---------------------------------------------------

/**
 * Writes the document, and the map only when the stored map is a different one.
 *
 * @param {WorkspaceBundle} bundle
 * @returns {Promise<boolean>} true when the document definitely landed.
 */
export async function writeWorkspace(bundle) {
  const { map, ...document } = bundle;
  // Nothing to save until there is a map. A workspace with no map has no
  // coordinate space, so it has no polygons either -- and writing an empty
  // document would mean a later real save had to overwrite a file that only
  // existed to record that nothing had happened yet.
  if (!map?.blob) return true;
  {
    const storedId = (await idbGet(STORE_DOCUMENTS, MAP_KEY, null))?.id ?? null;
    if (storedId !== map.id) {
      // If the map write fails there is no point writing a document that points at
      // it: that is the half-written pair the restore refuses, and reporting the
      // failure now is what puts "not saving" in the toolbar.
      const wrote = await idbSet(STORE_DOCUMENTS, MAP_KEY, { id: map.id, name: map.name, type: map.type, blob: map.blob });
      if (!wrote) return false;
    }
  }
  return idbSet(STORE_DOCUMENTS, DOCUMENT_KEY, { ...document, mapId: map?.id ?? null });
}

/**
 * Reads back a whole bundle, map included.
 *
 * @returns {Promise<?WorkspaceBundle>} null when there is nothing saved, when it
 *   is not ours, or when the document and the stored map do not belong together.
 */
export async function readWorkspace() {
  const saved = await idbGet(STORE_DOCUMENTS, DOCUMENT_KEY, null);
  if (!saved || saved.kind !== PROJECT_FILE_KIND || !saved.mapId) return null;

  const map = await idbGet(STORE_DOCUMENTS, MAP_KEY, null);
  // A document whose map is gone (quota eviction, a half-finished write, "clear
  // site data" catching one key) is not restorable: its polygons are pixel
  // coordinates of an image nobody has. Better to open empty than to open wrong.
  if (!map || map.id !== saved.mapId || !(map.blob instanceof Blob)) return null;
  return { ...saved, map };
}

export async function clearWorkspace() {
  await idbDelete(STORE_DOCUMENTS, DOCUMENT_KEY);
  return idbDelete(STORE_DOCUMENTS, MAP_KEY);
}

// --- the .json file ---------------------------------------------------------

/**
 * Serialises a bundle to a Blob for download, base64-encoding the map.
 *
 * ONE JSON FILE RATHER THAN A ZIP, for the same reason as the handout editor:
 * a zip needs either a dependency (decision 6 says no) or a hand-rolled deflate,
 * and base64's third on top of one JPEG is not worth a compression implementation
 * nobody will maintain. The file staying readable is worth more than the bytes.
 *
 * It is worth knowing that a 3 MB map becomes a ~4 MB file, so these are not
 * small, and that is stated in the README rather than left as a surprise.
 *
 * @returns {Promise<Blob>}
 */
export async function bundleToFile(bundle) {
  const map = bundle.map
    ? { id: bundle.map.id, name: bundle.map.name, type: bundle.map.type, dataUrl: await encodeMapOnce(bundle.map) }
    : null;
  // Two-space indent: the file is meant to be readable and diffable, and the
  // whitespace compresses away the moment anyone puts it in a zip or a repo.
  return new Blob([JSON.stringify({ ...bundle, map }, null, 2)], { type: 'application/json' });
}

/**
 * Reads a project file the user picked, turning its map back into a Blob so the
 * result is the same shape as what came out of IndexedDB. One restore path, two
 * sources.
 *
 * @returns {Promise<?WorkspaceBundle>} null when the file is not one of ours.
 */
export async function bundleFromFile(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed?.kind !== PROJECT_FILE_KIND) return null;
    if (!parsed.map?.dataUrl) return { ...parsed, map: null };
    const blob = await dataUrlToBlob(parsed.map.dataUrl);
    if (!blob) return null;
    return { ...parsed, map: { id: parsed.map.id, name: parsed.map.name, type: parsed.map.type, blob } };
  } catch (error) {
    console.warn('[diorama] could not read the project file:', error.message);
    return null;
  }
}

/**
 * The map as a base64 data URL, remembered between calls.
 *
 * ONE ENTRY, KEYED ON `mapId`, and it exists because stage 5.3 made the project file
 * something that gets written repeatedly rather than once when a button is pressed
 * (see storage/project-file.js). Base64-encoding a 3 MB JPEG is tens of milliseconds
 * and allocates a 4 MB string; doing it on every autosave of a document that has not
 * changed its map -- which is every autosave -- is the whole cost of the feature for
 * no benefit.
 *
 * `mapId` is exactly the right key and already exists for exactly this question: it
 * is the map's name, pixel size and byte length, and the note on `mapIdFor` explains
 * why that is enough to tell one battlemap from another. One entry rather than a Map
 * because a session has one map at a time, and a cache that grows with every
 * replacement would be holding four megabytes per map the user has finished with.
 */
let encodedMap = { id: null, dataUrl: null };

async function encodeMapOnce(map) {
  if (map.id && encodedMap.id === map.id) return encodedMap.dataUrl;
  const dataUrl = await blobToDataUrl(map.blob);
  encodedMap = { id: map.id ?? null, dataUrl };
  return dataUrl;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('could not read the map image'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  // fetch() decodes data: URLs, which saves hand-rolling base64 -> bytes and is
  // what the platform is for.
  return (await fetch(dataUrl)).blob();
}

/** A filesystem-safe name for a project file, from the map it was cut from. */
export function projectFileName(mapName) {
  const base = String(mapName || 'diorama')
    .replace(/[^\w\-. ]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .toLowerCase();
  return `${base || 'diorama'}.diorama.json`;
}

/**
 * project.js -- a whole project: the document plus its images.
 *
 * Two destinations, one shape:
 *
 *   IndexedDB   what autosave writes. Blobs go in as Blobs -- no encoding, no
 *               size penalty, and it comes back out ready to decode.
 *   A .json file  what "Export project" writes, so work is portable and
 *               backed up outside the browser's storage. Here the images have
 *               to become text, so they are base64 data URLs.
 *
 * WHY ONE JSON FILE RATHER THAN A ZIP. A zip would avoid base64's 33% inflation,
 * but writing one needs either a dependency (decision 6 says no) or a hand-rolled
 * deflate. A handout project is a few images; a third more on a 6 MB file is
 * 2 MB, which is not worth a compression implementation nobody will maintain.
 * The file staying human-readable is worth more than the bytes -- you can open
 * a project in a text editor and see what went wrong.
 *
 * WHAT IS NOT IN A PROJECT FILE: fonts. A handout references host faces by id,
 * and those ids are hashes of *this machine's* font file paths. Opening a
 * project on another machine therefore finds no faces and every text layer
 * reports `fontFallback` in amber, exactly as data-model rule 4 requires -- it
 * degrades visibly rather than silently substituting. `describeMissingFaces`
 * below is what lets the UI say so out loud.
 */

import { listAssetsForSave, restoreImageAsset, clearAssets } from '../model/assets.js';
import { referencedAssetIds } from '../model/masks.js';
import { idbGet, idbSet, idbDelete, STORE_DOCUMENTS } from './idb.js';

const AUTOSAVE_KEY = 'autosave';
export const PROJECT_FILE_KIND = 'scriptorium-project';

/**
 * Builds the in-memory project bundle: the store's document plus every asset.
 * @returns {Promise<{kind: string, savedAt: string, document: Object, assets: Array, view: ?Object}>}
 */
export async function buildProject(store, { view = null } = {}) {
  const document = store.serialise();
  // Only the assets the document still uses (decision 45): every mask stroke
  // leaves a new immutable asset in the registry, and saving them all would make
  // a project grow with every stroke ever painted, undone ones included.
  const used = referencedAssetIds(document);
  return {
    kind: PROJECT_FILE_KIND,
    savedAt: new Date().toISOString(),
    document,
    assets: listAssetsForSave().filter((asset) => used.has(asset.id)),
    /** Camera position, so reopening a project looks like leaving it. */
    view,
  };
}

// --- IndexedDB (autosave) ---------------------------------------------------

/** @returns {Promise<boolean>} */
export function writeAutosave(bundle) {
  return idbSet(STORE_DOCUMENTS, AUTOSAVE_KEY, bundle);
}

/** @returns {Promise<?Object>} the bundle, or null when there is nothing saved. */
export function readAutosave() {
  return idbGet(STORE_DOCUMENTS, AUTOSAVE_KEY, null);
}

export function clearAutosave() {
  return idbDelete(STORE_DOCUMENTS, AUTOSAVE_KEY);
}

// --- applying a bundle ------------------------------------------------------

/**
 * Loads a bundle into the running app: images first, then the document.
 *
 * ORDER MATTERS. The document is what triggers a re-resolve and a repaint, so
 * if the assets are not in place by then the first frame after a restore draws
 * "image not loaded" placeholders and only corrects itself on the next change.
 *
 * A failed image is not a failed load. One unreadable blob costs one picture --
 * the layer keeps its placeholder and the rest of the document opens.
 *
 * @returns {Promise<{ok: boolean, reason?: string, imagesRestored: number, imagesFailed: number}>}
 */
export async function applyProject(store, bundle) {
  if (!bundle || bundle.kind !== PROJECT_FILE_KIND) {
    return { ok: false, reason: 'That file is not a Scriptorium project.', imagesRestored: 0, imagesFailed: 0 };
  }

  clearAssets();
  let restored = 0;
  let failed = 0;
  for (const asset of bundle.assets ?? []) {
    try {
      const blob = asset.blob instanceof Blob ? asset.blob : await dataUrlToBlob(asset.dataUrl);
      if (!blob) throw new Error('no image data');
      await restoreImageAsset({ id: asset.id, name: asset.name, type: asset.type, blob });
      restored += 1;
    } catch (error) {
      failed += 1;
      console.warn(`[project] could not restore image ${asset.name ?? asset.id}:`, error.message);
    }
  }

  if (!store.replaceDocument(bundle.document)) {
    return {
      ok: false,
      reason: 'That project was written by a different version of Scriptorium.',
      imagesRestored: restored,
      imagesFailed: failed,
    };
  }
  return { ok: true, imagesRestored: restored, imagesFailed: failed };
}

/**
 * Face ids a document names that this machine cannot supply, with the labels
 * the document saved alongside them. The UI uses this to say "three fonts in
 * this project are not installed here" instead of quietly drawing a fallback.
 *
 * @param {Object} documentState From `store.serialise()`.
 * @param {Set<string>} installedFaceIds
 * @returns {Array<{faceId: string, label: string}>}
 */
export function describeMissingFaces(documentState, installedFaceIds) {
  const wanted = new Map();
  const collect = (style) => {
    if (style?.fontFaceId && !installedFaceIds.has(style.fontFaceId)) {
      wanted.set(style.fontFaceId, style.fontFaceLabel || 'an unnamed face');
    }
  };
  for (const preset of Object.values(documentState.presets ?? {})) {
    for (const role of Object.values(preset.roles ?? {})) collect(role.style);
    collect(preset.defaults);
  }
  for (const handout of documentState.handouts ?? []) {
    for (const style of Object.values(handout.styles ?? {})) collect(style);
  }
  return [...wanted.entries()].map(([faceId, label]) => ({ faceId, label }));
}

// --- the .json file ---------------------------------------------------------

/**
 * Serialises a bundle to a Blob for download, base64-encoding the images.
 * @returns {Promise<Blob>}
 */
export async function projectToFile(bundle) {
  const assets = await Promise.all(
    (bundle.assets ?? []).map(async (asset) => ({
      id: asset.id,
      name: asset.name,
      type: asset.type,
      dataUrl: await blobToDataUrl(asset.blob),
    })),
  );
  // Two-space indent: the file is meant to be readable and diffable, and the
  // whitespace compresses away the moment anyone puts it in a zip or a repo.
  const text = JSON.stringify({ ...bundle, assets }, null, 2);
  return new Blob([text], { type: 'application/json' });
}

/**
 * Reads a project file the user picked.
 * @returns {Promise<?Object>} the bundle, or null when the file is not one.
 */
export async function projectFromFile(file) {
  try {
    const parsed = JSON.parse(await file.text());
    return parsed?.kind === PROJECT_FILE_KIND ? parsed : null;
  } catch (error) {
    console.warn('[project] could not read the file:', error.message);
    return null;
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('could not read the image'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  // fetch() decodes data: URLs, which saves hand-rolling base64 -> bytes and is
  // what the platform is for.
  const response = await fetch(dataUrl);
  return response.blob();
}

/** A filesystem-safe name for a project file. */
export function projectFileName(documentName) {
  const base = String(documentName || 'scriptorium')
    .replace(/[^\w\-. ]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .toLowerCase();
  return `${base || 'scriptorium'}.scriptorium.json`;
}

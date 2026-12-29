/**
 * assets.js -- images the user has brought into the document.
 *
 * An asset is the original file's bytes (a Blob), a decoded bitmap for the
 * renderer, and an object URL that ties the two together. Content blocks store
 * only the asset id, never the bytes -- so an image can be swapped, and a
 * saved document references its pictures the same way it references its fonts.
 *
 * THE BLOB IS THE SOURCE OF TRUTH, not the decoded image. Stage 3 persists
 * documents to IndexedDB, which stores Blobs natively with no base64 inflation,
 * and re-decodes them on load. Keeping the original bytes also means a
 * re-export is the same picture the user chose rather than a canvas round-trip.
 *
 * An asset id that no longer resolves (an old document, a project file that
 * lost its images) draws a visible "missing image" placeholder rather than
 * nothing, because a silently empty layer reads as a bug in the editor.
 */

import { newId } from './ids.js';

/** assetId -> { id, name, type, blob, url, width, height, image } */
const assets = new Map();

/**
 * Registers an image file and decodes it.
 *
 * @param {File|Blob} file
 * @returns {Promise<Object>} the asset record
 */
export async function addImageAsset(file) {
  return registerAsset({
    id: newId('ast'),
    name: file.name ?? 'image',
    type: file.type || 'image/png',
    blob: file,
  });
}

/**
 * Puts an asset back after a reload or a project import, keeping its id so the
 * content blocks that reference it still resolve.
 *
 * @param {{id: string, name?: string, type?: string, blob: Blob}} record
 * @returns {Promise<Object>}
 */
export async function restoreImageAsset(record) {
  return registerAsset({
    id: record.id,
    name: record.name ?? 'image',
    type: record.type || record.blob?.type || 'image/png',
    blob: record.blob,
  });
}

async function registerAsset({ id, name, type, blob }) {
  const existing = assets.get(id);
  if (existing) URL.revokeObjectURL(existing.url);

  const url = URL.createObjectURL(blob);
  const image = await decodeImage(url);
  const asset = {
    id,
    name,
    type,
    blob,
    url,
    width: image.naturalWidth,
    height: image.naturalHeight,
    image,
  };
  assets.set(id, asset);
  return asset;
}

/** @returns {?Object} */
export function getAsset(assetId) {
  return assets.get(assetId) ?? null;
}

/**
 * Every asset currently held, for saving. Only the parts worth persisting --
 * the decoded bitmap and the object URL are rebuilt on load.
 *
 * @returns {Array<{id: string, name: string, type: string, blob: Blob}>}
 */
export function listAssetsForSave() {
  return [...assets.values()].map(({ id, name, type, blob }) => ({ id, name, type, blob }));
}

/** Frees the object URLs. Called when a document is replaced or discarded. */
export function clearAssets() {
  for (const asset of assets.values()) URL.revokeObjectURL(asset.url);
  assets.clear();
}

/**
 * Waits for every registered asset to be decodable. Export calls this: drawing
 * an `Image` that has not finished decoding silently produces a blank rectangle,
 * and an export is the one place where "try again next frame" is not an option.
 */
export async function assetsReady() {
  await Promise.all(
    [...assets.values()].map((asset) => (asset.image.decode ? asset.image.decode().catch(() => {}) : null)),
  );
}

function decodeImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode image'));
    image.src = url;
  });
}

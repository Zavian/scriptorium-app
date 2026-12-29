/**
 * source-map.js -- loading the flat battlemap the diorama is cut from.
 *
 * Kept apart from the store on purpose: the decoded bitmap is not document data.
 * It never changes, it cannot be `structuredClone`d, and a 3600x5040 map is ~70 MB
 * decoded -- so putting it in a snapshot-based undo stack (see model/store.js)
 * would be both impossible and pointless. The store records the map's name and
 * pixel size; this module holds the pixels.
 *
 * `<img>` + `decode()` rather than `createImageBitmap`: both work, but an
 * HTMLImageElement is what `drawImage` wants in every browser and `decode()`
 * gives the same "the pixels are ready" guarantee without a second code path for
 * Safari. The one thing that matters is that decoding is AWAITED before anything
 * measures the image -- `naturalWidth` is 0 until it is, and a zero-sized source
 * map produces an export the size of nothing with no error anywhere.
 *
 * EVERY SOURCE MAP CARRIES ITS ORIGINAL BYTES (`blob`), and that is why both
 * loaders now go through one path. Persistence needs the bytes: a saved workspace
 * that referenced the map by file path or by URL would restore to a set of
 * polygons floating over nothing the moment the file moved, was renamed, or was
 * on a different machine -- and polygon coordinates are meaningless without the
 * map they are pixels of. So the blob is the source of truth and the decoded
 * image is derived from it, which is the same call `model/assets.js` makes for
 * handout images and for the same reason.
 *
 * The cost is one fetch for the benchmark map instead of letting the <img> tag do
 * it. That is a same-origin file the app serves itself, and the browser cache
 * makes the second load free.
 */

/**
 * @typedef {Object} SourceMap
 * @property {string} name        For the export filename.
 * @property {number} width       Pixels. The exported PNG is exactly this wide.
 * @property {number} height      Pixels.
 * @property {HTMLImageElement} image
 * @property {Blob} blob          The original file's bytes, for saving.
 * @property {string} objectUrl   Revoked when the map is replaced.
 */

/**
 * @param {Blob|File} blob
 * @param {string} name
 * @returns {Promise<SourceMap>}
 */
export async function loadSourceMapFromBlob(blob, name) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await decodeImage(objectUrl);
    if (!image.naturalWidth || !image.naturalHeight) {
      // A file the browser accepted as an image and then decoded to nothing. Left
      // unchecked it produces a zero-by-zero export with no error anywhere, which
      // is the worst kind of failure this workspace can have.
      throw new Error('that file decoded to a zero-sized image');
    }
    return { name, width: image.naturalWidth, height: image.naturalHeight, image, blob, objectUrl };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

/**
 * @param {string} url Same-origin; the app serves the benchmark map itself.
 * @returns {Promise<SourceMap>}
 */
export async function loadSourceMapFromUrl(url, name = fileStem(url)) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the server answered ${response.status} for ${url}`);
  return loadSourceMapFromBlob(await response.blob(), name);
}

/** Frees the object URL a loaded map holds. Safe on null. */
export function releaseSourceMap(source) {
  if (source?.objectUrl) URL.revokeObjectURL(source.objectUrl);
}

function decodeImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    // Only ever used for object URLs now, but being explicit keeps the canvas
    // untainted if that ever changes -- a tainted canvas cannot be read back, and
    // reading pixels back is exactly what the exporter does.
    image.crossOrigin = 'anonymous';
    image.decoding = 'sync';
    image.onload = () => {
      // `decode()` after load, because load fires before the bitmap is
      // necessarily ready to draw and a first drawImage can otherwise be blank.
      const ready = image.decode ? image.decode() : Promise.resolve();
      ready.then(() => resolve(image)).catch(() => resolve(image));
    };
    image.onerror = () => reject(new Error(`Could not decode the image at ${src}`));
    image.src = src;
  });
}

/** "…/Fleetbreaker_Castle.jpg" -> "Fleetbreaker_Castle" */
export function fileStem(pathOrName) {
  const base = String(pathOrName).split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

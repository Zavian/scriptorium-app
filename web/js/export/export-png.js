/**
 * export-png.js -- turning rendered artboards into files on disk.
 *
 * PNG, and only PNG. The output is line art, flat colour and text on paper --
 * exactly the content JPEG's chroma subsampling ruins, and the only format of
 * the three canvas offers that keeps an alpha channel. WebP would be smaller
 * but is still awkward to hand to other people; decision 4 says the deliverable
 * is a screen-resolution image somebody will drop into a VTT or a chat window,
 * and PNG is the one that always opens.
 *
 * DOWNLOADS ARE SEQUENTIAL AND SPACED. A browser that sees several programmatic
 * downloads in the same tick treats the second onwards as a pop-up and silently
 * drops them or throws a permission bar. A short gap between files is the whole
 * fix, and "export all" is not a hot path.
 *
 * FILENAMES COME FROM ARTBOARD NAMES, which the user chose and can recognise in
 * a folder. Collisions are numbered rather than overwritten, because two sheets
 * called "Letter" is a normal thing to have and losing one of them silently is
 * not.
 */

import { renderArtboard, ensureFontsReady } from './render-artboard.js';

/** Space between downloads. Long enough for the browser, short enough not to feel stuck. */
const DOWNLOAD_GAP_MS = 280;

/**
 * @param {Array<{handout: Object, resolved: Object}>} scenes The artboards to write.
 * @param {Object} options
 * @param {number} [options.scale] 1 or 2.
 * @param {boolean} [options.transparent] Force the page background off.
 * @param {(progress: {done: number, total: number, name: string}) => void} [options.onProgress]
 * @returns {Promise<{files: string[], unavailableFonts: Array, cancelled: boolean}>}
 */
export async function exportScenesToPng(scenes, { scale = 1, transparent = false, onProgress = () => {} } = {}) {
  if (scenes.length === 0) return { files: [], unavailableFonts: [], cancelled: true };

  // Before anything is rasterised, not after: see render-artboard.js.
  const { unavailable } = await ensureFontsReady(scenes);

  const used = new Set();
  const files = [];
  let done = 0;

  for (const scene of scenes) {
    const name = uniqueName(fileNameFor(scene.handout.name, scale), used);
    onProgress({ done, total: scenes.length, name });
    const canvas = renderArtboard(scene, { scale, transparent });
    const blob = await canvasToBlob(canvas);
    downloadBlob(blob, name);
    files.push(name);
    done += 1;
    onProgress({ done, total: scenes.length, name });
    if (done < scenes.length) await wait(DOWNLOAD_GAP_MS);
  }

  return { files, unavailableFonts: unavailable, cancelled: false };
}

/**
 * A safe filename from an artboard name.
 *
 * Windows forbids \ / : * ? " < > | and trailing dots; the rest of the
 * squashing is so a name that came from a handout title does not arrive as
 * `A%20Letter%20from%20Aldermere.png`.
 */
export function fileNameFor(artboardName, scale = 1) {
  const base =
    String(artboardName ?? '')
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\.+$/, '')
      .replace(/ /g, '-') || 'artboard';
  return `${base}${scale !== 1 ? `@${scale}x` : ''}.png`;
}

function uniqueName(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = name.slice(0, dot);
  const extension = name.slice(dot);
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${extension}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/** @returns {Promise<Blob>} */
export function canvasToBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The browser could not encode that canvas'));
    }, type);
  });
}

/**
 * Hands a blob to the browser's download machinery.
 *
 * The object URL is revoked on a timer rather than immediately: revoking in the
 * same tick as the click cancels the download in some browsers, because the
 * fetch for the URL has not started yet.
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

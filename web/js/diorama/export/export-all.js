/**
 * export-all.js -- writing every layer of a map in one action, wherever they go.
 *
 * WHY THIS IS THE FEATURE AND NOT A LOOP IN THE TOOLBAR. A real map of
 * Emanuele's runs to about thirteen layers (the scale note in
 * `docs/diorama-maker.md`). Thirteen trips to a button, each followed by a save
 * dialog, is precisely the tedium the tool exists to remove, and it is also where
 * a layer gets missed -- you cannot tell from a downloads folder which of thirteen
 * you forgot. So the count, the names and the order are all decided here, in one
 * place, and reported back.
 *
 * Three things in here are not obvious and each is a bug that would otherwise be
 * found in Tabletop Simulator rather than on screen:
 *
 *   1. DOWNLOADS ARE SEQUENTIAL AND SPACED. A browser that sees several
 *      programmatic downloads in the same tick treats the second onwards as a
 *      pop-up and silently drops them or throws a permission bar. The handout
 *      editor's `export/export-png.js` learned this and the gap is the whole fix;
 *      the constant is shared from there rather than guessed again. The gap belongs
 *      to the DESTINATION rather than to the loop -- see `downloadDestination`
 *      below -- because the server route has no such limit and making it wait four
 *      seconds for a thirteen-layer map would be copying a workaround to a place
 *      with no problem.
 *
 *   2. FILENAMES ARE MADE UNIQUE. `layerFileName` is map + layer name + height,
 *      so two layers both called "wall" at height 3 produce the same filename and
 *      the second silently replaces the first. Twelve files where thirteen were
 *      expected, and nothing says which one is missing. Duplicate names are a normal
 *      thing to have -- duplicating a layer is how terraces get built -- so
 *      collisions are numbered, never overwritten.
 *
 *   3. HIDDEN LAYERS ARE STILL EXPORTED. `hidden` means "get out of the way while
 *      I draw underneath you" and nothing else; the reasoning is on the field in
 *      `model/shape.js`. Skipping them would mean a stack quietly arriving in TTS
 *      short of a layer.
 *
 * One layer failing does not stop the run. Twelve files plus a named failure is a
 * better outcome than an aborted export with no way to tell how far it got.
 *
 * ============================================================================
 * STAGE 4: THE DESTINATION IS A PARAMETER, AND THE CALLER SEES EVERY LAYER.
 * ============================================================================
 *
 * Emanuele asked for a view of the layers being exported and for them to land in a
 * named folder rather than in Downloads. Both of those are about this function
 * telling the truth as it goes, so there are two additions and they are deliberately
 * small:
 *
 *   `destination`  An object with `write(name, blob)` and a `gapMs`. The server
 *                  writer is `export-destination.js`; the browser-download writer is
 *                  below. Injected rather than branched on, so this file has exactly
 *                  one code path and a third destination (a zip, if it is ever
 *                  needed) is a new object rather than a new `if`.
 *   `onLayer`      Called once per layer WITH THE RENDERED CANVAS, before the write
 *                  and again after it. The canvas is what lets the panel show a real
 *                  thumbnail of what was produced -- which is the point: this project
 *                  has shipped a blank PNG and a duplicated layer, and both are
 *                  obvious in a row of thumbnails and invisible in a progress bar.
 */

import { renderLayerPng, layerFileName } from './layer-png.js';
import { unitRings } from './pieces.js';
import { canvasToBlob, downloadBlob } from '../../export/export-png.js';

/**
 * Space between browser downloads, from the handout editor's exporter -- see note 1.
 * Long enough for the browser, short enough not to feel stuck.
 */
const DOWNLOAD_GAP_MS = 280;

/**
 * The fallback destination: the browser's downloads folder.
 *
 * Kept as a first-class destination rather than as "what happens when the server
 * is missing", because it is also what the page does when it is opened without the
 * Node server behind it, and a fallback nobody can name is a fallback nobody
 * maintains.
 */
export const downloadDestination = {
  label: 'your browser’s downloads folder',
  gapMs: DOWNLOAD_GAP_MS,
  async write(name, blob) {
    downloadBlob(blob, name);
    // A download is fire-and-forget: the browser has taken the blob and nothing
    // here will ever learn whether a file appeared. Saying so is more honest than
    // reporting a path that was never confirmed.
    return { ok: true, path: null, relative: name };
  },
};

/**
 * @param {Object} source A SourceMap: `{name, width, height, image}`.
 * @param {Array<Object>} shapes The layers to write, in the order they should go.
 * @param {Object} [options]
 * @param {number} [options.bleed]
 * @param {number} [options.sampleInset]
 * @param {Object} [options.destination] `{ label, gapMs, write(name, blob) }`.
 * @param {(progress: {done: number, total: number, name: string}) => void} [options.onProgress]
 * @param {(layer: Object) => void} [options.onLayer] `{index, total, name, shape, canvas,
 *   phase: 'rendered'|'written'|'failed', bytes, path, error}`.
 * @returns {Promise<{files: Array<{name: string, bytes: number, hidden: boolean, path: ?string}>,
 *                    failures: Array<{name: string, reason: string}>, stats: ?Object,
 *                    destination: string, ms: number}>}
 */
export async function exportAllLayers(
  source,
  shapes,
  { onProgress = () => {}, onLayer = () => {}, destination = downloadDestination, shadeFor = () => null, ...settings } = {},
) {
  const started = performance.now();
  const used = new Set();
  const files = [];
  const failures = [];
  let stats = null;

  for (const [index, shape] of shapes.entries()) {
    const name = uniqueName(layerFileName(source.name, shape), used);
    onProgress({ done: files.length + failures.length, total: shapes.length, name });
    try {
      // A UNIT (export/pieces.js): a whole layer, or one hole-free piece of a
      // layer with holes, which carries the clip that cuts it out (decision 47).
      const rendered = renderLayerPng(source, unitRings(shape), { ...settings, clip: shape.piece?.clip ?? null, border: shape.border, shade: shadeFor(shape.sourceShapeId ?? shape.id) });
      stats = rendered.stats;
      // Handed over BEFORE the write, so the panel can show the thumbnail while
      // the bytes are still in flight. On a thirteen-layer map that is the
      // difference between a panel that fills in as it goes and one that sits
      // blank and then appears all at once.
      onLayer({ index, total: shapes.length, name, shape, canvas: rendered.canvas, phase: 'rendered' });

      const blob = await canvasToBlob(rendered.canvas);
      const result = await destination.write(name, blob);
      if (!result.ok) throw new Error(result.error ?? 'the destination refused it');

      files.push({ name, bytes: blob.size, hidden: Boolean(shape.hidden), path: result.path ?? null });
      onLayer({
        index,
        total: shapes.length,
        name,
        shape,
        canvas: rendered.canvas,
        phase: 'written',
        bytes: blob.size,
        path: result.path ?? null,
        relative: result.relative ?? name,
      });
    } catch (error) {
      failures.push({ name: shape.name, reason: error.message });
      onLayer({ index, total: shapes.length, name, shape, canvas: null, phase: 'failed', error: error.message });
      console.warn(`[diorama] could not export ${shape.name}:`, error.message);
    }
    onProgress({ done: files.length + failures.length, total: shapes.length, name });
    if (destination.gapMs > 0 && files.length + failures.length < shapes.length) await wait(destination.gapMs);
  }

  return {
    files,
    failures,
    stats,
    destination: destination.label,
    ms: Math.round(performance.now() - started),
  };
}

/**
 * `wall.png`, then `wall-2.png`, `wall-3.png`. Numbered rather than overwritten;
 * see note 2 above.
 */
export function uniqueName(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : '';
  for (let n = 2; ; n += 1) {
    const candidate = `${stem}-${n}${extension}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * zaes-upload.js -- the browser half of "upload the layers to zaes.dev and give me
 * something to paste into the TTS Diorama Stacker".
 *
 * The page never holds the API key: it posts each layer's PNG to the local server,
 * which attaches the key and forwards it (server/zaes-upload.js). What comes back
 * is a public URL per layer, and `buildStack` turns those into the STACK JSON the
 * stacker's import box reads.
 *
 * THE STACK JSON is the contract with `src/misc/diorama_stacker.lua` in
 * Tabletop-Simulator-Scripts-2.0, so its shape is stated here once:
 *
 *   {
 *     "format": "scriptorium-diorama-stack", "version": 1,
 *     "map": "<map name>", "width": <px>, "height": <px>,
 *     "layers": [ { "name", "url", "height", "y", "on"? }, ... ]   // bottom of the stack first
 *   }
 *
 * `height` and `y` are written AS TYPED: this workspace's height is the TTS token
 * thickness, 1 = 1 and 0.1 = 0.1 (decision 52, which reverted the divide-by-ten
 * of 2026-10-08). The stacker splits anything above a thickness of 1 into copies.
 *
 * SINCE DECISION 49 (Zavian/scriptorium#5):
 *
 * - `y` is the layer's own `y`, in the same unit as height.
 * - `on` names the layer it sits on: its NAME when that name is unique in this
 *   stack, otherwise its 1-based POSITION -- the stacker resolves a name to the
 *   FIRST match, so a duplicated name would silently re-point the layer. A name
 *   that looks like a number goes out as a position too, so it cannot be misread
 *   as one. Omitted for the ground.
 * - A holed layer is several units (decision 47). Each piece carries its layer's
 *   `on`/`y`, and a layer sitting on a holed one points at its first piece: every
 *   piece of one layer has the same base and the same top.
 */

export const STACK_FORMAT = 'scriptorium-diorama-stack';

/** True when the local server has a zaes.dev key. False on any failure: no server, no key. */
export async function zaesConfigured() {
  try {
    const response = await fetch('/api/diorama/zaes-upload');
    if (!response.ok) return false;
    return Boolean((await response.json()).configured);
  } catch {
    return false;
  }
}

/**
 * Uploads one layer PNG; resolves its public URL or throws with the server's reason.
 * `target` ({ folder, name }) files it in a folder and gives it a stable path that
 * the next upload of the same target overwrites in place.
 */
export async function uploadLayerPng(blob, name, target = null) {
  const params = new URLSearchParams({ name });
  if (target?.folder) params.set('folder', target.folder);
  if (target?.name) params.set('target', target.name);
  const response = await fetch(`/api/diorama/zaes-upload?${params}`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: blob,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.url !== 'string') throw new Error(body.error ?? `HTTP ${response.status}`);
  return body.url;
}

/**
 * A host-safe path segment: lowercase letters, digits, `_` and `-` (the host's
 * alphabet). Slugging collapses distinct names, so callers must dedupe (see
 * `uploadTargets`).
 */
export function slugSegment(raw, fallback) {
  const slug = String(raw ?? '').toLowerCase().replace(/\.png$/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
  return slug || fallback;
}

/**
 * Where each unit lives on the host: folder = the map/project, name = the layer file.
 * Stable between runs, which is what lets a re-upload update a file instead of adding
 * one. It is built from the layer NAME, never the exported file name, which encodes the
 * height and so would move the file whenever a height changed. Two names that slug the same get -2, -3... so they cannot overwrite each other.
 */
export function uploadTargets(source, fileNames) {
  const folder = slugSegment(source.name, 'diorama');
  const taken = new Set();
  return fileNames.map((fileName) => {
    const base = slugSegment(fileName, 'layer');
    let name = base;
    for (let n = 2; taken.has(name); n += 1) name = `${base.slice(0, 60)}-${n}`;
    taken.add(name);
    return { folder, name };
  });
}

/**
 * @param {{name: string, width: number, height: number}} source
 * @param {Array<{shape: Object, url: string}>} layers Export UNITS, bottom of the stack first.
 */
export function buildStack(source, layers) {
  const counts = new Map();
  for (const { shape } of layers) counts.set(shape.name, (counts.get(shape.name) ?? 0) + 1);
  // The first unit of each source layer: what "sits on that layer" points at.
  const firstUnit = new Map();
  layers.forEach(({ shape }, index) => {
    const key = shape.sourceShapeId ?? shape.id;
    if (!firstUnit.has(key)) firstUnit.set(key, index);
  });
  return {
    format: STACK_FORMAT,
    version: 1,
    map: source.name,
    width: source.width,
    height: source.height,
    layers: layers.map(({ shape, url }) => {
      const entry = { name: shape.name, url, height: roundThickness(shape.height), y: roundThickness(shape.y ?? 0) };
      const at = shape.sitsOn ? firstUnit.get(shape.sitsOn) : undefined;
      if (at !== undefined) {
        const name = layers[at].shape.name;
        const byName = counts.get(name) === 1 && !/^\s*\d+\s*$/.test(name);
        entry.on = byName ? name : at + 1;
      }
      return entry;
    }),
  };
}

/**
 * UPLOADS ARE REMEMBERED BY CONTENT, so changing a height, a y or a sits-on --
 * none of which changes a pixel -- costs no uploads at all. Kept per host path
 * (`folder/name`) as { h: SHA-256 of the exact PNG bytes, u: URL }: a path is
 * overwritten in place, so only its LATEST content is on the host, and a remembered
 * older hash must not be reused (A -> B -> A would hand back A's stale URL while the
 * host holds B). Kept in localStorage (a URL is public, not a secret) so it survives
 * a reload, wrapped like every other storage call here: a cache that cannot be read
 * is only a cache miss.
 */
const CACHE_KEY = 'scriptorium.diorama.zaes-uploads.v2';
const CACHE_LIMIT = 500;

export async function contentKey(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function readCache() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function cachedUpload(path, hash) {
  const entry = readCache()[path];
  return entry && entry.h === hash && typeof entry.u === 'string' ? entry.u : null;
}

export function rememberUpload(path, hash, url) {
  try {
    const cache = readCache();
    delete cache[path];
    cache[path] = { h: hash, u: url };
    const keys = Object.keys(cache);
    for (const old of keys.slice(0, Math.max(0, keys.length - CACHE_LIMIT))) delete cache[old];
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Storage refused: the next run uploads again, which just overwrites in place.
  }
}

/**
 * The URL for one rendered layer: the remembered one when these exact bytes are
 * what the host holds at `target`, otherwise an upload that overwrites that path.
 * `upload` is injectable so the harness can count calls without a network.
 *
 * @returns {Promise<{url: string, reused: boolean}>}
 */
export async function urlForLayer(blob, name, target, upload = uploadLayerPng) {
  const hash = await contentKey(blob);
  const path = `${target.folder}/${target.name}`;
  const known = cachedUpload(path, hash);
  if (known) return { url: known, reused: true };
  const url = await upload(blob, name, target);
  rememberUpload(path, hash, url);
  return { url, reused: false };
}

/**
 * Every unit rendered, uploaded or reused, and the stack built -- the whole of
 * "give me the stack JSON", shared by the export dialog and the harness. Returns
 * no JSON unless EVERY layer has a URL: a stack quietly missing a layer is the
 * failure decision 22 refuses for exports.
 *
 * @param {Object} options
 * @param {Object} options.source
 * @param {Array<Object>} options.units Export units, bottom first.
 * @param {(unit: Object) => HTMLCanvasElement} options.render
 * @param {(unit: Object) => string} options.fileName
 * @param {Function} [options.upload]
 * @param {Function} [options.toBlob]
 * @param {(index: number, event: Object) => void} [options.onLayer]
 */
export async function stackFor({ source, units, render, fileName, upload = uploadLayerPng, toBlob, onLayer = () => {} }) {
  const layers = [];
  const targets = uploadTargets(source, units.map((unit) => unit.name ?? unit.shape?.name ?? fileName(unit)));
  let reused = 0;
  let failed = 0;
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    onLayer(index, { status: 'uploading' });
    try {
      const blob = await toBlob(render(unit));
      const result = await urlForLayer(blob, fileName(unit), targets[index], upload);
      layers.push({ shape: unit, url: result.url });
      if (result.reused) reused += 1;
      onLayer(index, { status: 'uploaded', url: result.url, reused: result.reused });
    } catch (error) {
      failed += 1;
      onLayer(index, { status: 'failed', error: error.message });
    }
  }
  return { stack: failed === 0 ? buildStack(source, layers) : null, uploaded: layers.length - reused, reused, failed };
}

/** 0.1 + 0.2 is 0.30000000000000004 in floating point; nobody wants that in a JSON box. */
function roundThickness(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * storage.js -- the terrain in the browser, and as a file (CLAUDE.md decision 60).
 *
 * Same rules as the Diorama's (storage/diorama-workspace.js): the map's own bytes are
 * kept, under a key of their own and written only when the map changes, and a terrain
 * whose map is gone opens as nothing rather than as heights over a blank.
 */

import { STORE_DOCUMENTS, idbGet, idbSet } from '../storage/idb.js';
import { fieldSize, MAX_HEIGHT } from './field.js';
import { KINDS, isTint, kindIn } from './rock.js';
import { readPoint } from './rooms.js';
import { readForm } from './shapes.js';
import { readLinks } from './variables.js';

const KIND = 'scriptorium-terrain';
/** 1 held one list of heights; 2 holds the stack of areas and paint. Both open. */
const VERSION = 2;
const TERRAIN_KEY = 'terrain.autosave';
const MAP_KEY = 'terrain.autosave.map';
const FULL = 65535;

/** Heights as whole numbers: a third of a thousandth is finer than anyone can paint. */
const pack = (values, most) => Uint16Array.from(values, (value) => Math.round((value / most) * FULL));
const unpack = (packed, most) => Float32Array.from(packed, (value) => (value / FULL) * most);

const packItem = (item) => (item.kind === 'area' ? item : { ...item, cover: pack(item.cover, 1), value: pack(item.value, MAX_HEIGHT) });
const unpackItem = (item) => (item.kind === 'area' ? { ...item, links: readLinks(item.links) } : { ...item, cover: unpack(item.cover, 1), value: unpack(item.value, MAX_HEIGHT) });

/** A version 1 terrain is one layer of paint that covers everything. */
function fromHeights(packed, map) {
  const { cols, rows } = fieldSize(map.width, map.height);
  if (packed.length !== cols * rows) return [];
  return [{ kind: 'paint', box: { left: 0, top: 0, right: cols - 1, bottom: rows - 1 }, cover: new Float32Array(packed.length).fill(1), value: unpack(packed, MAX_HEIGHT) }];
}

const mapId = (source) => `${source.name}|${source.width}x${source.height}|${source.blob.size}`;

export async function writeTerrain({ source, items, settings }) {
  const id = mapId(source);
  if ((await idbGet(STORE_DOCUMENTS, MAP_KEY, null))?.id !== id) {
    if (!(await idbSet(STORE_DOCUMENTS, MAP_KEY, { id, name: source.name, blob: source.blob }))) return false;
  }
  return idbSet(STORE_DOCUMENTS, TERRAIN_KEY, { kind: KIND, version: VERSION, mapId: id, settings, items: items.map(packItem) });
}

/** @returns {Promise<?{name: string, blob: Blob, itemsFor: Function, settings: Object}>} `itemsFor(map)` is the stack. */
export async function readTerrain() {
  const saved = await idbGet(STORE_DOCUMENTS, TERRAIN_KEY, null);
  const map = await idbGet(STORE_DOCUMENTS, MAP_KEY, null);
  if (saved?.kind !== KIND || saved.version > VERSION || !map || map.id !== saved.mapId || !(map.blob instanceof Blob)) return null;
  return { name: map.name, blob: map.blob, itemsFor: (size) => (saved.items ? saved.items.map(unpackItem) : fromHeights(saved.heights, size)), settings: saved.settings };
}

export async function terrainToFile({ source, items, settings }) {
  const map = await dataUrl(source.blob);
  const written = await Promise.all(
    items.map(packItem).map(async (item) => (item.kind === 'area' ? item : { ...item, cover: await dataUrl(new Blob([item.cover])), value: await dataUrl(new Blob([item.value])), sides: await dataUrl(new Blob([item.sides])) })),
  );
  return new Blob([JSON.stringify({ kind: KIND, version: VERSION, name: source.name, settings, items: written, map })], { type: 'application/json' });
}

/** The same shape as `readTerrain`, or null when the file is not one of ours. */
export async function terrainFromFile(file) {
  try {
    const saved = JSON.parse(await file.text());
    if (saved?.kind !== KIND || saved.version > VERSION) return null;
    const blob = await (await fetch(ours(saved.map))).blob();
    const numbers = async (url) => new Uint16Array(await (await fetch(ours(url))).arrayBuffer());
    const base = { name: String(saved.name), blob, settings: saved.settings };
    if (saved.version === 1) {
      const heights = await numbers(saved.heights);
      return { ...base, itemsFor: (size) => fromHeights(heights, size) };
    }
    const sidesOf = async ({ sides }) => sides && { sides: new Uint8Array(await (await fetch(ours(sides))).arrayBuffer()).map((side) => (side && kindIn(side - 1) >= KINDS.length ? 1 : side)) };
    const items = await Promise.all(saved.items.map(async (item) => (item.kind === 'area' ? readArea(item) : unpackItem({ kind: 'paint', box: item.box, cover: await numbers(item.cover), value: await numbers(item.value), ...(await sidesOf(item)), tints: Array.isArray(item.tints) ? item.tints : [] }))));
    return { ...base, itemsFor: () => items };
  } catch {
    return null;
  }
}

/** Nothing in a file may send the page anywhere: its data is inside it or it is not one of ours. */
function ours(url) {
  if (typeof url !== 'string' || !url.startsWith('data:')) throw new Error('not inside the file');
  return url;
}

function readArea({ name, rings, height, slope, sides, tint, outer, inward, links, ...form }) {
  const isRing = (ring) => Array.isArray(ring) && ring.length >= 3 && ring.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const good = Array.isArray(rings) && rings.length > 0 && rings.every(isRing);
  const stepped = isRing(outer) && inward > 0 && Number.isFinite(inward);
  if (!good || !Number.isFinite(height) || !Number.isFinite(slope)) throw new Error('not an area');
  return { kind: 'area', name: typeof name === 'string' ? name.slice(0, 60) : '', rings: rings.map((ring) => ring.map(readPoint)), height: Math.min(MAX_HEIGHT, Math.max(0, height)), slope: Math.max(0, slope), sides: KINDS.includes(sides) ? sides : 'rock', tint: isTint(tint) ? tint : null, outer: stepped ? outer : null, inward: stepped ? inward : 0, links: readLinks(links), ...readForm(form) };
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('could not read the terrain'));
    reader.readAsDataURL(blob);
  });
}

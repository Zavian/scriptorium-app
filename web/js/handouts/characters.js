/**
 * characters.js -- whose writing it is. A character is a font, a size, spacing and an ink with
 * a name, kept for every project.
 *
 * A TEXT KNOWS WHO WROTE IT by the style key `writer`, so copying, undo and saving need nothing
 * of their own. Its look stays its own too: when it no longer matches the character, somebody
 * has changed it, and the card asks who the change is for. `writerOwn` is the answer "only
 * this text".
 */

import { idbGet, idbSet, STORE_PREFS } from '../storage/idb.js';
import { newId } from '../model/ids.js';
import { parseColour, rgbToHsv } from '../util/colour.js';

const KEY = 'characters.v1';
/** What a character remembers, and what each is called. */
const KEEPS = { fontFaceId: 'font', size: 'size', letterSpacing: 'spacing', lineHeight: 'line spacing', colour: 'ink' };

let all = [];
const listeners = new Set();

export const characters = () => all;
export const characterById = (id) => all.find((one) => one.id === id) ?? null;
export function onCharactersChange(listener) {
  listeners.add(listener);
}

export async function loadCharacters() {
  const stored = await idbGet(STORE_PREFS, KEY, []);
  all = Array.isArray(stored) ? stored.filter((one) => one?.id && one.name && one.style) : [];
  for (const listener of listeners) listener();
}

function put(next) {
  all = next;
  for (const listener of listeners) listener();
  return idbSet(STORE_PREFS, KEY, all);
}

export const writingOf = (style) => ({ fontFaceLabel: style.fontFaceLabel, ...Object.fromEntries(Object.keys(KEEPS).map((key) => [key, style[key]])) });

export function addCharacter(name, style) {
  const one = { id: newId('chr'), name, style: writingOf(style) };
  put([...all, one]);
  return one;
}
export const updateCharacter = (id, { name, style }) => put(all.map((one) => (one.id === id ? { ...one, name: name ?? one.name, style: style ? writingOf(style) : one.style } : one)));
export const removeCharacter = (id) => put(all.filter((one) => one.id !== id));

/** What a text has to be given to be in someone's writing. */
export const styleFor = (one) => ({ ...one.style, writer: one.id, writerOwn: undefined });

/** The names of what is different from the character's own writing: "size", "ink". */
export const changesFrom = (one, style) => Object.keys(KEEPS).filter((key) => one.style[key] !== undefined && one.style[key] !== style[key]).map((key) => KEEPS[key]);

/** A colour in a word, for "Caveat, blue ink". */
export function inkName(colour) {
  const rgb = parseColour(colour);
  if (!rgb) return 'plain';
  const { h, s, v } = rgbToHsv(rgb);
  if (v < 0.2) return 'black';
  if (s < 0.15) return v > 0.8 ? 'white' : 'grey';
  if (h < 15 || h >= 335) return v < 0.35 && s < 0.6 ? 'brown' : 'red';
  if (h < 45) return v < 0.65 ? 'brown' : 'orange';
  if (h < 70) return v < 0.5 ? 'brown' : 'yellow';
  if (h < 170) return 'green';
  if (h < 255) return 'blue';
  return h < 295 ? 'purple' : 'pink';
}

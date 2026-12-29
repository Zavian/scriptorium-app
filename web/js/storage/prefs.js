/**
 * prefs.js -- small, persistent, cross-document preferences.
 *
 * Favourite fonts, recently used fonts, saved colour swatches, recent colours,
 * the font sample string. None of these belong to a document: a favourite font
 * is a fact about the person, not about the handout they happen to have open,
 * so saving them inside the document would lose them the moment they start a
 * new one.
 *
 * They live in IndexedDB beside the document rather than in localStorage, for
 * one mechanism and one failure story (see storage/idb.js). They are tiny, so
 * the whole set is read once at boot and written back whole on every change --
 * no patching, no merge conflicts, one writer.
 *
 * READS MUST SURVIVE AN EMPTY OR CORRUPT STORE. `load()` validates shape and
 * falls back to defaults per key rather than per file, so one bad value does
 * not cost the user their swatches.
 */

import { idbGet, idbSet, STORE_PREFS } from './idb.js';

const KEY = 'prefs.v1';

/** How many entries each rolling list keeps. Enough to be useful, short enough to scan. */
const RECENT_FONT_LIMIT = 12;
const RECENT_COLOUR_LIMIT = 18;

const DEFAULTS = {
  /** Family ids (the lower-cased family name the pipeline uses as its id). */
  favouriteFamilies: [],
  /** Family ids, most recent first. */
  recentFamilies: [],
  /** Colour strings, most recent first. Written when a colour is committed. */
  recentColours: [],
  /** Colour strings the user deliberately kept. */
  savedSwatches: ['#38260f', '#7a1d14', '#1d2f4d', '#111111', '#e8d9b5', '#c79a3a'],
  /** The string drawn in each font row in the font panel. */
  fontSample: 'The gate was open',
  /** In tenths of a rem, so it grows with the interface. */
  fontPreviewSize: 34,
};

let cache = { ...DEFAULTS };
let loaded = null;
const listeners = new Set();

/** Loads once. Every other call in this module assumes this has resolved. */
export function loadPrefs() {
  if (!loaded) {
    loaded = idbGet(STORE_PREFS, KEY, null).then((stored) => {
      cache = merge(stored);
      return cache;
    });
  }
  return loaded;
}

/**
 * Defaults for anything missing or the wrong type. Per-key, so a single bad
 * entry written by an older version costs one preference, not all of them.
 */
function merge(stored) {
  const next = { ...DEFAULTS };
  if (!stored || typeof stored !== 'object') return next;
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = stored[key];
    if (Array.isArray(fallback)) {
      if (Array.isArray(value)) next[key] = value.filter((entry) => typeof entry === 'string');
    } else if (typeof value === typeof fallback) {
      next[key] = value;
    }
  }
  return next;
}

/** The current preferences. Synchronous, so the UI can render without awaiting. */
export function prefs() {
  return cache;
}

/**
 * Applies a patch and persists the whole set.
 * @returns {Promise<boolean>} whether it reached the disk.
 */
export async function updatePrefs(patch) {
  cache = { ...cache, ...patch };
  for (const listener of listeners) listener(cache);
  return idbSet(STORE_PREFS, KEY, cache);
}

/** Notified after any change, so two panels showing swatches stay in step. */
export function onPrefsChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// --- the specific lists ----------------------------------------------------

export function isFavouriteFamily(familyId) {
  return cache.favouriteFamilies.includes(familyId);
}

/** @returns {Promise<boolean>} the new favourite state. */
export async function toggleFavouriteFamily(familyId) {
  const next = isFavouriteFamily(familyId)
    ? cache.favouriteFamilies.filter((id) => id !== familyId)
    : [...cache.favouriteFamilies, familyId];
  await updatePrefs({ favouriteFamilies: next });
  return isFavouriteFamily(familyId);
}

/** Records a font as used. Most recent first, no duplicates, capped. */
export function noteFamilyUsed(familyId) {
  const next = [familyId, ...cache.recentFamilies.filter((id) => id !== familyId)].slice(
    0,
    RECENT_FONT_LIMIT,
  );
  return updatePrefs({ recentFamilies: next });
}

export function noteColourUsed(colour) {
  const next = [colour, ...cache.recentColours.filter((entry) => entry !== colour)].slice(
    0,
    RECENT_COLOUR_LIMIT,
  );
  return updatePrefs({ recentColours: next });
}

export function saveSwatch(colour) {
  if (cache.savedSwatches.includes(colour)) return Promise.resolve(true);
  return updatePrefs({ savedSwatches: [...cache.savedSwatches, colour] });
}

export function removeSwatch(colour) {
  return updatePrefs({ savedSwatches: cache.savedSwatches.filter((entry) => entry !== colour) });
}

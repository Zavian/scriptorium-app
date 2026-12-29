/**
 * font-library.js -- the fonts on this PC, for whatever shows them: read once, shared by the
 * list beside the page and by the Fonts window.
 */

import { fetchFontLibrary, setFamilyCategory } from '../api.js';
import { fontComing, fontOfFace, fontReady, loadFont } from '../font-loader.js';
import { assignableClasses } from './font-classes.js';

/** What is gone again in less than this never asks for its font. */
const SAMPLE_DELAY_MS = 120;

const state = { families: [], categories: [], byId: new Map(), byFace: new Map() };
const listeners = new Set();
let reading = null;

export const fonts = () => state;

export function onFontsChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** @param {{refresh?: boolean, again?: boolean}} options `refresh` looks through the font folders again, `again` only asks for the list again. */
export function loadFonts({ refresh = false, again = false } = {}) {
  if (refresh || again || !reading) {
    reading = fetchFontLibrary({ refresh }).then((library) => {
      state.families = library.families;
      state.categories = assignableClasses(library.categories ?? []);
      state.byId = new Map(library.families.map((family) => [family.id, family]));
      state.byFace = new Map(library.families.flatMap((family) => family.faces.map((face) => [face.id, family])));
      for (const listener of listeners) listener();
      return state;
    });
    reading.catch(() => (reading = null));
  }
  return reading;
}

export const defaultFace = (family) => family.faces.find((face) => face.id === family.defaultFaceId) ?? family.faces[0];

/** What a layer needs to be told to be written in a font. */
export const pickOf = (family, face = defaultFace(family)) => ({ faceId: face.id, label: `${family.name} ${face.subfamily}`, familyId: family.id });

/**
 * Draws a node's words in a font: at once when it is here, or as soon as it is. Until then the
 * node keeps the font it had, and one that had none is left blank: a plain font first and the
 * right one a moment later reads as a flicker.
 */
export async function showFont(node, font) {
  if (node.dataset.face === (font?.name ?? '')) return;
  const isNew = node.dataset.face === undefined;
  node.dataset.face = font?.name ?? '';
  if (!font) {
    node.style.fontFamily = '';
    node.classList.remove('is-waiting');
    return;
  }
  const show = (ok) => {
    if (node.dataset.face !== font.name) return;
    node.classList.remove('is-waiting');
    if (ok) node.style.fontFamily = `"${font.name}"`;
    else node.classList.add('is-broken');
  };
  if (fontReady(font) !== null) return show(fontReady(font));
  node.classList.toggle('is-waiting', isNew);
  if (!fontComing(font)) {
    await new Promise((resolve) => setTimeout(resolve, SAMPLE_DELAY_MS));
    if (!node.isConnected || node.dataset.face !== font.name) return;
  }
  show(await loadFont(font));
}

export const showInFont = (node, faceId) => showFont(node, faceId ? fontOfFace(faceId) : null);

/** What kind of font it is, kept for good. */
export async function setClass(family, category) {
  const before = { category: family.category, overridden: family.overridden, guessed: family.guessed, handSplitGuessed: family.handSplitGuessed };
  Object.assign(family, { category, overridden: true, guessed: false, handSplitGuessed: false });
  try {
    await setFamilyCategory(family.name, category);
  } catch (error) {
    Object.assign(family, before);
    throw error;
  } finally {
    for (const listener of listeners) listener();
  }
}

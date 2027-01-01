/**
 * recent.js -- what is open in each tool, by name, and a file on its way from one page to
 * another. The switcher and the start screen show the names, and the start screen a picture.
 */

import { idbDelete, idbGet, idbSet, STORE_DOCUMENTS } from '../storage/idb.js';

/** The name on this page. */
let shown = null;
/** Takes the picture of this page; `keepLook` sets it. */
let takeLook = () => {};
const OPENED_MS = 1500;

const key = (tool) => `scriptorium.open.${tool}`;
const INBOX = 'inbox';

export const openName = (tool) => localStorage.getItem(key(tool));
export function noteOpen(tool, name) {
  if (name) localStorage.setItem(key(tool), name);
  if (!name || name === shown) return;
  shown = name;
  // By then it is on the screen. The picture of what was open before must not stay with this name.
  setTimeout(() => takeLook(), OPENED_MS);
}

const LOOK = { width: 560, height: 460 };
const lookKey = (tool) => `scriptorium.look.${tool}`;
/** The work as it was last seen, as a small picture; null when there is none. */
export const openLook = (tool) => localStorage.getItem(lookKey(tool));

/** Keeps a small picture of a canvas or image, its middle or its top, `closer` than all of it. */
export function noteLook(tool, canvas, { closer = 1, top = false } = {}) {
  const scale = closer * Math.max(LOOK.width / canvas.width, LOOK.height / canvas.height);
  if (!Number.isFinite(scale)) return;
  const small = Object.assign(document.createElement('canvas'), LOOK);
  const [width, height] = [canvas.width * scale, canvas.height * scale];
  const ctx = small.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, (LOOK.width - width) / 2, top ? 0 : (LOOK.height - height) / 2, width, height);
  try {
    localStorage.setItem(lookKey(tool), small.toDataURL('image/jpeg', 0.8));
  } catch {
    // No room: the start screen shows the sign of the tool instead.
  }
}

/**
 * Keeps that picture up to date with whatever `draw` gives; null for nothing. It is taken
 * when something opens, after every save and when the page is left. Only the last is not
 * enough: closing the window does not wait for it.
 */
export function keepLook(tool, draw, how) {
  takeLook = () => {
    const canvas = draw();
    if (canvas) noteLook(tool, canvas, how);
  };
  addEventListener('scriptorium-saved', () => takeLook());
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && takeLook());
}

export const PAGES = Object.freeze({ terrain: '/terrain.html', diorama: '/diorama.html', handouts: '/editor.html' });

/** The tool a saved file belongs to, by its name. Null for a picture, or anything else. */
export const toolOfFile = ({ name }) => ({ terrain: 'terrain', diorama: 'diorama', scriptorium: 'handouts' })[/\.(\w+)\.json$/i.exec(name)?.[1].toLowerCase()] ?? null;

/** Opens a page with a file for it to open. */
export async function sendFile(tool, file) {
  await idbSet(STORE_DOCUMENTS, INBOX, { tool, file });
  location.href = `${PAGES[tool]}?inbox=1`;
}

/** The file this page was opened with, once. */
export async function takeFile(tool) {
  if (!new URLSearchParams(location.search).has('inbox')) return null;
  history.replaceState(null, '', location.pathname);
  const waiting = await idbGet(STORE_DOCUMENTS, INBOX);
  if (waiting?.tool !== tool) return null;
  await idbDelete(STORE_DOCUMENTS, INBOX);
  return waiting.file;
}

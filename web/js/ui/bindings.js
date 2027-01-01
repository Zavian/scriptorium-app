/**
 * bindings.js -- which key does what, and in which order the tools stand. The one place that
 * knows: the bar, the keyboard, the titles, the menus and the window to change them all ask
 * here, so a changed key is right everywhere.
 *
 * A NUMBER IS A PLACE IN THE BAR and moves with it. A letter belongs to what it does. No
 * letter does two things: giving one away takes it from the other, which gets the old one.
 *
 * KEYS BELONG TO WHOEVER IS TYPING. `actionOf` gives nothing while a box or the words on a
 * page have the focus, so no choice of letter here can get in the way of writing.
 */

/** `[id, name, letter]`. Tools stand in the bar, in this order until they are moved. */
const APPS = {
  terrain: {
    tools: [['edit', 'Select', 'v'], ['outline', 'Outline', 'p'], ['walls', 'Walls', 's'], ['brush', 'Brush', 'b'], ['erase', 'Eraser', 'x'], ['slope', 'Slope', 'r'], ['smooth', 'Smooth', 'e'], ['sides', 'Change sides', 'c'], ['variables', 'Variables']],
    more: [['stand', 'Stand it on a face', 'a'], ['match', 'Same height as another', 'n'], ['magnet', 'Snapping on and off', 'm'], ['portal', 'Portal: an opening in a wall', 'd'], ['flip', 'Change the side a wall is on', 'o'], ['tilt', 'Look from the side', 't'], ['flat', 'Flat while it is held', 'f'], ['side', 'Side view', 'h'], ['light', 'Light', 'l'], ['lock', 'Lock the view', 'k'], ['trace', 'Tracing view', 'w'], ['model', 'The finished 3D model', 'g']],
  },
  diorama: {
    tools: [['select', 'Select', 'v'], ['draw', 'Draw a layer', 'p'], ['detect', 'Detect', 'd'], ['isolate', 'Show only this', 'i'], ['new-group', 'New group'], ['preview-3d', 'See it in 3D']],
    more: [['hide', 'Hide or show', 'h'], ['model', 'The 3D model', 'g'], ['full', 'Full size', 'z']],
  },
  handouts: {
    tools: [['select', 'Select', 'v'], ['text', 'Write a text', 't'], ['picture', 'Add a picture'], ['paper', 'Paper and wear', 'p'], ['wear', 'Wear away', 'b'], ['newpage', 'New page']],
    more: [['fonts', 'Try on fonts', 'f'], ['hide', 'Hide or show', 'h'], ['lock', 'Lock or unlock', 'l'], ['isolate', 'Show only its group', 'i'], ['swap', 'Wear away, or bring back', 'x'], ['full', 'Full size. Shift for what is selected', 'z']],
  },
};

/** What a tool was called in an older version, so a place or a letter it was given stays. */
const WAS = { round: 'brush' };

const { tools = [], more = [] } = APPS[document.documentElement.dataset.tool] ?? {};
const KEPT = `scriptorium.keys.${document.documentElement.dataset.tool}`;
const LETTER = /^\p{L}$/u;
const usual = () => ({ order: tools.map(([id]) => id), keys: new Map([...tools, ...more].map(([id, , key]) => [id, key ?? null])) });
let now = usual();
const listeners = new Set();

try {
  const kept = JSON.parse(localStorage.getItem(KEPT)) ?? {};
  const nowCalled = (id) => (Object.hasOwn(WAS, id) ? WAS[id] : id);
  const known = (Array.isArray(kept.order) ? kept.order : []).map(nowCalled).filter((id, i, all) => now.order.includes(id) && all.indexOf(id) === i);
  // A tool that is new in this version goes where it stands by itself.
  for (const [i, id] of now.order.entries()) if (!known.includes(id)) known.splice(i, 0, id);
  now.order = known;
  const chosen = Object.entries(kept.keys ?? {}).map(([id, key]) => [nowCalled(id), key]).filter(([id, key]) => now.keys.has(id) && (key === null || LETTER.test(key)));
  for (const [id, key] of chosen) give(id, key);
} catch { /* the usual ones then */ }

/** @returns {?string} Who had the letter, and now has the old one of `id`. */
function give(id, key) {
  const old = now.keys.get(id);
  const other = key && [...now.keys].find(([one, has]) => one !== id && has === key)?.[0];
  now.keys.set(id, key);
  if (other) now.keys.set(other, old);
  return other || null;
}

function changed() {
  const first = usual();
  const keys = Object.fromEntries([...now.keys].filter(([id, key]) => key !== first.keys.get(id)));
  try {
    if (isUsual()) localStorage.removeItem(KEPT);
    else localStorage.setItem(KEPT, JSON.stringify({ order: now.order, keys }));
  } catch { /* until the app closes then */ }
  for (const listener of listeners) listener();
}

export const isUsual = () => {
  const first = usual();
  return first.order.join() === now.order.join() && [...first.keys].every(([id, key]) => now.keys.get(id) === key);
};
export const toolOrder = () => [...now.order];
export const others = more.map(([id]) => id);
export const nameOf = (id) => [...tools, ...more].find(([one]) => one === id)[1];
/** The letter as it is written, or null when it has none. */
export const keyOf = (id) => now.keys.get(id)?.toUpperCase() ?? null;
/** The number key of a tool: 1 is the first in the bar, 0 the tenth. */
export const numberOf = (id) => String((now.order.indexOf(id) + 1) % 10);

/** "Hide it (H)", or without the end when it has no letter. */
export const withKey = (text, id) => (keyOf(id) ? `${text} (${keyOf(id)})` : text);
/** " Press I to come back.", or nothing. */
export const pressing = (id, what) => (keyOf(id) ? ` Press ${keyOf(id)} ${what}.` : '');

/** Calls back when a key or a place changes. */
export const onBindings = (listener) => listeners.add(listener);

export function moveTool(id, to) {
  now.order = now.order.filter((one) => one !== id);
  now.order.splice(to, 0, id);
  changed();
}
export function setKey(id, key) {
  if (key !== null && !LETTER.test(key)) return null;
  const other = give(id, key?.toLowerCase() ?? null);
  changed();
  return other;
}
export function resetBindings() {
  now = usual();
  changed();
}

/** Whether keys go into something that is being written. */
export const isTyping = (target) => target instanceof HTMLElement && (target.isContentEditable || target.matches('input:not([type=range]):not([type=checkbox]), select, textarea') || Boolean(target.closest('[data-owns-keys]')));

/** @returns {?string} What a press of a key is for: the id of a tool, or of one of the others. */
export function actionOf(event) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) return null;
  if (isTyping(event.target) || isTyping(document.activeElement)) return null;
  if (!event.shiftKey && /^\d$/.test(event.key)) return now.order[(Number(event.key) + 9) % 10] ?? null;
  const key = event.key.toLowerCase();
  return LETTER.test(key) ? [...now.keys].find(([, has]) => has === key)?.[0] ?? null : null;
}

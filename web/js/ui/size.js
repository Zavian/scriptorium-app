/**
 * size.js -- how big the whole interface is: one number, kept on this PC. ui.css sizes
 * every part from it.
 */

const KEY = 'scriptorium.ui-size';
/** In percent. Kept as a part of 1. */
export const SIZE = Object.freeze({ min: 70, max: 140 });

export function uiSize() {
  const kept = Math.round(Number(localStorage.getItem(KEY)) * 100);
  return kept >= SIZE.min && kept <= SIZE.max ? kept : 100;
}

export function setUiSize(value) {
  localStorage.setItem(KEY, String(value / 100));
  apply();
}

function apply() {
  document.documentElement.style.setProperty('--ui-size', uiSize() / 100);
}
apply();

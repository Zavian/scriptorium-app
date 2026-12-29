/**
 * size.js -- how big the whole interface is: one number, kept on this PC. ui.css sizes
 * every part from it.
 */

const KEY = 'scriptorium.ui-size';
export const SIZES = Object.freeze([['0.85', 'Small'], ['1', 'Normal'], ['1.2', 'Big'], ['1.4', 'Huge']]);

export function uiSize() {
  const kept = localStorage.getItem(KEY);
  return SIZES.some(([value]) => value === kept) ? kept : '1';
}

export function setUiSize(value) {
  localStorage.setItem(KEY, value);
  apply();
}

function apply() {
  document.documentElement.style.setProperty('--ui-size', uiSize());
}
apply();

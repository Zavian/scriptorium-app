/**
 * tooltip.js -- what a thing says when it is pointed at, in place of the one Windows shows.
 *
 * Nothing has to ask for it: whatever has a `title` gets one. The title is taken off while it
 * is pointed at, or Windows would show its own as well, and is put back afterwards.
 */

import { el } from './dom.js';

const WAIT_MS = 300;
/** Going from one to the next this soon does not wait again. */
const WARM_MS = 500;
const EDGE = 8;
const AWAY = 9;
/** On something larger than this it follows the pointer to where it is. */
const LARGE = 400;
const KEYS = /^(?:(?:Ctrl|Shift|Alt)\+)*(?:[A-Z0-9[\]]|F\d+|Esc|Enter|Tab|Home|Delete|Del)$/;

const box = el('div', { class: 'tooltip', role: 'tooltip' });
let node = null;
let text = '';
let timer = null;
/** Once it is used it has been understood, so it stays away until the pointer comes back. */
let used = false;
let hiddenAt = -Infinity;
const pointer = { x: 0, y: 0 };

const watcher = new MutationObserver(() => {
  if (!node?.hasAttribute('title')) return;
  take();
  // The map says one thing here and nothing there, so nothing starts it afresh.
  if (!text) used = false;
  if (used) return;
  if (!text) hide();
  else if (box.classList.contains('is-on')) show();
  else wait();
});

function take() {
  text = node.getAttribute('title');
  node.removeAttribute('title');
  watcher.takeRecords();
}

/** "Undo (Ctrl+Z)" ends in keys, which are drawn as keys. */
function fill() {
  const [, words, inside] = /^(.*) \(([^()]+)\)$/s.exec(text) ?? [];
  const keys = inside?.split(' or ') ?? [];
  if (keys.length && keys.every((key) => KEYS.test(key))) box.replaceChildren(el('span', { text: words }), ...keys.map((key) => el('kbd', { text: key })));
  else box.replaceChildren(el('span', { text }));
}

function show() {
  clearTimeout(timer);
  timer = null;
  if (!node?.isConnected) return leave();
  // A window that just opened may be over it.
  if (!box.isConnected || box.nextSibling) document.body.append(box);
  fill();
  const at = node.getBoundingClientRect();
  const large = at.width > LARGE && at.height > LARGE;
  const { offsetWidth: wide, offsetHeight: high } = box;
  const middle = large ? pointer.x : (at.left + at.right) / 2;
  const [top, bottom] = large ? [pointer.y, pointer.y + 18] : [at.top, at.bottom];
  const over = top - high - AWAY >= EDGE && (top > innerHeight / 2 || bottom + AWAY + high > innerHeight - EDGE);
  box.style.left = `${Math.round(Math.max(EDGE, Math.min(innerWidth - wide - EDGE, middle - wide / 2)))}px`;
  box.style.top = `${Math.round(over ? top - high - AWAY : bottom + AWAY)}px`;
  box.classList.add('is-on');
}

function hide() {
  clearTimeout(timer);
  timer = null;
  if (box.classList.contains('is-on')) hiddenAt = performance.now();
  box.classList.remove('is-on');
}

function wait() {
  clearTimeout(timer);
  if (performance.now() - hiddenAt < WARM_MS) show();
  else timer = setTimeout(show, WAIT_MS);
}

function leave() {
  hide();
  watcher.disconnect();
  if (node && text && !node.hasAttribute('title')) node.setAttribute('title', text);
  node = null;
  text = '';
}

function point(event) {
  if (event.pointerType === 'touch') return;
  Object.assign(pointer, { x: event.clientX, y: event.clientY });
  if (node?.contains(event.target) && !event.target.closest('[title]')) return;
  const next = event.target.closest?.('[title]') ?? null;
  leave();
  if (!next) return;
  node = next;
  used = false;
  take();
  watcher.observe(node, { attributes: true, attributeFilter: ['title'] });
  if (text) wait();
}
addEventListener('pointerover', point, true);
addEventListener('pointermove', (event) => {
  Object.assign(pointer, { x: event.clientX, y: event.clientY });
  if (node && !node.isConnected) leave();
  // It got something to say while the pointer was on it already.
  if (!node && event.target.closest?.('[title]')) point(event);
}, true);
document.documentElement.addEventListener('pointerleave', leave);
for (const kind of ['pointerdown', 'keydown', 'wheel']) addEventListener(kind, () => {
  used = true;
  hide();
}, { capture: true, passive: true });
addEventListener('blur', hide);

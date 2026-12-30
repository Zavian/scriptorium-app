/** bindings-window.js -- the window to change the keys, from the button beside the tools. */

import { el } from './dom.js';
import { button, modal, note, roundButton, smallButton, windowHead } from './parts.js';
import { drawn } from './drawn.js';
import { isUsual, keyOf, nameOf, numberOf, others, resetBindings, setKey, toolOrder } from './bindings.js';

/** @param {(id: string) => string} iconOf The icon of a tool in the bar. */
export function openBindings(iconOf) {
  if (document.getElementById('bindings-window')) return;
  const say = note('', { id: 'bindings-say', role: 'status' });
  const list = el('div', { class: 'bindings' });
  let waiting = null;

  function row(id, isTool) {
    const key = keyOf(id);
    const press = el('button', { type: 'button', class: `binding-key${waiting === id ? ' is-waiting' : ''}`, dataset: { binds: id }, title: 'Click, then press a letter', 'aria-label': `${nameOf(id)}: ${key ?? 'no letter'}`, text: waiting === id ? 'Press a letter' : key ?? 'None', on: { click: () => wait(waiting === id ? null : id) } });
    return el('div', { class: 'binding' }, isTool ? el('kbd', { text: numberOf(id) }) : el('span'), isTool ? drawn(iconOf(id)) : el('span'), el('span', { class: 'binding-name', text: nameOf(id) }), press,
      smallButton({ line: 'close', label: `No letter for ${nameOf(id)}`, title: 'No letter', disabled: !key, onClick: () => put(id, null) }));
  }
  function draw() {
    list.replaceChildren(el('h3', { text: 'Tools' }), ...toolOrder().map((id) => row(id, true)), el('h3', { text: 'The rest' }), ...others.map((id) => row(id, false)));
    again.disabled = isUsual();
  }
  function wait(id) {
    waiting = id;
    draw();
    list.querySelector('.is-waiting')?.focus();
  }
  function put(id, key) {
    const other = setKey(id, key);
    say.textContent = other ? `${nameOf(other)} had ${key.toUpperCase()}. It ${keyOf(other) ? `has ${keyOf(other)} now` : 'has no letter now'}.` : '';
    waiting = null;
    draw();
    list.querySelector(`[data-binds="${id}"]`).focus();
  }
  // Before anything else hears it, so Escape stops the waiting and not the window.
  function onKey(event) {
    if (!waiting || ['Shift', 'Control', 'Alt', 'Meta', 'Tab'].includes(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') wait(null);
    else if (event.key === 'Backspace' || event.key === 'Delete') put(waiting, null);
    else if (!event.ctrlKey && !event.altKey && !event.metaKey && /^\p{L}$/u.test(event.key)) put(waiting, event.key);
    else say.textContent = 'Only letters. The numbers go by place in the bar.';
  }
  const again = button({ id: 'bindings-reset', text: 'Back to how it was', line: 'again', onClick: () => {
    resetBindings();
    say.textContent = '';
    wait(null);
  } });
  addEventListener('keydown', onKey, true);
  const shown = modal({ id: 'bindings-window', label: 'Toolbar and keys', width: '56rem', onClose: () => removeEventListener('keydown', onKey, true), inside: [
    windowHead('Toolbar and keys', 'Drag a tool in the bar to give it another number', roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
    list, el('div', { class: 'between news-foot' }, say, again)] });
  draw();
}

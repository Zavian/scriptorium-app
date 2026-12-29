/**
 * zaes-key.js -- the window where the key for upload.zaes.dev goes. The app keeps it on this
 * PC and never gives it back to a page, so all that can be asked is whether there is one.
 */

import { zaesConfigured } from '../diorama/export/zaes-upload.js';
import { el } from './dom.js';
import { button, modal, note, roundButton } from './parts.js';

/** @param {(ready: boolean) => void} [options.onChange] Whether there is a key now. */
export async function openKeyWindow({ onChange = () => {} } = {}) {
  if (document.getElementById('key-window')) return;
  const say = note('It stays on this PC. Only upload.zaes.dev gets to see it.', { id: 'key-say', role: 'status' });
  const box = el('input', { type: 'password', class: 'box', id: 'zaes-key', autocomplete: 'off', spellcheck: false, placeholder: 'Paste it here', 'aria-label': 'Your zaes.dev key' });
  const keep = button({ id: 'key-keep', text: 'Keep it', main: true, onClick: () => (box.value.trim() ? send(box.value) : box.focus()) });
  const forget = button({ id: 'key-forget', text: 'Forget the key', onClick: () => send('') });
  const line = note('');
  const show = (ready) => {
    line.textContent = ready ? 'There is a key. Paste another to replace it' : 'With it your players see what you send';
    forget.hidden = !ready;
  };
  async function send(key) {
    const reply = await fetch('/api/zaes/key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }).catch(() => null);
    const said = (await reply?.json().catch(() => null)) ?? {};
    say.classList.toggle('is-failed', !reply?.ok);
    if (!reply?.ok) {
      say.textContent = `${said.error ?? 'The app did not answer'}.`;
      return;
    }
    box.value = '';
    show(said.configured);
    say.textContent = said.configured ? 'Kept. Your next upload uses it.' : 'Forgotten.';
    onChange(said.configured);
  }
  show(await zaesConfigured());
  const shown = modal({ id: 'key-window', label: 'Your zaes.dev key', width: '42rem', class: 'key-window', inside: [
    el('div', { class: 'head' }, el('div', { class: 'head-text' }, el('h2', { class: 'title', text: 'Your zaes.dev key' }), line), roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
    el('form', { class: 'save-new', on: { submit: (event) => { event.preventDefault(); keep.click(); } } }, box, keep),
    say, forget,
  ] });
  box.focus();
}

/**
 * place.js -- the window where the folder is chosen that the work is kept in. The app copies
 * the work there and opens its window again on it (src-tauri/src/place.rs), so it goes on
 * without a restart. In a browser there is no such thing, and `placeReady` says so.
 */

import { el } from './dom.js';
import { button, modal, note, notice, roundButton, windowHead } from './parts.js';

const inApp = location.hostname === 'scriptorium.localhost';
const send = async (what, body = {}) => {
  const reply = await fetch(`/api/place${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const said = (await reply?.json().catch(() => null)) ?? {};
  return reply?.ok ? said : { error: said.error ?? 'The app did not answer' };
};
export const placeReady = inApp;

export async function openPlace() {
  if (document.getElementById('place-window')) return;
  const now = await fetch('/api/place').then((reply) => reply.json());
  let wanted = null;
  const saved = note(`Models and layers you save go to ${now.exports}`, { id: 'place-exports' });
  const path = el('strong', { class: 'place-path', id: 'place-path', text: now.folder });
  const say = note('Pick a folder on this PC. Your work is copied there, and stays in the old folder too.', { id: 'place-say', role: 'status' });
  const go = button({ id: 'place-go', text: 'Use this folder', main: true, hidden: true, onClick: move });
  const pick = button({ id: 'place-pick', text: 'Choose a folder', line: 'folder', onClick: async () => {
    pick.disabled = true;
    const { folder } = await send('/browse');
    pick.disabled = false;
    if (folder) await want(folder);
  } });
  const own = button({ id: 'place-own', text: 'Back to the app’s own folder', hidden: now.own, onClick: () => want(now.base) });

  async function want(folder) {
    const said = await send('/check', { folder });
    wanted = said.error ? null : folder;
    path.textContent = folder;
    go.hidden = !wanted;
    say.classList.toggle('is-failed', Boolean(said.error));
    say.textContent = said.error ? `${said.error}.` : said.hasWork ? 'There is Scriptorium work in this folder already, and that is what you will see. What you have open now stays where it is.' : 'Your work is copied there, and stays in the old folder too. What you save from now on goes there as well.';
    saved.hidden = !said.error;
  }
  let moving = false;
  async function move() {
    moving = true;
    for (const node of [go, pick, own]) node.disabled = true;
    say.textContent = 'On its way. The window closes for a moment and comes back.';
    // What was changed last has to be saved before the window goes.
    await new Promise((done) => setTimeout(done, 1500));
    const said = await send('/go', { folder: wanted });
    if (!said.error) return;
    moving = false;
    for (const node of [go, pick, own]) node.disabled = false;
    say.classList.add('is-failed');
    say.textContent = `${said.error}.`;
  }
  const shown = modal({ id: 'place-window', label: 'Where your work is kept', width: '56rem', canClose: () => !moving, inside: [
    windowHead('Where your work is kept', null, roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
    path, say, el('div', { class: 'row is-loose' }, go, pick, own), saved] });
}

if (inApp) {
  fetch('/api/place').then((reply) => reply.json()).then(({ problem }) => problem && notice({ id: 'place-notice', text: problem })).catch(() => {});
}

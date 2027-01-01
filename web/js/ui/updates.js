/**
 * updates.js -- new versions: the notice that there is one, the window with what is new, and
 * putting it in. Where they come from and whether a download is the right one is the app's
 * side (crates/core/src/update.rs). Being offline is normal, so nothing is said about that
 * unless somebody pressed the button.
 */

import { el } from './dom.js';
import { button, modal, note, notice, roundButton, setText, showStatus, statusButton, windowHead } from './parts.js';

const HAD = 'scriptorium.version';
const LATER = 'scriptorium.update-later';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const day = (date) => {
  const [year, month, at] = String(date).split('-').map(Number);
  return year && MONTHS[month - 1] && at ? `${at} ${MONTHS[month - 1]} ${year}` : '';
};

/** The parts of CHANGELOG.md, each about one version. */
const versions = (text) => text.split(/^## /m).slice(1).map((part) => {
  const [head, ...lines] = part.split('\n');
  const [version, date] = head.trim().split(' - ');
  return { version, date, text: lines.join('\n') };
});

/** Lines with `- ` in front, and `**bold**` in them. Everything goes in as text. */
const words = (line) => line.split('**').map((part, i) => (i % 2 ? el('strong', { text: part }) : part));
function lines(text) {
  const all = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const list = all.filter((line) => line.startsWith('- ')).map((line) => el('li', {}, words(line.slice(2))));
  return [...all.filter((line) => !line.startsWith('- ')).map((line) => el('p', {}, words(line))), list.length > 0 && el('ul', {}, list)].filter(Boolean);
}

const ask = async (fresh = false) => {
  const reply = await fetch(`/api/update${fresh ? '?fresh=1' : ''}`);
  if (!reply.ok) throw new Error('The app did not answer');
  return reply.json();
};

const about = ({ version, date, text }, isNew = false) => el('section', { class: 'news' },
  el('div', { class: 'news-head' }, el('h3', { text: version }), isNew && el('span', { class: 'badge', text: 'New' }), el('span', { class: 'note', text: day(date) })), lines(text));

export async function openNews() {
  if (document.getElementById('news-window')) return;
  const list = el('div', { class: 'news-list' });
  const say = note('', { id: 'news-say', role: 'status' });
  const look = button({ id: 'news-look', text: 'Look for a new version', line: 'again', onClick: () => show(true) });
  const install = statusButton({ id: 'news-install', text: 'Get it', hidden: true, line: 'down', main: true, on: { click: () => (ready ? restart() : put()) } });
  // For telling what went wrong in which build. Two of the same version can differ.
  let build = '';
  const copy = button({ id: 'news-build', text: '', title: 'Copy this, to say which build you have', line: 'copy', hidden: true, onClick: () => navigator.clipboard.writeText(build).then(() => (say.textContent = 'Copied.'), () => (say.textContent = 'Windows would not let it copy.')) });
  let ready = false;
  let busy = false;

  async function show(fresh = false) {
    if (fresh) say.textContent = 'Looking…';
    look.disabled = true;
    const known = await ask(fresh).catch((error) => ({ version: '', changes: '', news: [], error: error.message }));
    look.disabled = false;
    list.replaceChildren(...known.news.map((one) => about(one, true)), ...versions(known.changes).map((one) => about(one)));
    const [newest] = known.news;
    install.hidden = !newest;
    build = `Scriptorium ${known.version}, build ${known.build}`;
    copy.hidden = !known.build;
    if (known.build) setText(copy, `Build ${known.build.split(',')[0]}`);
    look.hidden = Boolean(newest);
    if (newest) setText(install, `Get ${newest.version}`);
    say.textContent = newest ? `You have ${known.version}. Your work stays as it is.` : fresh && known.error ? `${known.error}.` : fresh && known.looks ? `You have ${known.version}, the newest there is.` : known.version ? `You have ${known.version}.` : '';
  }
  async function put() {
    if (busy) return;
    busy = true;
    showStatus(install, { status: 'busy', text: 'Downloading…' });
    const reply = await fetch('/api/update/install', { method: 'POST' }).catch(() => null);
    const said = (await reply?.json().catch(() => null)) ?? {};
    busy = false;
    ready = Boolean(reply?.ok);
    showStatus(install, ready ? { status: 'done', text: 'Restart Scriptorium' } : { status: 'failed', text: 'Try again' });
    say.textContent = ready ? `${said.version} is in place. Restart now, or it is there the next time you open Scriptorium.` : `${said.error ?? 'The app did not answer'}.`;
  }
  const restart = () => fetch('/api/update/restart', { method: 'POST' }).catch(() => {});

  const shown = modal({ id: 'news-window', label: 'What’s new', width: '64rem', canClose: () => !busy, inside: [
    windowHead('What’s new', null, roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() })),
    list, el('div', { class: 'between news-foot' }, say, copy, look, install)] });
  await show();
  (install.hidden ? look : install).focus({ preventScroll: true });
}

/** Says it once: that there is a new one, or that this is the first time with this one. */
async function tell() {
  const known = await ask().catch(() => null);
  if (!known?.looks || document.getElementById('update-notice')) return;
  const [newest] = known.news;
  const had = localStorage.getItem(HAD);
  localStorage.setItem(HAD, known.version);
  document.documentElement.classList.toggle('has-update', Boolean(newest));
  if (newest && localStorage.getItem(LATER) !== newest.version) {
    notice({ id: 'update-notice', text: `Scriptorium ${newest.version} is out`, action: 'See what’s new', onAction: openNews, onClose: () => localStorage.setItem(LATER, newest.version) });
  } else if (!newest && had && had !== known.version) {
    notice({ id: 'update-notice', text: `You now have Scriptorium ${known.version}`, action: 'See what’s new', onAction: openNews });
  }
}
tell();
// For who leaves it open for days.
setInterval(tell, 60 * 60 * 1000);

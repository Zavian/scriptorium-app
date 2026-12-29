/**
 * window-bar.js -- the top of the app's window, in place of the bar Windows draws: nothing but
 * its three buttons, with the page showing through. In a browser there is none.
 *
 * Moving the window, double-clicking it larger and its right-click menu are Windows' own: that
 * is what `app-region: drag` in ui.css asks for.
 */

import { el } from './dom.js';
import { lineIcon } from './drawn.js';

if (location.hostname === 'scriptorium.localhost') {
  const ask = async (what) => {
    const reply = await fetch(`/api/window/${what}`, { method: 'POST' }).catch(() => null);
    if (reply?.ok) show((await reply.json()).maximized);
  };
  const button = (id, line, label) => el('button', { type: 'button', id: `window-${id}`, tabindex: -1, title: label, 'aria-label': label, on: { click: () => ask(id) } }, lineIcon(line));
  const larger = button('larger', 'larger', 'Maximise');
  const show = (maximized) => {
    larger.title = maximized ? 'Restore' : 'Maximise';
    larger.setAttribute('aria-label', maximized ? 'Restore' : 'Maximise');
    larger.replaceChildren(lineIcon(maximized ? 'restore' : 'larger'));
  };
  document.documentElement.classList.add('in-window');
  document.body.append(el('div', { class: 'window-bar' }, el('div', { class: 'window-buttons' }, button('minimize', 'minus', 'Minimise'), larger, button('close', 'close', 'Close'))));
  let timer = null;
  addEventListener('resize', () => {
    clearTimeout(timer);
    timer = setTimeout(() => ask('state'), 120);
  });
  ask('state');
}

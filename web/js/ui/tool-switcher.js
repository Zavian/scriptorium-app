/**
 * tool-switcher.js -- the big icon at the top left of every page, and the list of tools
 * it opens (2026-12-28, CLAUDE.md decision 61). A page only says which tool it is:
 * `<html data-tool="terrain">`. The list itself is here, once.
 *
 * THE ICONS ARE ONE SET. Each is three flat shapes on a 48 unit square: one light, one
 * grey, one in the tool's own colour, and that is always the part the tool is about.
 * Keep to that for a new one, or the set stops looking like a set.
 */

import { el } from './dom.js';
import { attachMenu } from './menu.js';

export const APPS = Object.freeze([
  {
    id: 'handouts', name: 'Handouts', href: '/editor.html', about: 'Letters, notices and scrolls',
    // Two sheets, the front one with its corner curling up.
    art: '<path class="g" d="m8.5 13.5 21-5 6 25-21 5z"/><path class="l" d="M17 11h22v18L29 39H17z"/><path class="a" d="M39 29 29 39V31a2 2 0 0 1 2-2z"/>',
  },
  {
    id: 'diorama', name: 'Diorama', href: '/diorama.html', about: 'Cut a map into stacked layers',
    // Three layers, each standing on the one below.
    art: '<path class="g" d="m24 23.5 18 8.5-18 8.5L6 32z"/><path class="l" d="m24 15.5 14 6.75L24 29l-14-6.75z"/><path class="a" d="m24 7.5 10 4.75L24 17l-10-4.75z"/>',
  },
  {
    id: 'terrain', name: 'Terrain', href: '/terrain.html', about: 'Paint heights onto a map',
    // Two hills and the brush that is raising the next one.
    art: '<path class="g" d="M5 38c9 0 9-26 16-26s7 26 16 26z"/><path class="l" d="M17 38c7 0 8-15 14-15s6 15 13 15z"/><circle class="a" cx="36" cy="13" r="5"/>',
  },
  {
    id: 'fonts', name: 'Fonts', href: '/index.html', about: 'Every font on this PC',
    // The letter a, taken apart into a ring and a stem.
    art: '<path class="g" d="M12 9h24v5H12z"/><path class="l" fill-rule="evenodd" d="M19.5 18a11 11 0 1 1 0 22 11 11 0 0 1 0-22m0 6.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9"/><path class="a" d="M30 18h7v22h-7z"/>',
  },
]);

const icon = ({ id, art }) => el('span', { class: 'app-icon', 'data-tool': id, 'aria-hidden': 'true', html: `<svg viewBox="0 0 48 48">${art}</svg>` });

const root = document.getElementById('tool-switcher');
const current = APPS.find(({ id }) => id === document.documentElement.dataset.tool);

root.append(
  el('button', { type: 'button', class: 'menu-button app-button', id: 'app-button', title: 'Switch tool', 'aria-label': `${current.name}. Switch tool` }, icon(current), el('span', { text: current.name })),
  el(
    'div',
    { class: 'menu-list app-list', hidden: true },
    APPS.map((app) =>
      el(
        'a',
        // The tool you are in only closes the list: reloading the page would help nobody.
        { href: app.href, id: `app-${app.id}`, ...(app === current ? { 'aria-current': 'page', on: { click: (event) => event.preventDefault() } } : {}) },
        icon(app),
        el('span', { class: 'app-name' }, el('strong', { text: app.name }), el('span', { text: app.about })),
      ),
    ),
  ),
);
attachMenu(root);

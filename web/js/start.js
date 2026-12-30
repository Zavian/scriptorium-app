/** start.js -- the first screen: carry on with something, start something new, or open a file. */

import { logo, lineIcon } from './ui/drawn.js';
import { el } from './ui/dom.js';
import { APPS, openAnywhere, pickFile } from './ui/frame.js';
import { PAGES, openLook, openName, sendFile } from './ui/recent.js';
import { button } from './ui/parts.js';
import { openPlace, placeReady } from './ui/place.js';
import { openNews } from './ui/updates.js';
import './ui/right-click.js';
import './ui/size.js';

/** A new terrain or diorama is a map to begin with; a new handout project needs nothing. */
function startNew(tool) {
  if (tool === 'handouts') return location.assign(`${PAGES.handouts}?new=1`);
  const input = el('input', { type: 'file', accept: 'image/*', id: 'start-map', hidden: true, on: { change: () => input.files[0] && sendFile(tool, input.files[0]) } });
  document.getElementById('start-map')?.remove();
  document.body.append(input);
  input.click();
}

const card = ({ id, name, about }) => {
  const open = openName(id);
  const look = open && openLook(id);
  return el('section', { class: `floating start-card${look ? ' has-look' : ''}`, 'data-tool': id, 'aria-label': name },
    look && el('div', { class: 'start-look' }, el('div', { style: { backgroundImage: `url("${look}")` } })),
    !look && logo(id),
    el('div', {}, el('div', { class: 'start-name' }, look && logo(id), el('h2', { class: 'title', text: name })), el('p', { class: 'note', text: about })),
    el('div', { class: 'start-ways' },
      open && el('a', { class: 'answer is-main', id: `continue-${id}`, href: PAGES[id] }, el('span', {}, el('strong', { text: 'Continue' }), el('span', { class: 'start-open', text: open, title: open })), lineIcon('right')),
      button({ id: `new-${id}`, text: open || id === 'handouts' ? 'Start a new one' : 'Choose a map', main: !open, onClick: () => startNew(id) })));
};

document.body.append(el('main', { class: 'start' },
  el('div', { class: 'between' }, el('h1', { class: 'title', text: 'What are we making?' }), button({ id: 'start-file', text: 'Open a file', line: 'open', main: true, onClick: pickFile })),
  el('div', { class: 'start-cards' }, APPS.map(card)),
  el('div', { class: 'between' }, el('p', { class: 'start-drop', text: 'Or drop a map anywhere on this window.' }),
    el('div', { class: 'row is-loose' }, placeReady && button({ id: 'start-place', text: 'Your folder', title: 'Where your work is kept', line: 'folder', onClick: openPlace }), button({ id: 'start-news', text: 'What’s new', line: 'star', onClick: openNews })))));
document.querySelector('.start-card .is-main').focus({ preventScroll: true });

const carriesFile = (event) => event.dataTransfer?.types.includes('Files');
addEventListener('dragover', (event) => {
  if (!carriesFile(event)) return;
  event.preventDefault();
  document.body.classList.add('is-dropping');
});
addEventListener('dragleave', (event) => event.relatedTarget || document.body.classList.remove('is-dropping'));
addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('is-dropping');
  const [file] = event.dataTransfer.files;
  if (file) openAnywhere(file);
});

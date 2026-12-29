/**
 * sun-dial.js -- where the sun stands, to drag round a little block that shows where its
 * shadow falls. `angle` is the way shadows fall, as in light.js: 0 is right, 90 is down.
 */

import { el } from '../ui/dom.js';
import { numberBox } from '../ui/number-box.js';

export function sunDial({ watch, id, read, write }) {
  const art = el('div', { html: `<svg viewBox="0 0 160 160" aria-hidden="true">
    <circle cx="80" cy="80" r="70" fill="var(--well)" stroke="var(--tile)" stroke-width="6"/>
    <path class="shadow" d="M80 65V95L142 88V72z" fill="#070b09"/>
    <g stroke="var(--i-e)" stroke-width="2.5" stroke-linejoin="round"><path d="M54 66v24l26 13V79z" fill="var(--i-l)"/><path d="M106 66v24l-26 13V79z" fill="var(--i-g)"/><path d="M80 53l26 13-26 13-26-13z" fill="var(--i-a)"/></g>
    <circle class="sun-at" cx="11" cy="80" r="15" fill="#ffd75e" stroke="var(--i-e)" stroke-width="4"/></svg>`, class: 'sun-dial', id, tabindex: 0, role: 'slider', 'aria-label': 'Direction of the sun', 'aria-valuemin': 0, 'aria-valuemax': 359 });
  const number = numberBox({ id: `${id}-number`, class: 'big-number', 'aria-label': 'Direction, in degrees', read, write, min: 0, max: 359 });
  const turnTo = (event) => {
    const box = art.getBoundingClientRect();
    const angle = (Math.atan2(event.clientY - box.top - box.height / 2, event.clientX - box.left - box.width / 2) * 180) / Math.PI;
    write((Math.round(angle + 180) + 360) % 360);
  };
  art.addEventListener('pointerdown', (event) => {
    art.setPointerCapture(event.pointerId);
    turnTo(event);
  });
  art.addEventListener('pointermove', (event) => art.hasPointerCapture(event.pointerId) && turnTo(event));
  art.addEventListener('keydown', (event) => {
    const way = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[event.key];
    if (!way) return;
    event.preventDefault();
    event.stopPropagation();
    write((read() + way + 360) % 360);
  });
  watch(() => {
    const turn = `rotate(${read()} 80 80)`;
    art.querySelector('.shadow').setAttribute('transform', turn);
    art.querySelector('.sun-at').setAttribute('transform', turn);
    art.setAttribute('aria-valuenow', read());
    number.update();
  });
  return el('div', { class: 'sun' }, art, el('div', {}, el('span', { class: 'name', text: 'Direction' }), el('div', { class: 'sun-number' }, number.box, el('span', { text: '°' })), el('p', { class: 'note', text: 'Drag the sun round' })));
}

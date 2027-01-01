/**
 * snap-pill.js -- the lines over the tools that say what a key does just now: that Ctrl turns
 * snapping off, and where a wall goes from its line.
 */

import { el } from '../ui/dom.js';

/** @param {() => {shown: boolean, key: string, text: string, on?: boolean}} read `on` lights it up. */
export function createKeyPill({ host, id, read }) {
  const [key, text] = [el('kbd'), el('span')];
  const node = el('p', { class: 'snap-pill', id, hidden: true }, key, text);
  host.prepend(node);
  let was = '';
  return {
    update() {
      const now = read();
      const said = JSON.stringify(now);
      if (said === was) return;
      was = said;
      node.hidden = !now.shown;
      node.classList.toggle('is-on', Boolean(now.on));
      key.textContent = now.key;
      text.textContent = now.text;
    },
  };
}

/** @param {() => {shown: boolean, free: boolean, held: boolean}} read `free` while Ctrl is down, `held` while something has snapped. */
export const createSnapPill = ({ host, read }) => createKeyPill({
  host,
  id: 'snap-pill',
  read: () => {
    const { shown, free, held } = read();
    return { shown, key: 'Ctrl', on: free, text: free ? 'Snapping is off while you hold it' : held ? 'Snapped. Hold to move freely' : 'Hold to move without snapping' };
  },
});

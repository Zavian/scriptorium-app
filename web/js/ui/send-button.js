/**
 * send-button.js -- "Send to TTS": saves the model or pages and puts them on the open table, as a
 * file on this PC or uploaded to zaes.dev. The button asks which, says itself how that is going,
 * and `say` gets the whole sentence.
 */

import { zaesConfigured } from '../diorama/export/zaes-upload.js';
import { lineIcon } from './drawn.js';
import { showStatus, statusButton } from './parts.js';
import { openMenu } from './right-click.js';
import { openKeyWindow } from './zaes-key.js';

/** The two ways, for the button's own menu and for the right mouse button. */
export const sendItems = (press, before = '') => [
  { id: 'send-here', text: `${before}Local copy`, note: 'Only you see it', run: () => press('here') },
  { id: 'send-zaes', text: `${before}Upload to zaes.dev`, note: 'Your players see it too', run: () => press('zaes') },
];

const IDLE = { status: 'idle', text: 'Send to TTS', title: 'Puts it on the table of the Tabletop Simulator that is open on this PC. Sending again replaces it where it stands' };
/** How long it goes on saying that it worked. */
const REST_MS = 5000;

/**
 * @param {(to: 'here' | 'zaes') => Promise<Object>} options.send Saves and sends; what `putOnTable` returns.
 * @param {(text: string, isProblem: boolean) => void} options.say
 * @param {() => Array} [options.more] What else is in its menu.
 */
export function createSendButton({ id, send, say, more = () => [], ...props }) {
  let timer = null;
  const node = statusButton({ id, line: 'plane', text: IDLE.text, title: IDLE.title, class: 'is-main', 'aria-haspopup': 'menu', ...props, on: { click: ask } });
  node.append(lineIcon('down'));
  function ask() {
    if (node.dataset.status === 'busy') return;
    const { left, right, bottom } = node.getBoundingClientRect();
    openMenu(left, bottom + 8, [...sendItems(press), ...more()], right);
  }
  async function press(to) {
    if (node.dataset.status === 'busy') return;
    if (to === 'zaes' && !(await zaesConfigured())) return openKeyWindow({ onChange: (ready) => ready && say('The key is there. Send it again to upload.', false) });
    clearTimeout(timer);
    showStatus(node, { status: 'busy', text: to === 'zaes' ? 'Uploading' : 'Sending', title: to === 'zaes' ? 'Uploading and sending' : 'Saving and sending' });
    const result = await send(to);
    if (result.ok) {
      showStatus(node, { status: 'done', text: 'On the table', title: 'It is on the table in TTS' });
      timer = setTimeout(() => showStatus(node, IDLE), REST_MS);
    } else showStatus(node, { status: 'failed', text: 'Try again', title: result.error });
    say(result.ok ? sent(result) : `Not sent: ${result.error}.`, !result.ok);
  }
  node.press = press;
  return node;
}

/** A file on this PC is seen by nobody else at the table, so that is said and not left to find out. */
function sent({ heard, replaced, wide, deep, pages, shared, tile }) {
  const it = pages > 1 ? 'them' : 'it';
  const what = !heard ? 'Sent to TTS' : replaced ? `Replaced ${it} on the table, where ${pages > 1 ? 'they lay' : 'it stood'}` : pages ? `${pages === 1 ? 'The page is' : `${pages} pages are`} on the table in TTS` : `On the table in TTS, ${Math.round(wide)} by ${Math.round(deep)}`;
  const size = tile ? `, and one tile is ${Number(tile.toFixed(2))}` : '';
  if (shared) return `${what}${size}. It comes from zaes.dev, so your players see ${it} too.`;
  return `${what}${size}. Only you see ${it}. Upload to zaes.dev for your players to see ${it} too.`;
}

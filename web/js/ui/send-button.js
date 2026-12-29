/**
 * send-button.js -- "Send to TTS": saves the model or pages and puts them on the open table. The button
 * says itself how that is going, and `say` gets the whole sentence.
 */

import { showStatus, statusButton } from './parts.js';

const IDLE = { status: 'idle', text: 'Send to TTS', title: 'Puts it on the table of the Tabletop Simulator that is open on this PC. Sending again replaces it where it stands' };
/** How long it goes on saying that it worked. */
const REST_MS = 5000;

/**
 * @param {() => Promise<Object>} options.send Saves and sends; what `putOnTable` returns.
 * @param {(text: string, isProblem: boolean) => void} options.say
 */
export function createSendButton({ id, send, say, ...props }) {
  let timer = null;
  const node = statusButton({ id, line: 'plane', text: IDLE.text, title: IDLE.title, class: 'is-main', ...props, on: { click: press } });
  async function press() {
    if (node.dataset.status === 'busy') return;
    clearTimeout(timer);
    showStatus(node, { status: 'busy', text: 'Sending', title: 'Saving and sending' });
    const result = await send();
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
function sent({ heard, replaced, wide, deep, pages, shared }) {
  const it = pages > 1 ? 'them' : 'it';
  const what = !heard ? 'Sent to TTS' : replaced ? `Replaced ${it} on the table, where ${pages > 1 ? 'they lay' : 'it stood'}` : pages ? `${pages === 1 ? 'The page is' : `${pages} pages are`} on the table in TTS` : `On the table in TTS, ${Math.round(wide)} by ${Math.round(deep)}`;
  if (shared) return `${what}. Your players see ${it} too.`;
  return `${what}. Only you see ${it}${pages ? '. With a zaes.dev key your players do too.' : ' until you upload it in TTS for your players.'}`;
}

/**
 * headless.js -- launching a real Chrome and talking to it over the DevTools
 * protocol, in one place.
 *
 * WHY IT IS ITS OWN MODULE. There are now three tools that drive a browser --
 * `ui-smoke.js`, `diorama-smoke.js` and `snap-compare.js` -- and the twenty lines
 * that find Chrome, open the WebSocket and match request ids to replies are
 * identical in all of them and interesting in none. They also carry two traps that
 * cost real time to find once each, and a trap fixed in one copy of a file is a trap
 * still present in the other two:
 *
 *   1. `Runtime.evaluate` ON AN ASYNC EXPRESSION SERIALISES THE PROMISE, not its
 *      value. `awaitPromise: true` awaits the *outer* expression, and
 *      `JSON.stringify(promise)` is `{}` -- so the caller sees an empty object where
 *      it expected data, or where it expected an error. `evaluate` below wraps every
 *      expression in `Promise.resolve(...).then(JSON.stringify)` so the outer
 *      expression is the one that resolves.
 *   2. A HEADLESS TAB IS NEVER OCCLUDED, which is the reason these tools exist at
 *      all rather than a visible tab: a hidden or occluded tab throttles
 *      `setTimeout` to about one per second and never fires `requestAnimationFrame`,
 *      so a canvas app in one simply stops and every wall-clock measurement taken in
 *      it is meaningless. CLAUDE.md decision 11 has the diagnosis.
 *
 * Dependency-free, like everything else here: `node:child_process`, `fetch` and the
 * global `WebSocket` from Node 22.
 *
 * `diorama-smoke.js` still has its own copy of this boilerplate. It was left alone
 * deliberately -- it is 2,300 lines of assertions whose value is that they are
 * trusted, and swapping its foundations to save twenty lines is the wrong trade to
 * make in the same pass that changes what it asserts. Move it over next time
 * something in that block needs editing anyway.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

/**
 * Where Chrome or Edge usually is on this machine, in preference order.
 *
 * Chrome first, Edge as the fallback: both speak the same protocol, and a Windows
 * machine always has one of them. `--chrome=<path>` on any tool that uses this
 * overrides the lot, which is also how the container shim gets used.
 */
export function chromeCandidates(explicitPath) {
  return [
    explicitPath,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ].filter(Boolean);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts a headless browser on `url` and returns a session for it.
 *
 * @param {Object} options
 * @param {string} options.url The page to open.
 * @param {number} options.port Remote debugging port. Pick one per tool so two can
 *   run at the same time.
 * @param {string} options.profileDir `--user-data-dir`. Keep it off a network share
 *   or a container bind mount if the page uses IndexedDB; see the DIORAMA_CACHE note
 *   in diorama-smoke.js.
 * @param {string} [options.chromePath] Skips the search.
 * @param {string} [options.windowSize]
 * @param {string} [options.match] Substring of the target URL to attach to.
 * @returns {Promise<{send: Function, evaluate: Function, screenshot: Function, close: Function}>}
 */
export async function launchHeadless({
  url,
  port,
  profileDir,
  chromePath,
  windowSize = '1500,1000',
  match = '',
  /** Draw with the graphics card, for a page that is all 3D. */
  gpu = false,
}) {
  const executable = chromeCandidates(chromePath).find((candidate) => existsSync(candidate));
  if (!executable) throw new Error('No Chrome or Edge found. Pass --chrome="C:\\path\\to\\chrome.exe".');

  const chrome = spawn(
    executable,
    [
      '--headless=new',
      '--force-prefers-reduced-motion', // every move is over at once, so a check never lands in the middle of one
      ...(gpu ? [] : ['--disable-gpu']),
      '--hide-scrollbars',
      '--no-first-run',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      `--window-size=${windowSize}`,
      url,
    ],
    { stdio: 'ignore' },
  );

  const page = await connectTo(port, match);
  return {
    ...page,
    close({ keepOpen = false } = {}) {
      page.leave();
      if (!keepOpen) chrome.kill();
    },
  };
}

/** A session with a browser that is open already. `leave` ends the session and not the browser. */
export async function connectTo(port, match = '') {
  const target = await waitForTarget(port, match);
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  const send = createSession(socket);
  await send('Runtime.enable');
  await send('Page.enable');

  /** See trap 1 in the header: the OUTER expression has to be the promise. */
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression: `Promise.resolve((() => (${expression}))()).then((value) => JSON.stringify(value ?? null))`,
      returnByValue: true,
      awaitPromise: true,
    });
    // The MESSAGE, not just `text`. `exceptionDetails.text` is the word "Uncaught"
    // and nothing else, which turns every page-side error into the same unhelpful
    // line; the description on the thrown object is where the stack lives.
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      throw new Error(details.exception?.description ?? details.exception?.value ?? details.text);
    }
    return JSON.parse(result.result.value);
  }

  /** The visible page as PNG bytes. */
  async function screenshot() {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(shot.data, 'base64');
  }

  return { send, evaluate, screenshot, leave: () => socket.close() };
}

function createSession(socket) {
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(new Error('The page went away'));
    pending.clear();
  });
  return function send(method, params = {}) {
    if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('The page went away'));
    nextId += 1;
    const id = nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
}

async function waitForTarget(port, match) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((entry) => entry.type === 'page' && entry.url.includes(match));
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('Chrome did not expose a debugging target');
}

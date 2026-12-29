/**
 * run-selftest.js -- runs web/dev/selftest.html in headless Chrome and prints
 * the result in the terminal.
 *
 * WHY THIS EXISTS. The in-page suite is the broader of the two harnesses, but
 * until now the only way to see its result was to open the page and look at it.
 * That is a problem for two reasons:
 *
 *   - It cannot be checked from a script, so "both suites pass" was a claim
 *     that needed a human with a browser.
 *   - A browser tab that is hidden, minimised or occluded has its timers
 *     throttled to roughly one per second and never fires requestAnimationFrame.
 *     A suite full of `await wait(90)` then takes minutes and any wall-clock
 *     assertion in it fails while the app is perfectly healthy. Headless Chrome
 *     is never occluded, so it is the honest place to run timing-sensitive
 *     checks.
 *
 *   node server/tools/run-selftest.js
 *   node server/tools/run-selftest.js --keep-open
 *
 * Needs the app server running. Shares the mechanism, and the Chrome discovery,
 * with ui-smoke.js -- kept as a separate file because they answer different
 * questions and you often want one without the other.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE_URL = process.env.SELFTEST_URL ?? 'http://127.0.0.1:5180/dev/selftest.html';
const DEBUG_PORT = 9349; // its own, so this can run beside every other suite

const args = process.argv.slice(2);
const keepOpen = args.includes('--keep-open');
const chromeArg = args.find((a) => a.startsWith('--chrome='))?.slice('--chrome='.length);

const CHROME_CANDIDATES = [
  chromeArg,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env.ProgramFiles}\\Microsoft\\Edge\\Application\\msedge.exe`,
].filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  return (method, params = {}) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      pending.set(nextId, { resolve, reject });
      socket.send(JSON.stringify({ id: nextId, method, params }));
    });
}

async function waitForTarget() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
      const page = targets.find((t) => t.type === 'page' && t.url.includes('selftest'));
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('Chrome did not expose a debugging target');
}

async function main() {
  const chromePath = CHROME_CANDIDATES.find((c) => existsSync(c));
  if (!chromePath) {
    console.error('No Chrome or Edge found. Pass --chrome="C:\\path\\to\\chrome.exe".');
    process.exit(2);
  }

  const chrome = spawn(
    chromePath,
    [
      '--headless=new',
      '--force-prefers-reduced-motion', // every move is over at once, so a check never lands in the middle of one
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--no-sandbox', // an agent sandbox runs as root with no user namespaces to drop into
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(ROOT, '.cache', 'chrome-selftest')}`,
      '--window-size=1500,1000',
      PAGE_URL,
    ],
    { stdio: 'ignore' },
  );

  const target = await waitForTarget();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const send = createSession(socket);

  let result = null;
  try {
    await send('Runtime.enable');
    const evaluate = async (expression) => {
      const out = await send('Runtime.evaluate', {
        expression: `Promise.resolve((() => (${expression}))()).then(v => JSON.stringify(v ?? null))`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.text);
      return JSON.parse(out.result.value);
    };

    // The suite drives an editor through hundreds of awaited steps; two minutes
    // is generous on a cold font cache and still bounded.
    const deadline = Date.now() + 120_000;
    while (Date.now() < deadline && !result) {
      result = await evaluate('window.__selftest ?? null').catch(() => null);
      if (!result) await sleep(500);
    }

    if (!result) {
      const progress = await evaluate(
        `(document.querySelector('pre') || document.body).textContent.trim().split('\\n').filter(Boolean).slice(-3)`,
      ).catch(() => null);
      console.error('The self-test did not finish inside two minutes.');
      if (progress) console.error(`Last lines:\n  ${progress.join('\n  ')}`);
      process.exitCode = 2;
      return;
    }

    for (const line of result.log) console.log(line);
  } finally {
    socket.close();
    if (!keepOpen) chrome.kill();
  }

  process.exit(result && result.failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});

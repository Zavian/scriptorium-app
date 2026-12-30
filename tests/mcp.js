/**
 * mcp.js -- Claude's way in, through the real app: a window is opened on a data folder of its
 * own, and `scriptorium.exe --mcp` is spoken to as Claude does.
 *
 *   node tests/mcp.js [scriptorium.exe]          MCP_HOME says where it keeps its things
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';

const EXE = path.resolve(process.argv[2] ?? 'target/debug/scriptorium.exe');
const HOME = path.resolve(process.env.MCP_HOME ?? '.data/mcp');
const env = { ...process.env, SCRIPTORIUM_NO_OPEN: '1', SCRIPTORIUM_HOME: HOME };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};

rmSync(HOME, { recursive: true, force: true });
mkdirSync(HOME, { recursive: true });
const relay = spawn(EXE, ['--mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
createInterface({ input: relay.stdout }).on('line', (line) => {
  const message = JSON.parse(line);
  waiting.get(message.id)?.(message);
});
let asked = 0;
const send = (method, params) => {
  const id = (asked += 1);
  relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return Promise.race([new Promise((resolve) => waiting.set(id, resolve)), sleep(40_000).then(() => ({ late: method }))]);
};
const call = async (name, wanted = {}) => {
  const { result } = await send('tools/call', { name, arguments: wanted });
  const text = result?.content[0].text;
  return { refused: result?.isError ? text : null, ok: result && !result.isError ? JSON.parse(text) : null, picture: result?.content[1] };
};
/** What the app's own port says to somebody who knocks. */
const knock = (port, words) => new Promise((resolve) => {
  let heard = '';
  const socket = net.connect(port, '127.0.0.1', () => socket.write(words));
  socket.on('data', (data) => (heard += data)).on('close', () => resolve(heard)).on('error', () => resolve(heard));
});

let app = null;
try {
  const hello = await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  relay.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  check('it introduces itself', hello.result?.serverInfo.name === 'scriptorium', hello);
  const { result: { tools } } = await send('tools/list', {});
  check('it says what it can do', tools.length === 11, tools.map(({ name }) => name));
  check('with the app closed it asks for the app to be opened', (await call('look_at_project')).refused?.includes('not open'));

  app = spawn(EXE, [], { env, stdio: 'inherit' });
  const door = path.join(HOME, 'data', 'claude-door.json');
  for (let i = 0; i < 100 && !existsSync(door); i += 1) await sleep(100);
  const { port, key } = JSON.parse(readFileSync(door));
  const website = await knock(port, 'POST / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n{"tool":"look_at_project"}\n');
  const guess = await knock(port, `${'0'.repeat(key.length)}\n{"tool":"look_at_project"}\n`);
  check('without the key nobody gets an answer', website === '' && guess === '', [website, guess]);

  await sleep(1500);
  const look = await call('look_at_project');
  check('it goes to Handouts from the start screen, and sees the open project', look.ok?.pages.length > 0, look);
  const answers = await Promise.all(tools.map(({ name }) => call(name, name === 'make_page' ? { paper: 'none' } : {})));
  check('every tool on the list is there', !answers.some(({ refused }) => refused?.includes('no tool')), answers.map(({ refused }) => refused));
  const words = 'Café “déjà vu” </script> \\ `${1}`\nline two';
  const made = await call('make_page', { name: 'From Claude', size: 'note', paper: 'Parchment', texts: [{ text: words, font: 'Georgia', size: 24, x: 60, y: 60, width: 440 }] });
  check('it makes a page, words and all', made.ok?.layers.some(({ text }) => text === words), made);
  const seen = await call('see_page');
  const picture = Buffer.from(seen.picture?.data ?? '', 'base64');
  check('it gets a picture of it', seen.picture?.mimeType === 'image/png' && picture.readUInt32BE(16) === 560, seen.ok);
  writeFileSync(path.join(HOME, 'seen.png'), picture);
  const saved = await call('export_pages');
  check('it saves the picture on this PC', saved.ok?.files.length === 1 && existsSync(saved.ok.files[0]) && saved.ok.files[0].startsWith(HOME), saved);
  check('a wrong request is refused in words', (await call('make_page', { name: 'x', paper: 'Tinfoil' })).refused?.includes('no paper'));
} catch (error) {
  check('the run went on to the end', false, error.stack);
}
app?.kill();
relay.kill();
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

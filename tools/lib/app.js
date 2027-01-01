/** app.js -- one request to the Scriptorium that is open, carried by `scriptorium.exe --mcp`. */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const exe = process.env.SCRIPTORIUM_EXE ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'target', 'release', 'scriptorium.exe');

/** @returns {Promise<{text?: string, picture?: Buffer, error?: string}>} */
export function callApp(name, wanted = {}) {
  return new Promise((resolve) => {
    const relay = spawn(exe, ['--mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const failed = (why) => resolve({ error: why });
    // Gone for a moment while a new one is built.
    relay.on('error', ({ message }) => failed(message));
    relay.on('exit', () => failed('It ended without an answer.'));
    relay.stdin.on('error', () => {});
    createInterface({ input: relay.stdout }).once('line', (line) => {
      const { result } = JSON.parse(line);
      const [{ text }, picture] = result.content;
      relay.stdin.end();
      resolve(result.isError ? { error: text } : { text, picture: picture && Buffer.from(picture.data, 'base64') });
    });
    relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: wanted } })}\n`);
  });
}

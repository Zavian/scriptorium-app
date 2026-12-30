/**
 * look.js -- look along in the Scriptorium that is open, from a terminal. The user turns
 * "Claude can look along" on first, under File and settings.
 *
 *   node tools/look.js                       what is on screen: look.png, and the rest as text
 *   node tools/look.js run "return terrain.field.areas.length;"
 *   node tools/look.js devtools Input.dispatchKeyEvent '{"type":"keyDown","key":"z"}'
 *
 * SCRIPTORIUM_EXE says which .exe carries the message, LOOK_PNG where the picture goes.
 */

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const exe = process.env.SCRIPTORIUM_EXE ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'target', 'release', 'scriptorium.exe');
const [what, first, second] = process.argv.slice(2);
const call = what === 'run' ? { name: 'run_in_app', arguments: { code: first } }
  : what === 'devtools' ? { name: 'devtools', arguments: { method: first, params: JSON.parse(second ?? '{}') } }
    : { name: 'look_at_app', arguments: {} };
const relay = spawn(exe, ['--mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: call })}\n`);
createInterface({ input: relay.stdout }).once('line', (line) => {
  const { result } = JSON.parse(line);
  console.log(result.content[0].text);
  const picture = result.content[1]?.data;
  if (picture) {
    const file = path.resolve(process.env.LOOK_PNG ?? 'look.png');
    writeFileSync(file, Buffer.from(picture, 'base64'));
    console.log(file);
  }
  relay.stdin.end();
  process.exitCode = result.isError ? 1 : 0;
});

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

import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { callApp } from './lib/app.js';

const [what, first, second] = process.argv.slice(2);
const { text, picture, error } = await (what === 'run' ? callApp('run_in_app', { code: first })
  : what === 'devtools' ? callApp('devtools', { method: first, params: JSON.parse(second ?? '{}') })
    : callApp('look_at_app'));
console.log(error ?? text);
if (picture) {
  const file = path.resolve(process.env.LOOK_PNG ?? 'look.png');
  writeFileSync(file, picture);
  console.log(file);
}
process.exitCode = error ? 1 : 0;

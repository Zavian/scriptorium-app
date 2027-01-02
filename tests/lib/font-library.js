/**
 * font-library.js -- a stand-in for the free font library, so a test needs no internet: two
 * fonts, each an ordinary one of this PC under a made-up name, so it is not one it has.
 */

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';

export const PORT = 5196;
/** What the server under test has to be started with. */
export const ENV = { SCRIPTORIUM_FONT_LIST: `http://127.0.0.1:${PORT}/list`, SCRIPTORIUM_FONT_FILES: `http://127.0.0.1:${PORT}/files` };

const FONTS = [
  { id: 'test-hand', family: 'Test Hand', weights: [400, 700], styles: ['normal'], defSubset: 'latin', category: 'handwriting', license: 'OFL-1.1', type: 'google', file: 'inkfree.ttf', called: ['Ink Free', 'InkFree', 'Test Ink', 'TestInk'] },
  { id: 'test-serif', family: 'Test Serif', weights: [900], styles: ['normal'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1', type: 'google', file: 'georgia.ttf', called: ['Georgia', 'Georgia', 'Testgia', 'Testgia'] },
  { id: 'test-broken', family: 'Test Broken', weights: [400], styles: ['normal'], defSubset: 'latin', category: 'display', license: 'OFL-1.1', type: 'other' },
  // As the real one marks them: by category.
  { id: 'test-icons', family: 'Test Icons', weights: [400], styles: ['normal'], defSubset: 'latin', category: 'icons', license: 'MIT', type: 'google' },
  // Our letters are not in its usual file, and it has no plain weight.
  { id: 'test-far', family: 'Test Far', weights: [50, 300, 700], styles: ['normal', 'italic'], subsets: ['korean', 'latin'], defSubset: 'korean', variable: true, category: 'sans-serif', license: 'OFL-1.1', type: 'google', file: 'georgia.ttf', called: ['Georgia', 'Georgia', 'Testgia', 'Testgia'] },
  // One that Windows has already.
  { id: 'georgia', family: 'Georgia', weights: [400], styles: ['normal'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1', type: 'google', file: 'georgia.ttf', called: ['Georgia', 'Georgia', 'Testgia', 'Testgia'] },
  { id: 'test-gone', family: 'Testgone', weights: [400], styles: ['normal'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1', type: 'other', gone: true },
  // Enough to scroll through, after the others.
  ...Array.from({ length: 80 }, (_, n) => ({ id: `zz-${n}`, family: `Zz ${String(n).padStart(2, '0')}`, weights: [400], styles: ['normal'], defSubset: 'latin', category: 'serif', license: 'OFL-1.1', type: 'google', file: 'georgia.ttf', called: ['Georgia', 'Georgia', 'Testgia', 'Testgia'] })),
];
/** As long as the real one takes to answer. */
const FAR_AWAY_MS = 80;

/** The file with its names written over by others of the same length, which is all it takes. */
function renamed({ file, called: [name, short, newName, newShort] }) {
  const bytes = readFileSync(`C:/Windows/Fonts/${file}`);
  for (const [from, to] of [[name, newName], [short, newShort]]) {
    for (const encode of [(text) => Buffer.from(text, 'latin1'), (text) => Buffer.from(text, 'utf16le').swap16()]) {
      for (let at = bytes.indexOf(encode(from)); at !== -1; at = bytes.indexOf(encode(from), at + 1)) encode(to).copy(bytes, at);
    }
  }
  return bytes;
}

/** The same font as the web has it, with every table as it was. */
function woff2(font) {
  const count = font.readUInt16BE(4);
  const seven = (n) => { const out = [n & 127]; while ((n = Math.floor(n / 128))) out.unshift((n & 127) | 128); return out; };
  const [list, data] = [[], []];
  for (let i = 0; i < count; i += 1) {
    const at = 12 + i * 16;
    const tag = font.toString('latin1', at, at + 4);
    const [from, length] = [font.readUInt32BE(at + 8), font.readUInt32BE(at + 12)];
    // 63: the tag is written out. Version 3 of glyf and loca is the plain one.
    list.push((['glyf', 'loca'].includes(tag) ? 192 : 0) | 63, ...Buffer.from(tag, 'latin1'), ...seven(length));
    data.push(font.subarray(from, from + length));
  }
  const packed = brotliCompressSync(Buffer.concat(data), { params: { 1: 4 } });
  const head = Buffer.alloc(48);
  head.write('wOF2', 0, 'latin1');
  font.copy(head, 4, 0, 4);
  head.writeUInt16BE(count, 12);
  head.writeUInt32BE(font.length, 16);
  head.writeUInt32BE(packed.length, 20);
  const all = Buffer.concat([head, Buffer.from(list), packed]);
  const whole = Buffer.concat([all, Buffer.alloc(-all.length & 3)]);
  whole.writeUInt32BE(whole.length, 8);
  return whole;
}

const made = new Map();
function fileOf(font) {
  if (!made.has(font.file)) made.set(font.file, woff2(renamed(font)));
  return made.get(font.file);
}

export function startFontLibrary() {
  const asked = [];
  const server = http.createServer((request, response) => {
    asked.push(request.url);
    response.setHeader('Access-Control-Allow-Origin', '*');
    if (request.url === '/list') return response.end(JSON.stringify(FONTS));
    const font = FONTS.find(({ id }) => request.url.startsWith(`/files/${id}@latest/`));
    // As in the real one, not every font has a .ttf.
    if (!font || font.gone || !request.url.endsWith('.woff2')) return response.writeHead(404).end();
    setTimeout(() => response.end(font.file ? fileOf(font) : '<html>not a font</html>'), FAR_AWAY_MS);
  });
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve({ asked, stop: () => server.close() })));
}

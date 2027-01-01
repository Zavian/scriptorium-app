/**
 * app.js -- what only the real app can do: take the work to another folder while it is open,
 * and put a new version in its own place. It opens a copy of a debug build, with a folder and
 * a stand-in for GitHub of its own, so nobody's work or app is touched.
 *
 *   cargo build -p scriptorium && node tests/app.js      APP_CACHE says where
 */

import { spawn } from 'node:child_process';
import { appEnv } from './lib/app-env.js';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { connectTo, sleep } from './lib/headless.js';

const BUILD = path.resolve(process.argv[2] ?? 'target/debug/scriptorium.exe');
const ROOT = path.resolve(process.env.APP_CACHE ?? '.cache', 'app-test');
const PORT = 9391;
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};

rmSync(ROOT, { recursive: true, force: true });
const [home, other, program] = ['home', 'my work', 'program'].map((name) => path.join(ROOT, name));
for (const folder of [home, other, program]) mkdirSync(folder, { recursive: true });
const exe = path.join(program, 'Scriptorium app.exe');
copyFileSync(BUILD, exe);

// The "new version" is the same program with a few bytes after its end, which Windows ignores.
const next = path.join(ROOT, 'next.exe');
copyFileSync(BUILD, next);
appendFileSync(next, 'the new one');
const bytes = readFileSync(next);
let digest = 'sha256:0000';
const server = createServer((request, response) => {
  const base = `http://127.0.0.1:${server.address().port}`;
  if (request.url === '/file/scriptorium.exe') return response.end(bytes);
  response.end(JSON.stringify([{ tag_name: 'v9.1.0', published_at: '2027-02-03T10:00:00Z', body: '- **Dragons** <img src=x onerror=alert(1)>\n- Smaller things', assets: [{ name: 'scriptorium.exe', size: bytes.length, digest, browser_download_url: `${base}/file/scriptorium.exe` }] }]));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));

const env = { ...appEnv(home, PORT), SCRIPTORIUM_UPDATES: `http://127.0.0.1:${server.address().port}` };
const app = spawn(exe, [], { env, stdio: 'inherit' });
let page = null;
let reopened = null;
const run = (code) => page.evaluate(`(async () => { ${code} })()`);
async function until(code) {
  for (let i = 0; i < 150; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(100);
  }
  return false;
}
const attach = async () => { page = await connectTo(PORT, 'scriptorium.localhost'); };
const shot = async (name) => writeFileSync(path.join(ROOT, `${name}.png`), await page.screenshot());
const press = (selector) => run(`document.querySelector('${selector}').click();`);

try {
  await attach();
  await until(`document.querySelectorAll('.start-card').length === 3`);
  check('it says there is a new version', await until(`document.getElementById('update-notice')?.checkVisibility()`));
  await shot('start');
  const tall = (where) => run(`return [...document.querySelectorAll('${where} .button')].filter((node) => { const range = document.createRange(); range.selectNodeContents(node.querySelector('span') ?? node); return node.checkVisibility() && new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1; }).map((node) => node.textContent);`);
  const wrapped = [];
  for (const [width, size] of [[1920, 1], [1500, 0.7], [1500, 1.4], [1000, 1], [1000, 1.4]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false });
    await run(`document.documentElement.style.setProperty('--ui-size', ${size});`);
    await sleep(100);
    for (const text of await tall('.start')) wrapped.push([width, size, text]);
    if (width === 1000) await shot(`start-${width}-${size}`);
  }
  await page.send('Emulation.clearDeviceMetricsOverride');
  await run(`document.documentElement.style.setProperty('--ui-size', 1);`);
  check('no button of the start screen breaks its words over two lines', wrapped.length === 0, wrapped);
  await press('#update-notice .is-main');
  await until(`document.querySelectorAll('.news').length > 1`);
  const news = await run(`return { first: document.querySelector('.news').innerText, pictures: document.querySelectorAll('.news img').length, own: document.querySelectorAll('.news').length, button: document.getElementById('news-install').textContent };`);
  check('with what is in it, as plain words, and what was in earlier ones', news.first.includes('9.1.0') && news.first.includes('3 February 2027') && news.first.includes('<img') && news.pictures === 0 && news.own >= 3 && news.button === 'Get 9.1.0', news);
  await shot('news');
  await press('#news-install');
  await until(`document.getElementById('news-install').textContent === 'Try again'`);
  check('a download that is not what GitHub says changes nothing', readFileSync(exe).equals(readFileSync(BUILD)) && readdirSync(program).length === 1, [readdirSync(program), await run(`return document.getElementById('news-say').textContent;`)]);
  await press('#news-window [aria-label=Close]');

  await run(`localStorage.setItem('mine', 'kept'); location.href = '/editor.html';`);
  await until('window.scriptorium?.booted && scriptorium.projects');
  await sleep(2500);
  const names = `const { projects } = await scriptorium.readProjectIndex(); return projects.map(({ id }) => id).join();`;
  const before = await run(names);
  await press('#menu-place');
  await until(`document.getElementById('place-path')`);
  check('it says where the work is', (await run(`return document.getElementById('place-path').textContent;`)) === home);
  await run(`for (const id of ['place-go', 'place-own']) document.getElementById(id).hidden = false;`);
  await sleep(100);
  check('nor one of that window', (await tall('#place-window')).length === 0);
  await shot('place');
  const inside = await run(`return (await fetch('/api/place/go', { method: 'POST', body: JSON.stringify({ folder: ${JSON.stringify(path.join(home, 'webview'))} }) })).status;`);
  check('it does not go into itself', inside === 400, inside);
  await run(`window.old = true; fetch('/api/place/go', { method: 'POST', body: JSON.stringify({ folder: ${JSON.stringify(other)} }) });`);
  await sleep(2500);
  page.leave();
  await attach();
  await until(`!window.old && document.querySelectorAll('.start-card').length === 3`);
  const moved = await run(`return { place: await (await fetch('/api/place')).json(), mine: localStorage.getItem('mine') };`);
  check('the window comes back on the other folder, and the app never stopped', moved.place.folder === other && !moved.place.problem && app.exitCode === null, moved);
  const wrote = await run(`const c = document.createElement('canvas'); c.width = c.height = 4; const png = await new Promise((done) => c.toBlob(done)); return (await fetch('/api/diorama/export?project=Castle&name=wall.png', { method: 'POST', body: png })).status;`);
  check('what is saved goes there too', wrote === 200 && moved.place.exports === path.join(other, 'exports') && existsSync(path.join(other, 'exports', 'Castle', 'wall.png')), [wrote, moved.place.exports]);
  await run(`location.href = '/editor.html';`);
  await until('window.scriptorium?.booted');
  check('with all of the work', before.length > 0 && (await run(names)) === before && moved.mine === 'kept', [before, moved]);
  check('and the old folder still has it too', existsSync(path.join(home, 'webview')));

  const look = (...what) => new Promise((done) => {
    const picture = path.join(ROOT, `look-${what.length}.png`);
    rmSync(picture, { force: true });
    let said = '';
    const relay = spawn(process.execPath, ['tools/look.js', ...what], { env: { ...env, SCRIPTORIUM_EXE: BUILD, LOOK_PNG: picture } });
    relay.stdout.on('data', (data) => (said += data));
    relay.on('close', (code) => done({ ok: code === 0, said, picture: existsSync(picture) && readFileSync(picture) }));
  });
  const shut = [await look(), await look('run', 'return 1;')];
  check('nobody looks along until it is turned on', shut.every(({ ok, said }) => !ok && said.includes('File and settings')), shut.map(({ said }) => said));
  await press('#claude-look');
  await until(`document.getElementById('claude-look').checked`);
  for (const [tool, state] of [['terrain', 'terrain'], ['diorama', 'diorama'], ['editor', 'scriptorium']]) {
    await run(`location.href = '/${tool}.html';`);
    await until(`location.pathname === '/${tool}.html' && window.${state}?.booted`);
    await run(`console.error('oh no', new Error('broken ${tool}')); setTimeout(() => { throw new Error('loose end'); });`);
    await sleep(300);
    const seen = await look();
    const { page: at, went_wrong: wrong } = seen.ok ? JSON.parse(seen.said.split('\n')[0]) : {};
    const ran = await look('run', `return [Object.keys(window.${state}).length > 3, await Promise.resolve(2)];`);
    check(`looking along works in ${tool}, with what went wrong`, at === `/${tool}.html` && seen.picture.length > 5000 && wrong.some(({ text }) => text.includes(`broken ${tool}`)) && wrong.some(({ text }) => text.includes('loose end')) && ran.said.trim() === '{"result":[true,2]}', [seen.said, ran.said]);
    if (tool === 'terrain') writeFileSync(path.join(ROOT, 'looked.png'), seen.picture);
  }
  const bad = await look('run', 'return nothing.here;');
  check('code that fails says why', !bad.ok && bad.said.includes('nothing is not defined'), bad.said);
  const turned = await look('devtools', 'Input.dispatchKeyEvent', '{"type":"keyDown","key":"a"}');
  check('and the developer tools answer', turned.ok, turned.said);

  digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  await press('#menu-news');
  await until(`document.getElementById('news-install')?.textContent.startsWith('Get')`);
  await press('#news-install');
  await until(`document.getElementById('news-install').textContent === 'Restart Scriptorium'`);
  check('the new version takes the place of the old one', readFileSync(exe).equals(bytes), await run(`return document.getElementById('news-say').textContent;`));
  await shot('installed');
  await run(`window.old = true; document.getElementById('news-install').click();`);
  await sleep(3000);
  page.leave();
  await attach();
  await until(`!window.old && document.querySelectorAll('.start-card').length === 3`);
  const again = await run(`return (await (await fetch('/api/place')).json()).folder;`);
  await sleep(500);
  check('it restarts as the new one, on the same work, and clears the old one away', again === other && app.exitCode !== null && readdirSync(program).join() === 'Scriptorium app.exe', [again, app.exitCode, readdirSync(program)]);

  await run(`localStorage.removeItem('scriptorium.look.handouts'); location.href = '/editor.html';`);
  await until('window.scriptorium?.booted');
  await until(`localStorage.getItem('scriptorium.look.handouts')`);
  const look1 = await run(`return localStorage.getItem('scriptorium.look.handouts');`);
  await run(`await scriptorium.autosave.saveNow(); fetch('/api/window/close', { method: 'POST' });`).catch(() => {});
  await sleep(2500);
  page.leave();
  reopened = spawn(exe, [], { env, stdio: 'inherit' });
  await attach();
  await until(`document.querySelectorAll('.start-card').length === 3`);
  const shownThere = await run(`return [localStorage.getItem('scriptorium.look.handouts') === ${JSON.stringify(look1)}, Boolean(document.querySelector('[data-tool=handouts] .start-look'))];`);
  check('closed while at work, it still has the picture of it', look1?.length > 1000 && shownThere.every(Boolean), shownThere);
} catch (error) {
  check('the run went on to the end', false, error.stack);
}
await run(`fetch('/api/window/close', { method: 'POST' });`).catch(() => {});
await sleep(500);
app.kill();
reopened?.kill();
server.close();
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

/**
 * handouts.js -- what is new in Handouts: characters, the fonts window and the free library,
 * papers, copies, pages and the export window, driven by real clicks in a real Chrome.
 *
 *   node tests/handouts.js          APP_ORIGIN and HANDOUTS_CACHE say where
 *
 * No internet: the free library is the stand-in of lib/font-library.js, so the server under
 * test has to be started with its two addresses (ENV there).
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launchHeadless, sleep } from './lib/headless.js';
import { startFontLibrary } from './lib/font-library.js';

const ORIGIN = process.env.APP_ORIGIN ?? 'http://127.0.0.1:5180';
const CACHE = process.env.HANDOUTS_CACHE ?? '.cache';
const SHOTS = path.join(CACHE, 'shots');
let passed = 0;
let failed = 0;
const check = (name, ok, detail) => {
  ok ? (passed += 1) : (failed += 1);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : ` -- ${JSON.stringify(detail)}`}`);
};
const section = (title) => console.log(`\n${title}`);

mkdirSync(SHOTS, { recursive: true });
rmSync(path.join(CACHE, `chrome-${process.pid}`), { recursive: true, force: true });
const library = await startFontLibrary();
const page = await launchHeadless({ url: `${ORIGIN}/editor.html?fresh=1`, port: 9353, profileDir: path.join(CACHE, `chrome-${process.pid}`), match: 'editor' });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
const run = (code) => page.evaluate(`(async () => {
  const app = window.scriptorium;
  const $ = (one) => document.querySelector(one);
  const all = (one) => [...document.querySelectorAll(one)];
  const layers = () => app.getScenes().find((s) => s.handout.id === app.store.activeHandoutId).resolved.layers;
  const role = (name) => layers().find((layer) => layer.role === name);
  ${code}
})()`);
async function until(code, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    if (await run(`return Boolean(${code});`).catch(() => false)) return true;
    await sleep(50);
  }
  return false;
}
/** A real click in the middle of something, which has to be the thing that is there. */
async function click(selector, { count = 1 } = {}) {
  await until(`$(${JSON.stringify(selector)})?.checkVisibility()`);
  const at = await run(`app.renderNow(); const node = $(${JSON.stringify(selector)}); if (!node) return null; node.scrollIntoView({ block: 'nearest' }); const r = node.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const there = document.elementFromPoint(x, y); return { x, y, free: node.contains(there) || there?.contains(node), over: there?.id || there?.className };`);
  if (!at?.free) throw new Error(`Cannot click ${selector}: ${JSON.stringify(at)}`);
  for (let n = 1; n <= count; n += 1) for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: n });
  await sleep(80);
}
const key = async (name, code, modifiers = 0) => {
  for (const type of ['rawKeyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers });
  await sleep(60);
};
const type = (text) => page.send('Input.insertText', { text });
const shot = async (name) => writeFileSync(path.join(SHOTS, name), await page.screenshot());
const select = (name) => run(`app.store.select([role('${name}').id]); app.renderNow(); return true;`);

try {
  check('the page starts', await until('app?.booted'));
  await run(`window.__wrong = []; addEventListener('error', (e) => __wrong.push(e.message)); addEventListener('unhandledrejection', (e) => __wrong.push(String(e.reason))); return true;`);

  section('1. characters');
  await select('title');
  await run(`app.store.setStyleOverride(app.store.activeHandoutId, [role('title').id], { size: 51, colour: '#1f3a8a', letterSpacing: 2 }, 'test'); app.renderNow(); return true;`);
  await click('#tab-characters');
  await click('#character-save');
  await until(`$('#choice-dialog-field')`);
  await type('Ser Aldric');
  await click('#choice-save');
  const saved = await run(`app.renderNow(); return { rows: all('.character').map((row) => row.innerText.replace(/\\s+/g, ' ')), on: all('.character.is-selected').length, about: $('#card-about').textContent, asks: $('#writer-question').checkVisibility() };`);
  check('saving a writing puts it in the list, and the text is by them', saved.rows.length === 1 && /Ser Aldric/.test(saved.rows[0]) && /blue ink/.test(saved.rows[0]) && saved.on === 1 && saved.about === 'Written by Ser Aldric' && !saved.asks, saved);
  await select('body');
  await click('.character');
  const used = await run(`const { style, text } = role('body'); return { size: style.size, colour: style.colour, spacing: style.letterSpacing, words: text.length };`);
  check('pressing them writes another text like that', used.size === 51 && used.colour === '#1f3a8a' && used.spacing === 2 && used.words > 20, used);
  await run(`app.store.undo(); return true;`);
  check('in one undo step', await run(`return role('body').style.size !== 51 && !role('body').style.writer;`));
  await run(`app.store.redo(); app.renderNow(); return true;`);

  await run(`const range = $('#text-size input[type=range]') ?? $('#text-size'); app.store.setStyleOverride(app.store.activeHandoutId, [role('body').id], { size: 30 }, 'test'); app.renderNow(); return true;`);
  const asked = await run(`return $('#writer-question').checkVisibility() && $('#writer-question').textContent;`);
  check('changing one of their texts asks who it is for', /size/.test(asked) && !/ink/.test(asked), asked);
  await shot('handouts-character.png');
  await click('#writer-own');
  check('"Only this text" keeps it and stops asking', await run(`app.renderNow(); return !$('#writer-question').checkVisibility() && role('body').style.size === 30 && role('title').style.size === 51;`));
  await run(`app.store.setStyleOverride(app.store.activeHandoutId, [role('title').id], { size: 44 }, 'test'); return true;`);
  await select('title');
  await click('#writer-everywhere');
  await sleep(100);
  const everywhere = await run(`app.renderNow(); return { title: role('title').style.size, body: role('body').style.size, asks: $('#writer-question').checkVisibility() };`);
  check('"everywhere" leaves alone the text that was changed on purpose', everywhere.title === 44 && everywhere.body === 30 && !everywhere.asks, everywhere);
  await select('signature');
  await click('.character');
  check('and they write that way from now on', await run(`return role('signature').style.size === 44;`));
  await run(`app.store.setStyleOverride(app.store.activeHandoutId, [role('signature').id], { size: 20 }, 'test'); return true;`);
  await select('signature');
  await click('#writer-everywhere');
  check('"everywhere" changes their other texts too', await run(`return role('title').style.size === 20 && role('body').style.size === 30;`));

  section('2. papers and copies');
  await run('app.store.clearSelection(); return true;');
  await click('#tool-paper');
  check('the paper window has every paper', await until(`all('#papers .paper-card').length >= 9 && all('#overlays .paper-card').length >= 9`));
  await click('#papers .paper-card:nth-child(2)');
  await until(`!app.paperPicker.isOpen`);
  const paper = await run(`const one = role('paper'); return { at: layers().indexOf(one), whole: one?.frame.w === app.store.activeHandout.size.width, selected: app.store.isSelected(one?.id) };`);
  check('a paper fills the page, under everything', paper.at === 0 && paper.whole, paper);
  await run('app.store.clearSelection(); return true;');
  await sleep(400);
  const passed = await run(`const { topLayerAt } = await import('/js/interact/hit-test.js'); return { ways: all('#page-papers button').map((one) => one.textContent), page: $('#page-colour').checkVisibility() };`);
  check('with a paper on it the page still has its colour, and a way to the paper', passed.page && passed.ways.length === 1, passed);
  await click('#page-papers button');
  check('which selects it', await run(`return app.store.isSelected(role('paper').id);`));
  const bare = await run(`const c = app.camera, { position: at, size } = app.store.activeHandout, box = document.getElementById('canvas').getBoundingClientRect(), p = c.worldToScreen(at.x + size.width / 2, at.y + size.height - 30); return { x: box.left + p.x, y: box.top + p.y };`);
  for (const kind of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type: kind, ...bare, button: 'left', buttons: kind === 'mousePressed' ? 1 : 0, clickCount: 1 });
  await sleep(80);
  check('a click on the paper goes to the page', await run(`return app.store.selection.length === 0 && $('#page-colour').checkVisibility();`), bare);
  const lastTool = await run(`const at = $('#tool-page, #tool-new-page')?.getBoundingClientRect() ?? $('.tool-bar .tool:last-child').getBoundingClientRect(); return { x: at.x + at.width / 2, y: at.y + at.height / 2 };`);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...lastTool });
  const tip = await until(`$('.tooltip.is-on')`) && await run(`const node = $('.tooltip'), tool = $('.tool-bar .tool:last-child'), a = node.getBoundingClientRect(), b = tool.getBoundingClientRect(); return { words: node.firstChild.textContent, keys: [...node.querySelectorAll('kbd')].map((one) => one.textContent), windows: tool.hasAttribute('title'), over: a.bottom <= b.top && a.left >= 0 };`);
  check('pointing at a tool shows our own tooltip with its key, and Windows has none to show', tip?.words === 'New page' && tip.keys.join() === '6' && !tip.windows && tip.over, tip);
  await shot('handouts-tooltip.png');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 500 });
  await sleep(80);
  check('and it goes when the pointer does', await run(`return !$('.tooltip.is-on') && /New page/.test($('.tool-bar .tool:last-child').title);`));
  await click('#tool-paper');
  await until(`all('#overlays .paper-card').length`);
  await click('#tab-wear');
  await click('#overlays .paper-card:last-child');
  await until(`!app.paperPicker.isOpen`);
  const wear = await run(`const one = role('overlay'); return { on: one && layers().indexOf(one) > layers().indexOf(role('body')), small: one?.frame.w < app.store.activeHandout.size.width };`);
  check('wear goes on top, in a place of its own', wear.on && wear.small, wear);

  await run(`app.store.select([role('title').id, role('body').id]); app.renderNow(); return true;`);
  const before = await run(`return { ids: layers().map((l) => l.id), title: role('title').id, undo: app.store.undoLabel };`);
  await key('d', 68, 2);
  const copied = await run(`const now = layers(); const at = now.findIndex((l) => l.id === '${before.title}'); const copy = now[at + 1]; return { more: now.length - ${before.ids.length}, style: copy.style.size === now[at].style.size && copy.style.writer === now[at].style.writer, aside: copy.frame.x - now[at].frame.x, selected: app.store.selection.length, own: !app.store.selection.includes('${before.title}') };`);
  check('Ctrl+D copies what is selected, look and writer too, right over each one', copied.more === 2 && copied.style && copied.aside === 16 && copied.selected === 2 && copied.own, copied);
  await run('app.store.undo(); return true;');
  check('in one undo step', await run(`return layers().length === ${before.ids.length};`));

  section('3. pages');
  await click('#tab-pages');
  await until(`all('.page-row').length === 2`);
  await click('#page-add');
  check('a new page is made and gone to', await until(`all('.page-row').length === 3 && $('.page-row:last-child').classList.contains('is-selected')`));
  await click('.page-row:first-child');
  check('pressing a page goes to it', await run(`return app.store.activeHandoutId === app.store.handouts[0].id;`));
  await click('.page-row:first-child .layer-name', { count: 2 });
  await until(`$('.page-row .inline-input')`);
  await type('The ransom');
  await key('Enter', 13);
  check('a double click renames it', await run(`return app.store.handouts[0].name === 'The ransom';`), await run(`return app.store.handouts.map((h) => h.name);`));
  await until(`$('.page-row:last-child .page-remove')`);
  await click('.page-row:last-child .page-remove');
  check('and a page can be thrown away', await until(`app.store.handouts.length === 2 && all('.page-row').length === 2`));
  await click('#tab-layers');

  section('3b. fonts right over the text settings');
  await select('title');
  await click('#tab-fonts');
  const spot = () => run(`const list = $('#side-writing').getBoundingClientRect(), card = $('#panel-inspector').getBoundingClientRect(); return { left: Math.abs(list.left - card.left), gap: card.top - list.bottom, high: list.height, size: $('#text-size').checkVisibility(), open: app.fontPanel.isOpen };`);
  const rest = await spot();
  check('the fonts stand right over the settings of the text', rest.left < 1 && rest.gap > 0 && rest.gap < 20 && rest.size, rest);
  await click('#text-font');
  await sleep(250);
  const tall = await spot();
  check('trying on fonts gives the list the whole height', tall.open && tall.high > rest.high * 1.3 && !tall.size, tall);
  await click('.font-row:not(.is-on)');
  await sleep(150);
  check('a click on a font leaves it open for the next one', (await spot()).open);
  await click('#text-font');
  await sleep(150);
  check('the same button closes it again', !(await spot()).open && (await spot()).size, await spot());
  const slow = await run(`
    const { fonts, pickOf } = await import('/js/ui/font-library.js'); const { fontReady, fontOfFace } = await import('/js/font-loader.js'); const { familyFor } = await import('/js/render/text-layout.js');
    const family = fonts().families.filter((one) => fontReady(fontOfFace(pickOf(one).faceId)) === null).at(-1);
    const real = FontFace.prototype.load; FontFace.prototype.load = function () { return new Promise((done) => setTimeout(done, 400)).then(() => real.call(this)); };
    const before = familyFor(role('title').style); const box = $('#font-search');
    app.store.setStyleOverride(app.store.activeHandoutId, [role('title').id], { fontFaceId: pickOf(family).faceId, fontFaceLabel: 'slow' }, 'test'); app.renderNow();
    const during = [familyFor(role('title').style), getComputedStyle($('.font-button-name')).fontFamily.replace(/"/g, '')];
    await new Promise((done) => setTimeout(done, 900)); app.renderNow(); FontFace.prototype.load = real;
    return { before, during, after: familyFor(role('title').style), id: pickOf(family).faceId };`);
  check('a slow font changes nothing until it is here, on the page or in the card', slow.during[0] === slow.before && slow.before.includes(slow.during[1]) && slow.after.includes(slow.id), slow);
  await run(`app.store.undo(); app.store.undo(); app.renderNow(); return true;`);

  section('4. the fonts window');
  await select('title');
  await click('#tab-fonts');
  await click('#fonts-all');
  await until(`all('.fonts-row').length > 5`);
  await run(`const box = $('#fonts-words'); box.value = 'Bring gold'; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  check('every font writes your own words', await run(`return all('.fonts-row').length > 5 && all('.fonts-row .fonts-sample').every((node) => node.textContent === 'Bring gold');`));
  await run(`const box = $('#fonts-search'); box.value = 'georgia'; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  const found = await run(`return all('.fonts-row strong').map((node) => node.textContent);`);
  check('the search finds a font', found.length > 0 && found.every((name) => /georgia/i.test(name)), found);
  const facts = (id) => run(`return $('.fonts-row[data-font="${id}"] .fonts-facts .note').textContent;`);
  check('a card says how many styles there are, and where the font is from', /^\d+ styles? · (Variable · )?(Windows|Installed by you)$/.test(await facts('georgia')), await facts('georgia'));
  await click('.fonts-row');
  await click('.fonts-use');
  check('"Use it" sets the text in it and goes back', await until(`!app.fontsWindow.isOpen && /georgia/i.test(role('title').style.fontFaceLabel)`));

  section('5. fonts from the free library');
  await run(`app.fontsWindow.open({ more: true }); const box = $('#fonts-search'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  await until(`$('.fonts-row[data-font=test-hand]')`);
  const offered = await run(`return all('.fonts-row').map((row) => row.dataset.font);`);
  check('it lists the fonts, and no sets of icons', offered.includes('test-hand') && offered.includes('test-serif') && !offered.includes('test-icons'), offered);
  const chosen = () => run(`return $('#fonts-place .is-on').textContent;`);
  check('"Get more fonts" starts at Google Fonts, without the others', await chosen() === 'Google Fonts' && !offered.includes('test-gone'), offered);
  const about = [await facts('test-hand'), await facts('test-serif'), await facts('test-far')];
  check('their cards say kind, styles and where they are from', about.join('|') === 'Handwritten · 2 styles · Google Fonts|Serif · 1 style · Google Fonts|Sans · 6 styles · Variable · Google Fonts', about);
  const saves = await run(`return ['test-far', 'test-serif'].map((id) => $('.fonts-row[data-font=' + id + '] .fonts-add').title);`);
  check('the button says what is saved', /^Saves 4 of its 6 styles, regular and bold, on this PC/.test(saves[0]) && /^Saves it on this PC/.test(saves[1]), saves);
  check('a font without our letters in its usual file is shown in the one that has them', await until(`$('.fonts-row[data-font=test-far] .fonts-sample').style.fontFamily`) && library.asked.includes('/files/test-far@latest/latin-300-normal.woff2') && !library.asked.some((url) => url.includes('korean')), library.asked.filter((url) => url.includes('far')));
  check('one that is on the PC already is not offered', await run(`const card = $('.fonts-row[data-font=georgia]'); return card.querySelector('.fonts-here').textContent === 'On this PC' && !card.querySelector('.fonts-add');`));
  const spots = await run(`return all('.fonts-row').slice(0, 3).map((node) => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.right]; });`);
  check('the cards stand two next to each other', spots[0][1] === spots[1][1] && spots[1][0] > spots[0][2] && spots[2][0] === spots[0][0] && spots[2][1] > spots[0][1], spots);
  const here = () => run(`return $('.fonts-row.is-here')?.closest('.fonts-slot').dataset.index ?? null;`);
  const walk = [];
  await run(`$('.fonts-list').focus(); return true;`);
  for (const [name, code] of [['ArrowDown', 40], ['ArrowDown', 40], ['ArrowRight', 39], ['ArrowUp', 38], ['ArrowLeft', 37]]) {
    await key(name, code);
    walk.push(await here());
  }
  check('the arrow keys go over the cards as they stand', walk.join() === '0,2,3,1,0', walk);
  await run(`$('#fonts-search').focus(); return true;`);
  await key('ArrowRight', 39);
  check('left and right stay with the words while you type', await here() === '0', await here());
  await click('.shelf[data-shelf=handwriting]');
  check('a kind of Google Fonts is a shelf', await run(`return all('.fonts-row').map((row) => row.dataset.font).join();`) === 'test-hand');
  await click('.fonts-row[data-font=test-hand] .fonts-keep');
  const starred = await run(`return { star: $('.fonts-keep').classList.contains('is-on'), kept: all('.fonts-kept .block .name').map((node) => node.textContent), use: all('.fonts-kept .button').length, count: $('.shelf[data-shelf=favourites] .shelf-count').textContent };`);
  check('the star keeps a free font next to the others, before it is added', starred.star && starred.kept.join() === 'Test Hand' && starred.use === 0 && starred.count === '1', starred);
  await click('#fonts-place .chip[data-value=pc]');
  check('it stays there next to the fonts of this PC', await run(`return all('.fonts-kept .block .name').map((node) => node.textContent).join();`) === 'Test Hand');
  await click('#fonts-place .chip[data-value=google]');
  await click('.fonts-row[data-font=test-hand] .fonts-keep');
  check('and lets it go', await run(`return all('.fonts-kept .block').length === 0 && !$('.fonts-keep').classList.contains('is-on');`));
  await click('.shelf[data-shelf=all]');
  const line = () => run(`const box = $('.fonts-list').getBoundingClientRect(); const first = all('.fonts-slot').filter((node) => node.getBoundingClientRect().bottom > box.top + 2).sort((a, b) => a.dataset.index - b.dataset.index)[0]; return { first: Number(first.dataset.index), wide: all('.fonts-slot').filter((node) => node.style.top === first.style.top).length };`);
  await run(`$('.fonts-list').scrollTop = 1500; return true;`);
  await sleep(150);
  const wide = await line();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 950, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
  const narrow = await line();
  check('a small window has one next to the other less, and stays where you were', wide.wide === 2 && narrow.wide === 1 && Math.abs(narrow.first - wide.first) <= 1, { wide, narrow });
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await run(`const box = $('#fonts-search'); box.value = 'no such font'; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  const sized = await run(`const range = $('#fonts-size'); const before = range.value; const set = (to) => { range.value = to; range.dispatchEvent(new Event('input', { bubbles: true })); return $('#fonts-size-number').value; }; const says = set(60); set(before); return says;`);
  check('the number of the size follows its slider', sized === '60', sized);
  check('finding nothing says so', await run(`return $('.fonts-none').textContent === 'No font here has that name' && all('.fonts-row').length === 0;`));
  await run(`const box = $('#fonts-search'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  const press = (id) => click(`.fonts-row[data-font=${id}] .fonts-add`);
  const look = (id) => run(`const node = $('.fonts-row[data-font=${id}] .fonts-add'); return { status: node.dataset.status, text: node.textContent.trim(), colour: getComputedStyle(node).backgroundColor, turns: getComputedStyle(node.querySelector('svg')).animationName, width: node.offsetWidth };`);
  const is = (id, status) => until(`$('.fonts-row[data-font=${id}] .fonts-add').dataset.status === '${status}'`);
  // Left by a run that stopped halfway.
  if ((await look('test-hand')).status === 'done') { await press('test-hand'); await is('test-hand', 'idle'); }
  const idle = await look('test-hand');
  await run(`window.seen = []; const node = $('.fonts-row[data-font=test-hand] .fonts-add'); new MutationObserver(() => seen.push([node.dataset.status, node.textContent.trim(), getComputedStyle(node.querySelector('svg')).animationName])).observe(node, { attributes: true, attributeFilter: ['class'] }); window.sameButton = node; return true;`);
  const { send } = page;
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] }); // the spinner is one of the things that stand still without it
  await press('test-hand');
  check('adding one saves it, and its button says so', await is('test-hand', 'done') && (await look('test-hand')).text === 'Added', await look('test-hand'));
  const busy = await run(`return { seen, same: sameButton === $('.fonts-row[data-font=test-hand] .fonts-add') };`);
  check('it turned while it was busy, and stayed the same button', busy.same && busy.seen[0]?.join() === 'busy,Adding,turn', busy);
  await send('Emulation.setEmulatedMedia', { features: [] });
  await run('await new Promise((done) => setTimeout(done, 500));');
  const done = await look('test-hand');
  check('it is green, and as wide as before', done.colour === 'rgb(143, 214, 148)' && done.width === idle.width, { idle, done });
  await shot('handouts-more-fonts.png');
  const faces = await fetch(`${ORIGIN}/api/fonts`).then((reply) => reply.json()).then(({ families }) => families.flatMap((family) => family.faces.map((face) => ({ family: family.id, name: family.name, id: face.id, source: face.file.source }))).filter(({ source }) => source === 'added'));
  check('it is one of the fonts of this PC now', faces.length > 0, faces);
  const works = faces.length && await run(`const face = new FontFace('added-test', "url('/api/fonts/file/${faces[0]?.id}')"); return face.load().then(() => true, (e) => String(e));`);
  check('and its file can be read', works === true, works);
  const ride = (by) => run(`const box = $('.fonts-list'); const { top, bottom } = box.getBoundingClientRect(); let seen = 0; let bare = 0; for (let i = 0; i < 90; i += 1) { box.scrollTop += ${by}; await new Promise((done) => requestAnimationFrame(() => setTimeout(done))); for (const node of all('.fonts-sample')) { const r = node.getBoundingClientRect(); if (r.bottom <= top || r.top >= bottom || node.classList.contains('is-broken')) continue; seen += 1; if (!node.style.fontFamily) bare += 1; } } return { seen, bare };`);
  await until(`all('.fonts-row').length > 5`);
  await run('await new Promise((done) => setTimeout(done, 600));');
  const [there, back] = [await ride(25), await ride(-25)];
  check('scrolling, every font is there before its row is', there.seen > 300 && there.bare === 0, there);
  check('and still there on the way back', back.seen > 300 && back.bare === 0, back);
  await click('#fonts-place .chip[data-value=other]');
  check('the ones that are not from Google are a place of their own', await until(`$('.fonts-row[data-font=test-gone]')`) && await run(`return !$('.fonts-row[data-font=test-hand]');`) && await facts('test-gone') === 'Serif · 1 style · Fontsource');
  await press('test-broken');
  await press('test-gone');
  check('a file that is no font is not kept, and neither is one that is not there', await is('test-broken', 'failed') && await is('test-gone', 'failed') && (await look('test-gone')).text === 'Try again', await look('test-gone'));
  const problems = await run(`return all('.fonts-problems .problem').map((node) => ({ says: node.innerText, size: parseFloat(getComputedStyle(node).fontSize), body: parseFloat(getComputedStyle(document.body).fontSize), seen: node.checkVisibility() && node.getBoundingClientRect().right <= innerWidth }));`);
  check('the whole error is at the right, larger than the rest', problems.length === 2 && problems.every(({ size, body, seen }) => size > body && seen) && /Testgone could not be added/.test(problems[0].says), problems);
  await run('await new Promise((done) => setTimeout(done, 500));');
  await shot('handouts-font-errors.png');
  await press('test-gone');
  check('trying again does not say the same error twice', await sleep(400).then(() => is('test-gone', 'failed')) && await run(`return all('.problem').length === 2;`));
  await click('.problem .small-button');
  check('closing an error puts its button back', await is('test-gone', 'idle') && await run(`return all('.problem').length === 1;`));
  await click('#fonts-place .chip[data-value=pc]');
  await run(`const box = $('#fonts-search'); box.value = 'test ink'; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  check('an added one is on this PC, and says where it came from', /· Added here$/.test(await facts('test ink')), await facts('test ink'));
  await run(`const box = $('#fonts-search'); box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); return true;`);
  await click('#fonts-place .chip[data-value=google]');
  // In its file it is called Test Ink.
  const star = () => run(`return { on: $('.fonts-row[data-font=test-hand] .fonts-keep').classList.contains('is-on'), kept: all('.fonts-kept .block .name').map((node) => node.textContent).join(), ids: app.prefs().favouriteFamilies.join() };`);
  await press('test-hand');
  await is('test-hand', 'idle');
  await click('.fonts-row[data-font=test-hand] .fonts-keep');
  await press('test-hand');
  await is('test-hand', 'done');
  const moved = await star();
  check('a star stays when the font is added, also under another name', moved.on && moved.kept === 'Test Ink' && moved.ids === 'test ink', moved);
  await press('test-hand');
  await is('test-hand', 'idle');
  const back2 = await star();
  check('and when it is taken off', back2.on && back2.kept === 'Test Hand' && back2.ids === 'test hand', back2);
  await click('.fonts-row[data-font=test-hand] .fonts-keep');
  await press('test-hand');
  await is('test-hand', 'done');
  await press('test-hand');
  check('it can be taken off again', await is('test-hand', 'idle'));
  const left = await fetch(`${ORIGIN}/api/fonts`).then((reply) => reply.json()).then(({ families }) => families.flatMap((family) => family.faces).filter(({ file }) => file.source === 'added').length);
  check('and then it is gone', left === 0, left);
  await click('#fonts-close');

  section('6. the export window');
  await page.send('Page.setDownloadBehavior', { behavior: 'deny' });
  await click('#tool-export');
  const first = await run(`return { go: $('#export-go').innerText.trim(), size: $('#export-size').textContent, ticked: all('.export-page.is-chosen').length };`);
  check('it starts with the page you are on, at 2x', first.go === 'Save 1 picture' && first.size === '1632 by 2112 pixels' && first.ticked === 1, first);
  await click('#export-all');
  await click('#export-scale button:nth-child(4)');
  const then = await run(`return { go: $('#export-go').innerText.trim(), size: $('#export-size').textContent, all: $('#export-all').innerText.trim() };`);
  check('all pages, larger', then.go === 'Save 2 pictures' && then.size === '3264 by 4224 pixels' && then.all === 'Tick none', then);
  await click('#export-all');
  check('with nothing ticked there is nothing to save', await run(`return $('#export-go').disabled;`));
  await key('Escape', 27);
  check('Escape closes it, and the text is still selected', await run(`return !app.exportDialog.isOpen && app.store.selection.length === 1;`));

  section('6b. to the table and to zaes.dev');
  // Neither TTS nor zaes.dev is asked for anything here: what the app sends them is what is checked.
  await run(`const real = window.fetch; window.asked = []; window.realFetch = real; window.key = false;
    const say = (status, body) => new Response(JSON.stringify(body), { status });
    window.fetch = async (url, options = {}) => { const to = String(url);
      if (to === '/api/zaes/key') { window.key = JSON.parse(options.body).key !== ''; return say(200, { ok: true, configured: window.key }); }
      if (to.startsWith('/api/diorama/zaes-upload')) { if (options.method !== 'POST') return say(200, { configured: window.key }); asked.push(to); return say(200, { ok: true, url: 'https://upload.zaes.dev/i/' + asked.length + '.webp' }); }
      if (to === '/api/tts/pages') { asked.push(JSON.parse(options.body)); return say(200, { ok: true, heard: true, replaced: false }); }
      return real(url, options); };`);
  await click('#tool-send');
  await shot('handouts-send-menu.png');
  await run(`window.choose = (id) => document.querySelector('[data-item=' + id + ']').dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); choose('send-zaes');`);
  check('zaes.dev without a key asks for the key first', await until(`$('#zaes-key')`) && await run(`return asked.length === 0;`));
  await key('Escape', 27);
  await click('#tool-send');
  await run(`choose('send-here');`);
  const alone = await until(`$('#tool-send').dataset.status === 'done'`) && await run(`return { page: asked.at(-1).pages, project: asked.at(-1).project, said: $('#status-line').textContent };`);
  check('Send to TTS sends the page you are on as a file, and says only you see it', alone?.page?.length === 1 && /^[\w. -]+\.png$/.test(alone.page[0].file) && Math.abs(alone.page[0].wide - 816 / 1056) < 0.001 && /Only you see it/.test(alone.said), alone);
  await click('#tool-export');
  await until(`$('#export-key') && !$('#export-key').hidden`);
  check('without a key there is no upload, and a way to add one', await run(`return $('#export-upload').hidden && $('#export-key').checkVisibility();`));
  await click('#export-key');
  await until(`$('#zaes-key')`);
  await run(`$('#zaes-key').value = 'made-up'; $('#key-keep').click();`);
  await until(`/Kept/.test($('#key-say').textContent)`);
  await shot('handouts-key.png');
  check('the window for the key keeps it and empties the box', await run(`return $('#zaes-key').type === 'password' && $('#zaes-key').value === '' && !$('#key-forget').hidden;`));
  await key('Escape', 27);
  await click('#export-all');
  await click('#export-upload');
  const up = await until(`!$('#export-copy').hidden`) && await run(`return { asked: asked.filter((one) => typeof one === 'string'), copy: $('#export-copy').innerText.trim() };`);
  check('Upload puts up every ticked page, each at a place of its own', up?.asked.length === 2 && new Set(up.asked).size === 2 && up.asked.every((one) => /-handouts&/.test(one)) && up.copy === 'Copy 2 links', up);
  await click('#export-send');
  await run(`choose('send-zaes');`);
  const both = await until(`$('#export-send').dataset.status === 'done'`) && await run(`return { pages: asked.at(-1).pages, uploads: asked.filter((one) => typeof one === 'string').length, said: $('#export-say').textContent };`);
  check('by zaes.dev TTS gets links, nothing is uploaded twice, and it says players see them', both?.pages.length === 2 && both.pages.every((one) => one.url.startsWith('https://')) && both.uploads === 2 && /your players see them too/.test(both.said), both);
  await shot('handouts-export-send.png');
  await key('Escape', 27);
  await run(`window.fetch = window.realFetch; for (const one of Object.keys(localStorage)) if (/zaes/.test(one)) localStorage.removeItem(one);`);

  section('7. what Claude can ask for');
  {
  const ask = (tool, wanted = {}) => run(`return app.claude.run(${JSON.stringify(tool)}, ${JSON.stringify(wanted)});`);
  const look = (await ask('look_at_project')).ok;
  check('it sees the pages, the papers and the sizes', look?.pages.length > 0 && look.papers.length === 9 && look.wear.length === 9 && look.page_sizes.length > 3 && look.pages[0].layers.every((layer) => layer.id && layer.width > 0), look);
  const serif = (await ask('find_fonts', { words: 'geor' })).ok;
  check('it finds a font by part of its name', serif?.fonts.some(({ name }) => name === 'Georgia'), serif);
  const hand = (await ask('save_character', { name: 'Mira the scribe', font: 'Georgia', size: 26, ink: '#1f3a8a' })).ok;
  check('it saves a character', hand?.saved === 'Mira the scribe' && (await run(`return app.claude.run('look_at_project').then(({ ok }) => ok.characters.some(({ name, ink }) => name === 'Mira the scribe' && ink === '#1f3a8a'));`)), hand);
  const count = () => run('return { pages: app.store.handouts.length, undo: app.store.undoLabel, open: app.store.inTransaction };');
  const before = await count();
  for (const [what, wanted, words] of [
    ['a font this PC does not have', { name: 'x', texts: [{ text: 'a', font: 'Nope Sans' }] }, 'not on this PC'],
    ['a paper there is not', { name: 'x', paper: 'Tinfoil' }, 'no paper'],
    ['a colour that is none', { name: 'x', texts: [{ text: 'a', ink: 'blurple' }] }, 'not a colour'],
    ['a size that is no number', { name: 'x', texts: [{ text: 'a', size: 'big' }] }, 'size has to be'],
  ]) {
    const { error } = await ask('make_page', wanted);
    check(`${what} is refused in words`, error?.includes(words), error);
  }
  const still = await count();
  check('and a refusal leaves no trace', still.pages === before.pages && still.undo === before.undo && !still.open, [before, still]);
  const made = (await ask('make_page', { name: 'The ferryman', size: 'a5-portrait', paper: 'Parchment', wear: [look.wear.at(-1).name], texts: [
    { role: 'title', text: 'Paid in full', font: 'Georgia', font_style: 'Bold', size: 40, align: 'center' },
    { text: 'Two coins for the crossing.\nNone for the way back.', character: 'Mira the scribe', x: 60, y: 250, width: 420, rotation: -2 },
    { role: 'signature', text: 'the ferryman', character: 'Mira the scribe', size: 34 },
  ] })).ok;
  const [title, words, name] = ['title', 'body', 'signature'].map((what) => made?.layers.find((layer) => layer.role === what));
  check('it makes a page, on its paper, with its wear', made?.width === 559 && made.layers.length === 5 && made.layers.some(({ role: r, width }) => r === 'paper' && width === 559), made);
  check('the texts are written as asked', title?.font === 'Georgia Bold' && title.size === 40 && title.align === 'center' && words.ink === '#1f3a8a' && words.size === 26 && words.x === 60 && words.rotation === -2 && !words.text_needs_height && name.size === 34 && name.character === 'Mira the scribe', made?.layers);
  check('a text that differs from its character on purpose says so', await run(`return app.store.getHandout('${made.id}').styles['${name.id}'].writerOwn === true && app.store.getHandout('${made.id}').styles['${words.id}'].writerOwn === undefined;`));
  check('the user is shown the page, and told', await run(`app.renderNow(); return app.store.activeHandoutId === '${made.id}' && $('#status-line').textContent.includes('The ferryman');`));
  const seen = (await ask('see_page', { page: 'The ferryman' })).ok;
  const size = Buffer.from(seen?.picture ?? '', 'base64');
  check('it can look at the page', size.subarray(1, 4).toString() === 'PNG' && size.readUInt32BE(16) === 559 && size.readUInt32BE(20) === 794, seen?.page);
  writeFileSync(path.join(SHOTS, 'handouts-claude-page.png'), size);
  await shot('handouts-claude.png');
  const stain = made.layers.find(({ role: r }) => r === 'overlay');
  const changed = (await ask('change_page', { page: made.id, name: 'The ferryman, again', paper: 'Vellum', change_texts: [{ layer: words.id, text: 'Three coins now.' }], move_layers: [{ layer: stain.id, x: 10, y: 20 }], remove_layers: [title.id], add_texts: [{ role: 'note', text: 'burn this', x: 40, y: 700, width: 200 }] })).ok;
  const now = changed?.layers.find(({ id }) => id === words.id);
  check('it changes only what it is asked to', changed?.name === 'The ferryman, again' && now?.text === 'Three coins now.' && now.ink === '#1f3a8a' && now.x === 60 && !changed.layers.some(({ id }) => id === title.id) && changed.layers.filter(({ role: r }) => r === 'paper').length === 1 && changed.layers.find(({ id }) => id === stain.id).x === 10 && changed.layers.some(({ text }) => text === 'burn this'), changed);
  await key('z', 90, 2);
  const undone = (await ask('look_at_project')).ok.pages.find(({ id }) => id === made.id);
  check('Ctrl+Z takes the whole change back', undone?.name === 'The ferryman' && undone.layers.length === 5 && undone.layers.some(({ text }) => text === 'Paid in full'), undone);
  await run(`app.store.begin('a drag'); setTimeout(() => app.store.commit(), 400); return true;`);
  const waited = await ask('change_page', { page: made.id, background: '#ffffff' });
  check('it waits for the user to let go', waited.ok?.background === '#ffffff' && (await run('return app.store.undoLabel;')) === 'changed by Claude', waited);
  const saved2 = (await ask('export_pages', { pages: [made.id, made.id], scale: 1 })).ok;
  check('it saves pictures and says where', saved2?.files.length === 2 && saved2.files[0] !== saved2.files[1] && saved2.files.every((file) => existsSync(file) && readFileSync(file).readUInt32BE(16) === 559), saved2);
  await key('z', 90, 2);
  await key('z', 90, 2);
  const after = await count();
  check('and the page itself is one more Ctrl+Z', after.pages === before.pages, after);
  await run(`const { characters, removeCharacter } = await import('/js/handouts/characters.js'); await removeCharacter(characters().find(({ name }) => name === 'Mira the scribe').id); return true;`);
  }

  section('8. it is all kept');
  await run('return app.autosave.saveNow();');
  await page.send('Page.navigate', { url: `${ORIGIN}/editor.html` });
  await sleep(300);
  await until('app?.booted');
  await select('title');
  await click('#tab-characters');
  const kept = await run(`return { people: all('.character .layer-name').map((node) => node.textContent), about: $('#card-about').textContent, name: app.store.handouts[0].name, font: role('title').style.fontFaceLabel };`);
  check('characters, who wrote what and the pages are there after a reload', kept.people.join() === 'Ser Aldric' && kept.about === 'Written by Ser Aldric' && kept.name === 'The ransom' && /georgia/i.test(kept.font), kept);
  await click('.character-remove');
  check('forgetting them leaves the letter as it was', await run(`app.renderNow(); return all('.character').length === 0 && /georgia/i.test(role('title').style.fontFaceLabel) && role('title').style.size === 20;`));
  const wrong = await run('return window.__wrong ?? [];');
  check('nothing went wrong on the page', !wrong.length, wrong);
} catch (error) {
  check('the run went on to the end', false, error.message);
  await shot('handouts-stopped.png').catch(() => {});
} finally {
  page.close();
  library.stop();
}
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);

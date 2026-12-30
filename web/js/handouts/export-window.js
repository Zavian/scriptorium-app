/** export-window.js -- which pages, how big, and where to: a file, a link or the TTS table. Every page
 * becomes a picture of its own. */

import { zaesConfigured } from '../diorama/export/zaes-upload.js';
import { el } from '../ui/dom.js';
import { button, chips, createSync, modal, note, roundButton, setText, toggle } from '../ui/parts.js';
import { createSendButton } from '../ui/send-button.js';
import { openKeyWindow } from '../ui/zaes-key.js';
import { EXPORT_SCALES, ensureFontsReady } from '../export/render-artboard.js';
import { exportScenesToPng } from '../export/export-png.js';
import { pageThumb } from './page-thumb.js';
import { sendPages, uploadPages } from './share.js';

const THUMB_WIDTH = 160;

export function createExportWindow({ getScenes, getActiveId, getName }) {
  const settings = { scale: 2, transparent: false };
  let shown = null;

  function open() {
    if (shown) return;
    const sync = createSync();
    const { watch } = sync;
    const scenes = getScenes();
    const chosen = new Set([getActiveId()].filter(Boolean));
    const picked = () => scenes.filter(({ handout }) => chosen.has(handout.id));
    const what = (many) => (many === 1 ? '1 picture' : `${many} pictures`);
    let busy = false;
    let hasKey = false;
    let links = [];
    const say = note('Save puts them in your downloads folder', { id: 'export-say', role: 'status' });

    const page = (scene) => {
      const { id, name } = scene.handout;
      const box = el('input', { type: 'checkbox', class: 'tick', on: { change: () => {
        box.checked ? chosen.add(id) : chosen.delete(id);
        sync.update();
      } } });
      const node = el('label', { class: 'export-page', dataset: { handoutId: id } }, pageThumb(scene, THUMB_WIDTH), el('span', { class: 'export-page-name' }, box, el('span', { text: name })));
      watch(() => {
        box.checked = chosen.has(id);
        node.classList.toggle('is-chosen', box.checked);
      });
      return node;
    };
    const all = button({ id: 'export-all', text: '', onClick: () => {
      const every = chosen.size === scenes.length;
      chosen.clear();
      if (!every) for (const { handout } of scenes) chosen.add(handout.id);
      sync.update();
    } });
    all.append(el('span'));
    const size = note('', { id: 'export-size' });
    const go = button({ id: 'export-go', text: 'Save', icon: 'picture', main: true, big: true, onClick: save });
    watch(() => {
      setText(all, chosen.size === scenes.length ? 'Tick none' : `Tick all ${scenes.length}`);
      const { width, height } = (picked()[0] ?? scenes[0])?.handout.size ?? { width: 0, height: 0 };
      size.textContent = `${Math.round(width * settings.scale)} by ${Math.round(height * settings.scale)} pixels`;
      setText(go, busy ? 'Saving' : `Save ${what(chosen.size)}`);
      go.disabled = busy || chosen.size === 0;
    });
    const working = async (work) => {
      busy = true;
      sync.update();
      const result = await work().catch((error) => ({ ok: false, error: error.message }));
      busy = false;
      sync.update();
      return result;
    };
    const onPage = (at, name) => tell(`${at + 1} of ${chosen.size}: ${name}`);
    const send = createSendButton({ id: 'export-send', class: '', say: (...what) => tell(...what), send: (to) => working(() => sendPages(picked(), getName(), { ...settings, to, onPage })) });
    const upload = button({ id: 'export-upload', text: 'Upload', line: 'open', title: 'Puts the pictures on upload.zaes.dev and gives you a link to each', onClick: async () => {
      const result = await working(() => uploadPages(picked(), getName(), { ...settings, onPage }));
      if (!Array.isArray(result)) return tell(`Not uploaded: ${result.error}.`, true);
      links = result;
      tell(`Uploaded ${what(links.length)}`);
      sync.update();
    } });
    const copy = button({ id: 'export-copy', text: '', line: 'copy', onClick: () => navigator.clipboard.writeText(links.length === 1 ? links[0].url : links.map(({ title, url }) => `${title}: ${url}`).join('\n')).then(() => tell(links.length === 1 ? 'Copied the link' : 'Copied the links'), () => tell('Windows would not let it copy', true)) });
    copy.append(el('span'));
    const addKey = button({ id: 'export-key', text: 'Add your zaes.dev key', title: 'With it you can upload pages, and your players see what you send', onClick: () => openKeyWindow({ onChange: keyIs }) });
    const keyIs = (ready) => {
      hasKey = ready;
      sync.update();
    };
    watch(() => {
      for (const node of [send, upload]) node.disabled = busy || chosen.size === 0;
      upload.hidden = !hasKey;
      addKey.hidden = hasKey;
      copy.hidden = links.length === 0;
      setText(copy, links.length === 1 ? 'Copy the link' : `Copy ${links.length} links`);
    });
    const set = (key) => (value) => {
      settings[key] = key === 'scale' ? Number(value) : value;
      sync.update();
    };
    const tell = (text, bad = false) => {
      say.textContent = text;
      say.classList.toggle('is-failed', bad);
    };
    const missing = (fonts) => tell(`${fonts.map(({ label }) => label).join(', ')} could not be loaded, so another font takes its place.`, true);

    async function save() {
      busy = true;
      sync.update();
      try {
        const done = await exportScenesToPng(picked(), { ...settings, onProgress: ({ done: at, total, name }) => tell(`${at + 1} of ${total}: ${name}`) });
        tell(`Saved ${what(done.files.length)} in your downloads folder`);
        if (done.unavailableFonts.length) missing(done.unavailableFonts);
      } catch (error) {
        tell(`That did not work: ${error.message}`, true);
      }
      busy = false;
      sync.update();
    }

    shown = modal({ id: 'export-window', label: 'Which pages?', class: 'pages-window', canClose: () => !busy, onClose: () => (shown = null), inside: [
      el('div', { class: 'pages-side' },
        el('div', {}, el('h2', { text: 'Which pages?' }), note('Every page becomes its own picture')),
        el('div', { class: 'export-pages' }, scenes.map(page)),
        el('div', {}, all)),
      el('div', { class: 'pages-side' },
        el('div', { class: 'block' }, el('span', { class: 'name', text: 'How big' }), chips({ watch, id: 'export-scale', label: 'How big', items: EXPORT_SCALES.map((scale) => [scale, `${scale}×`]), read: () => settings.scale, write: set('scale') }), size),
        toggle({ watch, label: 'See-through background', id: 'export-transparent', title: 'Leaves the page colour out', read: () => settings.transparent, write: set('transparent') }),
        el('div', { class: 'pages-go' }, go, send, upload, copy, addKey, say)),
      roundButton({ line: 'close', label: 'Close', onClick: () => shown.close() }),
    ] });
    zaesConfigured().then(keyIs);
    ensureFontsReady(scenes).then(({ unavailable }) => shown && unavailable.length && missing(unavailable));
  }

  return {
    open,
    close: () => shown?.close(),
    get isOpen() { return Boolean(shown); },
    exportNow: exportScenesToPng,
    /** Only the page you are on, without asking which. */
    sendActive: (to) => sendPages(getScenes().filter(({ handout }) => handout.id === getActiveId()), getName(), { ...settings, to }),
  };
}

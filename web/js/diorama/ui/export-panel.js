/**
 * export-panel.js -- saving the layers: what each will be, where they go, and the button.
 *
 * EVERY PICTURE IS THE FILE. Each is drawn by the same `renderLayer` the export uses, before
 * anything is saved, because once this wrote a blank layer and once thirteen copies of one,
 * and both times every check passed. It is cut to its layer so a tower is not a speck; the
 * file itself is always the size of the map. When a layer is saved its picture is made again
 * from what was written.
 *
 * Where they go is decided by the server (export-destination.js), so its rules are not here.
 */

import { openKeyWindow } from '../../ui/zaes-key.js';
import { el } from '../../ui/dom.js';
import { drawn } from '../../ui/drawn.js';
import { block, body, button, createSync, modal, note, part, roundButton, setText, slider, smallButton, tile, toggle } from '../../ui/parts.js';
import { layerFileName } from '../export/layer-png.js';
import { uniqueName } from '../export/export-all.js';
import { describeNameProblem, safeSegment, writeStackToServer } from '../export/export-destination.js';
import { zaesConfigured, stackFor } from '../export/zaes-upload.js';
import { canvasToBlob } from '../../export/export-png.js';
import { explainer } from './shape-inspector.js';

/** The pictures, in pixels of the screen. */
const THUMB = 162;
/** How much of the map is left round a layer in its picture, as a part of its size. */
const CROP_CONTEXT = 1 / 6;
/** A tiny layer is not blown up further than this many map pixels across. */
const MIN_CROP = 160;

export function createExportPanel({
  getShapes, getSource, getProjectName, setProjectName, getDestination,
  onChangeRoot, onOpenFolder, onOpenModel, onExportOne, getSettings, setSettings, renderLayer, onRun,
}) {
  let phase = 'closed';
  let rows = [];
  let result = null;
  let shown = null;
  let sync = createSync();
  let zaesReady = false;
  let stackJson = null;
  let uploadNote = '';
  let run = 0;

  const busy = () => phase === 'running';
  const problem = () => (getDestination().available ? describeNameProblem(getProjectName()) : null);
  const count = (status) => rows.filter((row) => row.status === status).length;

  function open() {
    const source = getSource();
    if (phase !== 'closed' || !source) return;
    const used = new Set();
    rows = getShapes().map((shape) => ({ shape, name: uniqueName(layerFileName(source.name, shape), used), status: 'queued', detail: '', thumbnail: null }));
    result = null;
    stackJson = null;
    uploadNote = '';
    phase = 'ready';
    build();
    previewAll();
    zaesConfigured().then(keyIs);
  }

  /** One picture a frame: thirteen at once is a second and a half of a frozen window. */
  function previewAll() {
    run += 1;
    const mine = run;
    let i = 0;
    const step = () => {
      if (phase !== 'ready' || mine !== run || i >= rows.length) return;
      const row = rows[i];
      i += 1;
      try {
        row.thumbnail = thumbnailOf(renderLayer(row.shape), row.shape);
      } catch (error) {
        row.detail = `No picture: ${error.message}`;
      }
      sync.update();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const close = () => shown?.close() ?? false;

  async function save() {
    if (busy() || problem()) return;
    phase = 'running';
    uploadNote = '';
    for (const row of rows) Object.assign(row, { status: 'queued', detail: '' });
    sync.update();
    result = await onRun();
    phase = 'done';
    sync.update();
  }

  function keyIs(ready) {
    zaesReady = ready;
    if (phase !== 'closed') sync.update();
  }

  async function uploadAll() {
    const source = getSource();
    if (busy() || !source) return;
    const before = phase;
    phase = 'running';
    stackJson = null;
    uploadNote = '';
    for (const row of rows) Object.assign(row, { status: 'queued', detail: '' });
    sync.update();
    const outcome = await stackFor({
      source,
      units: rows.map((row) => row.shape),
      render: renderLayer,
      fileName: (unit) => rows.find((row) => row.shape === unit)?.name ?? 'layer.png',
      toBlob: canvasToBlob,
      onLayer: (index, event) => {
        rows[index].status = event.status;
        rows[index].detail = event.status === 'failed' ? event.error : event.reused ? 'Unchanged' : '';
        sync.update();
      },
    });
    if (outcome.stack) {
      stackJson = JSON.stringify(outcome.stack, null, 2);
      uploadNote = outcome.uploaded === 0 ? 'Nothing had changed, so nothing was uploaded. Copy for TTS is ready.' : `Uploaded ${outcome.uploaded}, kept ${outcome.reused}. Copy for TTS is ready.`;
    } else uploadNote = `${outcome.failed} did not upload. Press Upload to try again.`;
    phase = before === 'done' ? 'done' : 'ready';
    sync.update();
  }

  function reportLayer(event) {
    const row = rows.find((entry) => entry.name === event.name) ?? rows[event.index];
    if (!row) return;
    if (event.phase === 'rendered') Object.assign(row, { status: 'writing', thumbnail: thumbnailOf(event.canvas, row.shape) });
    else if (event.phase === 'written') Object.assign(row, { status: 'written', detail: formatBytes(event.bytes) });
    else if (event.phase === 'failed') Object.assign(row, { status: 'failed', detail: event.error ?? 'Failed' });
    sync.update();
  }

  function thumbnailOf(canvas, shape) {
    if (!canvas) return null;
    const crop = cropFor(canvas, shape);
    const size = Math.round(THUMB * (window.devicePixelRatio || 1));
    const thumb = el('canvas', { width: size, height: size });
    const ctx = thumb.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, size, size);
    return thumb;
  }

  function cropFor(canvas, shape) {
    const whole = { x: 0, y: 0, width: canvas.width, height: canvas.height };
    const points = shape?.points;
    if (!points || points.length < 3) return whole;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of points) {
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return whole;

    const side = Math.min(
      Math.max(MIN_CROP, Math.max(maxX - minX, maxY - minY) * (1 + CROP_CONTEXT * 2)),
      Math.max(canvas.width, canvas.height),
    );
    const centreX = (minX + maxX) / 2;
    const centreY = (minY + maxY) / 2;
    const clamp = (value, limit) => Math.max(0, Math.min(Math.max(0, limit - side), value));
    return {
      x: clamp(centreX - side / 2, canvas.width),
      y: clamp(centreY - side / 2, canvas.height),
      width: side,
      height: side,
    };
  }

  function build() {
    sync = createSync();
    const { watch } = sync;
    const again = (patch) => {
      setSettings(patch);
      previewAll();
    };

    const cards = rows.map((row, i) => {
      const picture = el('div', { class: 'export-thumb', id: `export-thumb-${i}` });
      const state = el('span', { class: 'export-row-detail' });
      const card = el('div', { class: 'export-row' }, picture,
        smallButton({ line: 'down', label: `Save only ${row.shape.name}`, onClick: () => onExportOne(row.shape.sourceShapeId ?? row.shape.id) }),
        el('span', { class: 'export-row-name', text: row.shape.name, title: row.name }),
        el('span', { class: 'export-row-height', text: String(Number(row.shape.height.toFixed(2))) }), state);
      watch(() => {
        if (picture.firstChild !== row.thumbnail) picture.replaceChildren(...[row.thumbnail].filter(Boolean));
        card.dataset.status = row.status;
        state.textContent = row.detail || { writing: 'Saving…', uploading: 'Uploading…', uploaded: 'Uploaded' }[row.status] || '';
        state.classList.toggle('is-problem', row.status === 'failed');
      });
      return card;
    });

    const heading = el('h2', { class: 'title' });
    const summary = note('', { id: 'export-summary', role: 'status' });
    watch(() => {
      heading.textContent = phase === 'done' ? 'Saved' : 'Ready for the table';
      summary.textContent = summaryText({ phase, rows, result });
    });

    const name = el('input', { type: 'text', class: 'box', id: 'export-project', 'aria-label': 'Folder for this map', value: getProjectName(), spellcheck: false, on: { input: () => { setProjectName(name.value); sync.update(); } } });
    const where = el('p', { class: 'export-where', id: 'export-destination' });
    watch(() => {
      const wrong = problem();
      where.classList.toggle('is-problem', Boolean(wrong));
      where.textContent = wrong ?? destinationSummary(getDestination(), getProjectName());
      name.disabled = busy();
    });
    const change = button({ id: 'export-change-root', text: 'Change', title: 'Choose the folder all projects go in', onClick: () => onChangeRoot() });
    const show = button({ id: 'export-open-folder', text: 'Show folder', onClick: () => onOpenFolder() });
    const back = button({ id: 'export-default-root', text: 'Back to the usual folder', onClick: () => onChangeRoot(null) });
    watch(() => {
      for (const node of [change, show, back]) node.disabled = busy();
      back.hidden = getDestination().isDefault !== false;
    });

    const help = explainer({ watch, first: 'export-bleed', read: (id) => (id === 'export-bleed' ? getSettings().bleed : getSettings().sampleInset) });
    const fine = (label, id, key) => help.on(slider({ watch, label, id, min: 0, max: 40, unit: 'px', read: () => getSettings()[key], write: (value) => setSettings({ [key]: value }), done: previewAll }), id);

    const saveButton = button({ id: 'export-run', main: true, big: true, icon: 'layer', text: ' ', onClick: save });
    const bar = el('div', { class: 'export-progress' }, el('i'));
    const upload = button({ id: 'export-zaes-upload', text: 'Upload', title: 'Puts the pictures on upload.zaes.dev, for the Diorama Stacker in TTS', onClick: uploadAll });
    const copy = button({ id: 'export-copy-stack', text: 'Copy for TTS', title: 'Paste it in the Diorama Stacker in TTS', onClick: () => copyStack(copy) });
    const keep = button({ id: 'export-save-stack', text: 'Save it beside the layers', onClick: async () => {
      const written = await writeStackToServer({ project: getProjectName(), fileName: `${getProjectName()}.stack.json`, json: stackJson });
      setText(keep, written.ok ? 'Saved' : 'Not saved');
      keep.title = written.ok ? written.path : written.error;
    } });
    const json = el('textarea', { id: 'export-stack-json', readOnly: true, hidden: true });
    const uploaded = note('', { id: 'export-zaes-note' });
    watch(() => {
      setText(saveButton, busy() ? 'Saving…' : `Save ${rows.length} layer${rows.length === 1 ? '' : 's'}${phase === 'done' ? ' again' : ''}`);
      saveButton.disabled = busy() || !rows.length || Boolean(problem());
      const ready = rows.length - count('queued') - count('writing') - count('uploading');
      bar.hidden = !busy();
      bar.firstChild.style.width = `${(ready / Math.max(1, rows.length)) * 100}%`;
      upload.disabled = busy() || !rows.length;
      copy.disabled = !stackJson;
      keep.hidden = !stackJson || !getDestination().available || safeSegment(getProjectName()) === null;
      json.value = stackJson ?? '';
      uploaded.textContent = uploadNote || 'Copy for TTS works once they are uploaded.';
      uploaded.classList.toggle('is-problem', Boolean(uploadNote) && !stackJson);
    });

    shown = modal({
      id: 'export-overlay', label: 'Save the layers', width: '97.5rem', class: 'export-window',
      canClose: () => !busy(),
      onClose: () => { phase = 'closed'; shown = null; },
      inside: [
        el('div', { class: 'export-side' }, heading, summary, el('div', { class: 'export-list', id: 'export-list' }, cards)),
        roundButton({ line: 'close', label: 'Close', id: 'export-close', onClick: () => close() }),
        body(
          block('Save as', el('div', { class: 'tiles export-kinds' },
            tile({ text: 'Layers', art: drawn('layer'), class: 'tile is-on', 'aria-pressed': 'true' }),
            tile({ text: 'One 3D model', art: drawn('solid'), id: 'export-as-model', onClick: () => { close(); onOpenModel(); } }))),
          toggle({ watch, label: 'Paint the shadows in', id: 'export-shadows', read: () => getSettings().shadows.on, write: (on) => again({ shadows: { ...getSettings().shadows, on } }) }),
          block('Where',
            part({ watch, when: () => getDestination().available }, name),
            where,
            part({ watch, when: () => getDestination().available }, el('div', { class: 'row' }, change, show), back)),
          el('details', { class: 'export-fine', id: 'export-settings' }, el('summary', { text: 'Finer settings' }), el('div', { class: 'part' }, help.element, fine('Reach under', 'export-bleed', 'bleed'), fine('Colour from inside', 'export-sample-inset', 'sampleInset'))),
          el('div', { class: 'part export-go' }, saveButton, bar, part({ watch, when: () => zaesReady }, el('div', { class: 'row' }, upload, copy), keep, json, uploaded), part({ watch, when: () => !zaesReady }, button({ id: 'export-key', text: 'Add your zaes.dev key', title: 'With it you can upload the layers for the Diorama Stacker', onClick: () => openKeyWindow({ onChange: keyIs }) })))),
      ],
    });
  }

  async function copyStack(node) {
    try {
      await navigator.clipboard.writeText(stackJson);
      setText(node, 'Copied');
    } catch {
      const json = document.getElementById('export-stack-json');
      json.hidden = false;
      json.select();
      setText(node, 'Press Ctrl+C');
    }
  }

  return { open, close, reportLayer, redraw: () => phase !== 'closed' && sync.update(), get phase() { return phase; } };
}

function summaryText({ phase, rows, result }) {
  const number = (status) => rows.filter((row) => row.status === status).length;
  if (phase === 'running') return number('uploading') + number('uploaded') ? `${number('uploaded')} of ${rows.length} uploaded` : `${number('written')} of ${rows.length} saved`;
  if (phase === 'done' && result) {
    const megabytes = (result.files.reduce((total, file) => total + file.bytes, 0) / 1e6).toFixed(1);
    const failed = result.failures.length ? ` These failed: ${result.failures.map(({ name }) => name).join(', ')}.` : '';
    return `${result.files.length} of ${rows.length} are in ${result.destination}, ${megabytes} MB.${failed}`;
  }
  const hidden = rows.filter((row) => row.shape.hidden).length;
  return `${rows.length} layer${rows.length === 1 ? '' : 's'}, just as they will be saved${hidden ? `. ${hidden} hidden ${hidden === 1 ? 'one is' : 'ones are'} saved too` : ''}`;
}

const formatBytes = (bytes) => (!Number.isFinite(bytes) ? '' : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`);

/**
 * The folder exports will go into, as a path to show the user.
 *
 * Exported so the Properties panel and this dialog say the same thing — two places
 * computing "where do the files go" is how they come to disagree.
 *
 * THE SEPARATOR COMES FROM THE PATH, not from an assumption. The server sends an
 * absolute path in its own operating system's form; hard-coding a backslash because
 * this is a Windows tool produced `/home/me/exports\project\` the first time it ran
 * anywhere else, which looks like a bug in the path rather than in the display.
 */
export function destinationSummary(destination, projectName) {
  if (!destination.available) return 'your downloads folder';
  const separator = destination.root?.includes('\\') ? '\\' : '/';
  if (safeSegment(projectName) === null) return `${destination.root}${separator}…`;
  return `${destination.root}${separator}${projectName}${separator}`;
}

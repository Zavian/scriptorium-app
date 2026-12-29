/**
 * export-panel.js -- the dialog that shows an export happening: which layers, where
 * they are going, and a thumbnail of each PNG as it is produced.
 *
 * ============================================================================
 * WHY A THUMBNAIL AND NOT A PROGRESS BAR.
 * ============================================================================
 *
 * Emanuele asked for "a view of the layers being exported". The reason that is
 * worth building rather than nodding at is in this project's own history: it has
 * shipped a blank PNG and a set of layer files that were all the same shape, and
 * both times every assertion passed. A progress bar cannot show either. A row of
 * small pictures of the actual output shows both in about a second, which is why
 * each thumbnail is drawn FROM THE EXPORTED CANVAS -- not from the polygon, not
 * from the on-screen view -- over a magenta backdrop, exactly as
 * `diorama-all-layers.png` in the harness does it.
 *
 * MAGENTA IS NOT DECORATION. The exported PNGs are mostly transparent, and a
 * transparent thumbnail on a dark panel is a dark thumbnail: a blank layer and a
 * correct one look identical. Magenta is the one colour no battlemap contains, so
 * anything magenta is transparency and anything not magenta is the layer. The
 * harness uses the same colour for the same reason, so the picture in the panel and
 * the picture in `.cache/shots/` are the same kind of evidence.
 *
 * ============================================================================
 * THE STAGE 5 FIX, AND IT IS TWO SEPARATE THINGS THAT WERE BOTH WRONG.
 * ============================================================================
 *
 * Emanuele: "the thumbnail of the layer when exporting should be generated before me
 * pressing export, not after, just so that i can verify".
 *
 *   1. THE THUMBNAILS CAME TOO LATE TO BE A CHECK. Stage 4 drew each one as its layer
 *      was written, which makes them a RECORD of an export rather than a REVIEW
 *      before one. By the time a blank layer is visible, thirteen files are already on
 *      disk. So the dialog now renders every layer the moment it opens, through the
 *      real exporter — the picture is of the PNG that would be written, not of the
 *      polygon or of the on-screen view, because a preview drawn a second way can
 *      agree with the polygon and disagree with the file.
 *
 *   2. THEY WERE THE WHOLE MAP SCALED DOWN, so a tower-sized layer was a speck in a
 *      large transparent field — honest, and useless. Stage 4's own notes said so and
 *      left it. Each thumbnail is now CROPPED TO THE LAYER'S OWN BOUNDS with a margin
 *      of context, so a tower fills its thumbnail and can actually be judged. The full
 *      dimensions are still what gets written — cropping is a property of the picture
 *      in this panel and of nothing else (the export invariant is the opposite: never
 *      crop the file, see export/layer-png.js).
 *
 * The post-export thumbnail is KEPT rather than replaced. They are two different
 * claims: the preview says what the exporter would produce from the current document,
 * and the one drawn during the run says what it did produce. They are normally
 * identical, and the case where they are not — the document changed, a layer failed
 * halfway — is exactly the case worth being able to see.
 *
 * ============================================================================
 * WHY A MODAL, IN AN APP WITH NO OTHER MODAL.
 * ============================================================================
 *
 * Export is the one action here that takes seconds, writes to disk, and must not
 * have the document changed underneath it -- rendering layer seven against a
 * polygon the user has just dragged would produce a file that matches nothing. A
 * modal is the cheapest way to say "this is happening now" and to stop the canvas
 * taking input while it is. It is also where the destination and the project name
 * belong: they are decisions about this export, and putting them in the Properties
 * panel would be two more permanent fields for something that happens at the end.
 *
 * Escape closes it, but only when nothing is in flight -- see `close`.
 *
 * ============================================================================
 * STAGE 5.3: TWO BUTTONS BESIDE THE PATH, AND WHY THEY ARE HERE AND NOT ELSEWHERE.
 * ============================================================================
 *
 * *"in the export modal, allow me to open the folder and also to change where the
 * project export goes (so add two buttons, change proj location and open in
 * explorer)."*
 *
 * They go NEXT TO THE PATH THEY ACT ON. The dialog already states the destination in
 * full above the file list, because "where did my files go" should be answerable
 * from the screen; the two things you want to do about a path you have just read are
 * change it and look at it. In the Properties panel they would be two permanent
 * controls for a decision that is made at the end of a session, which is the same
 * argument the header above makes about the project-name field.
 *
 * "CHANGE…" IS A PROMPT AND NOT AN INLINE FIELD, unlike the project name. The
 * project name is edited constantly and validated on this side, so it is a live
 * field with feedback under it. A root is picked once, is validated only by the
 * server (see `export-destination.js` on why there is no client-side path rule), and
 * a wrong one is a sentence from the server rather than a character class -- so it
 * is a question, asked once, with the answer applied or refused.
 *
 * The path line stays the plain text it was. Making it the editable field was the
 * first instinct and it is wrong: the project FOLDER is this export's business and
 * the ROOT is the tool's configuration, and a text box that is sometimes one and
 * sometimes the other is how a user changes the wrong one.
 */

import { el, render } from '../../ui/dom.js';
import { layerFileName } from '../export/layer-png.js';
import { uniqueName } from '../export/export-all.js';
import { describeNameProblem, safeSegment, writeStackToServer } from '../export/export-destination.js';
import { zaesConfigured, stackFor } from '../export/zaes-upload.js';
import { canvasToBlob } from '../../export/export-png.js';

/**
 * Thumbnail size in CSS pixels.
 *
 * SQUARE NOW, where stage 4's was portrait "because battlemaps usually are". That was
 * right when the thumbnail was the whole map; it is wrong now that it is a crop of one
 * layer, because a layer is as likely to be a long wall as a tall tower. A square box
 * with the crop fitted to it treats both the same, and it is a little larger because
 * the whole point of cropping is that there is now something in there to look at.
 */
const THUMB_W = 72;
const THUMB_H = 72;

/**
 * Context around a layer's bounds in its thumbnail, as a fraction of the larger side.
 *
 * NOT ZERO, and that is the interesting part. A crop flush to the bounding box shows a
 * shape touching all four edges of its frame, which looks the same whether the shape
 * is the right size or twice too big — there is nothing to judge it against. A sixth
 * of the size either way puts some of the surrounding map in frame, so "this is the
 * tower" and "this is the tower plus half the courtyard" look different.
 */
const CROP_CONTEXT = 1 / 6;

/** A crop never smaller than this, in image pixels, so a tiny layer is not magnified into mush. */
const MIN_CROP = 160;

/**
 * @param {Object} options
 * @param {HTMLElement} options.host Where the dialog is appended (the page body).
 * @param {() => Array<Object>} options.getShapes Layers, bottom of the stack first.
 * @param {() => ?Object} options.getSource
 * @param {() => string} options.getProjectName
 * @param {(name: string) => void} options.setProjectName
 * @param {() => {available: boolean, root: ?string, isDefault: boolean}} options.getDestination
 * @param {(root?: ?string) => Promise<void>} [options.onChangeRoot] Called with no
 *   argument to ASK the user for a new export root, or with `null` to put it back to
 *   the default. Passed in rather than done here because the prompt, the server call
 *   and the status line all belong to the workspace; this panel's job is to offer the
 *   buttons next to the path and to redraw when it is told to.
 * @param {() => Promise<void>} [options.onOpenFolder] Shows the folder in the user's
 *   file manager.
 * @param {(shape: Object) => HTMLCanvasElement} options.renderLayer Rasterises one
 *   layer exactly as the export would. Passed in rather than imported so this panel
 *   previews through the SAME call the exporter makes, with the same settings — a
 *   second rendering path here would be a preview that can disagree with the file.
 * @param {() => Promise<Object>} options.onRun Starts the export; resolves with the result.
 */
export function createExportPanel({
  host,
  getShapes,
  getSource,
  getProjectName,
  setProjectName,
  getDestination,
  onChangeRoot = null,
  onOpenFolder = null,
  renderLayer,
  onRun,
}) {
  /** 'closed' | 'ready' | 'running' | 'done'. The dialog's whole state machine. */
  let phase = 'closed';
  /** One entry per layer, keyed by export file name. Rebuilt when the dialog opens. */
  let rows = [];
  let result = null;
  let overlay = null;
  /**
   * zaes.dev upload: whether the server has a key (null until asked), and the stack
   * JSON from the last complete upload. The upload renders each layer through the
   * same `renderLayer` the preview uses, so it does not need an export run first.
   */
  let zaesReady = null;
  let stackJson = null;
  let uploadNote = '';

  /**
   * The file names this export WILL produce, worked out the same way the exporter
   * works them out.
   *
   * `uniqueName` is imported rather than reimplemented so the panel cannot show
   * `wall.png` twice while the exporter writes `wall.png` and `wall-2.png`. A
   * preview that disagrees with the thing it previews is worse than no preview.
   */
  function planRows() {
    const source = getSource();
    if (!source) return [];
    const used = new Set();
    return getShapes().map((shape) => ({
      shape,
      name: uniqueName(layerFileName(source.name, shape), used),
      status: 'queued',
      detail: '',
      thumbnail: null,
      /** 'preview' | 'exported'. Which claim the picture currently makes; see the header. */
      thumbnailFrom: null,
    }));
  }

  function open() {
    if (phase !== 'closed') return;
    rows = planRows();
    result = null;
    stackJson = null;
    uploadNote = '';
    phase = 'ready';
    draw();
    previewAll(rows);
    zaesConfigured().then((ready) => {
      zaesReady = ready;
      if (phase !== 'closed') draw();
    });
  }

  /**
   * Renders every layer's preview, ONE PER ANIMATION FRAME.
   *
   * A full-size render of a 3600 x 5040 layer is around a tenth of a second, so
   * thirteen of them in a loop is a second and a half of frozen dialog — the user
   * presses Export all, nothing appears, and the honest reading is that the app has
   * hung. One per frame means the dialog is on screen immediately with its rows and
   * its destination, and the pictures arrive visibly one after another, which also
   * tells the user something true: these are being rendered, not fetched.
   *
   * `batch` is captured so a dialog closed and reopened mid-stream abandons the old
   * run instead of painting its thumbnails into the new rows — the rows array is
   * replaced by `planRows`, so identity is the test.
   *
   * IT PAINTS THE ONE THUMBNAIL DIRECTLY RATHER THAN REDRAWING THE DIALOG. A full
   * rebuild per frame would destroy the project-name input the user may be typing
   * into, which is the same bug the inspector's focus guard exists for (decision 14).
   */
  function previewAll(batch) {
    const source = getSource();
    if (!source || typeof renderLayer !== 'function') return;
    let index = 0;
    const step = () => {
      // `phase !== 'ready'` and not merely `!== 'closed'`: a user who presses Export
      // before the previews finish starts a run whose own thumbnails would then be
      // overwritten, one frame at a time, by previews of layers it had already
      // written. The preview's job is over the moment the real thing starts.
      if (phase !== 'ready' || rows !== batch) return;
      const row = batch[index];
      if (!row) return;
      try {
        row.thumbnail = thumbnailOf(renderLayer(row.shape), row.shape);
        row.thumbnailFrom = 'preview';
      } catch (error) {
        // A preview that cannot be rendered is reported on the row and does not stop
        // the rest: one layer with a degenerate ring should not cost the user the
        // other twelve previews, and the export itself has the same posture
        // (export/export-all.js does not abort a run on one failure).
        row.detail = `could not preview — ${error.message}`;
      }
      paintThumb(index, row);
      index += 1;
      // The summary counts the previews as they land, updated in place for the same
      // reason the thumbnails are: a `draw()` per frame would take the project-name
      // input out from under the user.
      const summary = overlay?.querySelector('#export-summary');
      if (summary) summary.textContent = summaryText({ phase, rows, done: 0, failed: 0, result });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /** Swaps one row's picture in place. See the note in `previewAll`. */
  function paintThumb(index, row) {
    const slot = overlay?.querySelector(`#export-thumb-${index}`);
    if (!slot) return;
    slot.replaceChildren(row.thumbnail ?? el('div', { class: 'export-thumb-empty' }));
  }

  /**
   * Closes, unless an export is in flight.
   *
   * Refusing to close mid-run is not pedantry: the thumbnails are the only record
   * of what was produced, and closing over a half-finished run is how "I think it
   * worked" happens. Once it is done, closing is free.
   */
  function close() {
    // False when there was nothing to close, as well as when it refuses: the
    // Escape handler chains on this return value, so "I did not handle it" and "I
    // handled it" have to be distinguishable.
    if (phase === 'closed' || phase === 'running') return false;
    phase = 'closed';
    draw();
    return true;
  }

  // --- the run ---------------------------------------------------------------

  async function run() {
    if (phase === 'running') return;
    const problem = describeNameProblem(getProjectName());
    if (getDestination().available && problem) {
      // Refused before a single byte is rendered. The server would refuse it too,
      // thirteen times, which is a slower way to learn the same thing.
      rows.forEach((row) => {
        row.status = 'queued';
      });
      draw();
      return;
    }
    phase = 'running';
    for (const row of rows) {
      row.status = 'queued';
      row.detail = '';
      // THE PREVIEW IS LEFT IN PLACE. Clearing it was right in stage 4, when the
      // thumbnail could only mean "written"; now a row that has not been written yet
      // still has something true to show, and blanking all thirteen pictures the
      // instant Export is pressed throws away the verification the user just did.
    }
    draw();

    result = await onRun();

    phase = 'done';
    draw();
  }

  /**
   * Uploads every layer to zaes.dev and builds the stack JSON for the TTS Diorama
   * Stacker. One layer at a time, like the export, so each row shows its own result
   * and one failure names itself. The JSON is only offered when EVERY layer made it:
   * a stack quietly missing a layer is the failure decision 22 refuses for exports.
   */
  async function uploadAll() {
    if (phase === 'running') return;
    const source = getSource();
    if (!source || typeof renderLayer !== 'function') return;
    const before = phase;
    phase = 'running';
    stackJson = null;
    uploadNote = '';
    rows.forEach((row) => {
      row.status = 'queued';
      row.detail = '';
    });
    draw();

    // Unchanged layers are not uploaded again: `stackFor` remembers each PNG's URL
    // by its content (decision 49), so a height or sits-on change costs nothing.
    const outcome = await stackFor({
      source,
      units: rows.map((row) => row.shape),
      render: renderLayer,
      fileName: (unit) => rows.find((row) => row.shape === unit)?.name ?? 'layer.png',
      toBlob: canvasToBlob,
      onLayer: (index, event) => {
        const row = rows[index];
        row.status = event.status;
        row.detail = event.status === 'failed' ? event.error : event.status === 'uploaded' ? (event.reused ? `unchanged · ${event.url}` : event.url) : '';
        draw();
      },
    });

    if (outcome.stack) {
      stackJson = JSON.stringify(outcome.stack, null, 2);
      uploadNote =
        outcome.uploaded === 0
          ? 'Nothing changed on the pictures, so nothing was uploaded. Paste this into the Diorama Stacker\u2019s import box in TTS.'
          : `Uploaded ${outcome.uploaded}, reused ${outcome.reused} unchanged. Paste this into the Diorama Stacker\u2019s import box in TTS.`;
    } else {
      uploadNote = `${outcome.failed} layer${outcome.failed === 1 ? '' : 's'} failed to upload, so there is no stack JSON. Upload again.`;
    }
    phase = before === 'done' ? 'done' : 'ready';
    draw();
  }

  /**
   * Called by the exporter for each layer, at each phase of it. See `onLayer` in
   * `export/export-all.js`.
   */
  function reportLayer(event) {
    const row = rows.find((entry) => entry.name === event.name) ?? rows[event.index];
    if (!row) return;
    if (event.phase === 'rendered') {
      row.status = 'writing';
      row.thumbnail = thumbnailOf(event.canvas, row.shape);
      row.thumbnailFrom = 'exported';
    } else if (event.phase === 'written') {
      row.status = 'written';
      row.detail = `${formatBytes(event.bytes)}${event.relative ? ` · ${event.relative}` : ''}`;
    } else if (event.phase === 'failed') {
      row.status = 'failed';
      row.detail = event.error ?? 'failed';
    }
    draw();
  }

  /**
   * A small canvas holding the layer, CROPPED TO ITS OWN BOUNDS, over magenta.
   *
   * Drawn immediately and kept as an element rather than as a data URL: the export
   * canvas is 3600 x 5040 and is released as soon as the next layer renders, so the
   * copy has to be taken now. `drawImage` with a source rectangle does the crop and
   * the scale in one call and costs well under a millisecond.
   *
   * The shape is optional so a caller with a canvas and no polygon still gets a
   * picture of the whole thing rather than nothing.
   */
  function thumbnailOf(canvas, shape) {
    if (!canvas) return null;
    const crop = cropFor(canvas, shape);
    const thumb = document.createElement('canvas');
    const scale = window.devicePixelRatio || 1;
    thumb.width = Math.round(THUMB_W * scale);
    thumb.height = Math.round(THUMB_H * scale);
    thumb.style.width = `${THUMB_W}px`;
    thumb.style.height = `${THUMB_H}px`;
    const cx = thumb.getContext('2d');
    cx.fillStyle = '#ff00ff';
    cx.fillRect(0, 0, thumb.width, thumb.height);
    cx.drawImage(canvas, crop.x, crop.y, crop.width, crop.height, 0, 0, thumb.width, thumb.height);
    return thumb;
  }

  /**
   * The source rectangle to show: the layer's bounds, plus context, made SQUARE.
   *
   * Square because the thumbnail is, and `drawImage` with mismatched aspect ratios
   * stretches rather than letterboxes — a long wall squashed into a square box looks
   * like a different shape from the one that will be exported, which defeats the
   * entire purpose of showing it.
   *
   * Clamped to the canvas at the end, and the clamp is allowed to shift the crop
   * rather than shrink it, so a layer against the edge of the map still gets a full
   * square of context on the side where there is room.
   */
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

  // --- rendering -------------------------------------------------------------

  function draw() {
    if (phase === 'closed') {
      overlay?.remove();
      overlay = null;
      return;
    }
    if (!overlay) {
      overlay = el('div', {
        class: 'export-overlay',
        id: 'export-overlay',
        on: {
          // A click on the backdrop closes; a click inside must not. Checking the
          // target rather than stopping propagation inside keeps the rule in one
          // place instead of on every child.
          click: (event) => {
            if (event.target === overlay) close();
          },
        },
      });
      host.append(overlay);
    }

    const destination = getDestination();
    const problem = destination.available ? describeNameProblem(getProjectName()) : null;
    const done = rows.filter((row) => row.status === 'written').length;
    const failed = rows.filter((row) => row.status === 'failed').length;

    render(
      overlay,
      el(
        'div',
        { class: 'export-dialog', role: 'dialog', 'aria-label': 'Export layers' },
        el('h2', { text: phase === 'done' ? 'Exported' : `Export ${rows.length} layer${rows.length === 1 ? '' : 's'}` }),
        destinationBlock(destination, problem),
        el(
          'div',
          { class: 'export-list', id: 'export-list' },
          rows.map((row, index) => rowView(row, index)),
        ),
        el('div', { class: 'export-progress' }, el('div', {
          class: 'export-progress-fill',
          style: { width: `${rows.length === 0 ? 0 : Math.round(((done + failed) / rows.length) * 100)}%` },
        })),
        el('p', {
          class: 'hint',
          id: 'export-summary',
          text: summaryText({ phase, rows, done, failed, result }),
        }),
        uploadNote ? el('p', { class: stackJson ? 'hint' : 'hint is-problem', id: 'export-zaes-note', text: uploadNote }) : null,
        stackJson ? stackBlock() : null,
        el(
          'div',
          { class: 'export-actions' },
          el('button', {
            type: 'button',
            class: phase === 'done' ? 'button' : 'button is-primary',
            id: 'export-run',
            text: phase === 'done' ? 'Export again' : 'Export',
            disabled: phase === 'running' || rows.length === 0 || Boolean(problem),
            on: { click: run },
          }),
          zaesReady
            ? el('button', {
              type: 'button',
              class: 'button',
              id: 'export-zaes-upload',
              text: stackJson ? 'Update stack JSON' : 'Upload to zaes.dev',
              title: 'Upload every layer to upload.zaes.dev and get the JSON for the TTS Diorama Stacker',
              disabled: phase === 'running' || rows.length === 0,
              on: { click: uploadAll },
            })
            : null,
          el('button', {
            type: 'button',
            class: phase === 'done' ? 'button is-primary' : 'button',
            id: 'export-close',
            text: phase === 'done' ? 'Done' : 'Cancel',
            disabled: phase === 'running',
            on: { click: close },
          }),
        ),
      ),
    );
  }

  function destinationBlock(destination, problem) {
    if (!destination.available) {
      return el(
        'div',
        { class: 'export-destination' },
        el('p', {
          class: 'hint',
          id: 'export-destination',
          // Named rather than hidden: an app that silently changes where files go
          // is one the user cannot form a model of.
          text: 'No local server, so these go to your browser’s downloads folder, one file at a time.',
        }),
      );
    }
    return el(
      'div',
      { class: 'export-destination' },
      el(
        'label',
        { class: 'field' },
        el('span', { text: 'Project folder' }),
        el('input', {
          type: 'text',
          id: 'export-project',
          value: getProjectName(),
          disabled: phase === 'running',
          on: {
            input: (event) => {
              setProjectName(event.target.value);
              // Only the parts that depend on the name, so the field keeps focus
              // and the caret: a full rebuild on every keystroke is the bug the
              // inspector's `focusedField` guard exists for.
              refreshNameFeedback();
            },
          },
        }),
      ),
      el('p', {
        class: problem ? 'hint is-problem' : 'hint',
        id: 'export-destination',
        text: problem ?? destinationSummary(destination, getProjectName()),
      }),
      el(
        'div',
        { class: 'export-destination-actions' },
        el('button', {
          type: 'button',
          class: 'button',
          id: 'export-change-root',
          // "Change folder…" and not "Change project location": the project FOLDER
          // is the field directly above, so two controls both called "location"
          // would be the ambiguity this button is meant to resolve. The ellipsis is
          // the long-standing convention for "this asks you something first", which
          // matters on a button that changes where files land.
          text: 'Change folder…',
          title: 'Choose which folder every project folder is created inside',
          disabled: phase === 'running' || !onChangeRoot,
          on: { click: () => onChangeRoot?.() },
        }),
        el('button', {
          type: 'button',
          class: 'button',
          id: 'export-open-folder',
          // "Show in file manager" rather than "Open in Explorer", and that is the
          // request rather than pedantry: Emanuele uses Directory Opus, the server
          // opens the folder with the registered handler rather than with
          // explorer.exe, and naming one program in the label would be the same
          // mistake in words.
          text: 'Show in file manager',
          title: 'Open this folder in whatever you use to browse files',
          disabled: phase === 'running' || !onOpenFolder,
          on: { click: () => onOpenFolder?.() },
        }),
        // Only when it has somewhere to go back to. A "reset" that is already the
        // current state is a button that cannot do anything.
        destination.isDefault || !onChangeRoot
          ? null
          : el('button', {
            type: 'button',
            class: 'button',
            id: 'export-default-root',
            text: 'Back to exports/',
            title: `Put it back to the project's own exports folder`,
            disabled: phase === 'running',
            on: { click: () => onChangeRoot?.(null) },
          }),
      ),
    );
  }

  /** The stack JSON, read-only, with a copy button: it goes to TTS by paste. */
  function stackBlock() {
    const area = el('textarea', {
      id: 'export-stack-json',
      readOnly: true,
      rows: 6,
      value: stackJson,
      style: { width: '100%', fontFamily: 'monospace', fontSize: '12px', resize: 'vertical' },
    });
    return el(
      'div',
      { class: 'export-stack' },
      area,
      el('button', {
        type: 'button',
        class: 'button',
        id: 'export-copy-stack',
        text: 'Copy JSON',
        on: {
          click: async (event) => {
            const button = event.currentTarget;
            try {
              await navigator.clipboard.writeText(stackJson);
              button.textContent = 'Copied';
            } catch {
              // Clipboard refused (permissions, insecure context): select it for Ctrl+C.
              area.select();
              button.textContent = 'Press Ctrl+C';
            }
          },
        },
      }),
      getDestination().available && safeSegment(getProjectName()) !== null
        ? el('button', {
            type: 'button',
            class: 'button',
            id: 'export-save-stack',
            text: 'Save beside the layers',
            title: `Writes ${getProjectName()}.stack.json into the project's export folder`,
            on: {
              click: async (event) => {
                const button = event.currentTarget;
                const result = await writeStackToServer({ project: getProjectName(), fileName: `${getProjectName()}.stack.json`, json: stackJson });
                button.textContent = result.ok ? 'Saved' : 'Not saved';
                button.title = result.ok ? result.path : result.error;
              },
            },
          })
        : null,
    );
  }

  /** Updates only the path line and the Export button; see the note at its caller. */
  function refreshNameFeedback() {
    if (!overlay) return;
    const destination = getDestination();
    const problem = destination.available ? describeNameProblem(getProjectName()) : null;
    const line = overlay.querySelector('#export-destination');
    if (line) {
      line.className = problem ? 'hint is-problem' : 'hint';
      line.textContent = problem ?? destinationSummary(destination, getProjectName());
    }
    const button = overlay.querySelector('#export-run');
    if (button) button.disabled = phase === 'running' || rows.length === 0 || Boolean(problem);
  }

  function rowView(row, index) {
    return el(
      'div',
      { class: `export-row is-${row.status}` },
      el(
        'div',
        // The id is how `paintThumb` finds this slot without rebuilding the dialog.
        { class: 'export-thumb', id: `export-thumb-${index}` },
        row.thumbnail ?? el('div', { class: 'export-thumb-empty' }),
      ),
      el(
        'div',
        { class: 'export-row-text' },
        el('span', { class: 'export-row-name', text: row.name }),
        el('span', {
          class: 'export-row-detail',
          text: row.detail || `h${row.shape.height} · ${row.shape.points.length} vertices${row.shape.hidden ? ' · hidden' : ''}`,
        }),
      ),
      el('span', { class: 'export-row-status', text: STATUS_TEXT[row.status] }),
    );
  }

  return {
    open,
    close,
    reportLayer,
    /**
     * Redraws, if it is open at all.
     *
     * Needed because the destination can now change WHILE the dialog is up: the
     * "Change folder…" button is in it, and after the server accepts a new root the
     * path line above the file list is stale. A full `draw()` is right here and not
     * the surgical `refreshNameFeedback` -- the root affects the path line, the
     * "Back to exports/" button's existence, and nothing the user could be typing
     * into, since the name field is untouched by it.
     */
    redraw() {
      if (phase !== 'closed') draw();
    },
    get phase() {
      return phase;
    },
  };
}

const STATUS_TEXT = {
  queued: 'waiting',
  writing: 'writing…',
  written: 'written',
  uploading: 'uploading…',
  uploaded: 'uploaded',
  failed: 'FAILED',
};

function summaryText({ phase, rows, done, failed, result }) {
  if (phase === 'ready') {
    const previewed = rows.filter((row) => row.thumbnail).length;
    if (previewed < rows.length) return `Rendering previews — ${previewed} of ${rows.length}…`;
    const hidden = rows.filter((row) => row.shape.hidden).length;
    // The crop is STATED, because it is the one way these pictures are not the file:
    // everything else about them is the exported PNG, and a reader who assumed the
    // thumbnail showed the whole canvas would conclude the export was cropped too.
    return (
      'These are the PNGs that will be written, each shown cropped to its own layer. ' +
      `The files themselves are the map's full size, so they stack in registration.` +
      (hidden > 0 ? ` ${hidden} hidden layer${hidden === 1 ? ' is' : 's are'} included — hiding only affects the canvas.` : '')
    );
  }
  if (phase === 'running' && rows.some((row) => row.status === 'uploading' || row.status === 'uploaded')) {
    const uploaded = rows.filter((row) => row.status === 'uploaded').length;
    return `${uploaded} of ${rows.length} uploaded to zaes.dev${failed > 0 ? `, ${failed} failed` : ''}…`;
  }
  if (phase === 'running') return `${done} of ${rows.length} written${failed > 0 ? `, ${failed} failed` : ''}…`;
  if (phase === 'done' && result) {
    const megabytes = (result.files.reduce((sum, file) => sum + file.bytes, 0) / 1_000_000).toFixed(1);
    return (
      `${result.files.length} of ${rows.length} written to ${result.destination} — ${megabytes} MB, ${result.ms}ms.` +
      (result.failures.length > 0 ? ` FAILED: ${result.failures.map((entry) => entry.name).join(', ')}.` : '')
    );
  }
  return '';
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} kB`;
}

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
  if (!destination.available) return 'your browser’s downloads folder';
  const separator = destination.root?.includes('\\') ? '\\' : '/';
  if (safeSegment(projectName) === null) return `${destination.root}${separator}…`;
  return `${destination.root}${separator}${projectName}${separator}`;
}

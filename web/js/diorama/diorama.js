/**
 * diorama.js -- wiring for the diorama workspace. Owns the canvas element, the
 * render loop, and the actions the toolbar and keyboard call.
 *
 * Same job and same shape as `editor.js`: no document logic (model/), no drawing
 * code (render/), no gesture handling (interact/), no storage format
 * (storage/). This file is the one place they meet, so that "where does this
 * live?" always has an answer.
 *
 * The loop is: something changes the store -> a frame is requested -> one
 * animation frame later the canvas is repainted and the panels are refreshed.
 * Panels are skipped while a gesture is in flight, because rebuilding them on
 * every mouse move is wasted work and steals focus from whatever the user is
 * typing into.
 *
 * WHAT IS SHARED WITH THE HANDOUT EDITOR, and why only these:
 *   - `render/camera.js` unchanged. It is pure world<->screen arithmetic and knows
 *     nothing about handouts. Rewriting it would have been a second place for the
 *     same zoom-at-the-pointer bug to live.
 *   - `ui/dom.js` unchanged, including the `<select>`-value ordering fix it
 *     carries.
 *   - `export/export-png.js`'s `canvasToBlob` and `downloadBlob`, which already
 *     encode the two traps in getting a canvas onto disk (encode failure, and
 *     revoking an object URL too early cancelling the download).
 *   - `storage/idb.js` unchanged: the whole "every call resolves rather than
 *     throws" contract of decision 16, which is the expensive part of using
 *     IndexedDB and has no workspace in it.
 *   - `storage/autosave.js`, which stage 2 lifted off the handout document so both
 *     workspaces could use it. It owns *when* to write and takes the write itself
 *     as a parameter; see the note at the top of that file.
 *   - `model/ids.js`, and the whole CSS token set and panel chrome.
 *
 * NOT shared: the store, the resolver, the scene renderer, the pointer controller,
 * the inspector, and the project format. Each of those is handout-shaped from top
 * to bottom, and the reasoning for keeping them apart is at the top of the diorama
 * module that replaces it. This is the "more separation than reuse" call the brief
 * asked to be written down: the two workspaces share the machinery, not the
 * document.
 *
 * WHAT IS STILL NOT BUILT, all of it in the design doc as later work:
 * auto-detection of any kind, edge snapping (D1 -- it needs an image-gradient
 * pass, which is detection machinery), terracing (D2), splitting a ring with a
 * hole into exportable pieces (the TTS constraint in section 1 of the doc), the 3D
 * verification preview (D5), outline simplification matched to merge distance
 * (D4), and batch upload to Emanuele's image host.
 */

import { attachMenu } from '../ui/menu.js';
import { keepFullTextInTitle } from '../ui/status-label.js';
import { createCamera } from '../render/camera.js';
import { createStore } from './model/store.js';
import { polygonBounds, MIN_VERTICES } from './model/shape.js';
import { loadSourceMapFromBlob, loadSourceMapFromUrl, releaseSourceMap, fileStem } from './model/source-map.js';
import { drawView } from './render/view.js';
import { createPolygonTool } from './interact/polygon-tool.js';
import { renderLayerPng, layerFileName, shadedMapFileName, DEFAULT_BLEED, DEFAULT_SAMPLE_INSET } from './export/layer-png.js';
import { exportUnits, unitRings, splitShape } from './export/pieces.js';
import { DEFAULT_SHADOWS, normaliseShadows, renderShadedMap, renderShadowOverlay, shaderFor } from './export/shadows.js';
import { buildModel, modelFile } from './export/model-export.js';
import { DEFAULT_MODEL, normaliseModel } from './model/surface.js';
import { contains, terraceRings } from './model/terraces.js';
import { createPreview3d } from './ui/preview-3d.js';
import { validateHole } from './model/holes.js';
import { exportAllLayers, downloadDestination } from './export/export-all.js';
import {
  probeDestination,
  writeToServer,
  writeProjectToServer,
  writeModelToServer,
  setExportRoot,
  openExportFolder,
  suggestProjectName,
  safeSegment,
} from './export/export-destination.js';
import { createShapesPanel } from './ui/shapes-panel.js';
import { createShapeInspector } from './ui/shape-inspector.js';
import { createExportPanel, destinationSummary } from './ui/export-panel.js';
import { askChoice } from './ui/choice-dialog.js';
import { setButtonIcon } from '../ui/icons.js';
import { createDock } from '../ui/shell.js';
import { groupColourHex } from '../model/layer-groups.js';
import { edgeField, edgeFieldReady, strengthAt, inkAt, lumaAt, snapToEdge, DEFAULT_SNAP_TOLERANCE } from './detect/edge-field.js';
import { traceRegion, tracePreview, previewPixelsReady, DEFAULT_COLOUR_TOLERANCE, DEFAULT_VERTEX_BUDGET } from './detect/region.js';
import { traceLasso, DEFAULT_LASSO_SLACK_PERCENT, DEFAULT_REFINE_TOLERANCE } from './detect/lasso.js';
import { previewPixels } from './detect/image-data.js';
import { canvasToBlob, downloadBlob } from '../export/export-png.js';
import { stackFor } from './export/zaes-upload.js';
import { createAutosave } from '../storage/autosave.js';
import { storageProblem } from '../storage/idb.js';
import {
  buildBundle,
  writeWorkspace,
  readWorkspace,
  bundleToFile,
  bundleFromFile,
  projectFileName,
} from './storage/diorama-workspace.js';
import { createProjectFileSaver } from './storage/project-file.js';

/**
 * The benchmark map from `docs/diorama-reference/`, served by the app.
 *
 * It is here because it is the case the whole design was reasoned about: the
 * hand-cut layers in that folder are the ground truth for what this tool should
 * produce, and reaching for a file picker every time you want to check something
 * against it is friction with no purpose.
 */
const BENCHMARK_MAP = '/reference/Fleetbreaker_Castle.jpg';

const canvas = document.getElementById('canvas');

// The right-hand dock: the same component as the handout editor's. See
// ui/shell.js and CLAUDE.md decision 40.
const dock = createDock({ root: document.getElementById('dock'), workspace: 'diorama' });
const canvasWrap = document.getElementById('canvas-wrap');
const ctx = canvas.getContext('2d');
const statusLine = document.getElementById('status-line');
const saveStatus = document.getElementById('save-status');
keepFullTextInTitle(saveStatus);
/**
 * The SECOND save indicator: the project file on disk.
 *
 * Two indicators and not one, because after stage 5.3 there are two durable copies
 * of the work and they can disagree -- IndexedDB is written constantly, the file on
 * disk every twenty seconds or so. A single "Saved" that sometimes meant one and
 * sometimes the other is the confusion the request anticipated ("this might require
 * some extra thought for the ui"); the full argument is at the top of
 * `storage/project-file.js`.
 */
const projectStatus = document.getElementById('project-status');

const store = createStore();
const camera = createCamera({ onChange: () => requestRender() });

/** The decoded bitmap and its original bytes. Not in the store -- see model/source-map.js. */
let source = null;

/**
 * ============================================================================
 * THE BYTES OF EVERY MAP THIS SESSION HAS SEEN, SO UNDO CAN PUT A PICTURE BACK.
 * ============================================================================
 *
 * This exists because stage 5.3 made `store.replaceSource` an undoable command, and
 * the first version of that was quietly broken in exactly the way this project keeps
 * finding: the harness asserted "one undo puts the old coordinates back" and it
 * PASSED, while the map on screen was still the new one. The document said 3600 x
 * 5040 and the bitmap was 4800 x 6720, which is a workspace whose every coordinate
 * means nothing — the "silently producing garbage" outcome the brief asked to avoid,
 * found by a check that was measuring the document instead of the screen.
 *
 * The cause is structural and is the note at the top of `model/store.js`: the decoded
 * bitmap cannot be in a snapshot, so `doc.source` is only the map's NAME AND SIZE and
 * `undo` can restore that descriptor without the pixels it describes.
 *
 * THE FIX IS TO CACHE THE BLOBS, NOT THE BITMAPS, which is what makes it affordable.
 * A decoded 3600 x 5040 map is ~70 MB and the store's header is right that holding
 * several is a memory problem; the ORIGINAL FILE is 3 MB, and re-decoding it takes a
 * few milliseconds. So every map the session touches has its bytes kept here, and
 * `reconcileSource` re-decodes whichever one the document is now asking for. Four
 * entries — a dozen megabytes, and more replacements than anyone does in a sitting.
 *
 * Keyed on name and pixel size rather than on content: that is what the descriptor in
 * the document carries, so it is the only key `reconcileSource` could look up. Two
 * different images agreeing on both is the same false-match `mapIdFor` accepts, for
 * the same reason, and with the same consequence — it would be visible on screen
 * immediately rather than silent.
 */
const SOURCE_CACHE_LIMIT = 4;
const sourceBlobs = new Map();

const sourceKey = (descriptor) => `${descriptor.name}|${descriptor.width}x${descriptor.height}`;

function rememberSourceBytes(loaded) {
  if (!loaded?.blob) return;
  const key = sourceKey(loaded);
  // Deleted and re-set so the insertion order is a recency order, which is what
  // makes dropping the first entry drop the LEAST recently used one.
  sourceBlobs.delete(key);
  sourceBlobs.set(key, loaded.blob);
  while (sourceBlobs.size > SOURCE_CACHE_LIMIT) sourceBlobs.delete(sourceBlobs.keys().next().value);
}

/**
 * Makes the decoded bitmap agree with the document's description of it.
 *
 * Called after anything that can replace `doc.source` without going through
 * `useSource` — which is undo, redo, and nothing else today. Normally a no-op: the
 * two already agree, and the comparison costs three string concatenations.
 *
 * WHEN THE BYTES ARE NOT IN THE CACHE it says so and leaves the document alone. That
 * is the honest outcome rather than a good one, and it is reachable: undo far enough
 * back in a session that loaded five different maps and the fifth-oldest is gone. The
 * alternative — silently keeping a mismatched pair — is the bug this function exists
 * to fix, and the alternative to THAT, refusing the undo, would mean a command that
 * sometimes does nothing for a reason the user cannot see.
 */
async function reconcileSource() {
  const descriptor = store.source;
  if (!descriptor) return;
  if (source && sourceKey(descriptor) === sourceKey(source)) return;
  const blob = sourceBlobs.get(sourceKey(descriptor));
  if (!blob) {
    setStatus(
      `The document now expects “${descriptor.name}” at ${descriptor.width} × ${descriptor.height} px, ` +
        'and this session no longer has those bytes. Load that image again to carry on — the layers are intact.',
    );
    return;
  }
  try {
    const restored = await loadSourceMapFromBlob(blob, descriptor.name);
    releaseSourceMap(source);
    source = restored;
    actions.warmDetection();
    panelsDirty = true;
    requestRender();
  } catch (error) {
    setStatus(`Could not put that map image back: ${error.message}`);
  }
}

let exportSettings = { bleed: DEFAULT_BLEED, sampleInset: DEFAULT_SAMPLE_INSET, shadows: { ...DEFAULT_SHADOWS }, model: { ...DEFAULT_MODEL } };

/**
 * One export unit as its full-size PNG canvas. THE ONLY WAY A LAYER IS RENDERED here:
 * the dialog's thumbnails, a single export, the upload and the 3D preview all ask this,
 * so a setting such as the shadows cannot reach some of them and not others.
 */
function renderUnit(unit, settings = exportSettings) {
  return renderLayerPng(source, unitRings(unit), {
    ...settings,
    clip: unit.piece?.clip ?? null,
    border: unit.border,
    shade: shaderFor(store.shapes, settings.shadows)(unit.sourceShapeId ?? unit.id),
  });
}

/** The shadows as the canvas shows them, redrawn only when something they depend on changed. */
let overlayCache = { key: null, canvas: null };
function shadowOverlay() {
  if (!source || !exportSettings.shadows.on) return null;
  const key = JSON.stringify([
    source.width,
    source.height,
    exportSettings.shadows,
    store.shapes.map((shape) => [shape.id, shape.points, shape.holes, shape.height, shape.y, shape.sitsOn, shape.hidden]),
  ]);
  if (key !== overlayCache.key) overlayCache = { key, canvas: renderShadowOverlay(source, store.shapes, exportSettings.shadows) };
  return overlayCache.canvas;
}
/** The layer whose "Sits on" is waiting for a click, or null. See `armParentPick`. */
let pickingParentFor = null;
/** Each press of Make terraces wobbles differently, so undo and press again is a new try. */
let terraceSeed = 0;

/**
 * Where the exported PNGs go, and under what folder name.
 *
 * `destination` is probed once at boot (`/api/diorama/export`) and remembered: the
 * app's own Node server can write files, and anything else serving these pages
 * cannot, so the question has one answer per session. `projectName` is saved WITH
 * THE DOCUMENT for the same reason the detect settings are — it names this
 * decomposition, not the user, and reopening a project and finding the folder you
 * exported to last time is the whole point.
 */
let destination = { available: false, root: null, reason: 'not probed yet' };
let projectName = 'diorama';

/** The export destination object `export-all.js` writes through. See its header. */
const serverDestination = {
  // One function decides how a destination is described, so the Properties panel,
  // the export dialog and the status line cannot word it three different ways.
  get label() {
    return destinationSummary(destination, projectName);
  },
  // No gap: the download gap exists for a browser limitation the server route does
  // not have, and copying it here would add four seconds to a thirteen-layer map
  // for no reason.
  gapMs: 0,
  write: (name, blob) => writeToServer({ project: projectName, fileName: name, blob }),
};

const activeDestination = () => (destination.available ? serverDestination : downloadDestination);

/**
 * The detection settings, saved WITH THE DOCUMENT rather than as a preference.
 *
 * The right colour tolerance is a property of this map's art -- a flat vector map
 * separates at 12, a textured painted one needs 40 -- so it belongs to the
 * decomposition, next to the bleed and the sample inset, not to the user. Reopening
 * a project and finding the tolerance you spent ten minutes settling is the whole
 * point.
 *
 * `snapTolerance` is in IMAGE pixels; see the note in detect/edge-field.js for why
 * that and not screen pixels.
 */
let detectSettings = {
  snapTolerance: DEFAULT_SNAP_TOLERANCE,
  colourTolerance: DEFAULT_COLOUR_TOLERANCE,
  vertexBudget: DEFAULT_VERTEX_BUDGET,
  /**
   * Trace everything EXCEPT the clicked region.
   *
   * On by default, and that is not an arbitrary choice. The case this feature
   * exists for is the island coastline, and the route to it is "click the water,
   * take the land": water is one flat colour and fills cleanly, while land is
   * grass, trees, rock and a castle and fills as a dozen fragments. The default
   * should be the gesture that works on the benchmark map.
   *
   * IT APPLIES TO THE CLICK ONLY. The lasso has no need of it: inverting exists
   * because a click has one colour population and land is many colours, and the lasso
   * builds a population from each side of the stroke instead. "Click the water and
   * take the land" is a workaround for not being able to say which side you mean, and
   * drawing a blob round the island says it directly.
   */
  invert: true,

  /**
   * How far the lasso's bound is grown and its core shrunk, as a percentage of the
   * stroke's own size. This is the one number that decides how rough a stroke may be;
   * the measurement that chose 5% — including why it is a percentage and not a pixel
   * count — is on `DEFAULT_LASSO_SLACK_PERCENT` in detect/lasso.js, and the table is
   * printed by `diorama-smoke.js`.
   */
  lassoSlackPercent: DEFAULT_LASSO_SLACK_PERCENT,

  /**
   * How far a traced contour point may be pulled onto a drawn line. 0 turns
   * refinement off, which is worth having: on art with no linework at all it is doing
   * nothing useful and the gradient fallback can only move points sideways.
   */
  refineTolerance: DEFAULT_REFINE_TOLERANCE,
};

/**
 * ISOLATE: show only the selected layer's art, everything else veiled.
 *
 * NOT IN `detectSettings` AND NOT SAVED, deliberately. It is a way of looking at the
 * workspace for the few seconds it takes to check a region, in the same family as the
 * camera's zoom — except that unlike the zoom, reopening a project in it would be
 * alarming: a workspace that opens with one layer lit and the rest of the map dark
 * looks broken, and the first thing anybody would do is try to fix it. So it resets
 * on reload, which is also why it is not in the undo history: it changes nothing about
 * the document.
 */
let isolate = false;
/**
 * A GROUP isolated (decision 41), or null. A view like `isolate` above, with the
 * same rules: no transaction, no undo entry, not saved. Kept separate from
 * `isolate` because that one follows the selection and this one names a group,
 * and the header's button turns this one on whatever is selected.
 */
let isolatedGroupId = null;

/**
 * HOLES: the cuts and the piece count for a holed layer, cached until the
 * document next changes (decision 47). The seam search tries sixty angles and the
 * split labels a raster of the layer, which is fine once per edit and wasteful
 * once per animation frame -- and the renderer asks every frame while the layer
 * is selected. The cache is keyed on a revision the store bumps, not on the shape
 * object, because a layer ABOVE moving changes where the cut is hidden best.
 */
let documentRevision = 0;
const holeCache = new Map();

function holesInfo(shape) {
  if (!shape?.holes?.length) return null;
  const hit = holeCache.get(shape.id);
  if (hit && hit.revision === documentRevision) return hit.info;
  const index = store.indexOf(shape.id);
  const { seams, pieces } = splitShape(shape, store.shapes.slice(index + 1));
  const info = { seams, pieces: pieces.length };
  holeCache.set(shape.id, { revision: documentRevision, info });
  return info;
}

/** The palette hex of a shape's group, or null. What the renderer tints with. */
function groupHexOf(shape) {
  return shape.groupId ? groupColourHex(store.groupById(shape.groupId)?.colour) : null;
}

/** The tool mode the panels were last built for; see `frame()`. */
let panelMode = null;

/** The last hover-ghost cost in ms. Reported by the harness; see decision 30. */
let lastGhostMs = null;

/**
 * The last lasso trace's own report of what it did.
 *
 * Kept because the slack is now DERIVED from the stroke rather than set in pixels, so
 * "what band did the tool actually use" has no answer anywhere else — and the harness
 * has to know it to assert that the result stayed inside the bound. Not an API;
 * nothing in the app reads it.
 */
let lastLasso = null;

let viewport = { width: 1, height: 1 };
let dpr = window.devicePixelRatio || 1;
let frameRequested = false;
let panelsDirty = true;
let needsInitialFit = false;

// --- the loop ---------------------------------------------------------------

function requestRender() {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(frame);
}

function resizeCanvasIfNeeded() {
  const rect = canvasWrap.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  // Compare against the ROUNDED bitmap size. `canvas.width !== width * dpr` looks
  // equivalent and is not at a fractional device pixel ratio (1.5 is normal on
  // Windows): the product is never an integer, so the test is always true and the
  // canvas is reallocated and cleared every single frame. Learned once already in
  // this project; see the stage 2 traps in CLAUDE.md.
  const bitmapWidth = Math.round(width * dpr);
  const bitmapHeight = Math.round(height * dpr);
  if (viewport.width !== width || viewport.height !== height || canvas.width !== bitmapWidth) {
    viewport = { width, height };
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.width = bitmapWidth;
    canvas.height = bitmapHeight;
  }
}

function frame() {
  frameRequested = false;
  resizeCanvasIfNeeded();

  // "Fit the map" can only run once the canvas has a real size. Doing it when the
  // image finishes loading instead gives a 1x1 viewport and a 2% zoom -- the same
  // trap the handout editor's opening zoom hit.
  if (needsInitialFit && viewport.width > 32 && source) {
    needsInitialFit = false;
    actions.fitMap();
  }

  drawView(ctx, {
    camera,
    viewport,
    dpr,
    source,
    shadows: shadowOverlay(),
    shapes: store.shapes,
    selectedShapeId: store.selectedShapeId,
    selectedShapeIds: store.selectedShapeIds,
    selectedVertices: store.selectedVertices,
    interaction: tool.interaction,
    // Isolate needs something to isolate. Asked here rather than guarded at the
    // toggle so that deleting or deselecting the isolated layer drops back to the
    // normal view by itself, instead of leaving the whole map veiled with nothing lit.
    isolate: isolate && Boolean(store.selectedShape),
    isolateGroupId: isolatedGroupId && store.groupById(isolatedGroupId) ? isolatedGroupId : null,
    groupHex: groupHexOf,
    seamsFor: (shape) => holesInfo(shape)?.seams ?? [],
    // The ghost previews a layer that will land in the selected layer's group
    // (store.addShape), so it wears that group's colour.
    ghostHex: store.selectedShape ? groupHexOf(store.selectedShape) : null,
    // The background layer's eye. Read from the DOCUMENT rather than from a variable
    // here, because it is saved with the project and undoable -- unlike isolate,
    // which is the line decision 35 draws between looking and deciding.
    sourceHidden: Boolean(store.source?.hidden),
  });

  updateToolbar();

  // The Properties panel leads with the ACTIVE TOOL'S controls (decision 29), so a
  // mode change is a panel change. Noticed here rather than pushed from `setMode`
  // because the mode can also change from a keypress, a toolbar click, Escape and a
  // completed draft, and one check beats four call sites that have to remember.
  if (panelMode !== tool.mode) {
    panelMode = tool.mode;
    panelsDirty = true;
  }

  if (panelsDirty && !tool.busy) {
    panelsDirty = false;
    shapesPanel.update();
    inspector.update();
  }
}

// --- status and toolbar -----------------------------------------------------

function setStatus(message) {
  statusLine.textContent = message;
}

/**
 * The last label written to each mode button.
 *
 * `updateToolbar` runs every animation frame, and rebuilding a button's children
 * sixty times a second would throw away the icon element on every frame -- which
 * among other things means the glyph can never be hovered and the layout is
 * recalculated continuously. Writing only on change is what makes an icon safe in a
 * per-frame function.
 */
const modeButtonLabels = new Map();

function modeButton(id, iconName, on, onLabel, offLabel, disabled = false) {
  const button = document.getElementById(id);
  if (!button) return;
  button.classList.toggle('is-on', on);
  button.disabled = disabled;
  const label = on ? onLabel : offLabel;
  if (modeButtonLabels.get(id) === label) return;
  modeButtonLabels.set(id, label);
  setButtonIcon(id, iconName, label);
}

function updateToolbar() {
  document.getElementById('zoom-label').textContent = `${Math.round(camera.zoom * 100)}%`;
  document.getElementById('tool-undo').disabled = !store.canUndo;
  document.getElementById('tool-redo').disabled = !store.canRedo;
  // Both mode buttons are latching, and both say so: the label changes and the
  // `is-on` class lights the button. A modal tool with no visible mode is the
  // classic "why is nothing happening when I click".
  document.getElementById('tool-select').classList.toggle('is-on', tool.mode !== 'draw' && tool.mode !== 'detect');
  document.getElementById('canvas-empty').hidden = Boolean(source) || !window.diorama?.booted;
  modeButton('tool-draw', 'draw', tool.mode === 'draw', 'Drawing… (Esc)', 'Draw shape', !source);
  modeButton('tool-detect', 'detect', tool.mode === 'detect', 'Lasso or click (Esc)', 'Detect region', !source);
  // The isolate button is latching like the mode buttons, and disabled rather than
  // hidden when there is nothing selected: a control that appears and disappears is
  // one nobody learns is there.
  modeButton(
    'tool-isolate',
    'isolate',
    isolate && Boolean(store.selectedShape),
    'Showing only this (I)',
    'Isolate',
    !store.selectedShape,
  );
  document.getElementById('tool-close-shape').disabled = tool.mode !== 'draw' || tool.draftLength < MIN_VERTICES;
  document.getElementById('tool-duplicate').disabled = !store.selectedShape;
  document.getElementById('tool-export-all').disabled = store.shapes.length === 0 || !source;
  document.getElementById('tool-save-project').disabled = !source;
  document.getElementById('tool-preview-3d').disabled = !source;
  document.getElementById('tool-model-3d').disabled = !source;
  document.getElementById('tool-save-copy').disabled = !source;
}

// --- actions ----------------------------------------------------------------

const actions = {
  async loadBenchmarkMap() {
    setStatus('Loading the Fleetbreaker Castle benchmark map…');
    try {
      await useSource(await loadSourceMapFromUrl(BENCHMARK_MAP, 'Fleetbreaker_Castle'));
    } catch (error) {
      setStatus(`Could not load the benchmark map: ${error.message}`);
    }
  },

  /**
   * "Load map…": a new map, and therefore a new decomposition — unless he says
   * otherwise.
   *
   * ==========================================================================
   * THE SILENT DISCARD, FIXED.
   * ==========================================================================
   *
   * CLAUDE.md recorded that this button threw away every layer with no warning. It
   * was recorded and left because there was nothing better to offer: polygons are
   * pixels of the old map, so keeping them was not a sensible default either.
   *
   * The background-layer work IS the thing that was missing, so the two are resolved
   * together. With layers on the map the button now asks, in words, which of the two
   * doors the user meant — replace the picture and keep the tracing, or start again
   * — and Cancel is a real third answer. With an empty workspace it asks nothing,
   * because there is nothing to lose and a confirmation nobody needs is a
   * confirmation everybody learns to dismiss without reading.
   */
  async loadFile(file) {
    if (!file) return;
    if (store.shapes.length > 0 && source) {
      const count = store.shapes.length;
      const answer = await askChoice({
        host: document.body,
        title: `You have ${count} layer${count === 1 ? '' : 's'} on this map`,
        message: `Opening “${file.name}”. What should happen to them?`,
        choices: [
          {
            id: 'replace',
            label: 'Replace the image, keep the layers',
            hint: 'For a re-exported version of the same map. Every polygon, name, height and ordering is kept.',
          },
          {
            id: 'fresh',
            label: 'Start a new project',
            hint: `Discards all ${count}. Ctrl+Z brings them back if you change your mind.`,
          },
          { id: 'cancel', label: 'Cancel', hint: 'Leave everything as it is.' },
        ],
      });
      if (answer === null || answer.choice === 'cancel') {
        setStatus('Left the map as it was.');
        return;
      }
      if (answer.choice === 'replace') {
        await actions.replaceSourceFile(file);
        return;
      }
    }
    setStatus(`Loading ${file.name}…`);
    try {
      await useSource(await loadSourceMapFromBlob(file, fileStem(file.name)));
    } catch (error) {
      setStatus(`Could not load that image: ${error.message}`);
    }
  },

  /**
   * Swaps the background image and keeps every layer. The feature, as asked for.
   *
   * ==========================================================================
   * THE DIMENSION MISMATCH IS A QUESTION, NOT A DEFAULT.
   * ==========================================================================
   *
   * A vertex is a pixel of the map, so a replacement of a different size changes what
   * every coordinate means. There are two real cases and no answer that is right in
   * both — a re-export at a higher resolution wants the polygons scaled, a crop or a
   * redraw wants them left alone — so the user is asked, with the consequence of each
   * answer written next to it. `store.replaceSource` deliberately has no default for
   * this; the reasoning is on that method.
   *
   * THE ASPECT RATIO IS CALLED OUT SEPARATELY when it has changed, because scaling is
   * then a DISTORTION rather than a resize and the result will look subtly wrong in a
   * way that reads as a tracing bug. Saying so before it happens is the difference
   * between an informed choice and a surprise.
   *
   * Same size is the common case and asks nothing: nothing moves, and a dialog there
   * would be a dialog with one answer.
   */
  async replaceSourceFile(file) {
    if (!file) return null;
    if (!source) return actions.loadFile(file);
    setStatus(`Loading ${file.name}…`);
    let next;
    try {
      next = await loadSourceMapFromBlob(file, fileStem(file.name));
    } catch (error) {
      setStatus(`Could not load that image: ${error.message}`);
      return null;
    }

    const sameSize = next.width === source.width && next.height === source.height;
    let scale = false;
    if (!sameSize) {
      const previousRatio = source.width / source.height;
      const nextRatio = next.width / next.height;
      // 1% — a difference that small is a rounding artefact of an export, not a
      // change of framing, and warning about it would be crying wolf.
      const distorts = Math.abs(previousRatio - nextRatio) / previousRatio > 0.01;
      const factor = `${(next.width / source.width).toFixed(3)}× across, ${(next.height / source.height).toFixed(3)}× down`;
      const answer = await askChoice({
        host: document.body,
        title: 'The new image is a different size',
        message: [
          `${source.width} × ${source.height} → ${next.width} × ${next.height} px. ` +
            'Every vertex is a pixel of the map, so those coordinates now mean something else.',
          distorts
            ? `The shape of the image has changed too (${factor}), so scaling will stretch your polygons as well as move them.`
            : `Scaling multiplies every vertex by ${factor}.`,
        ],
        choices: [
          {
            id: 'scale',
            label: 'Scale the layers to fit',
            hint: 'Right when this is the same map re-exported at a different resolution — every polygon lands back on the art it was traced from.',
          },
          {
            id: 'keep',
            label: 'Keep the pixel coordinates',
            hint: 'Right when the image was cropped or redrawn. Polygons stay where they are; anything past the new edge is clamped to it.',
          },
          { id: 'cancel', label: 'Cancel', hint: 'Keep the current image.' },
        ],
      });
      if (answer === null || answer.choice === 'cancel') {
        releaseSourceMap(next);
        setStatus('Left the background image as it was.');
        return null;
      }
      scale = answer.choice === 'scale';
    }

    const layers = store.shapes.length;
    // BOTH maps' bytes are kept before the swap, so Ctrl+Z can put the picture back
    // as well as the coordinates. See the cache's own note; this is the one call site
    // that makes the promise in the status line below true.
    rememberSourceBytes(source);
    rememberSourceBytes(next);
    const result = store.replaceSource({ name: next.name, width: next.width, height: next.height }, { scale });
    releaseSourceMap(source);
    source = next;
    // The project NAME is deliberately left alone, unlike in `useSource`. It is this
    // decomposition's folder and the decomposition survived; renaming the export
    // folder because the image file had a different name would scatter one map's
    // layers across two folders.
    //
    // Detection is re-warmed because the edge field and the preview pixels are
    // properties of the IMAGE, and the image is the one thing that changed.
    actions.warmDetection();
    // The file on disk now describes a different map, and its own "has the document
    // changed" shortcut cannot see that. See `forget` in storage/project-file.js.
    projectFile.forget();
    setStatus(
      `Background image replaced with ${next.name} — ${next.width} × ${next.height} px. ` +
        `${layers} layer${layers === 1 ? '' : 's'} kept` +
        (result.scaled
          ? `, scaled by ${result.scaleX.toFixed(3)} × ${result.scaleY.toFixed(3)}.`
          : sameSize
            ? ' unchanged — the dimensions matched.'
            : ' at their original pixel coordinates.') +
        ' Ctrl+Z puts the old image and the old coordinates back together.',
    );
    panelsDirty = true;
    requestRender();
    return result;
  },

  /** Opens the file picker for a replacement image. The background row's button. */
  pickReplacementMap() {
    if (!source) {
      setStatus('Load a map first — there is nothing to replace yet.');
      return;
    }
    mapInputIntent = 'replace';
    document.getElementById('map-file').click();
  },

  /**
   * Traces the region under an image-space point and adds it as an ordinary layer.
   *
   * THE RESULT IS AN ORDINARY LAYER. `store.addShape` is the same call the
   * hand-drawing path makes, with the same arguments, so nothing downstream can tell
   * a detected polygon from a drawn one -- no flag, no "convert to editable" step.
   * The design doc is emphatic that this handoff is the tool's real job and that
   * detection is a starting point rather than an answer (D4), and the cheapest way
   * to guarantee it is to have no second code path at all.
   *
   * IT STAYS IN DETECT MODE afterwards. A map has several organic bands -- water,
   * beach, grass, rock -- and dropping out to edit mode after each one means
   * re-arming the tool between every click. Escape leaves.
   */
  detectRegionAt(point) {
    if (!source) return null;
    setStatus(`Tracing the region at ${Math.round(point.x)}, ${Math.round(point.y)}…`);
    const started = performance.now();
    const result = traceRegion(source, point, {
      tolerance: detectSettings.colourTolerance,
      invert: detectSettings.invert,
      vertexBudget: detectSettings.vertexBudget,
    });
    if (result.error) {
      setStatus(`Nothing traced — ${result.error}.`);
      return null;
    }
    const id = store.addShape(result.points, { name: nextDetectedName() });
    const megapixels = (result.pixels / 1_000_000).toFixed(2);
    setStatus(
      `Traced ${result.points.length} vertices from ${megapixels} Mpx ` +
        `(${result.rawVertices} boundary pixels simplified at ε ${result.epsilon}px, ` +
        `${detectSettings.invert ? 'inverted' : 'direct'}, tolerance ${detectSettings.colourTolerance}). ` +
        `${Math.round(performance.now() - started)}ms. It is a normal polygon — drag its vertices to fix it.`,
    );
    return id;
  },

  /**
   * Traces a rough lasso stroke into a polygon on the art's real boundary.
   *
   * THE ANSWER IS AN ORDINARY LAYER, through the same `store.addShape` the click and
   * the pen use — the guarantee from stage 3 holds exactly as it stood: there is no
   * third kind of shape and no code path for a lassoed one to diverge down.
   *
   * THE EDGE FIELD IS PASSED IN RATHER THAN BUILT INSIDE. `traceLasso` refines the
   * contour onto the ink-ridge field stage 4 measured, and that field is a one-second
   * pass over every pixel of the map. The workspace already warms it when a map loads
   * (`warmDetection`), so handing it over is free here — and `traceLasso` taking it
   * as a parameter rather than fetching it is what keeps a detection module from
   * deciding, inside a gesture, to spend a second of the user's time.
   *
   * IT STAYS IN DETECT MODE, like the click, so several regions can be taken in a row.
   */
  traceLassoStroke(stroke) {
    if (!source) return null;
    setStatus(`Refining a ${stroke.length}-point stroke…`);
    const result = traceLasso(source, stroke, {
      slackPercent: detectSettings.lassoSlackPercent,
      vertexBudget: detectSettings.vertexBudget,
      refineTolerance: detectSettings.refineTolerance,
      // Only if it is already built. A cold field here would be a one-second freeze
      // at the end of a drag, which reads as the tool having hung; the honest
      // alternative is a slightly looser boundary on the first lasso of a session.
      field: edgeFieldReady(source) ? edgeField(source) : null,
    });
    if (result.error) {
      setStatus(`Nothing traced — ${result.error}.`);
      return null;
    }
    lastLasso = result;
    const id = store.addShape(result.points, { name: nextLassoName() });
    const megapixels = (result.pixels / 1_000_000).toFixed(2);
    setStatus(
      `Lassoed ${result.points.length} vertices from ${megapixels} Mpx inside the stroke ` +
        // The slack is stated in PIXELS even though it is set as a percentage: the
        // percentage is the control, the pixel count is what actually happened, and
        // when a result is wrong the pixel count is the number worth knowing.
        `(slack ${detectSettings.lassoSlackPercent}% = ${result.slack}px; ${result.snapped} of ${result.points.length} ` +
        `points pulled onto linework, by ${result.moved.toFixed(1)}px on average). ${Math.round(result.ms)}ms. ` +
        'Press I to see it on its own.',
    );
    return id;
  },

  /**
   * Shows only the selected layer's art, everything else dimmed — the mask view.
   *
   * IT IS A VIEW AND NOT AN EDIT, so it opens no transaction and leaves no undo
   * entry. A toggle that filled the undo history would make Ctrl+Z stop meaning
   * "take back what I changed", which is the one thing undo has to keep meaning.
   */
  /**
   * Ctrl+G: the selected layers become a new group. Select several by Ctrl- or
   * Shift-clicking rows in the layer list (decision 44); more can join later by
   * dragging rows onto the group, or by being drawn while a member is selected.
   */
  groupSelection() {
    const shape = store.selectedShape;
    if (!shape) {
      setStatus('Select a layer first — it becomes the first layer of the new group.');
      return null;
    }
    // Every layer selected in the list (decision 44), not only the primary.
    const ids = store.selectedShapeIds;
    const id = store.createGroup(ids);
    setStatus(
      ids.length > 1
        ? `${ids.length} layers grouped as ${store.groupById(id).name}. Layers you draw now land in it too.`
        : `“${shape.name}” is in ${store.groupById(id).name}. Layers you draw now land in it too.`,
    );
    return id;
  },

  /** Isolates a whole group, or stops. A view; see `isolatedGroupId`. */
  toggleIsolateGroup(groupId) {
    isolatedGroupId = isolatedGroupId === groupId ? null : groupId;
    if (isolatedGroupId) isolate = false;
    const group = store.groupById(isolatedGroupId);
    setStatus(group ? `Showing only the layers in “${group.name}”. Press I or Esc to come back.` : 'Showing the whole map again.');
    panelsDirty = true;
    requestRender();
    return isolatedGroupId;
  },

  toggleIsolate() {
    // I leaves a GROUP isolate first, so the same key always gets you out.
    if (isolatedGroupId) return actions.toggleIsolateGroup(isolatedGroupId);
    if (!store.selectedShape) {
      setStatus('Select a layer first — isolate shows one layer on its own.');
      return false;
    }
    isolate = !isolate;
    setStatus(
      isolate
        ? `Showing only “${store.selectedShape.name}”. This is the art that layer will export. Press I to come back.`
        : 'Showing the whole map again.',
    );
    panelsDirty = true;
    requestRender();
    return isolate;
  },

  /**
   * THE HOVER GHOST: the region a click at `point` would select, approximately.
   *
   * Runs `tracePreview`, which works on a quarter-scale copy of the map — see its
   * header for why that is the only way this can keep up with a mouse. The real
   * detection still happens at full resolution on the click, so the ghost being
   * approximate costs nothing.
   *
   * IT RETURNS THE MEASURED COST with the shape, and the status line prints it.
   * That is not debug output left in by accident: "a fast preview" was the request,
   * and a number on screen is how anyone — including a future session on a much
   * larger map — can tell whether it is still fast without instrumenting anything.
   *
   * Errors are swallowed to null rather than shown. A hover is not an action, and a
   * message that appears and disappears as the pointer crosses a speck of noise is
   * worse than no message; the click still reports properly.
   */
  previewRegionAt(point) {
    if (!source) return null;
    const started = performance.now();
    const result = tracePreview(source, point, {
      tolerance: detectSettings.colourTolerance,
      invert: detectSettings.invert,
    });
    const ms = performance.now() - started;
    if (result.error) return null;
    lastGhostMs = ms;
    setStatus(
      `Click to trace this region — about ${(result.pixels / 1_000_000).toFixed(1)} Mpx, ` +
        `${result.points.length} vertices in the preview. Ghost took ${ms.toFixed(1)}ms.`,
    );
    return { points: result.points, ms, pixels: result.pixels };
  },

  /**
   * Builds the gradient field before anybody needs it.
   *
   * On the benchmark map this is a `getImageData` of 72 MB plus a Sobel pass over
   * 18 million pixels: about a third of a second, once per map. Paid here, right
   * after the map loads while the user is still reading the status line, it is
   * invisible. Paid on the first vertex drag it is a freeze in the middle of a
   * gesture, which reads as the tool being broken. `requestIdleCallback` so it does
   * not compete with the first paint of the map itself.
   */
  warmDetection() {
    if (!source || (edgeFieldReady(source) && previewPixelsReady(source))) return;
    const map = source;
    const build = () => {
      if (map !== source) return; // a different map was loaded in the meantime
      try {
        edgeField(map);
        // The downsampled copy the hover ghost traces. Built here for the same
        // reason the gradient field is: paid while the user is still reading the
        // status line it is invisible, and paid on the first hover in detect mode
        // it is a stall at exactly the moment the feature is meant to feel instant.
        previewPixels(map);
      } catch (error) {
        // Not fatal: snapping simply will not snap, and everything else works.
        // Refusing to open the workspace because a detector could not allocate is
        // the decision-16 mistake in a new place.
        console.warn('[diorama] could not build the edge field:', error.message);
      }
    };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(build, { timeout: 3000 });
    else setTimeout(build, 300);
  },

  fitMap() {
    if (!source) return;
    camera.fitBounds({ x: 0, y: 0, width: source.width, height: source.height }, viewport, { padding: 32, maxZoom: 2 });
  },

  zoomTo100() {
    camera.setZoomAtScreen(viewport.width / 2, viewport.height / 2, 1);
  },

  zoomBy(factor) {
    camera.zoomAtScreen(viewport.width / 2, viewport.height / 2, factor);
  },

  /**
   * Frames one layer, and selects it ONLY IF IT WAS NOT ALREADY SELECTED.
   *
   * The selection is load-bearing: vertex handles are drawn for the selected shape
   * and nothing else, and the only hit-testing the tool does is against the selected
   * shape — so zoom-to-layer on some other layer has to select it, or it frames a
   * polygon the user cannot grab.
   *
   * But it used to select unconditionally, and `select(id, null)` empties the vertex
   * set. So the one workflow the button exists for — box-select a run of unwanted
   * anchors on a dense auto-traced contour, zoom in to check before deleting them —
   * threw the selection away on the way in. Re-selecting a layer that is already
   * selected has nothing to add and one thing to lose, so it is skipped. Decision 35.
   */
  zoomToShape(shapeId) {
    const shape = store.shapeById(shapeId);
    if (!shape) return;
    const bounds = polygonBounds(shape.points);
    camera.fitBounds(bounds, viewport, { padding: 80, maxZoom: 4 });
    if (store.selectedShapeId !== shapeId) store.select(shapeId, null);
  },

  /**
   * Copies the selected layer. The copy lands directly above its original in the
   * same place, so the only visible feedback is the layer list -- which is why the
   * status line says what happened. See `copyShape` in model/shape.js for why it is
   * not offset.
   */
  duplicateSelection() {
    const shape = store.selectedShape;
    if (!shape) {
      setStatus('Select a layer first — duplicating copies the selected one.');
      return null;
    }
    const id = store.duplicateShape(shape.id);
    const copy = store.shapeById(id);
    setStatus(`Duplicated “${shape.name}” as “${copy?.name}”, in the same place and directly above it. Drag its vertices to make it a different shape.`);
    return id;
  },

  toggleSelectionHidden() {
    const shape = store.selectedShape;
    if (!shape) return;
    // Several layers selected in the list (decision 44): hide or show them all,
    // in one step. Hidden if any was showing, the way the group eye works.
    const ids = store.selectedShapeIds;
    if (ids.length > 1) {
      const hide = ids.some((id) => !store.shapeById(id).hidden);
      store.begin(hide ? 'hide layers' : 'show layers');
      for (const id of ids) store.updateShape(id, { hidden: hide });
      store.end();
      setStatus(`${ids.length} layers ${hide ? 'hidden on the canvas. Still exported.' : 'shown again.'}`);
      return;
    }
    store.updateShape(shape.id, { hidden: !shape.hidden }, shape.hidden ? 'show layer' : 'hide layer');
    setStatus(
      shape.hidden
        ? `“${shape.name}” hidden on the canvas. It is still exported.`
        : `“${shape.name}” shown again.`,
    );
  },

  /**
   * What Delete and Backspace remove, narrowest target first.
   *
   * ==========================================================================
   * HOVER BEATS SELECTION, EXCEPT WHEN THE HOVERED VERTEX IS IN THE SELECTION.
   * ==========================================================================
   *
   * The order is the whole feature, so it is worth stating why it is this order.
   * Emanuele's report was that pruning a detected polygon meant "single click on each
   * [anchor] and press delete" — a click, a key, a click, a key, several dozen times.
   * Deleting WHAT THE POINTER IS OVER removes the click from that loop entirely, so
   * it is first: it is the single biggest saving in the workflow described.
   *
   * The exception is the one case where hover-first would be actively wrong. Having
   * box-selected twelve anchors, the pointer is almost certainly resting on one of
   * them — so "delete the hovered one" would quietly throw away the selection the
   * user just built and remove exactly one vertex instead of twelve. When the hovered
   * vertex is part of the set, the set is plainly what is meant.
   *
   * Only with no vertex under the pointer and none selected does Delete take the
   * whole layer, which is the behaviour this key already had.
   */
  deleteSelection() {
    const shape = store.selectedShape;
    if (!shape) return;

    const hovered = tool.hoveredVertex;
    const selected = store.selectedVertices;
    const hoveringSelected = hovered?.shapeId === shape.id && selected.includes(hovered.index);

    if (hovered && !hoveringSelected) {
      if (!store.removeVertices(hovered.shapeId, [hovered.index])) {
        setStatus(store.removalProblem(hovered.shapeId, [hovered.index]));
      }
      return;
    }

    if (selected.length > 0) {
      if (!store.removeVertices(shape.id, selected)) {
        setStatus(store.removalProblem(shape.id, selected));
        return;
      }
      // Said out loud because one Ctrl+Z undoing twelve deletions is the promise
      // being made, and a promise nobody is told about is one nobody relies on.
      setStatus(
        selected.length === 1
          ? 'Vertex removed. Ctrl+Z puts it back.'
          : `${selected.length} vertices removed in one step. Ctrl+Z puts them all back.`,
      );
      return;
    }

    // Several layers selected in the list: all of them, in one undo step.
    const ids = store.selectedShapeIds;
    if (ids.length > 1) {
      store.removeShapes(ids);
      setStatus(`${ids.length} layers deleted in one step. Ctrl+Z puts them all back.`);
      return;
    }
    store.removeShape(shape.id);
  },

  /** Arrow-key nudge of the selected vertices, or the whole shape. */
  nudge(dx, dy) {
    const shape = store.selectedShape;
    if (!shape || !source) return;
    const selected = store.selectedVertices;
    if (selected.length > 0) {
      // One command for the whole set, so a nudge of twelve anchors is one undo
      // step for the same reason a drag of them is.
      const result = store.translateVertices(shape.id, selected, dx, dy, selected.length === 1 ? 'nudge vertex' : 'nudge vertices', source);
      if (!result.ok) setStatus(result.reason);
      return;
    }
    store.translateShape(shape.id, dx, dy, 'nudge shape');
  },

  /**
   * Writes one layer to a PNG on disk.
   *
   * Rendering happens off-screen at the source map's full size and has nothing to
   * do with the canvas on screen, so the zoom the user happens to be at makes no
   * difference to the file -- the same guarantee the handout editor's export makes.
   */
  /**
   * The steps of a hill, as ordinary layers above the footprint, each sitting on the
   * one below. One undo step. A top layer ends up sitting on the last of them.
   */
  makeTerraces({ steps, ledge, rise, roughness }) {
    const plan = terracePlan();
    if (plan.error || !source) return setStatus(plan.error ?? 'Load a map first.');
    const { footprint, top } = plan;
    if (footprint.holes?.length) return setStatus('Terraces need a layer without holes.');
    terraceSeed += 1;
    const rings = terraceRings(footprint, { top, steps, ledge, roughness, seed: terraceSeed, source });
    if (rings.length === 0) return setStatus('No room for a step in there. Try a narrower ledge.');

    store.begin('make terraces');
    try {
      let below = footprint.id;
      const made = rings.map((points, i) => {
        below = store.addShape(points, { name: `${footprint.name} step ${i + 1}`, height: rise, sitsOn: below, groupId: footprint.groupId ?? null });
        return below;
      });
      if (top) store.setSitsOn(top.id, below);
      // Directly above the footprint, so a top that was already there stays above them.
      const order = store.shapes.map((shape) => shape.id).filter((id) => !made.includes(id));
      order.splice(order.indexOf(footprint.id) + 1, 0, ...made);
      if (top && order.indexOf(top.id) < order.indexOf(below)) {
        order.splice(order.indexOf(top.id), 1);
        order.splice(order.indexOf(below) + 1, 0, top.id);
      }
      store.setShapeOrder(order);
      // What was selected stays selected, so undo and one more press is another try.
      store.selectShapes(top ? [top.id, footprint.id] : [footprint.id], footprint.id);
    } finally {
      store.end();
    }
    const short = rings.length < steps ? ` The layer only had room for ${rings.length} of ${steps}.` : '';
    setStatus(`${rings.length} step${rings.length === 1 ? '' : 's'} added. Nudge them to follow the art, or undo and try again for a different edge.${short}`);
    return rings.length;
  },

  async exportShape(shapeId) {
    const shape = store.shapeById(shapeId);
    if (!shape || !source) return null;
    setStatus(`Rendering ${shape.name} at ${source.width} × ${source.height}…`);
    const started = performance.now();
    // A layer with holes is several files, one per hole-free piece (decision 47);
    // the units are computed against the whole stack so the cut prefers to hide
    // under a higher layer, exactly as "export all" would cut it.
    const units = exportUnits(store.shapes).filter((unit) => unit.sourceShapeId === shape.id);
    let name = null;
    let stats = null;
    let written = null;
    let bytes = 0;
    for (const unit of units) {
      const rendered = renderUnit(unit);
      stats = rendered.stats;
      const blob = await canvasToBlob(rendered.canvas);
      bytes += blob.size;
      name = layerFileName(source.name, unit);
      // Through the same destination as "export all", so one layer and thirteen
      // layers never end up in two different places.
      written = await activeDestination().write(name, blob);
      if (!written.ok) break;
    }
    const elapsed = Math.round(performance.now() - started);
    if (!written?.ok) {
      setStatus(`Could not write ${name}: ${written?.error ?? 'nothing to export'}`);
      return null;
    }
    if (units.length > 1) {
      setStatus(`Exported ${shape.name} as ${units.length} hole-free pieces. ${elapsed}ms.`);
      return { name, stats, bytes, path: written.path ?? null, pieces: units.length };
    }
    setStatus(
      `Exported ${written.relative ?? name} — ${stats.width} × ${stats.height}, bleed ${stats.bleed}px, ` +
        `edge colour sampled ${stats.sampleInset}px inside, ${stats.border}px transparent border. ${elapsed}ms.`,
    );
    return { name, stats, bytes, path: written.path ?? null };
  },

  /**
   * HOLES (stage 6, decision 47). "Cut out" with two layers selected: the one
   * that contains the other gets it as a hole. Both layers are kept -- the usual
   * case is a courtyard traced as its own low layer AND cut out of the wall round
   * it, and losing either would be wrong.
   */
  cutCandidate() {
    const ids = store.selectedShapeIds;
    if (ids.length !== 2) return null;
    const [a, b] = ids.map((id) => store.shapeById(id));
    for (const [outer, inner] of [[a, b], [b, a]]) {
      if (validateHole(outer, inner.points).ok) return { outer, inner };
    }
    return null;
  },

  cutHole(candidate = actions.cutCandidate()) {
    if (!candidate) {
      setStatus('Select two layers, one inside the other (Ctrl+click their rows), to cut one out of the other.');
      return false;
    }
    const result = store.addHole(candidate.outer.id, candidate.inner.points, 'cut layer out');
    setStatus(
      result.ok
        ? `“${candidate.inner.name}” is now a hole in “${candidate.outer.name}”; both layers are kept. The red dashed line is where it will be cut for TTS.`
        : result.reason,
    );
    return result.ok;
  },

  drawHole(shapeId = store.selectedShapeId) {
    if (!shapeId) {
      setStatus('Select the layer to cut a hole in first.');
      return;
    }
    store.select(shapeId, null);
    tool.startDrawingHole(shapeId);
  },

  /**
   * Writes EVERY layer, bottom of the stack first.
   *
   * Bottom-first so the downloads folder is in the same order as the stack, which
   * is the order they get dropped into TTS. The sequencing, the gap between
   * downloads and the collision-numbered filenames all live in
   * `export/export-all.js` with the reasons.
   */
  async exportAllShapes() {
    if (!source || store.shapes.length === 0) return null;
    const total = store.shapes.length;
    // UNITS, not shapes: a layer with holes is one file per hole-free piece.
    const result = await exportAllLayers(source, exportUnits(store.shapes), {
      ...exportSettings,
      shadeFor: shaderFor(store.shapes, exportSettings.shadows),
      destination: activeDestination(),
      onProgress: ({ done, name }) => setStatus(`Exporting ${done + 1} of ${total} — ${name}…`),
      // The panel is told about every layer as it is rendered and again as it
      // lands; see ui/export-panel.js for why a thumbnail is the part that matters.
      onLayer: (event) => exportPanel.reportLayer(event),
    });
    // The board the layers stand on needs its shadows too, or every one of them would
    // stop dead where the lowest layer ends.
    if (exportSettings.shadows.on) {
      const name = shadedMapFileName(source.name);
      const written = await activeDestination().write(name, await canvasToBlob(renderShadedMap(source, store.shapes, exportSettings.shadows)));
      if (!written.ok) result.failures.push({ name, reason: written.error });
      result.map = written.ok ? { name, path: written.path ?? null } : null;
    }
    const megabytes = (result.files.reduce((sum, file) => sum + file.bytes, 0) / 1_000_000).toFixed(1);
    setStatus(
      `Exported ${result.files.length} of ${total} layers to ${result.destination} — ${megabytes} MB, ` +
        `each ${source.width} × ${source.height}, bleed ${exportSettings.bleed}px, edge colour ${exportSettings.sampleInset}px inside. ` +
        `${result.ms}ms.` +
        (result.map ? ` Plus the map with its shadows, ${result.map.name}.` : '') +
        (result.failures.length > 0 ? ` FAILED: ${result.failures.map((entry) => entry.name).join(', ')}.` : ''),
    );
    panelsDirty = true;
    requestRender();
    return result;
  },

  /** Writes the 3D model into the project's folder, or downloads it when there is no server. */
  async saveModel(built = currentModel()) {
    const name = `${projectName}.glb`;
    try {
      const blob = await modelFile(built, projectName);
      if (!destination.available) {
        downloadBlob(blob, name);
        return { ok: true, where: `${name} to your downloads`, bytes: blob.size };
      }
      const written = await writeModelToServer({ project: projectName, fileName: name, blob });
      if (written.ok) setStatus(`3D model saved to ${written.path}. Import it in TTS as a Custom Object.`);
      return written.ok ? { ok: true, where: written.path, path: written.path, bytes: written.bytes } : written;
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  /** Opens the export dialog. The toolbar and the panel button both come here. */
  openExportPanel() {
    if (!source || store.shapes.length === 0) {
      setStatus('Nothing to export yet — draw or detect a layer first.');
      return;
    }
    exportPanel.open();
  },

  /**
   * Writes the project file into the project's own folder, now, on disk.
   *
   * THE DEFAULT PATH FOR "SAVE", which it was not before: Ctrl+S and the toolbar
   * button both come here, and the download is a separate, named action below. The
   * mechanism is the one the exporter already uses — the app's own server — rather
   * than a second way of getting bytes onto disk; `storage/project-file.js` owns the
   * timing and the status, this is the explicit "do it now".
   *
   * Falls back to the download when there is no server, because that is the only
   * thing a browser can do on its own and refusing would mean a Ctrl+S that does
   * nothing. It says which one happened either way.
   */
  async saveProjectFile() {
    if (!source) return null;
    if (!destination.available) {
      setStatus('No local server, so there is nowhere on disk to save to — downloading a copy instead.');
      return actions.saveProjectCopy();
    }
    setStatus('Writing the project file…');
    const ok = await projectFile.saveNow({ force: true });
    const current = projectFile.status;
    if (!ok) {
      setStatus(`Could not write the project file: ${current.error ?? 'unknown reason'}`);
      return null;
    }
    setStatus(`Project saved to ${current.path}. It carries the map inside it, so it opens anywhere.`);
    return { path: current.path };
  },

  /**
   * Downloads a copy of the project file. What "Save project…" used to be.
   *
   * KEPT AS A NAMED ACTION rather than deleted. The request was that the download
   * stop being the default, not that it stop existing — and it is the only route to
   * a dated snapshot, to a copy on a USB stick, or to a project file at all when the
   * app is being served by something other than its own Node server.
   */
  async saveProjectCopy() {
    if (!source) return null;
    setStatus('Writing a copy…');
    const bundle = buildBundle({ store, source, view: camera.serialise(), exportSettings, detectSettings, projectName });
    const blob = await bundleToFile(bundle);
    const name = projectFileName(source.name);
    downloadBlob(blob, name);
    setStatus(
      `Downloaded a copy as ${name} — ${(blob.size / 1_000_000).toFixed(1)} MB, including the map itself so it opens anywhere. ` +
        'This is a snapshot; the project file in the project folder is the one that keeps itself up to date.',
    );
    return { name, bytes: blob.size };
  },

  openProjectFile() {
    document.getElementById('project-file').click();
  },

  /**
   * Undo, and then make the picture match the document again.
   *
   * ONE DOOR FOR UNDO, which it was not before: Ctrl+Z and the toolbar button both
   * called `store.undo()` directly, and that was fine while nothing undoable could
   * change the map. `replaceSource` can, and `doc.source` is only a DESCRIPTION of
   * the map (see `reconcileSource` above), so an undo that crosses a replacement has
   * to put the bitmap back as well or it leaves the document describing an image
   * nobody is looking at. Redo is the same in the other direction.
   *
   * The reconcile is not awaited. It is a no-op in every case except crossing a
   * replacement, and making undo asynchronous for the other ninety-nine would mean a
   * keypress that repaints a frame late.
   */
  undoStep() {
    if (!store.undo()) return false;
    reconcileSource();
    return true;
  },

  redoStep() {
    if (!store.redo()) return false;
    reconcileSource();
    return true;
  },

  /**
   * Changes where exported layers and the project file are written.
   *
   * ==========================================================================
   * THE CLIENT ASKS AND DISPLAYS; THE SERVER DECIDES.
   * ==========================================================================
   *
   * There is no path validation on this side, and that is deliberate rather than an
   * omission — `export/export-destination.js` has the two reasons, the short version
   * being that a browser cannot resolve a Windows path or stat a directory, so any
   * rule here would be a second, weaker copy of a security check. So this function
   * collects a string, posts it, and shows whatever sentence comes back.
   *
   * @param {?string} [root] `undefined` asks the user; `null` resets to the default.
   */
  async changeExportRoot(root) {
    if (!destination.available) {
      setStatus('No local server, so exports go to your browser’s downloads folder and there is nothing to change.');
      return false;
    }
    let requested = root;
    if (requested === undefined) {
      const answer = await askChoice({
        host: document.body,
        title: 'Where should exports go?',
        message: [
          'A folder on this machine. Each project gets its own folder inside it, holding that map’s layer PNGs and its project file.',
          'It has to exist already, and it cannot be a system folder or a folder containing this app — the server checks and will say so.',
        ],
        field: { label: 'Folder', value: destination.root ?? '', placeholder: 'D:\\maps\\dioramas' },
        choices: [
          { id: 'set', label: 'Use this folder', hint: 'Remembered until you change it again.' },
          { id: 'default', label: 'Back to the default', hint: `The app’s own exports folder${destination.defaultRoot ? ` (${destination.defaultRoot})` : ''}.` },
          { id: 'cancel', label: 'Cancel' },
        ],
      });
      if (answer === null || answer.choice === 'cancel') return false;
      requested = answer.choice === 'default' ? null : answer.value.trim();
    }

    const result = await setExportRoot(requested);
    if (!result.ok) {
      // The server's own sentence, verbatim. It is the one place that knows why, and
      // paraphrasing it here would be a second message to keep in step.
      setStatus(`That folder was refused — ${result.error}`);
      return false;
    }
    destination = { ...destination, root: result.root, defaultRoot: result.defaultRoot, isDefault: result.isDefault };
    // The project file lives under the root, so the copy this session has been
    // keeping current is at the old path. Forgetting makes the next save write the
    // new one rather than skipping it as unchanged.
    projectFile.forget();
    exportPanel.redraw();
    panelsDirty = true;
    requestRender();
    setStatus(`Exports and the project file now go to ${result.root}.`);
    // Written immediately, so the new folder is not empty until the next edit.
    projectFile.saveNow({ force: true });
    return true;
  },

  /**
   * Shows the export folder in whatever the user browses files with.
   *
   * NOT WINDOWS EXPLORER SPECIFICALLY — he uses Directory Opus, and the server opens
   * the folder through the OS's registered handler rather than by naming a program.
   * The reasoning, and why that is also the safer route, is in
   * `server/diorama-export-root.js`.
   */
  async openExportFolderNow() {
    if (!destination.available) {
      setStatus('No local server — these files go to your browser’s downloads folder, which only your browser knows the path of.');
      return false;
    }
    const result = await openExportFolder(safeSegment(projectName) === null ? null : projectName);
    if (!result.ok) {
      setStatus(`Could not open the folder — ${result.error}`);
      return false;
    }
    setStatus(`Opened ${result.path}.`);
    return true;
  },
};

/**
 * Which question the one `#map-file` input is answering.
 *
 * ONE INPUT AND A FLAG rather than two hidden `<input type="file">` elements. The two
 * callers want the same picker with the same `accept`, and the only difference is
 * what happens to the file — so a second element would be a second thing to keep in
 * step for no gain. Reset to `'load'` after every use so a stale intent cannot make
 * the toolbar's "Load map…" silently replace instead.
 */
let mapInputIntent = 'load';

/**
 * Adopts a freshly loaded map. Replaces the document, so this is the "start
 * again" door; `restore` below is the "carry on" door.
 */
async function useSource(next) {
  releaseSourceMap(source);
  source = next;
  rememberSourceBytes(next);
  store.setSource({ name: next.name, width: next.width, height: next.height });
  // The export folder is named after the map by default, which is the name the
  // user would have typed anyway. `suggestProjectName` only ever produces a name
  // the server will accept; the user can still change it in the export dialog.
  projectName = suggestProjectName(next.name);
  needsInitialFit = true;
  // A different project in a different folder, so the file this session has been
  // keeping current is not the one the next save should skip as unchanged.
  projectFile.forget();
  setStatus(
    `${next.name} — ${next.width} × ${next.height} px. ` +
      'Press P to draw a shape by hand, or D to click a region and have it traced.',
  );
  actions.warmDetection();
  requestRender();
}

/**
 * A default name for a traced layer, numbered and distinct from "layer N".
 *
 * Deliberately different from the hand-drawn default: a folder of thirteen exported
 * PNGs is easier to reason about when the ones that came from the detector say so,
 * and a detected layer is the one most likely to need checking against the art. The
 * OBJECT is identical -- only the default text differs.
 */
function nextDetectedName() {
  return nextFreeName('region');
}

/**
 * A default name for a lassoed layer.
 *
 * Its own prefix, for the same reason "region N" is not "layer N": the three ways a
 * layer can arrive have different failure modes, and a folder of thirteen exported
 * PNGs is easier to audit when the name says which one to be suspicious of. A lassoed
 * layer is the one whose boundary came from a classifier, so it is the one worth
 * isolating and looking at.
 */
function nextLassoName() {
  return nextFreeName('lasso');
}

function nextFreeName(prefix) {
  const taken = new Set(store.shapes.map((shape) => shape.name));
  for (let n = 1; ; n += 1) {
    const candidate = `${prefix} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// --- panels -----------------------------------------------------------------

const tool = createPolygonTool({
  // A hole drawn with the ordinary draw gesture goes to the layer it was started
  // for; the store refuses one that is not inside it, with the reason.
  onHoleDrawn: (shapeId, ring) => store.addHole(shapeId, ring, 'draw hole'),
  canvas,
  store,
  camera,
  getSource: () => source,
  requestRender,
  getSnapTolerance: () => detectSettings.snapTolerance,
  // The tool reports WHERE a detect click landed and does no detection itself:
  // tracing a region needs the store, the status line and the detect settings, none
  // of which a pointer state machine should know about.
  onDetect: (point) => actions.detectRegionAt(point),
  onLasso: (stroke) => actions.traceLassoStroke(stroke),
  onPreviewRegion: (point) => actions.previewRegionAt(point),
  onStatus: setStatus,
});

const shapesPanel = createShapesPanel({
  host: document.getElementById('panel-shapes'),
  store,
  onZoomTo: (id) => actions.zoomToShape(id),
  onDuplicate: (id) => {
    store.select(id, null);
    actions.duplicateSelection();
  },
  // The background row's two buttons. The panel renders them and knows nothing
  // about file pickers or dimension mismatches; see its header.
  onReplaceSource: () => actions.pickReplacementMap(),
  onFitSource: () => actions.fitMap(),
  isolatedGroupId: () => isolatedGroupId,
  onIsolateGroup: (groupId) => actions.toggleIsolateGroup(groupId),
});

const inspector = createShapeInspector({
  host: document.getElementById('panel-inspector'),
  store,
  getSource: () => source,
  // The panel leads with the controls for whatever tool is active; see its header.
  getToolMode: () => tool.mode,
  getDestinationLabel: () => destinationSummary(destination, projectName),
  getExportSettings: () => ({ ...exportSettings }),
  setExportSettings: (patch) => {
    exportSettings = { ...exportSettings, ...patch };
    panelsDirty = true;
    // Export settings are saved with the document, so changing one is worth a
    // save -- they are a property of this decomposition, not a global preference.
    autosave.schedule();
    requestRender();
  },
  getDetectSettings: () => ({ ...detectSettings }),
  setDetectSettings: (patch) => {
    detectSettings = { ...detectSettings, ...patch };
    panelsDirty = true;
    autosave.schedule();
    requestRender();
  },
  getTerracePlan: () => terracePlan(),
  onOpenModel: () => preview3d.open({ model: true }),
  onMakeTerraces: (options) => actions.makeTerraces(options),
  onExport: (id) => actions.exportShape(id),
  onExportAll: () => actions.openExportPanel(),
  onDrawHole: (id) => actions.drawHole(id),
  cutCandidate: () => actions.cutCandidate(),
  onCutHole: (candidate) => actions.cutHole(candidate),
  describeHoles: (shape) => holesInfo(shape),
  onPickParent: (shapeId) => armParentPick(shapeId),
  pickingParentFor: () => pickingParentFor,
  onSitsOnRefused: (reason) => setStatus(reason),
});

/**
 * The export dialog. Appended to the body rather than to a sidebar: it is modal
 * over the whole workspace while it runs, for the reasons in its header.
 */
const exportPanel = createExportPanel({
  host: document.body,
  // UNITS (decision 47): the dialog lists what will actually be written, so a
  // layer with a courtyard shows as its pieces, each with its own thumbnail.
  getShapes: () => exportUnits(store.shapes),
  getSource: () => source,
  getProjectName: () => projectName,
  setProjectName: (name) => {
    projectName = name;
    panelsDirty = true;
    // Saved with the document, like the export and detect settings: it names this
    // decomposition rather than the user.
    autosave.schedule();
    requestRender();
  },
  getDestination: () => destination,
  // The two buttons stage 5.3 added beside the path. The panel offers them; the
  // prompt, the server call and the status line are the workspace's job.
  onChangeRoot: (root) => actions.changeExportRoot(root),
  onOpenFolder: () => actions.openExportFolderNow(),
  // THE SAME CALL THE EXPORTER MAKES, with the same settings, so the dialog's preview
  // is the file rather than a second opinion about it. Stage 4's thumbnails came from
  // the exported canvas for exactly this reason; the only change in stage 5 is that
  // they can now be produced before the export rather than during it.
  renderLayer: (unit) => renderUnit(unit).canvas,
  onRun: () => actions.exportAllShapes(),
});

const preview3d = createPreview3d({
  host: document.body,
  getSource: () => source,
  getShapes: () => store.shapes,
  // The whole layer rather than its pieces: the cut is hidden in game.
  renderLayer: (shape) => renderUnit(shape).canvas,
  renderGround: () => renderShadedMap(source, store.shapes, exportSettings.shadows),
  buildModel: () => currentModel(),
  getModelSettings: () => exportSettings.model,
  setModelSettings: (patch) => {
    exportSettings = { ...exportSettings, model: normaliseModel({ ...exportSettings.model, ...patch }) };
    autosave.schedule();
  },
  saveModel: (built) => actions.saveModel(built),
});

/** The stack as one 3D model, with the settings it would be saved with (decision 59). */
function currentModel() {
  return buildModel({ source, shapes: store.shapes, model: exportSettings.model, shadows: exportSettings.shadows });
}

/**
 * What "Make terraces" would work on: the selected layer alone, or two selected
 * layers when one is drawn inside the other (docs/diorama-maker.md D2).
 */
function terracePlan() {
  const picked = store.selectedShapeIds.map((id) => store.shapeById(id)).filter(Boolean);
  if (picked.length === 2) {
    const [a, b] = picked;
    if (contains(a, b)) return { footprint: a, top: b };
    if (contains(b, a)) return { footprint: b, top: a };
    return { error: 'Neither of the two selected layers is inside the other.' };
  }
  if (picked.length !== 1) return { error: 'Select one layer, or a footprint and its top.' };
  return { footprint: picked[0], top: null };
}

/**
 * PICKING A PARENT (decision 49): "Pick" next to Sits on arms this, and the next
 * layer that becomes selected -- by its row or its polygon, whichever the user
 * clicked -- is taken as the parent instead. The armed layer is then selected
 * again, so the panel stays on the layer being edited. Clicking empty canvas
 * (which selects nothing) or Esc disarms it.
 */
function armParentPick(shapeId) {
  pickingParentFor = shapeId;
  if (shapeId) setStatus('Click the layer this one sits on — its row in Layers, or its shape on the map. Esc cancels.');
  panelsDirty = true;
  requestRender();
}

store.subscribe(({ kind } = {}) => {
  if (pickingParentFor && kind === 'selection') {
    const child = pickingParentFor;
    const picked = store.selectedShapeId;
    if (picked === child) return;
    pickingParentFor = null;
    if (picked && store.shapeById(child)) {
      const parent = store.shapeById(picked);
      const result = store.setSitsOn(child, picked, 'pick sits on');
      setStatus(result.ok ? `“${store.shapeById(child).name}” now sits on “${parent.name}”.` : result.reason);
    } else {
      setStatus('Picking cancelled.');
    }
    if (store.shapeById(child)) store.select(child, null);
  }
});

store.subscribe(({ kind } = {}) => {
  if (kind === 'document') documentRevision += 1;
  panelsDirty = true;
  requestRender();
});

// --- persistence ------------------------------------------------------------

/**
 * WHY THIS IS THE STAGE 2 FEATURE THAT MATTERS MOST. Stage 1 lost every polygon
 * on reload, which made the workspace unusable for real work regardless of how
 * good the editing was: nobody cuts thirteen layers out of a map in one sitting
 * without a browser reload, a crash or a closed tab in between.
 *
 * The timing behaviour is `storage/autosave.js`, shared with the handout editor.
 * The format is `storage/diorama-workspace.js`. This is only the wiring.
 */
const autosave = createAutosave({
  store,
  save: () => writeWorkspace(buildBundle({ store, source, view: camera.serialise(), exportSettings, detectSettings, projectName })),
  onStatus: ({ state, at }) => {
    saveStatus.classList.toggle('is-failed', state === 'failed');
    saveStatus.classList.toggle('is-saving', state === 'saving');
    if (state === 'saving') saveStatus.textContent = 'Saving…';
    else if (state === 'failed') saveStatus.textContent = 'Not saved';
    else if (state === 'saved') saveStatus.textContent = `Saved ${at.toLocaleTimeString()}`;
  },
});

/**
 * THE SECOND DURABLE COPY: the project file in the project's own folder.
 *
 * `storage/project-file.js` owns the format reuse, the throttle and the
 * skip-if-unchanged rule; this is the wiring plus the one piece of UI that makes the
 * three places the work lives distinguishable (see that file's header).
 *
 * The indicator is a BUTTON because it does something: it opens the folder it names.
 * That is the second home for "show me the folder" — the other is in the export
 * dialog — and it is here because this is where the user is told a file was written,
 * which is exactly when they might want to look at it.
 */
const projectFile = createProjectFileSaver({
  buildBundle: () => buildBundle({ store, source, view: camera.serialise(), exportSettings, detectSettings, projectName }),
  getSource: () => source,
  getProjectName: () => projectName,
  getDestination: () => destination,
  onStatus: ({ state, at, path, error }) => {
    projectStatus.classList.toggle('is-failed', state === 'failed');
    projectStatus.classList.toggle('is-saving', state === 'saving');
    // Disabled when there is nothing to open, so the one control that is also a
    // status line never offers an action it cannot perform.
    projectStatus.disabled = state === 'off';
    if (state === 'off') {
      projectStatus.textContent = 'No project file';
      projectStatus.title = source
        ? 'A project file needs the app’s own local server. Use “Save a copy…” to download one instead.'
        : 'Load a map first.';
    } else if (state === 'saving') {
      projectStatus.textContent = 'Project file…';
      projectStatus.title = 'Writing the project file';
    } else if (state === 'failed') {
      projectStatus.textContent = 'Project file not saved';
      // The reason is in the tooltip rather than the label: the label has to fit in a
      // toolbar, and a truncated reason is worse than a reason one hover away.
      projectStatus.title = error ? `Could not write it — ${error}` : 'Could not write the project file';
    } else if (state === 'saved') {
      // NAMED, so it cannot be mistaken for the IndexedDB indicator beside it. "Saved
      // 14:32" and "Project file 14:31" are two different claims and both are true.
      projectStatus.textContent = `Project file ${at.toLocaleTimeString()}`;
      projectStatus.title = `${path}\n\nClick to show the folder.`;
    }
  },
});

/**
 * The document changed, so the file on disk is out of date — ask for a write.
 *
 * Its own subscription rather than a call inside the IndexedDB autosave's `save`,
 * because the two have deliberately different clocks and chaining them would give
 * the project file the autosave's cadence, which is the one thing
 * `storage/project-file.js` exists to avoid. Selection changes are ignored here for
 * the same reason they are there.
 */
store.subscribe(({ kind }) => {
  if (kind === 'document') projectFile.schedule();
});

/**
 * Puts a saved bundle back: the map first, then the document, then the view.
 *
 * ORDER MATTERS, for the same reason `storage/project.js` says so: the document is
 * what triggers a repaint, and polygon coordinates are pixels of the map, so a
 * document applied before its image is in place draws a set of polygons over
 * nothing for one frame and — worse — an export taken in that window would render
 * against no source at all.
 *
 * Autosave is suspended for the duration, or restoring would immediately write the
 * restored workspace back: harmless, but it turns "open a file" into a write the
 * user did not ask for and makes the save timestamp lie about when the work was
 * done.
 *
 * @param {Object} bundle
 * @param {'autosave'|'file'} from
 * @returns {Promise<boolean>}
 */
async function restore(bundle, from) {
  autosave.setEnabled(false);
  // The project file is suspended for the same reason and more sharply: a restore
  // that wrote itself straight back out would stamp the file on disk with the time it
  // was OPENED, and that timestamp is the one thing the indicator promises is true.
  projectFile.setEnabled(false);
  try {
    if (!bundle?.map?.blob) {
      // A bundle with no map is a bundle with no coordinate space. Refused here
      // rather than half-applied; `readWorkspace` already refuses the IndexedDB
      // version of this, so reaching it means a hand-edited or truncated file.
      saveStatus.textContent = 'That project has no map in it';
      saveStatus.classList.add('is-failed');
      return false;
    }

    const loaded = await loadSourceMapFromBlob(bundle.map.blob, bundle.map.name ?? 'map');
    if (!store.replaceDocument(bundle.document)) {
      releaseSourceMap(loaded);
      saveStatus.textContent = 'That project was written by a newer version of Scriptorium';
      saveStatus.classList.add('is-failed');
      return false;
    }
    releaseSourceMap(source);
    source = loaded;
    rememberSourceBytes(loaded);

    // Defaulted individually like the detect settings below, and for the same
    // reason: a stage-2 or stage-3 bundle has no `projectName` at all, and an
    // undefined folder name would make every export fail validation rather than
    // fall back to something sensible.
    projectName = typeof bundle.projectName === 'string' && bundle.projectName
      ? bundle.projectName
      : suggestProjectName(loaded.name);

    if (bundle.exportSettings) {
      exportSettings = {
        bleed: Number.isFinite(bundle.exportSettings.bleed) ? bundle.exportSettings.bleed : DEFAULT_BLEED,
        sampleInset: Number.isFinite(bundle.exportSettings.sampleInset) ? bundle.exportSettings.sampleInset : DEFAULT_SAMPLE_INSET,
        shadows: normaliseShadows(bundle.exportSettings.shadows),
        model: normaliseModel(bundle.exportSettings.model),
      };
    }

    // Every field defaulted individually, because a stage-2 bundle has no
    // `detectSettings` at all and a hand-edited one can have half of them. Trusting
    // the object wholesale would leave `snapTolerance: undefined`, which silently
    // turns snapping off rather than failing.
    if (bundle.detectSettings) {
      const saved = bundle.detectSettings;
      detectSettings = {
        snapTolerance: Number.isFinite(saved.snapTolerance) ? saved.snapTolerance : DEFAULT_SNAP_TOLERANCE,
        colourTolerance: Number.isFinite(saved.colourTolerance) ? saved.colourTolerance : DEFAULT_COLOUR_TOLERANCE,
        vertexBudget: Number.isFinite(saved.vertexBudget) ? saved.vertexBudget : DEFAULT_VERTEX_BUDGET,
        invert: typeof saved.invert === 'boolean' ? saved.invert : true,
        // Stage 5's two. A stage-4 bundle has neither, which is exactly the case the
        // field-by-field defaulting above exists for: trusting the object wholesale
        // would restore `lassoSlackPercent: undefined` and every lasso would then
        // erode the stroke by NaN pixels and come back empty.
        lassoSlackPercent: Number.isFinite(saved.lassoSlackPercent) ? saved.lassoSlackPercent : DEFAULT_LASSO_SLACK_PERCENT,
        refineTolerance: Number.isFinite(saved.refineTolerance) ? saved.refineTolerance : DEFAULT_REFINE_TOLERANCE,
      };
    }

    // Restoring the camera makes reopening feel like never having left. If there
    // is no saved view (an older bundle), fall back to fitting the map in the
    // first frame rather than opening at whatever zoom happens to be set.
    if (!camera.restore(bundle.view)) needsInitialFit = true;

    const count = store.shapes.length;
    const when = bundle.savedAt ? new Date(bundle.savedAt).toLocaleString() : 'earlier';
    setStatus(
      `${source.name} — ${source.width} × ${source.height} px, ${count} layer${count === 1 ? '' : 's'}, ` +
        `${from === 'file' ? 'opened from a project file' : `restored from the autosave of ${when}`}.`,
    );
    panelsDirty = true;
    actions.warmDetection();
    requestRender();
    return true;
  } catch (error) {
    console.warn('[diorama] restore failed:', error.message);
    saveStatus.textContent = 'Could not open that project';
    saveStatus.classList.add('is-failed');
    return false;
  } finally {
    autosave.setEnabled(true);
    projectFile.setEnabled(true);
    // The restored document came from somewhere else, so "unchanged since the last
    // write" is not a question this session can answer about it.
    projectFile.forget();
    // A project opened from a file becomes the autosaved one, so closing the tab
    // after opening a file does not resurrect the previous workspace.
    if (from === 'file') {
      autosave.saveNow();
      // AND the project file, so an opened project is immediately a project file in
      // its own folder. Opening a downloaded copy is how a project gets onto this
      // machine, and leaving it browser-only until the next edit would mean the one
      // place he can see his projects does not list it.
      projectFile.saveNow({ force: true });
    }
  }
}

/**
 * `?fresh=1` ignores whatever was autosaved and opens empty.
 *
 * Two jobs, both borrowed from the handout editor. It is the escape hatch if a
 * saved workspace ever gets into a state that will not open -- otherwise the only
 * way back is the browser's "clear site data", which also takes the handout
 * editor's documents with it. And it is what makes the harness deterministic:
 * without it the second run would restore what the first run left behind, and
 * every assertion about an empty workspace would fail.
 */
function wantsFreshStart() {
  return new URLSearchParams(location.search).has('fresh');
}

// --- keyboard ---------------------------------------------------------------

/**
 * Shortcuts as a table, in the same spirit as `interact/keyboard.js`: the set of
 * keys the workspace answers to should be readable in one place rather than
 * scattered through handlers.
 *
 * A key press is ignored while focus is in a text field, or the height box would
 * eat the digits you type into it -- and the layer list's rename box would eat a
 * Delete as "delete the layer".
 */
const SHORTCUTS = [
  { key: 'v', run: () => tool.cancelDraft() },
  { key: 'p', run: () => source && tool.startDrawing() },
  // D for detect, next to P for pen. Ctrl+D is already duplicate (Photoshop's key),
  // and the Ctrl branch below runs before this table, so the two cannot collide.
  { key: 'd', run: () => tool.startDetecting() },
  // The dialog first: Escape should dismiss the thing in front of you, and the
  // export panel is the only thing in this workspace that is ever in front.
  // Then a group isolate, which is a view you are looking through (decision 41).
  {
    key: 'Escape',
    run: () => {
      if (exportPanel.close()) return;
      if (pickingParentFor) {
        armParentPick(null);
        setStatus('Picking cancelled.');
        return;
      }
      if (isolatedGroupId) {
        actions.toggleIsolateGroup(isolatedGroupId);
        return;
      }
      tool.cancelDraft();
    },
  },
  { key: 'Enter', run: () => tool.mode === 'draw' && tool.closeDraft() },
  // Backspace means "take back the last thing" while drawing and "delete" everywhere
  // else, because a hand that has just hovered a vertex and reached for a delete key
  // should not have to remember which of the two this app wanted. Delete is the same
  // action with no mode split: there is no draft vertex to take back with it.
  { key: 'Backspace', run: () => (tool.mode === 'draw' ? tool.removeLastDraftVertex() : actions.deleteSelection()) },
  { key: 'Delete', run: () => actions.deleteSelection() },
  { key: 'h', run: () => actions.toggleSelectionHidden() },
  // I for isolate, next to H for hide: they are the two ways of controlling what is
  // on screen, and they are opposites — H takes one layer away, I takes everything
  // else away.
  { key: 'i', run: () => actions.toggleIsolate() },
  { key: '0', run: () => actions.fitMap() },
  { key: '3', run: () => preview3d.open() },
  { key: '4', run: () => preview3d.open({ model: true }) },
  { key: '1', run: () => actions.zoomTo100() },
  { key: 'ArrowLeft', run: (event) => actions.nudge(-step(event), 0) },
  { key: 'ArrowRight', run: (event) => actions.nudge(step(event), 0) },
  { key: 'ArrowUp', run: (event) => actions.nudge(0, -step(event)) },
  { key: 'ArrowDown', run: (event) => actions.nudge(0, step(event)) },
];

/** Shift is the "bigger" modifier, as everywhere else in the app. */
const step = (event) => (event.shiftKey ? 10 : 1);

function isTyping(target) {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

window.addEventListener('keydown', (event) => {
  if (isTyping(event.target)) return;

  if (event.code === 'Space' && !event.repeat) {
    tool.setSpaceHeld(true);
    event.preventDefault();
    return;
  }

  if (event.ctrlKey || event.metaKey) {
    const letter = event.key.toLowerCase();
    if (letter === 'z') {
      event.preventDefault();
      // Through the actions, not straight to the store: an undo that crosses a
      // background replacement has to put the IMAGE back too. See `undoStep`.
      if (event.shiftKey) actions.redoStep();
      else actions.undoStep();
      return;
    }
    // Ctrl+D for duplicate, the same key Photoshop uses, which is where this
    // workflow is coming from. preventDefault matters: it is "bookmark this page"
    // otherwise, and the bookmark dialog steals the whole window.
    if (letter === 'd') {
      event.preventDefault();
      actions.duplicateSelection();
      return;
    }
    // Ctrl+G groups, as in Photoshop and in the handout editor (decision 41).
    if (letter === 'g') {
      event.preventDefault();
      if (event.shiftKey) {
        const groupId = store.selectedShape?.groupId;
        if (groupId) store.ungroup(groupId);
      } else {
        actions.groupSelection();
      }
      return;
    }
    if (letter === 's') {
      event.preventDefault();
      // Ctrl+S is the project file on disk and Ctrl+Shift+S is a downloaded copy,
      // which is the same split every other app makes between Save and Save As —
      // and the right way round now that the disk file is the default. Ctrl+S used
      // to be the download, so the key did not change, the thing behind it did.
      if (event.shiftKey) actions.saveProjectCopy();
      else actions.saveProjectFile();
      return;
    }
    return;
  }

  const match = SHORTCUTS.find((entry) => entry.key === event.key);
  if (!match) return;
  event.preventDefault();
  match.run(event);
});

window.addEventListener('keyup', (event) => {
  if (event.code === 'Space') tool.setSpaceHeld(false);
});

// --- toolbar wiring ---------------------------------------------------------

const wire = (id, handler) => document.getElementById(id).addEventListener('click', handler);

/**
 * The icons for the buttons that live in diorama.html.
 *
 * ONE TABLE, in JS rather than in the markup, for the reason at the top of
 * `ui/icons.js`: a codepoint in HTML (`&#xe171;`) is as unreadable as the Unicode
 * glyph it replaced, and the plain-text labels in the markup are what show if this
 * module ever fails to load. The two mode buttons are NOT here -- their labels
 * change with the mode, so `modeButton()` in `updateToolbar` owns them.
 */
for (const [id, name, label] of [
  ['tool-load-map', 'loadMap', 'Load map…'],
  ['tool-benchmark', 'benchmarkMap', 'Try the example map'],
  ['menu-benchmark', 'benchmarkMap', 'Open the example map'],
  ['empty-load', 'loadMap', 'Load map…'],
  ['empty-open', 'openProject', 'Open project…'],
  ['tool-select', 'select', 'Select'],
  ['tool-close-shape', 'closeShape', 'Close shape'],
  ['tool-duplicate', 'duplicate', 'Duplicate'],
  ['tool-undo', 'undo', null],
  ['tool-redo', 'redo', null],
  ['tool-export-all', 'exportAll', 'Export all layers'],
  // "Save project" with no ellipsis, because it no longer asks anything — it writes
  // the file. The ellipsis moved to "Save a copy…", which opens a download.
  ['tool-save-project', 'saveProject', 'Save project'],
  ['tool-save-copy', 'exportAll', 'Save a copy…'],
  ['tool-open-project', 'openProject', 'Open project…'],
  ['tool-zoom-out', 'zoomOut', null],
  ['tool-zoom-in', 'zoomIn', null],
  ['tool-new-group', 'newGroup', 'New group'],
]) {
  setButtonIcon(id, name, label);
}

attachMenu(document.getElementById('file-menu'));
wire('empty-load', () => document.getElementById('tool-load-map').click());
wire('empty-open', () => actions.openProjectFile());
wire('menu-benchmark', () => actions.loadBenchmarkMap());
wire('tool-select', () => tool.cancelDraft());
wire('tool-draw', () => {
  if (tool.mode === 'draw') tool.cancelDraft();
  else tool.startDrawing();
});
wire('tool-detect', () => {
  if (tool.mode === 'detect') tool.cancelDraft();
  else tool.startDetecting();
});
wire('tool-isolate', () => actions.toggleIsolate());
wire('tool-new-group', () => actions.groupSelection());
wire('tool-close-shape', () => tool.closeDraft());
wire('tool-duplicate', () => actions.duplicateSelection());
wire('tool-undo', () => actions.undoStep());
wire('tool-redo', () => actions.redoStep());
wire('tool-zoom-in', () => actions.zoomBy(1.2));
wire('tool-zoom-out', () => actions.zoomBy(1 / 1.2));
wire('tool-zoom-100', () => actions.zoomTo100());
wire('tool-zoom-fit', () => actions.fitMap());
wire('tool-benchmark', () => actions.loadBenchmarkMap());
wire('tool-preview-3d', () => preview3d.open());
wire('tool-model-3d', () => preview3d.open({ model: true }));
wire('tool-export-all', () => actions.openExportPanel());
wire('tool-save-project', () => actions.saveProjectFile());
wire('tool-save-copy', () => actions.saveProjectCopy());
wire('tool-open-project', () => actions.openProjectFile());
// The project-file indicator is also the second "show me the folder" button. See the
// note on `projectFile`'s `onStatus`.
wire('project-status', () => actions.openExportFolderNow());

const mapInput = document.getElementById('map-file');
wire('tool-load-map', () => {
  mapInputIntent = 'load';
  mapInput.click();
});
mapInput.addEventListener('change', () => {
  const file = mapInput.files?.[0];
  const intent = mapInputIntent;
  mapInputIntent = 'load'; // reset first; see the note on the flag
  mapInput.value = ''; // so choosing the same file twice fires again
  if (intent === 'replace') actions.replaceSourceFile(file);
  else actions.loadFile(file);
});

const projectInput = document.getElementById('project-file');
projectInput.addEventListener('change', () => {
  const file = projectInput.files?.[0];
  projectInput.value = ''; // so re-opening the same file fires again
  if (file) openProjectBundle(file);
});

async function openProjectBundle(file) {
  const bundle = await bundleFromFile(file);
  if (!bundle) {
    saveStatus.textContent = 'That file is not a diorama project';
    saveStatus.classList.add('is-failed');
    return;
  }
  await restore(bundle, 'file');
}

/**
 * Drop a file on the canvas: an image is a map, a .json is a project. The same two
 * doors the File menu has, with the same questions asked when there are layers.
 *
 * `dragover` must be cancelled or the browser navigates away to the dropped image,
 * which looks exactly like losing the project.
 */
const holdsFile = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragover', (event) => {
  if (!holdsFile(event)) return;
  event.preventDefault();
  canvasWrap.classList.add('is-dropping');
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) canvasWrap.classList.remove('is-dropping');
});
window.addEventListener('drop', (event) => {
  canvasWrap.classList.remove('is-dropping');
  if (!holdsFile(event)) return;
  event.preventDefault();
  const file = event.dataTransfer.files[0];
  if (!file) return;
  if (/\.json$/i.test(file.name)) openProjectBundle(file);
  else if (file.type.startsWith('image/')) actions.loadFile(file);
  else setStatus(`“${file.name}” is not an image or a project file.`);
});

new ResizeObserver(() => requestRender()).observe(canvasWrap);

// --- boot -------------------------------------------------------------------

/**
 * Exposed for poking at the model from the console and for
 * `server/tools/diorama-smoke.js`. Not an API -- nothing in the app reads it.
 *
 * `renderNow` paints synchronously, which a test needs when it is about to read
 * pixels and cannot rely on an animation frame arriving. `renderLayerPng` and
 * `exportAllLayers` are here so the harness can rasterise layers and inspect them
 * without going through a download, and `actions` so it can check the files that
 * actually land on disk. `shapesPanel.dropBeside` is exposed because a real HTML
 * drag-and-drop cannot be synthesised over the DevTools protocol, and the harness
 * driving the same function the drop handler calls is much better than it
 * reimplementing the reorder arithmetic and testing its own copy.
 */
window.diorama = {
  dock,
  // Stage 6 (decision 47), for server/tools/holes-smoke.js.
  holesInfo,
  exportUnits: () => exportUnits(store.shapes),
  // The export dialog's "stack JSON" path, with an injectable uploader so the
  // harness can count uploads without a network or a key (decision 49).
  stackFor: (upload) =>
    stackFor({
      source,
      units: exportUnits(store.shapes),
      render: (unit) => renderUnit(unit).canvas,
      fileName: (unit) => layerFileName(source.name, unit),
      toBlob: canvasToBlob,
      upload,
    }),
  pickingParentFor: () => pickingParentFor,
  renderUnit,
  shadowOverlay,
  preview3d,
  currentModel,
  modelFile,
  store,
  camera,
  tool,
  actions,
  renderNow: frame,
  renderLayerPng,
  exportAllLayers,
  layerFileName,
  shapesPanel,
  autosave,
  buildBundle: () => buildBundle({ store, source, view: camera.serialise(), exportSettings, detectSettings, projectName }),
  readWorkspace,
  getSource: () => source,
  getExportSettings: () => ({ ...exportSettings }),
  // Detection, exposed so the harness can ask the SAME field the tool snapped
  // against whether a vertex landed on an edge. A harness with its own gradient
  // implementation would be testing its own arithmetic -- the stage 1 lesson about
  // a test whose discriminating power comes from somewhere other than the code.
  getDetectSettings: () => ({ ...detectSettings }),
  setDetectSettings: (patch) => {
    detectSettings = { ...detectSettings, ...patch };
    panelsDirty = true;
    requestRender();
  },
  edgeField,
  strengthAt,
  // `inkAt` and `lumaAt` are the stage 4 additions: the harness's version of the
  // question the bug report asked of a screenshot -- is the pixel the vertex landed
  // on actually part of a black line? `snapToEdge` is exposed so the measurement can
  // ask the APP'S field all three strategies without driving a mouse for each one.
  inkAt,
  lumaAt,
  snapToEdge,
  traceRegion,
  // The stage 4 additions. `tracePreview` and `lastGhostMs` are how the harness
  // measures the hover ghost's frame cost without a mouse; `exportPanel`,
  // `getDestination` and the project name are how it drives and inspects an export
  // without a download folder.
  tracePreview,
  // Stage 5. `traceLasso` and the measurement module are exposed so the harness can
  // run the roughness sweep against the hand-cut ground truth without driving a mouse
  // for every one of the several dozen strokes it scores — the same reason
  // `snapToEdge` is exposed for the snapping comparison. `isIsolated` is how the
  // harness asks the question the user asks by looking.
  traceLasso,
  getLastLasso: () => (lastLasso ? { ...lastLasso, points: undefined } : null),
  isIsolated: () => isolate && Boolean(store.selectedShape),
  // Stage 6. The harness drives box select with a real pointer, so what it needs back
  // is only the two answers it cannot see in the document: which anchors the box
  // caught, and which one the pointer is over. Both are also what the three handle
  // states are drawn from, so a screenshot and these numbers are the same claim.
  getSelectedVertices: () => store.selectedVertices,
  getHoveredVertex: () => tool.hoveredVertex,
  setIsolated: (next) => {
    isolate = Boolean(next);
    panelsDirty = true;
    requestRender();
  },
  exportPanel,
  getGhostMs: () => lastGhostMs,
  getDestination: () => ({ ...destination }),
  getProjectName: () => projectName,
  setProjectName: (name) => {
    projectName = name;
    panelsDirty = true;
    requestRender();
  },
  /**
   * Stage 5.3. Four things the harness cannot see any other way.
   *
   * `replaceSourceFromBlob` exists because the real route to a replacement is a
   * native file picker, which the DevTools protocol cannot drive — so the harness is
   * given the step AFTER the picker, with the decision passed in rather than asked.
   * It is the same `store.replaceSource` the dialog calls, with the same arguments,
   * so what is skipped is the dialog and not the feature; that the DIALOG offers
   * those two answers is checked separately, by reading its buttons.
   *
   * `projectFile` is exposed whole: the harness drives `saveNow` and then looks for
   * the file on disk, which is the only honest check that "it saved" means a file
   * exists. `getProjectFileStatus` is what the indicator is built from, so asserting
   * on it and reading the toolbar are the same claim.
   */
  replaceSourceFromBlob: async (blob, name, { scale }) => {
    const next = await loadSourceMapFromBlob(blob, name);
    rememberSourceBytes(source);
    rememberSourceBytes(next);
    const result = store.replaceSource({ name: next.name, width: next.width, height: next.height }, { scale });
    releaseSourceMap(source);
    source = next;
    projectFile.forget();
    actions.warmDetection();
    panelsDirty = true;
    requestRender();
    return result;
  },
  projectFile,
  getProjectFileStatus: () => projectFile.status,
  isSourceHidden: () => Boolean(store.source?.hidden),
  booted: false,
};

async function boot() {
  // Asked once, before anything can export. The answer decides whether layers go
  // into `exports/<project>/` or into the browser's downloads folder, and the
  // Properties panel states which — so it has to be known before the panel first
  // draws rather than discovered on the first export.
  destination = await probeDestination();

  let restored = false;
  try {
    const saved = wantsFreshStart() ? null : await readWorkspace();
    if (saved) restored = await restore(saved, 'autosave');
  } catch (error) {
    // A failed restore must never stop the workspace opening. The whole point of
    // decision 16 is that storage failure is normal, not exceptional.
    console.warn('[diorama] could not read the autosave:', error.message);
  }

  // The empty canvas says how to begin (#canvas-empty), so the status line does not.

  if (storageProblem()) {
    saveStatus.textContent = 'Not saving — this browser refused storage';
    saveStatus.classList.add('is-failed');
  } else if (!restored) {
    saveStatus.textContent = 'Saves as you work';
  }

  // The project-file indicator starts honest: "off" until there is both a server to
  // write to and a map to write, with the reason in its tooltip. A blank indicator
  // would be indistinguishable from a feature that is silently not working, which is
  // the whole reason this one is named rather than folded into "Saved".
  projectStatus.disabled = true;
  projectStatus.textContent = destination.available ? 'No project file yet' : 'No project file';
  projectStatus.title = destination.available
    ? 'The project file is written into the project’s folder, next to its exported layers. Load a map to begin.'
    : 'A project file needs the app’s own local server. Use “Save a copy…” to download one instead.';
  // A restored workspace already has a map, so it should be written out as soon as
  // the destination is known rather than waiting for the first edit — otherwise
  // reopening the app and closing it again leaves the file as of two sessions ago.
  if (restored) projectFile.saveNow({ force: true });

  window.diorama.booted = true;
  requestRender();
}

boot();

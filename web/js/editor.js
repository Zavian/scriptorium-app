/**
 * editor.js -- wiring. Owns the canvas element, the render loop and the actions
 * the toolbar and keyboard call. No document logic and no drawing code: those
 * live in model/ and render/ respectively, and this file's job is to be the one
 * place where they meet.
 *
 * The loop is: something changes the store -> the resolved scenes are marked
 * stale -> one animation frame later they are rebuilt, the canvas is repainted
 * and the panels are refreshed. Panels are skipped while a drag is in progress
 * (rebuilding three panels per mouse move is wasted work and steals focus) and
 * catch up on pointer-up.
 *
 * Stage 3 added three things that all hang off this file: the font panel (whose
 * live preview is a real store transaction -- see `fontPreview` below), PNG
 * export (which never touches this canvas), and persistence (which decides what
 * the app opens with, so it owns the boot sequence at the bottom).
 */

import { keepFullTextInTitle } from './ui/status-label.js';
import { createStore } from './model/store.js';
import { resolveHandout, zValuesForOrder } from './model/resolve.js';
import { createCamera, unionBounds } from './render/camera.js';
import { createMeasurer } from './render/text-layout.js';
import { drawScene } from './render/scene.js';
import { layerWorldBounds } from './render/handles.js';
import { createPointerController } from './interact/pointer.js';
import { createTextEditor } from './interact/text-editor.js';
import { createKeyboard } from './interact/keyboard.js';
import { createArtboardsPanel } from './ui/artboards-panel.js';
import { createLayersPanel } from './ui/layers-panel.js';
import { createMaskBrush } from './interact/mask-brush.js';
import { createBrushBar } from './ui/brush-bar.js';
import { displayOrder } from './model/layer-groups.js';
import { createInspector } from './ui/inspector.js';
import { createLayerHead } from './ui/layer-head.js';
import { createSwatchesPanel } from './ui/swatches-panel.js';
import { createFontPanel } from './ui/font-panel.js';
import { createExportDialog } from './ui/export-dialog.js';
import { createPaperPicker } from './ui/paper-picker.js';
import { closePicker } from './ui/colour-picker.js';
import { el, render as renderInto } from './ui/dom.js';
import { setButtonIcon } from './ui/icons.js';
import { createDock } from './ui/shell.js';
import { ensureFaceLoaded } from './font-loader.js';
import { loadPrefs, prefs } from './storage/prefs.js';
import { createAutosave } from './storage/autosave.js';
import {
  applyProject,
  buildProject,
  projectToFile,
  projectFromFile,
  projectFileName,
} from './storage/project.js';
import { storageProblem } from './storage/idb.js';
import {
  migrateLegacyAutosave,
  readActiveProject,
  readIndex,
  readProject,
  writeProject,
  deleteProject,
  setActiveProject,
  hasProject,
} from './storage/projects.js';
import { createProjectSwitcher } from './ui/project-switcher.js';
import { clearAssets } from './model/assets.js';
import { downloadBlob } from './export/export-png.js';
import { renderArtboard, inkCoverage, ensureFontsReady } from './export/render-artboard.js';

const canvas = document.getElementById('canvas');
const canvasWrap = document.getElementById('canvas-wrap');
const layout = document.getElementById('editor-layout');
const ctx = canvas.getContext('2d');

// The right-hand dock's tabs and splitter. Shared with the diorama workspace;
// see ui/shell.js and CLAUDE.md decision 40.
const dock = createDock({ root: document.getElementById('dock'), workspace: 'handouts' });

const store = createStore();
const measure = createMeasurer();
const camera = createCamera({ onChange: () => requestRender() });

let scenes = [];
let scenesDirty = true;
let panelsDirty = true;
let frameRequested = false;
let pointer = null;
let viewport = { width: 1, height: 1 };
let dpr = window.devicePixelRatio || 1;
let needsInitialFit = true;

const interaction = {
  marquee: null,
  guides: [],
  hoverBlockId: null,
  editingBlockId: null,
  /** The mask brush's cursor, `{x, y, radius, mode}` in screen px, or null. */
  brush: null,
  /** The active tool, so chrome.js can stand its handles down while painting. */
  tool: 'move',
};

/**
 * Which TOOL is active: 'move' (everything the editor always did) or 'brush'
 * (paint the selected layer's mask; decision 45). Not saved: opening the editor
 * in a painting mode would make the first click on a page wipe text away.
 */
let tool = 'move';

// --- scenes ----------------------------------------------------------------

/**
 * Resolved handouts, rebuilt at most once per frame. Everything that needs to
 * know what is on screen asks for this -- there is no other derived state.
 */
function getScenes() {
  if (scenesDirty) {
    scenes = store.handouts.map((handout) => {
      const { content, preset } = store.contextFor(handout);
      return { handout, resolved: resolveHandout({ handout, content, preset, measure }) };
    });
    scenesDirty = false;
    preloadFonts();
  }
  return scenes;
}

/**
 * Makes sure every face a layer names is actually loaded. Cheap to call often:
 * font-loader.js remembers what it has fetched. A newly arrived face needs one
 * more repaint, hence the redraw on resolve -- and it is also what makes the
 * font panel's live preview appear without the panel having to ask.
 */
function preloadFonts() {
  const faceIds = new Set();
  for (const scene of scenes) {
    for (const layer of scene.resolved.layers) {
      if (layer.style.fontFaceId) faceIds.add(layer.style.fontFaceId);
    }
  }
  for (const faceId of faceIds) {
    ensureFaceLoaded(faceId).then((ok) => {
      if (ok) requestRender();
    });
  }
}

function activeScene() {
  return getScenes().find((scene) => scene.handout.id === store.activeHandoutId) ?? null;
}

// --- isolate a group (a VIEW, not an edit) ----------------------------------

/**
 * `{handoutId, groupId}` while one group is isolated, else null.
 *
 * Isolate is the diorama workspace's gesture (I) applied to a group: everything
 * on the sheet that is not in the group is taken off the canvas so the group can
 * be judged on its own. It is a VIEW in exactly decision 35's sense -- no store
 * command, no undo entry, not saved -- and it never reaches the exporter, which
 * reads `getScenes()` and not `viewScenes()`.
 */
let isolated = null;

function isolatedGroup() {
  if (!isolated || isolated.handoutId !== store.activeHandoutId) return null;
  const group = store.groupsOf(isolated.handoutId).find((entry) => entry.id === isolated.groupId);
  return group ?? null;
}

/**
 * What the CANVAS shows: `getScenes()` with every layer outside an isolated
 * group marked hidden. Hidden is what the compositor and the hit-test already
 * skip, so an isolated view is neither drawn nor clickable outside the group,
 * with no new branch in either.
 */
function viewScenes() {
  const all = getScenes();
  const group = isolatedGroup();
  if (!group) return all;
  const keep = new Set(group.members);
  return all.map((scene) =>
    scene.handout.id !== isolated.handoutId
      ? scene
      : {
          ...scene,
          resolved: {
            ...scene.resolved,
            layers: scene.resolved.layers.map((layer) => (keep.has(layer.id) ? layer : { ...layer, hidden: true })),
          },
        },
  );
}

function selectedLayers() {
  const scene = activeScene();
  if (!scene) return [];
  return scene.resolved.layers.filter((layer) => store.isSelected(layer.id));
}

// --- rendering -------------------------------------------------------------

function setInteraction(patch) {
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    if (interaction[key] !== value) {
      interaction[key] = value;
      changed = true;
    }
  }
  if (changed) requestRender();
}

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
  // Compare against the ROUNDED bitmap size. Comparing against `width * dpr`
  // looks equivalent but is not at a fractional device pixel ratio (1.5 is
  // common on Windows): the product is never an integer, so the test is always
  // true and the canvas is reallocated and cleared on every single frame.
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

  // The opening "fit everything" has to happen after the canvas has a real
  // size. Doing it at startup instead gives a 1x1 viewport and a 2% zoom --
  // which is exactly the bug this flag exists to prevent.
  if (needsInitialFit && viewport.width > 32) {
    needsInitialFit = false;
    actions.zoomToFit();
  }

  const currentScenes = getScenes();

  drawScene(ctx, {
    camera,
    viewport,
    dpr,
    scenes: isolatedGroup() ? viewScenes() : currentScenes,
    activeHandoutId: store.activeHandoutId,
    selection: store.selection,
    interaction,
  });

  textEditor.reposition();
  updateZoomLabel();
  updateIsolateBanner();

  if (panelsDirty && !pointer?.busy) {
    panelsDirty = false;
    artboards.update();
    layers.update();
    layerHead.update();
    swatches.update();
    inspector.update();
  }
}

// --- panels ----------------------------------------------------------------

const textEditor = createTextEditor({
  container: canvasWrap,
  camera,
  store,
  getScenes,
  setInteraction,
  requestRender,
});

const artboards = createArtboardsPanel({
  container: document.getElementById('panel-artboards'),
  store,
  onFocusHandout: (handoutId) => {
    store.setActiveHandout(handoutId);
    actions.zoomToHandout();
  },
});

const layers = createLayersPanel({
  container: document.getElementById('panel-layers'),
  store,
  getScene: activeScene,
  onEditText: (blockId) => textEditor.start(blockId),
  isolatedGroupId: () => isolatedGroup()?.id ?? null,
  onIsolateGroup: (groupId) => actions.toggleIsolateGroup(groupId),
  onPaintMask: () => actions.setTool('brush'),
});

const layerHead = createLayerHead({
  container: document.getElementById('layers-head'),
  store,
  getScene: activeScene,
  onPaintMask: () => actions.setTool('brush'),
});

const swatches = createSwatchesPanel({
  container: document.getElementById('panel-swatches'),
  store,
  getScene: activeScene,
});

const inspector = createInspector({
  container: document.getElementById('panel-inspector'),
  store,
  getScene: activeScene,
  requestRender,
  onBrowseFonts: (faceId) => actions.browseFonts(faceId),
});

// --- the font panel, and its live preview ----------------------------------

/**
 * A font preview is an ordinary edit inside an open store transaction.
 *
 * `store.begin` snapshots once; every later write during the browse is folded
 * into that one undo step; `commit` keeps it and `rollback` puts the document
 * back exactly as it was. So walking two hundred families costs one undo entry,
 * the canvas shows the real resolver output rather than a special preview path,
 * and Escape is genuinely a cancel rather than a second edit.
 */
const fontPreview = {
  open: false,
  begin() {
    if (this.open) return;
    store.begin('change font');
    this.open = true;
  },
  commit() {
    if (!this.open) return;
    store.commit();
    this.open = false;
  },
  rollback() {
    if (!this.open) return;
    store.rollback();
    this.open = false;
  },
};

function textLayersSelected() {
  return selectedLayers().filter((layer) => layer.type === 'text' && !layer.locked);
}

/**
 * Writes a face onto the selected text layers.
 *
 * Always an override on the layers, never the preset role -- the user works a
 * layer at a time (CLAUDE.md decision 12). The inspector's scope switch still
 * governs its own fields; if the font should follow it too, route this through
 * the inspector rather than duplicating the branch here.
 */
function applyFontToSelection(faceId, label) {
  const scene = activeScene();
  const targets = textLayersSelected();
  if (!scene || targets.length === 0) return;
  store.setStyleOverride(
    scene.handout.id,
    targets.map((layer) => layer.id),
    { fontFaceId: faceId, fontFaceLabel: label },
    'change font',
  );
}

const fontPanelElement = document.getElementById('panel-fonts');

const fontPanel = createFontPanel({
  container: fontPanelElement,
  canApply: () => textLayersSelected().length > 0,
  onPreview: ({ faceId, label }) => {
    fontPreview.begin();
    applyFontToSelection(faceId, label);
  },
  onChoose: ({ faceId, label }) => {
    fontPreview.begin();
    applyFontToSelection(faceId, label);
    fontPreview.commit();
  },
  onCancel: () => fontPreview.rollback(),
  onClose: () => {
    layout.classList.remove('fonts-open');
    document.getElementById('tool-fonts').classList.remove('is-on');
    requestRender(); // the canvas just got wider
  },
});

/**
 * Clicking away from the panel keeps what is being previewed, rather than
 * leaving a transaction open to swallow whatever the user does next. Photoshop
 * behaves the same way: a preview you walk away from is a choice.
 */
fontPanelElement.addEventListener('focusout', (event) => {
  if (fontPanelElement.contains(event.relatedTarget)) return;
  fontPreview.commit();
});

// --- export and persistence ------------------------------------------------

const exportDialog = createExportDialog({
  container: document.getElementById('export-host'),
  getScenes,
  getActiveHandoutId: () => store.activeHandoutId,
});

const paperPicker = createPaperPicker({
  container: document.getElementById('paper-host'),
  getScene: activeScene,
  store,
});

const saveStatus = document.getElementById('save-status');
keepFullTextInTitle(saveStatus);

const autosave = createAutosave({
  store,
  // `createAutosave` owns the timing and knows nothing about documents, so the
  // write itself is supplied here. See the note at the top of storage/autosave.js.
  // One project among many since decision 43: the bundle is written under its
  // own document id, and the project menu learns the new name or save time.
  save: async () => {
    const ok = await writeProject(await buildProject(store, { view: camera.serialise() }));
    refreshProjects();
    return ok;
  },
  onStatus: ({ state, at }) => {
    saveStatus.classList.toggle('is-failed', state === 'failed');
    saveStatus.classList.toggle('is-saving', state === 'saving');
    if (state === 'saving') saveStatus.textContent = 'Saving…';
    else if (state === 'saved') saveStatus.textContent = `Saved ${at.toLocaleTimeString()}`;
    else saveStatus.textContent = 'Not saving — this browser refused storage';
  },
});

// --- projects (decision 43) -------------------------------------------------

/**
 * Saves the open project NOW, whatever the autosave is doing, and stops the
 * autosave so nothing writes the old document after the switch has begun. The
 * caller turns it back on (`restore` does that itself).
 */
async function flushCurrentProject() {
  autosave.setEnabled(false);
  if (store.handouts.length === 0 && !(await hasProject(store.document.id))) return true;
  return writeProject(await buildProject(store, { view: camera.serialise() }));
}

async function refreshProjects() {
  projectSwitcher.refresh(await readIndex(), { id: store.document.id, name: store.document.name });
}

const projectActions = {
  async switchTo(id) {
    if (id === store.document.id) return true;
    await flushCurrentProject();
    const bundle = await readProject(id);
    if (!bundle) {
      autosave.setEnabled(true);
      saveStatus.textContent = 'That project could not be read from this browser';
      saveStatus.classList.add('is-failed');
      refreshProjects();
      return false;
    }
    await setActiveProject(id);
    isolated = null;
    needsInitialFit = true;
    const ok = await restore(bundle, 'switch');
    refreshProjects();
    return ok;
  },

  /** A new, separate project with one sample sheet, made active straight away. */
  async create() {
    await flushCurrentProject();
    const index = await readIndex();
    clearAssets();
    store.resetDocument(`Project ${index.projects.length + 1}`);
    store.addHandout({ name: 'Handout 1', withSampleContent: true });
    store.clearHistory();
    isolated = null;
    needsInitialFit = true;
    autosave.setEnabled(true);
    await autosave.saveNow();
    await setActiveProject(store.document.id);
    refreshProjects();
    requestRender();
  },

  rename(name) {
    store.renameDocument(name);
    refreshProjects();
  },

  /** Deletes the OPEN project and opens another, or a fresh one if it was the last. */
  async remove() {
    const id = store.document.id;
    autosave.setEnabled(false);
    await deleteProject(id);
    const index = await readIndex();
    if (index.activeId) {
      const bundle = await readProject(index.activeId);
      if (bundle) {
        needsInitialFit = true;
        await restore(bundle, 'switch');
        refreshProjects();
        return;
      }
    }
    await projectActions.create();
  },
};

const projectSwitcher = createProjectSwitcher({
  container: document.getElementById('project-switch'),
  onSwitch: (id) => projectActions.switchTo(id),
  onNew: () => projectActions.create(),
  onRename: (name) => projectActions.rename(name),
  onDelete: () => projectActions.remove(),
});

// --- actions (toolbar + keyboard) ------------------------------------------

const actions = {
  undo: () => store.undo(),
  redo: () => store.redo(),

  addHandout: () => {
    const handout = store.addHandout({ withSampleContent: true });
    actions.zoomToHandout();
    return handout;
  },

  addText: () => {
    const scene = activeScene();
    if (!scene) return;
    const block = store.addBlock(scene.handout.id, { role: 'body', type: 'text', value: '' });
    if (block) textEditor.start(block.id);
  },

  addImage: () => {
    const scene = activeScene();
    if (!scene) return;
    store.addBlock(scene.handout.id, { role: 'figure', type: 'image' });
  },

  addPaper: () => (paperPicker.isOpen ? paperPicker.close() : paperPicker.open()),

  deleteSelection: () => {
    const scene = activeScene();
    if (!scene || store.selection.length === 0) return;
    store.removeBlocks(scene.handout.id, [...store.selection]);
  },

  selectAll: () => {
    const scene = activeScene();
    if (!scene) return;
    store.select(scene.resolved.layers.filter((layer) => !layer.locked).map((layer) => layer.id));
  },

  deselect: () => store.clearSelection(),

  editSelection: () => {
    const layers_ = selectedLayers();
    if (layers_.length === 1 && layers_[0].type === 'text') textEditor.start(layers_[0].id);
  },

  /** Opens the font panel, pointed at whatever the selection already uses. */
  browseFonts: (faceId = null) => {
    if (fontPanel.isOpen && faceId === null) {
      fontPanel.close();
      return;
    }
    layout.classList.add('fonts-open');
    document.getElementById('tool-fonts').classList.add('is-on');
    const current = faceId ?? textLayersSelected()[0]?.style.fontFaceId ?? null;
    fontPanel.open(current);
    requestRender();
  },

  exportImages: () => exportDialog.open(),

  saveProjectFile: async () => {
    const bundle = await buildProject(store, { view: camera.serialise() });
    downloadBlob(await projectToFile(bundle), projectFileName(store.document.name));
  },

  openProjectFile: () => document.getElementById('project-file').click(),

  toggleHidden: () => {
    const chosen = selectedLayers();
    if (chosen.length === 0) return;
    const hide = !chosen.some((layer) => layer.hidden);
    store.setLayerState(store.activeHandoutId, chosen.map((layer) => layer.id), { hidden: hide });
  },

  toggleLocked: () => {
    const chosen = selectedLayers();
    if (chosen.length === 0) return;
    const lock = !chosen.some((layer) => layer.locked);
    store.setLayerState(store.activeHandoutId, chosen.map((layer) => layer.id), { locked: lock });
  },

  nudge: (dx, dy) => {
    const chosen = selectedLayers().filter((layer) => !layer.locked);
    if (chosen.length === 0) return;
    store.begin('nudge layer');
    for (const layer of chosen) {
      store.setFrame(
        store.activeHandoutId,
        layer.id,
        { ...layer.frame, x: layer.frame.x + dx, y: layer.frame.y + dy },
        'nudge layer',
      );
    }
    store.commit();
  },

  /** Moves the selection one step through the stack. +1 is towards the viewer. */
  nudgeOrder: (direction) => {
    const scene = activeScene();
    if (!scene || store.selection.length === 0) return;
    const order = scene.resolved.layers.map((layer) => layer.id); // bottom-first
    const indices = order
      .map((id, index) => (store.isSelected(id) ? index : -1))
      .filter((index) => index !== -1);
    const ordered = direction > 0 ? indices.reverse() : indices;
    for (const index of ordered) {
      const swapWith = index + direction;
      if (swapWith < 0 || swapWith >= order.length) continue;
      if (store.isSelected(order[swapWith])) continue;
      [order[index], order[swapWith]] = [order[swapWith], order[index]];
    }
    store.setLayerOrder(scene.handout.id, zValuesForOrder(order));
  },

  zoomTo: (zoom) => camera.setZoomAtScreen(viewport.width / 2, viewport.height / 2, zoom),
  zoomBy: (factor) => camera.zoomAtScreen(viewport.width / 2, viewport.height / 2, factor),

  zoomToFit: () => {
    const bounds = unionBounds(
      getScenes().map((scene) => ({
        x: scene.handout.position.x,
        y: scene.handout.position.y,
        width: scene.handout.size.width,
        height: scene.handout.size.height,
      })),
    );
    if (bounds) camera.fitBounds(bounds, viewport, { padding: 60 });
  },

  zoomToHandout: () => {
    const scene = activeScene();
    if (!scene) return;
    camera.fitBounds(
      {
        x: scene.handout.position.x,
        y: scene.handout.position.y,
        width: scene.handout.size.width,
        height: scene.handout.size.height,
      },
      viewport,
      { padding: 48, maxZoom: 1.5 },
    );
  },

  zoomToSelection: () => {
    const scene = activeScene();
    const chosen = selectedLayers();
    if (!scene || chosen.length === 0) return actions.zoomToHandout();
    const bounds = unionBounds(chosen.map((layer) => layerWorldBounds(layer, scene.handout)));
    if (bounds) camera.fitBounds(bounds, viewport, { padding: 80, maxZoom: 4 });
  },

  /** Moves between sheets in canvas order, centring each one. */
  cycleHandout: (direction) => {
    if (store.handouts.length === 0) return;
    const index = store.handouts.findIndex((handout) => handout.id === store.activeHandoutId);
    const next = (index + direction + store.handouts.length) % store.handouts.length;
    store.setActiveHandout(store.handouts[next].id);
    actions.zoomToHandout();
  },

  /**
   * Ctrl+G: the selection becomes a new group, and the stack is rewritten in the
   * panel's display order in the SAME undo step, so the new group is contiguous
   * from the moment it exists (decision 41).
   */
  groupSelection: () => {
    const scene = activeScene();
    const chosen = selectedLayers();
    if (!scene || chosen.length === 0) return null;
    store.begin('group layers');
    const group = store.createGroup(scene.handout.id, chosen.map((layer) => layer.id));
    scenesDirty = true;
    const fresh = activeScene();
    const topFirst = [...fresh.resolved.layers].reverse();
    const { order } = displayOrder(
      topFirst,
      (layer) => store.groupOfBlock(fresh.handout.id, layer.id),
      store.groupsOf(fresh.handout.id),
    );
    store.setLayerOrder(fresh.handout.id, zValuesForOrder(order.map((layer) => layer.id).reverse()));
    store.commit();
    dock.show('layers');
    return group;
  },

  /** Ctrl+Shift+G: dissolves every group a selected layer is in. */
  ungroupSelection: () => {
    const scene = activeScene();
    if (!scene) return;
    const groupIds = new Set(selectedLayers().map((layer) => store.groupOfBlock(scene.handout.id, layer.id)).filter(Boolean));
    if (groupIds.size === 0) return;
    store.begin('ungroup');
    for (const groupId of groupIds) store.ungroup(scene.handout.id, groupId);
    store.commit();
  },

  /**
   * I: isolate the group of the selection, or stop isolating. With a group id,
   * isolate that one (the header's button).
   */
  toggleIsolateGroup: (groupId = null) => {
    const scene = activeScene();
    if (!scene) return;
    const target =
      groupId ?? selectedLayers().map((layer) => store.groupOfBlock(scene.handout.id, layer.id)).find(Boolean) ?? null;
    if (isolatedGroup() && (target === null || target === isolated.groupId)) isolated = null;
    else if (target) isolated = { handoutId: scene.handout.id, groupId: target };
    panelsDirty = true;
    requestRender();
  },

  /** Switches between the Move tool and the mask brush. */
  setTool: (next) => {
    if (next !== 'move' && next !== 'brush') return;
    tool = next;
    document.getElementById('tool-move').classList.toggle('is-on', tool === 'move');
    document.getElementById('tool-brush').classList.toggle('is-on', tool === 'brush');
    document.getElementById('brush-bar').hidden = tool !== 'brush';
    if (tool === 'brush') brushBar.update();
    else setInteraction({ brush: null });
    setInteraction({ tool });
    canvas.style.cursor = tool === 'brush' ? 'none' : 'default';
    requestRender();
  },

  /** `[` and `]`: Photoshop's brush-size keys, in steps that grow with the size. */
  brushSize: (direction) => {
    const size = maskBrush.settings.size;
    const step = size < 10 ? 1 : size < 50 ? 5 : size < 150 ? 10 : 25;
    maskBrush.set({ size: size + direction * step });
    brushBar.update();
    if (interaction.brush) setInteraction({ brush: { ...interaction.brush, radius: (maskBrush.settings.size / 2) * camera.zoom } });
  },

  /** X: hide <-> reveal. */
  swapBrush: () => {
    maskBrush.swap();
    brushBar.update();
    if (interaction.brush) setInteraction({ brush: { ...interaction.brush, mode: maskBrush.settings.mode } });
  },

  /** Escape closes whatever is open before it deselects. */
  dismiss: () => {
    if (exportDialog.isOpen) {
      exportDialog.close();
      return;
    }
    if (paperPicker.isOpen) {
      paperPicker.close();
      return;
    }
    closePicker();
    // Isolate is a view you are looking through; Escape leaves it before it
    // costs you the selection, the same order the dialogs above follow.
    if (isolatedGroup()) {
      actions.toggleIsolateGroup();
      return;
    }
    // The brush is a mode you are in; Escape takes you out of it before it
    // costs you the selection you were painting.
    if (tool === 'brush') {
      actions.setTool('move');
      return;
    }
    store.clearSelection();
  },
};

// --- input -----------------------------------------------------------------

const maskBrush = createMaskBrush({ store, camera, requestRender: () => requestRender() });

const brushBar = createBrushBar({
  container: document.getElementById('brush-bar'),
  brush: maskBrush,
  onDone: () => actions.setTool('move'),
});

pointer = createPointerController({
  getTool: () => tool,
  brush: maskBrush,
  canvas,
  camera,
  store,
  // The VIEW, so a layer taken off the canvas by isolate cannot be clicked.
  getScenes: viewScenes,
  setInteraction,
  startTextEdit: (blockId) => textEditor.start(blockId),
  requestRender,
});

const keyboard = createKeyboard(actions);

store.subscribe(({ kind }) => {
  if (kind === 'document') scenesDirty = true;
  // Changing what is selected while a font is being previewed would apply the
  // next preview to a different layer inside the same transaction. Close it.
  if (kind === 'selection') fontPreview.commit();
  panelsDirty = true;
  requestRender();
});

new ResizeObserver(() => requestRender()).observe(canvasWrap);

// --- toolbar ---------------------------------------------------------------

function wire(id, handler) {
  const element = document.getElementById(id);
  if (element) element.addEventListener('click', handler);
}

/**
 * The icons for the buttons that live in editor.html.
 *
 * ONE TABLE, HERE, rather than codepoints in the markup: an HTML file full of
 * `&#xe166;` is the unreadable version of the problem the icon font was adopted to
 * solve. The four below are the toolbar buttons that were Unicode symbols
 * (↶ ↷ − +); everything else in this app's chrome is built by a panel and takes its
 * icon from `ui/icons.js` directly. Reasoning for the whole change is at the top of
 * that module.
 */
for (const [id, name, label] of [
  ['tool-undo', 'undo'],
  ['tool-redo', 'redo'],
  ['tool-zoom-out', 'zoomOut'],
  ['tool-zoom-in', 'zoomIn'],
  // The tool rail. Labels kept: they are hidden visually by shell.css and remain
  // each button's accessible name.
  ['tool-add-handout', 'newHandout', 'New handout'],
  ['tool-add-text', 'text', 'Text'],
  ['tool-add-image', 'imageLayer', 'Image'],
  ['tool-add-paper', 'texture', 'Paper & wear'],
  ['tool-fonts', 'fonts', 'Fonts'],
  ['tool-new-group', 'newGroup', 'New group'],
  ['tool-move', 'select', 'Move'],
  ['tool-brush', 'brush', 'Mask brush'],
]) {
  setButtonIcon(id, name, label ?? null);
}

wire('tool-undo', () => actions.undo());
wire('tool-redo', () => actions.redo());
wire('tool-add-handout', () => actions.addHandout());
wire('tool-add-text', () => actions.addText());
wire('tool-add-image', () => actions.addImage());
wire('tool-add-paper', () => actions.addPaper());
wire('tool-zoom-in', () => actions.zoomBy(1.25));
wire('tool-zoom-out', () => actions.zoomBy(0.8));
wire('tool-zoom-100', () => actions.zoomTo(1));
wire('tool-zoom-fit', () => actions.zoomToFit());
wire('tool-zoom-selection', () => actions.zoomToSelection());
wire('tool-fonts', () => actions.browseFonts());
wire('tool-new-group', () => actions.groupSelection());
wire('tool-move', () => actions.setTool('move'));
wire('tool-brush', () => actions.setTool('brush'));
// The brush's cursor is drawn on the canvas, so it has to go when the pointer does.
canvas.addEventListener('pointerleave', () => setInteraction({ brush: null }));
wire('tool-export', () => actions.exportImages());
wire('tool-save-project', () => actions.saveProjectFile());
wire('tool-open-project', () => actions.openProjectFile());

document.getElementById('project-file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  event.target.value = ''; // so re-opening the same file fires again
  if (!file) return;
  const bundle = await projectFromFile(file);
  if (!bundle) {
    saveStatus.textContent = 'That file is not a Scriptorium project';
    saveStatus.classList.add('is-failed');
    return;
  }
  // Opening a file ADDS a project. If its project is already stored here (a copy
  // saved from this browser), it is opened under a new id instead of silently
  // replacing the stored one, which may be newer than the file.
  await flushCurrentProject();
  const collides = await hasProject(bundle.document?.id);
  needsInitialFit = true;
  isolated = null;
  if (await restore(bundle, 'file', { reidentify: collides })) await setActiveProject(store.document.id);
  refreshProjects();
});

function updateIsolateBanner() {
  const banner = document.getElementById('isolate-banner');
  const group = isolatedGroup();
  banner.hidden = !group;
  if (group) banner.textContent = `Isolating “${group.name}” — I or Esc to stop`;
}

function updateZoomLabel() {
  const label = document.getElementById('zoom-label');
  if (label) label.textContent = `${Math.round(camera.zoom * 100)}%`;
}

renderInto(
  document.getElementById('shortcut-list'),
  keyboard.shortcuts
    .filter((shortcut, index, all) => all.findIndex((other) => other.help === shortcut.help) === index)
    .map((shortcut) =>
      el(
        'div',
        { class: 'shortcut' },
        el('kbd', {
          text: [shortcut.ctrl ? 'Ctrl' : null, shortcut.shift ? 'Shift' : null, shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key]
            .filter(Boolean)
            .join(' + '),
        }),
        el('span', { text: shortcut.help }),
      ),
    ),
);

// --- first run -------------------------------------------------------------

/**
 * Puts a saved bundle into the running app.
 *
 * Autosave is suspended for the duration, or restoring would immediately write
 * the restored document back -- harmless, but it makes the log confusing and
 * turns "open a file" into a write to storage the user did not ask for.
 */
async function restore(bundle, source, { reidentify = false } = {}) {
  autosave.setEnabled(false);
  try {
    const result = await applyProject(store, bundle);
    if (result.ok && reidentify) {
      store.reidentifyDocument(`${store.document.name} (copy)`);
      store.clearHistory();
    }
    if (!result.ok) {
      saveStatus.textContent = result.reason;
      saveStatus.classList.add('is-failed');
      return false;
    }
    // Restoring the camera makes reopening feel like never having left, and
    // suppresses the opening zoom-to-fit that would otherwise override it.
    if (camera.restore(bundle.view)) needsInitialFit = false;

    if (result.imagesFailed > 0) {
      saveStatus.textContent = `Opened — ${result.imagesFailed} image(s) could not be read`;
      saveStatus.classList.add('is-failed');
    }
    requestRender();
    return true;
  } finally {
    autosave.setEnabled(true);
    // A project opened from a file becomes the autosaved one, so closing the
    // tab after opening a file does not resurrect the previous document.
    if (source === 'file') autosave.saveNow();
  }
}

/**
 * Two sheets on first open, sharing one piece of content under two presets.
 * It is the cheapest possible demonstration of the model: edit the text on
 * either sheet and watch the other change, then swap a preset and watch only
 * the look change.
 *
 * Only when there is nothing saved, though. Reopening the tab and being handed
 * the sample document instead of your work is the failure this whole stage
 * exists to prevent.
 */
function createStarterDocument() {
  const first = store.addHandout({ name: 'Letter', withSampleContent: true, presetId: 'aged-parchment' });
  store.createVariant(first.id, 'dark-vellum');
  store.setActiveHandout(first.id);
}

/**
 * `?fresh=1` ignores whatever was autosaved and opens the sample document.
 *
 * Two jobs. It is the escape hatch if an autosaved document ever gets into a
 * state that will not open -- otherwise the only way back is the browser's
 * "clear site data", which also takes the user's favourites and swatches with
 * it. And it is what makes the test harnesses deterministic: without it the
 * second run of the self-test would restore the document the first run left
 * behind, and every assertion about the opening document would fail.
 *
 * Since decision 43 it starts a NEW PROJECT rather than overwriting the stored
 * one: the old project stays in the project menu, and the fresh one is made
 * active so a plain reload afterwards opens it.
 */
function wantsFreshStart() {
  return new URLSearchParams(location.search).has('fresh');
}

async function boot() {
  await loadPrefs();
  let restored = false;
  try {
    if (!wantsFreshStart()) {
      // Decision 43: a browser that still has the single pre-projects autosave
      // gets it moved into the project list first, once. See storage/projects.js.
      await migrateLegacyAutosave();
      const saved = await readActiveProject();
      if (saved) restored = await restore(saved, 'autosave');
    }
  } catch (error) {
    console.warn('[boot] could not read the autosave:', error.message);
  }
  if (!restored) {
    createStarterDocument();
    // A fresh start is a NEW project, saved and made active at once. So `?fresh=1`
    // as an escape hatch still works -- the next plain reload opens the fresh
    // project, not the one that would not open -- and it no longer overwrites
    // anything: the stuck project stays in the menu to be deleted or retried.
    await autosave.saveNow();
    await setActiveProject(store.document.id);
  }
  refreshProjects();
  if (storageProblem()) {
    saveStatus.textContent = 'Not saving — this browser refused storage';
    saveStatus.classList.add('is-failed');
  }
  requestRender(); // the opening zoom-to-fit happens in the first frame, see above
  window.scriptorium.booted = true;
}

/**
 * Exposed for poking at the model from the console during development, and used
 * by web/dev/selftest.js and server/tools/ui-smoke.js. Not an API -- nothing in
 * the app reads this.
 *
 * `renderNow` paints synchronously, which is what a test needs when it is about
 * to read pixels back and cannot rely on an animation frame arriving first.
 * The export helpers are here so a test can rasterise an artboard and inspect
 * the result without going through a download.
 *
 * `prefs` is here for a reason that is easy to get wrong: a test page that does
 * `import('/js/storage/prefs.js')` gets its OWN copy of that module, with its
 * own cache, because the iframe running the editor is a separate module graph.
 * Reading favourites or swatches that way reports the defaults however well the
 * app is working. This is the editor's actual instance.
 */
window.scriptorium = {
  store,
  camera,
  actions,
  getScenes,
  renderNow: frame,
  booted: false,
  fontPanel,
  dock,
  layersPanel: layers,
  maskBrush,
  getTool: () => tool,
  viewScenes,
  projectActions,
  readProjectIndex: readIndex,
  exportDialog,
  paperPicker,
  autosave,
  renderArtboard,
  inkCoverage,
  ensureFontsReady,
  prefs,
  loadPrefs,
  buildProject: () => buildProject(store, { view: camera.serialise() }),
  restore,
};

boot();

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
 * It also owns three things that belong to no panel: trying on a font, which is a real edit
 * inside an open undo step (see `fontPreview`), which project is open, and what the app
 * opens with.
 */

import { inWords, keepFullTextInTitle } from './ui/status-label.js';
import { createStore } from './model/store.js';
import { resolveHandout, zValuesForOrder } from './model/resolve.js';
import { createCamera, unionBounds } from './render/camera.js';
import { createMeasurer, needsStandIn, standIn } from './render/text-layout.js';
import { drawScene } from './render/scene.js';
import { layerWorldBounds } from './render/handles.js';
import { createPointerController } from './interact/pointer.js';
import { createTextEditor } from './interact/text-editor.js';
import { createKeyboard } from './interact/keyboard.js';
import { createMaskBrush } from './interact/mask-brush.js';
import { displayOrder } from './model/layer-groups.js';
import { closePicker } from './ui/colour-picker.js';
import { el } from './ui/dom.js';
import { fonts, loadFonts, onFontsChange } from './ui/font-library.js';
import { keyOf, onBindings } from './ui/bindings.js';
import { createFrame, createToolBar, toolLetters } from './ui/frame.js';
import { body, button, createSync, setText, tabs } from './ui/parts.js';
import { keepLook, takeFile } from './ui/recent.js';
import { setRightClick } from './ui/right-click.js';
import { createCard } from './handouts/card.js';
import { loadCharacters, styleFor, updateCharacter, writingOf } from './handouts/characters.js';
import { createClaude } from './handouts/claude.js';
import { createCharactersPanel } from './handouts/characters-panel.js';
import { createSendButton } from './ui/send-button.js';
import { createExportWindow } from './handouts/export-window.js';
import { createFontList } from './handouts/font-list.js';
import { createFontsWindow } from './handouts/fonts-window.js';
import { createLayersPanel } from './handouts/layers-panel.js';
import { createPagesPanel } from './handouts/pages-panel.js';
import { createPaperWindow } from './handouts/paper-window.js';
import { openProjects } from './handouts/projects-window.js';
import { handoutsMenu } from './handouts/right-click.js';
import { ensureFaceLoaded, fontOfFace, fontReady } from './font-loader.js';
import { loadPrefs, prefs } from './storage/prefs.js';
import { createAutosave } from './storage/autosave.js';
import { applyProject, buildProject, projectToFile, projectFromFile, projectFileName } from './storage/project.js';
import { storageProblem } from './storage/idb.js';
import { migrateLegacyAutosave, readActiveProject, readIndex, readProject, writeProject, deleteProject, setActiveProject, hasProject } from './storage/projects.js';
import { addImageAsset, clearAssets } from './model/assets.js';
import { downloadBlob } from './export/export-png.js';
import { renderArtboard, inkCoverage, ensureFontsReady } from './export/render-artboard.js';

const canvas = document.getElementById('canvas');
const canvasWrap = document.getElementById('canvas-wrap');
const ctx = canvas.getContext('2d');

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
    const before = scenes;
    scenes = store.handouts.map((handout) => {
      const { content, preset } = store.contextFor(handout);
      return { handout, resolved: resolveHandout({ handout, content, preset, measure }) };
    });
    scenesDirty = false;
    if (keepOldFonts(before)) {
      // Measured with a plain font a moment ago; now with the one it is still drawn in.
      scenesDirty = true;
      return getScenes();
    }
    preloadFonts();
  }
  return scenes;
}

/** Until a new font is here, a text goes on in the one it had. True when that changed anything. */
function keepOldFonts(before) {
  let changed = false;
  for (const scene of scenes) {
    const old = before.find(({ handout }) => handout.id === scene.handout.id);
    for (const layer of scene.resolved.layers) {
      if (layer.type !== 'text' || !needsStandIn(layer.style)) continue;
      const was = old?.resolved.layers.find(({ id }) => id === layer.id);
      if (!was) continue;
      standIn(layer.style, was.style);
      changed = true;
    }
  }
  return changed;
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
  const missing = [...faceIds].filter((faceId) => fontReady(fontOfFace(faceId)) === null);
  return Promise.all(missing.map((faceId) => ensureFaceLoaded(faceId).then(() => {
    scenesDirty = true; // its lines may break elsewhere
    requestRender();
  })));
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
  if (needsInitialFit && viewport.width > 32 && store.handouts.length) {
    needsInitialFit = false;
    actions.zoomToFit({ jump: true });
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
  updateIsolateBanner();

  if (panelsDirty && !pointer?.busy) {
    panelsDirty = false;
    sync.update();
    layers.update();
    pages.update();
    fontList.update();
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

const sync = createSync();
const appFrame = createFrame({
  tool: 'handouts',
  main: { id: 'tool-export', text: 'Export', icon: 'picture', title: 'Save pages as pictures, upload them, or send several to TTS (Ctrl+E)' },
  also: createSendButton({ id: 'tool-send', class: '', send: (to) => exportDialog.sendActive(to), say: (text) => setStatus(text, 15000) }),
  menu: [
    { id: 'menu-new', text: 'New project', line: 'plus' },
    { id: 'menu-projects', text: 'Your projects', line: 'folder' },
    { id: 'menu-open', text: 'Open a file', line: 'open', key: 'Ctrl+O' },
    { id: 'menu-save', text: 'Save to a file', line: 'down', key: 'Ctrl+S', title: 'A copy to keep or to take to another PC. Your work is saved here by itself.' },
    null,
    { id: 'menu-fonts', text: 'All fonts', line: 'star' },
    { id: 'menu-more-fonts', text: 'Get more fonts', line: 'plus' },
  ],
  keys: () => [
    ['Tools', [['1 to 6', 'The tools, from left to right'], [toolLetters(), 'The same tools by letter'], [keyOf('fonts'), 'Try on fonts. The arrow keys change the page'], ['Esc', 'Stops what you are doing']]],
    ['Text', [['Double-click', 'Changes the words. So does Enter'], ['Esc', 'Done typing']]],
    ['Things on the page', [['Shift + click', 'Selects several'], ['Arrow keys', 'A pixel at a time. Shift for 10'], ['Ctrl + D', 'Copies it'], ['Ctrl + ] [', 'Forward and back'], [keyOf('hide'), 'Hides it'], [keyOf('lock'), 'Locks it'], ['Ctrl + G', 'Groups them. Ctrl + Shift + G ungroups'], [keyOf('isolate'), 'Shows only its group'], ['Delete', 'Deletes it']]],
    ['Wear', [['[  ]', 'Smaller and larger brush'], [keyOf('swap'), 'Wear away, or bring back']]],
    ['Looking round', [['Ctrl + wheel', 'Zooms'], ['Space or middle button', 'Slides the pages'], ['Home', 'Every page'], [keyOf('full'), 'Full size. Shift for what is selected'], ['Tab', 'The next page']]],
    ['File', [['Ctrl + Z', 'Undo'], ['Ctrl + Shift + Z', 'Redo'], ['Ctrl + E', 'Export'], ['Ctrl + S', 'Saves to a file']]],
  ],
});

const pages = createPagesPanel({
  store,
  getScenes,
  onGo: (handoutId) => actions.goToPage(handoutId),
  onAdd: () => actions.addHandout(),
  onCopy: (handoutId) => actions.copyPage(handoutId),
});

const layerList = el('div', { class: 'layers', id: 'panel-layers' });
const layers = createLayersPanel({
  container: layerList,
  store,
  getScene: activeScene,
  isolatedGroupId: () => isolatedGroup()?.id ?? null,
  onIsolateGroup: (groupId) => actions.toggleIsolateGroup(groupId),
  onPaintMask: () => actions.setTool('brush'),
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

/** The selected texts, all of them in one hand if the first is. */
const writingLayer = () => textLayersSelected()[0] ?? null;

const allFonts = button({ id: 'fonts-all', text: 'All', title: 'Every font, large, and more to add', onClick: () => fontsWindow.open() });
onFontsChange(() => setText(allFonts, `All ${fonts().families.length}`));
const fontList = createFontList({
  canApply: () => Boolean(writingLayer()),
  currentFace: () => writingLayer()?.style.fontFaceId ?? null,
  words: () => writingLayer()?.text.trim().split('\n')[0].slice(0, 40) || prefs().fontSample,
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
  // Walking away keeps what is on the page, rather than leaving an undo step open to
  // swallow whatever is done next.
  onLeave: () => fontPreview.commit(),
  onTrying: (on) => document.getElementById('chosen').classList.toggle('is-trying', on),
  browseAll: allFonts,
  isPart: (node) => Boolean(node?.closest?.('#text-font')),
});

const fontsWindow = createFontsWindow({
  textLayer: writingLayer,
  page: () => activeScene()?.resolved.page,
  onUse: ({ faceId, label }) => applyFontToSelection(faceId, label),
});

const characters = createCharactersPanel({
  watch: sync.watch,
  textLayer: writingLayer,
  page: () => activeScene()?.resolved.page,
  onUse: (one) => store.setStyleOverride(store.activeHandoutId, textLayersSelected().map((layer) => layer.id), styleFor(one), 'change writer'),
});

const pane = (...inside) => el('div', { class: 'side-pane' }, inside);
const fontsPane = pane(fontList.element);
const charactersPane = pane(body(characters.element));
const groupThem = button({ id: 'layers-group', text: 'Group them', onClick: () => actions.groupSelection() });
const layersPane = pane(body(layerList, groupThem));
const pagesPane = pane(body(pages.element));
const writingTabs = tabs({ items: [['fonts', 'Fonts', fontsPane], ['characters', 'Characters', charactersPane]] });
const thingTabs = tabs({ items: [['layers', 'Layers', layersPane], ['pages', 'Pages', pagesPane]], onShow: () => pages.draw() });
const writingSide = el('aside', { class: 'floating side-panel', id: 'side-writing', 'aria-label': 'Fonts and characters' }, writingTabs.element, fontsPane, charactersPane);
document.getElementById('chosen').prepend(writingSide);
document.getElementById('side').append(el('aside', { class: 'floating side-panel', id: 'side-things', 'aria-label': 'Layers and pages' }, thingTabs.element, layersPane, pagesPane));
sync.watch(() => {
  writingSide.hidden = !writingLayer() || tool === 'brush';
  groupThem.hidden = store.selection.length < 2;
  appFrame.setHistory(store.undoLabel, store.redoLabel);
  appFrame.setName(store.document.name);
});

// --- export and persistence ------------------------------------------------

const exportDialog = createExportWindow({ getScenes, getActiveId: () => store.activeHandoutId, getName: () => store.document.name });
const paperPicker = createPaperWindow({ store, getScene: activeScene, onChange: () => sync.update() });

const saveStatus = document.getElementById('save-status');
keepFullTextInTitle(saveStatus);

const statusLine = () => document.getElementById('status-line');
let statusTimer = null;
/** Says something over the tools for a while. */
function setStatus(text, ms = 6000) {
  clearTimeout(statusTimer);
  statusLine().textContent = text;
  statusTimer = setTimeout(() => (statusLine().textContent = ''), ms);
}

const autosave = createAutosave({
  store,
  // `createAutosave` owns the timing and knows nothing about documents, so the
  // write itself is supplied here. See the note at the top of storage/autosave.js.
  // One project among many since decision 43: the bundle is written under its
  // own document id.
  save: async () => {
    return writeProject(await buildProject(store, { view: camera.serialise() }));
  },
  onStatus: ({ state, at }) => {
    saveStatus.classList.toggle('is-failed', state === 'failed');
    saveStatus.classList.toggle('is-saving', state === 'saving');
    if (state === 'saving') saveStatus.textContent = 'Saving…';
    else if (state === 'saved') saveStatus.textContent = `Saved at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    else saveStatus.textContent = 'Not saved: there is no room';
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

const projectActions = {
  async switchTo(id) {
    if (id === store.document.id) return true;
    await flushCurrentProject();
    const bundle = await readProject(id);
    if (!bundle) {
      autosave.setEnabled(true);
      setStatus('That project could not be read.');
      return false;
    }
    await setActiveProject(id);
    isolated = null;
    needsInitialFit = true;
    const ok = await restore(bundle, 'switch');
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
    requestRender();
  },

  rename(name) {
    store.renameDocument(name);
    return autosave.saveNow();
  },

  /** Deletes a project. If it is the open one another opens, or a new one if it was the last. */
  async remove(id = store.document.id) {
    if (id !== store.document.id) return deleteProject(id);
    autosave.setEnabled(false);
    await deleteProject(id);
    const index = await readIndex();
    if (index.activeId) {
      const bundle = await readProject(index.activeId);
      if (bundle) {
        needsInitialFit = true;
        await restore(bundle, 'switch');
        return;
      }
    }
    await projectActions.create();
  },
};

// --- actions (toolbar + keyboard) ------------------------------------------

const COPY_ASIDE = 16;
/** The picture layer the file being chosen is for; none for a new one. */
let pictureFor = null;

/** What the panels leave of the window, for a page to be shown in. */
const room = () => ({ padding: 100, side: Math.min(300, viewport.width / 4), maxZoom: 2 });

const actions = {
  undo: () => {
    const label = store.undoLabel;
    if (!label) return;
    store.undo();
    setStatus(`Took back: ${inWords(label)}`);
  },
  redo: () => {
    const label = store.redoLabel;
    if (!label) return;
    store.redo();
    setStatus(`Did again: ${inWords(label)}`);
  },

  addHandout: () => {
    const handout = store.addHandout({ withSampleContent: true });
    actions.setTool('move');
    actions.zoomToHandout();
    return handout;
  },

  addText: () => {
    const scene = activeScene();
    if (!scene) return;
    const block = store.addBlock(scene.handout.id, { role: 'body', type: 'text', value: '' });
    if (block) textEditor.start(block.id);
  },

  /** Asks for a picture: for the selected one, or with `add` for a new one. */
  choosePicture: ({ add = false } = {}) => {
    const [layer] = selectedLayers();
    pictureFor = !add && layer?.type === 'image' ? layer.id : null;
    document.getElementById('picture-file').click();
  },

  addPicture: async (file, blockId = null) => {
    const scene = activeScene();
    if (!scene) return setStatus('Make a page first, so the picture has something to go on.');
    try {
      const { id: assetId } = await addImageAsset(file);
      if (blockId) store.setBlockAsset(scene.handout.id, blockId, assetId);
      else store.addBlock(scene.handout.id, { role: 'figure', type: 'image', value: { assetId } });
    } catch {
      setStatus(`“${file.name}” could not be read as a picture.`);
    }
  },

  /** Copies of what is selected, each right over its original and a little aside. */
  duplicateSelection: () => {
    const scene = activeScene();
    const chosen = selectedLayers();
    if (!scene || chosen.length === 0) return;
    const { handout } = scene;
    const blocks = new Map(store.contextFor(handout).content.blocks.map((block) => [block.id, block]));
    const order = scene.resolved.layers.map((layer) => layer.id);
    const copies = [];
    store.begin('duplicate layers');
    for (const layer of chosen) {
      const { role, type, value, label } = blocks.get(layer.id);
      const copy = store.addBlock(handout.id, { role, type, value: structuredClone(value), label });
      store.setFrame(handout.id, copy.id, { ...layer.frame, x: layer.frame.x + COPY_ASIDE, y: layer.frame.y + COPY_ASIDE });
      if (handout.styles[layer.id]) store.setStyleOverride(handout.id, copy.id, structuredClone(handout.styles[layer.id]));
      if (layer.mask) store.setLayerMask(handout.id, copy.id, { ...layer.mask });
      const groupId = store.groupOfBlock(handout.id, layer.id);
      if (groupId) store.setGroupMembership(handout.id, [copy.id], groupId);
      order.splice(order.indexOf(layer.id) + 1, 0, copy.id);
      copies.push(copy.id);
    }
    store.setLayerOrder(handout.id, zValuesForOrder(order));
    store.commit();
    store.select(copies);
  },

  goToPage: (handoutId) => {
    store.setActiveHandout(handoutId);
    actions.zoomToHandout();
  },

  copyPage: (handoutId) => {
    store.duplicateHandout(handoutId);
    actions.zoomToHandout();
  },

  duplicateHandout: () => actions.copyPage(store.activeHandoutId),

  /** A character writes differently from now on: every text of theirs follows, but for the ones that were changed on purpose. */
  changeCharacter: (one, style) => {
    updateCharacter(one.id, { style });
    const patch = styleFor({ id: one.id, style: writingOf(style) });
    const chosen = new Set(store.selection);
    store.begin(`change how ${one.name} writes`);
    for (const { handout, resolved } of getScenes()) {
      const theirs = resolved.layers.filter((layer) => layer.style.writer === one.id && (!layer.style.writerOwn || chosen.has(layer.id)));
      if (theirs.length) store.setStyleOverride(handout.id, theirs.map((layer) => layer.id), patch);
    }
    store.commit();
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

  /** The fonts by the page, ready for the arrow keys. With no text to change, all of them. */
  browseFonts: () => {
    if (fontList.isOpen) return fontList.close();
    if (!writingLayer()) return fontsWindow.open();
    if (tool === 'brush') actions.setTool('move');
    sync.update();
    writingTabs.show('fonts');
    return fontList.open();
  },

  exportImages: () => exportDialog.open(),

  showProjects: () => openProjects({
    read: async () => (await readIndex()).projects.map((project) => ({ ...project, open: project.id === store.document.id })),
    onOpen: (id) => projectActions.switchTo(id),
    onNew: () => projectActions.create(),
    onRename: (name) => projectActions.rename(name),
    onDelete: (id) => projectActions.remove(id),
  }),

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

  /** What is selected goes over everything on the page (1), or under it (-1), in the order it is in now. */
  orderTo: (direction) => {
    const scene = activeScene();
    if (!scene || store.selection.length === 0) return;
    const order = scene.resolved.layers.map((layer) => layer.id); // bottom-first
    const moving = order.filter((id) => store.isSelected(id));
    const rest = order.filter((id) => !store.isSelected(id));
    store.setLayerOrder(scene.handout.id, zValuesForOrder(direction > 0 ? [...rest, ...moving] : [...moving, ...rest]));
  },

  zoomTo: (zoom) => camera.glide(() => camera.setZoomAtScreen(viewport.width / 2, viewport.height / 2, zoom)),
  zoomBy: (factor) => camera.glide(() => camera.zoomAtScreen(viewport.width / 2, viewport.height / 2, factor)),

  zoomToFit: ({ jump = false } = {}) => {
    const bounds = unionBounds(
      getScenes().map((scene) => ({
        x: scene.handout.position.x,
        y: scene.handout.position.y,
        width: scene.handout.size.width,
        height: scene.handout.size.height,
      })),
    );
    const go = () => camera.fitBounds(bounds, viewport, room());
    if (bounds) (jump ? go() : camera.glide(go));
  },

  zoomToHandout: () => {
    const scene = activeScene();
    if (!scene) return;
    camera.glide(() => camera.fitBounds(
      {
        x: scene.handout.position.x,
        y: scene.handout.position.y,
        width: scene.handout.size.width,
        height: scene.handout.size.height,
      },
      viewport,
      { ...room(), maxZoom: 1.5 },
    ));
  },

  zoomToSelection: () => {
    const scene = activeScene();
    const chosen = selectedLayers();
    if (!scene || chosen.length === 0) return actions.zoomToHandout();
    const bounds = unionBounds(chosen.map((layer) => layerWorldBounds(layer, scene.handout)));
    if (bounds) camera.glide(() => camera.fitBounds(bounds, viewport, { ...room(), padding: 80, maxZoom: 4 }));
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
    thingTabs.show('layers');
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
    if (tool !== 'brush') setInteraction({ brush: null });
    setInteraction({ tool });
    canvas.style.cursor = tool === 'brush' ? 'none' : 'default';
    sync.update();
    requestRender();
  },

  pickTool: (id) => pickTool(id),

  /** `[` and `]`: Photoshop's brush-size keys, in steps that grow with the size. */
  brushSize: (direction) => {
    const size = maskBrush.settings.size;
    const step = size < 10 ? 1 : size < 50 ? 5 : size < 150 ? 10 : 25;
    maskBrush.set({ size: size + direction * step });
    sync.update();
    if (interaction.brush) setInteraction({ brush: { ...interaction.brush, radius: (maskBrush.settings.size / 2) * camera.zoom } });
  },

  /** X: hide <-> reveal. */
  swapBrush: () => {
    maskBrush.swap();
    sync.update();
    if (interaction.brush) setInteraction({ brush: { ...interaction.brush, mode: maskBrush.settings.mode } });
  },

  /** Escape closes whatever is open before it deselects. */
  dismiss: () => {
    closePicker();
    if (card.close()) return;
    // Isolate is a view you are looking through; Escape leaves it before it
    // costs you the selection, the same order the box above follows.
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

const card = createCard({ host: document.getElementById('panel-inspector'), sync, store, brush: maskBrush, getScene: activeScene, getTool: () => tool, actions });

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
setRightClick(handoutsMenu({ canvas, camera, store, getScenes: viewScenes, getTool: () => tool, actions, onSave: actions.exportImages }));

store.subscribe(({ kind }) => {
  if (kind === 'document') scenesDirty = true;
  // Changing what is selected while a font is being previewed would apply the
  // next preview to a different layer inside the same transaction. Close it.
  if (kind === 'selection') fontPreview.commit();
  panelsDirty = true;
  requestRender();
});

new ResizeObserver(() => requestRender()).observe(canvasWrap);

// --- tools, menu and files ---------------------------------------------------

function pickTool(id) {
  ({
    select: () => actions.setTool('move'),
    text: () => { actions.setTool('move'); actions.addText(); },
    picture: () => { actions.setTool('move'); actions.choosePicture({ add: true }); },
    paper: () => actions.addPaper(),
    wear: () => actions.setTool(tool === 'brush' ? 'move' : 'brush'),
    newpage: () => actions.addHandout(),
  })[id]();
}

onBindings(() => {
  panelsDirty = true;
  requestRender();
});
createToolBar({
  watch: sync.watch,
  tools: [
    { id: 'select', icon: 'select' },
    { id: 'text', icon: 'text' },
    { id: 'picture', icon: 'picture' },
    { id: 'paper', icon: 'paper' },
    { id: 'wear', icon: 'wear' },
    { id: 'newpage', icon: 'newpage' },
  ],
  isOn: (id) => id === (paperPicker.isOpen ? 'paper' : tool === 'brush' ? 'wear' : 'select'),
  isOff: (id) => !store.activeHandoutId && ['text', 'picture', 'wear'].includes(id),
  pick: pickTool,
  hint: () => {
    if (tool === 'brush') return ['Wear away', `Paint over a text or a picture to fade it.${keyOf('swap') ? ` ${keyOf('swap')} brings it back` : ''}`];
    if (interaction.editingBlockId) return ['Writing', 'Esc when you are done'];
    if (writingLayer()) return ['Select', 'Double-click text to change the words'];
    return ['Select', store.handouts.length ? 'Click something to change it, or empty paper for the page' : 'Start with a new page'];
  },
});

function wire(id, handler) {
  document.getElementById(id).addEventListener('click', handler);
}

wire('tool-undo', () => actions.undo());
wire('tool-redo', () => actions.redo());
wire('tool-export', () => actions.exportImages());
wire('menu-new', () => projectActions.create());
wire('menu-projects', () => actions.showProjects());
wire('menu-open', () => actions.openProjectFile());
wire('menu-save', () => actions.saveProjectFile());
wire('menu-fonts', () => fontsWindow.open());
wire('menu-more-fonts', () => fontsWindow.open({ more: true }));
// The brush's cursor is drawn on the canvas, so it has to go when the pointer does.
canvas.addEventListener('pointerleave', () => setInteraction({ brush: null }));

/** Opens a project from a file, next to the ones that are here. */
async function openFile(file) {
  const bundle = await projectFromFile(file);
  if (!bundle) return setStatus(`“${file.name}” is not a Handouts project.`);
  // If its project is already here (a copy saved from this PC), it opens under a new id
  // instead of replacing the one here, which may be newer than the file.
  await flushCurrentProject();
  const collides = await hasProject(bundle.document?.id);
  needsInitialFit = true;
  isolated = null;
  if (await restore(bundle, 'file', { reidentify: collides })) await setActiveProject(store.document.id);
}

/** What a file is for is in what it is. */
const takeIn = (file) => (/\.json$/i.test(file.name) ? openFile(file) : file.type.startsWith('image/') ? actions.addPicture(file) : setStatus(`“${file.name}” is not a picture or a project.`));

function onFile(id, run) {
  document.getElementById(id).addEventListener('change', (event) => {
    const [file] = event.target.files;
    event.target.value = ''; // so the same file can be chosen again
    if (file) run(file);
  });
}
onFile('project-file', openFile);
onFile('picture-file', (file) => actions.addPicture(file, pictureFor));

const holdsFile = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files');
// Without this the window leaves for the dropped file.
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
  if (event.dataTransfer.files[0]) takeIn(event.dataTransfer.files[0]);
});

function updateIsolateBanner() {
  const banner = document.getElementById('isolate-banner');
  const group = isolatedGroup();
  banner.hidden = !group;
  if (group) banner.textContent = `Only “${group.name}”. I or Esc shows the rest`;
}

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
      setStatus(result.reason);
      return false;
    }
    // Restoring the camera makes reopening feel like never having left, and
    // suppresses the opening zoom-to-fit that would otherwise override it.
    if (camera.restore(bundle.view)) needsInitialFit = false;

    if (result.imagesFailed > 0) {
      setStatus(`Opened, but ${result.imagesFailed === 1 ? 'one picture' : `${result.imagesFailed} pictures`} could not be read.`);
    }
    // The page is shown in its own fonts from the start. A slow one is not waited for.
    getScenes();
    await Promise.race([preloadFonts(), new Promise((resolve) => setTimeout(resolve, 1500))]);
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

/** "Start a new one" on the start screen. */
const wantsNewProject = () => new URLSearchParams(location.search).has('new');

const claude = createClaude({
  store,
  getScenes,
  measure,
  isBusy: () => Boolean(pointer?.busy || store.inTransaction || interaction.editingBlockId),
  show: (handoutId) => {
    store.setActiveHandout(handoutId);
    actions.zoomToHandout();
  },
  say: setStatus,
});
/** The app's way in for a request of Claude's (src-tauri/src/claude.rs). */
window.runForClaude = async (id, tool, wanted) => {
  const answer = await claude.run(tool, wanted);
  await fetch(`/api/claude/answer?id=${id}`, { method: 'POST', body: JSON.stringify(answer) });
};

async function boot() {
  await Promise.all([loadPrefs(), loadCharacters()]);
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
  if (wantsNewProject()) {
    history.replaceState(null, '', location.pathname); // a reload must not make another
    if (restored) await projectActions.create();
  }
  if (storageProblem()) {
    saveStatus.textContent = 'Not saved: there is no room';
    saveStatus.classList.add('is-failed');
  }
  loadFonts().catch(() => {}); // the list says so itself
  const waiting = await takeFile('handouts');
  if (waiting) await takeIn(waiting);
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
keepLook('handouts', () => {
  const scene = activeScene();
  return scene && renderArtboard(scene, { scale: 0.7 });
}, { top: true });

window.scriptorium = {
  claude,
  store,
  camera,
  actions,
  getScenes,
  renderNow: frame,
  booted: false,
  fontPanel: fontList,
  fontsWindow,
  openFile,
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

/**
 * terrain.js -- the Terrain tab (2026-12-28, CLAUDE.md decision 60): paint heights onto a
 * flat map and save it as one 3D model for TTS. This file is the wiring; the height map
 * is field.js, the picture on screen view.js, the saved model model.js.
 *
 * ITS OWN WORKSPACE, not a mode of the Diorama. That one cuts a map into flat layers with
 * outlines; this has no layers at all. The two meet in one place, "Use my Diorama map",
 * which turns those layers into a height map to go on painting from.
 */

import { edgeField, snapToEdge } from '../diorama/detect/edge-field.js';
import { probeDestination, putOnTable, suggestProjectName, writeModelToServer } from '../diorama/export/export-destination.js';
import { modelFile } from '../diorama/export/model-export.js';
import { loadSourceMapFromBlob, loadSourceMapFromUrl, fileStem, releaseSourceMap } from '../diorama/model/source-map.js';
import { DEFAULT_MODEL, normaliseModel } from '../diorama/model/surface.js';
import { contains, terraceRings } from '../diorama/model/terraces.js';
import { readWorkspace } from '../diorama/storage/diorama-workspace.js';
import { askChoice } from '../ui/choice-dialog.js';
import { createPreview3d } from '../diorama/ui/preview-3d.js';
import { downloadBlob } from '../export/export-png.js';
import { createAutosave } from '../storage/autosave.js';
import { storageProblem } from '../storage/idb.js';
import { actionOf, isTyping, keyOf, numberOf, withKey } from '../ui/bindings.js';
import { createFrame, createToolBar, toolLetters } from '../ui/frame.js';
import { button, createSync, enable, note, roundButton, slider, toggle } from '../ui/parts.js';
import { createSendButton } from '../ui/send-button.js';
import { createTileTool, mapInTiles } from './tile-tool.js';
import { readTiles } from './tiles.js';
import { keepLook, takeFile } from '../ui/recent.js';
import { setRightClick } from '../ui/right-click.js';
import { keepFullTextInTitle } from '../ui/status-label.js';
import { createAreas, drawSnap } from './areas.js';
import { createField, itemsFromLayers, MAX_HEIGHT, stretchItems } from './field.js';
import { DEFAULT_LIGHT, lightTerrain, normaliseLight } from './light.js';
import { createGizmo } from './gizmo.js';
import { createMapBox } from './map-box.js';
import { buildTerrainModel, DETAIL } from './model.js';
import { createPanel, hintFor, OVERLAYS, TOOLS } from './panel.js';
import { KINDS, isTint } from './rock.js';
import { readTerrain, terrainFromFile, terrainToFile, writeTerrain } from './storage.js';
import { INSET_MAX, SIZE, TOOL_SETTINGS, changed, fitted, holding, holds, isPlaced, newVariable, placed, readSetting, readVariables, settingTo, valueOf, without } from './variables.js';
import { CORNERS, FORM_KEYS, PRESETS, PLAIN, arrowOf, RISE, climbs, formOf, hasArrow, readForm, stepsOf, wayUp, cornersOfCircle, ringAround } from './shapes.js';
import { isWalled, linkedIn, newWalls, nextLean, raised, relinked, topOf } from './rooms.js';
import { createKeyPill, createSnapPill } from './snap-pill.js';
import { readGuides } from './straight.js';
import { SIDE_NAMES, createSideView } from './side-view.js';
import { terrainMenu } from './right-click.js';
import { createView } from './view.js';
import { wallColours } from './walls.js';

const byId = (id) => document.getElementById(id);
const canvas = byId('canvas');
const overlay = byId('overlay');
const wrap = byId('canvas-wrap');
const EXAMPLE = '/reference/Fleetbreaker_Castle.jpg';
/** How near a ledge or a drawn line has to be to pull, in pixels of the screen: zoom in to be exact. */
const SNAP = 14;
/** Drawn lines are everywhere on a map, so zoomed out they do not pull from any further than this many map pixels. */
const LINE_SNAP_MAX = 40;
const FONT = "'Bricolage Grotesque', 'Segoe UI', sans-serif";

const DEFAULTS = { tool: 'brush', tip: 'round', height: 3, size: 400, fade: 40, inset: 0, overlay: 'off', opacity: 70, raised: true, points: DETAIL.default, magnet: 'any', sides: 'rock', tint: null, inward: 0, links: {}, locked: false, trace: false, sideView: false, sideFrom: 'south', preset: 'free', radius: 150, corners: 6, part: 'points', tiles: null, tileUnit: null, portals: false, ...PLAIN };
const state = { ...DEFAULTS, light: { ...DEFAULT_LIGHT }, model: { ...DEFAULT_MODEL } };

let source = null;
let field = null;
let destination = { available: false };
let hover = null; // {sx, sy, x, y, inside}
/** What the pointer is over: the 'map', 'beside' it, or the 'sky', where there is no ground and `hover` is the last place that had some. */
let over = 'map';
let gesture = null;
/** The next drag across the selected outline draws which way is up. */
let aiming = false;
let outline = [];
/** A rectangle, circle or polygon between its two clicks: `from`, and its `ring` once the pointer has moved. */
let shape = null;
let slopeLine = null;
/** Which key shows it flat while it is down. */
let flatHeld = null;
let spaceHeld = false;
/** Ctrl turns snapping off. It counts the moment it goes down or up, also while the mouse stands still. */
let ctrlHeld = false;
/** Where the mouse was last, to do that again when it does. */
let lastMove = null;
/** Whether the outline that is being drawn has its next point on something. */
let drawnSnapped = false;
let hasHeights = false;
/** The heights the magnet can be set to. */
let levels = [];

// --- drawing ------------------------------------------------------------------

let queued = false;
const requestRender = () => {
  if (queued) return;
  queued = true;
  requestAnimationFrame(renderNow);
};
/** Where the numbers are, until the view or the ground moves: the brush alone does not. */
let numbers = null;
const view = createView(canvas, {
  onChange() {
    numbers = null;
    requestRender();
  },
});

const areas = createAreas({ getField: () => field, view, isTracing: () => state.trace, getPart: () => ({ edit: state.part, walls: 'walls' })[state.tool] ?? 'points', isFree: () => ctrlHeld || state.magnet === 'off', drawsPortals: () => state.tool === 'walls' && state.portals });
/** Outlines are there to be changed in these two; the brushes paint over them unbothered. */
const draws = () => state.tool === 'outline';
const changesAreas = () => Boolean(TOOLS[state.tool].changes);
const showsAreas = () => changesAreas() || draws();

const isSquare = () => state.tool === 'brush' && state.tip === 'square';

function renderNow() {
  queued = false;
  if (!view) return;
  const uses = TOOLS[state.tool].uses;
  const brush = hover && field && !tiler.isOpen && over !== 'sky' && uses.includes('size') && !['look', 'slide'].includes(gesture?.kind) ? { x: (gesture?.at ?? hover).x, y: (gesture?.at ?? hover).y, radius: state.size / 2, fade: uses.includes('fade') ? state.fade / 100 : 0, square: isSquare() } : null;
  view.setRoom(showsAreas() ? areas.walls.lit : null);
  const colours = state.overlay === 'both' || state.overlay === 'colours';
  view.draw({ overlay: state.opacity / 100, style: colours ? 1 : 0, brush, plain: state.trace });
  drawOverlay();
  pill.update();
  sidePill.update();
  mapBox.draw(canvas.clientWidth, canvas.clientHeight);
  gizmo.draw();
}

/** What is written over the terrain rather than on it: numbers, outlines, the slope line. */
function drawOverlay() {
  const ratio = window.devicePixelRatio || 1;
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  if (overlay.width !== Math.round(width * ratio) || overlay.height !== Math.round(height * ratio)) Object.assign(overlay, { width: Math.round(width * ratio), height: Math.round(height * ratio) });
  const ctx = overlay.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawnSnapped = false;
  if (!field) return;
  if (tiler.isOpen) return tiler.draw(ctx);
  if (state.overlay === 'numbers' || state.overlay === 'both') drawNumbers(ctx, width, height);
  if (showsAreas()) areas.draw(ctx);
  else if (state.trace) areas.drawLines(ctx);
  if (gesture?.kind === 'box' && gesture.moving) drawBox(ctx, gesture.from, gesture.to);
  if (gesture?.kind === 'resize') drawBrushSize(ctx);
  if (outline.length) {
    const points = [...outline, ...(hover ? [snapped(hover)] : [])];
    drawPath(ctx, points);
    outline.forEach((point, i) => drawHandle(ctx, point, i === 0));
    const next = points.at(-1);
    drawnSnapped = Boolean(next.snapped);
    const at = hover && next.snapped && view.project(next.x, next.y);
    if (at) drawSnap(ctx, at);
  }
  if (shape) {
    if (shape.ring) drawPath(ctx, [...shape.ring, shape.ring[0]]);
    drawHandle(ctx, shape.from, false, state.preset === 'box' || !shape.ring ? '' : `${state.radius} px${state.preset === 'polygon' ? `, ${state.corners} corners` : ''}`);
  }
  if (slopeLine) {
    drawPath(ctx, slopeLine);
    slopeLine.forEach((point) => drawHandle(ctx, point, false, field.at(point.x, point.y, gesture?.before).toFixed(1)));
  }
}

function placeNumbers(width, height) {
  // A round step of the map that comes to about 64 pixels of screen.
  const wish = view.scale() * 64;
  const power = 10 ** Math.floor(Math.log10(wish));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= wish);
  const places = [];
  const tilted = state.raised && view.camera.tilt < 88;
  for (let y = step / 2; y < field.map.height; y += step) {
    for (let x = step / 2; x < field.map.width; x += step) {
      const at = view.project(x, y);
      if (!at || at.x < 0 || at.y < 0 || at.x > width || at.y > height) continue;
      if (tilted) {
        // Not through a cliff that stands in front of it.
        const seen = view.pick(at.x, at.y);
        if (!seen || Math.hypot(seen.x - x, seen.y - y) > step / 4) continue;
      }
      places.push({ ...at, value: field.at(x, y) });
    }
  }
  return places;
}

function drawNumbers(ctx, width, height) {
  numbers ??= placeNumbers(width, height);
  ctx.font = `700 13px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(10, 11, 15, 0.85)';
  for (const { x, y, value } of numbers) {
    ctx.globalAlpha = (state.opacity / 100) * (value < 0.05 ? 0.7 : 1);
    ctx.fillStyle = value < 0.05 ? '#cfd3de' : '#e3ff9d';
    ctx.strokeText(value.toFixed(1), x, y);
    ctx.fillText(value.toFixed(1), x, y);
  }
  ctx.globalAlpha = 1;
}

/** The box that selects. */
function drawBox(ctx, a, b) {
  ctx.beginPath();
  ctx.rect(Math.min(a.sx, b.sx), Math.min(a.sy, b.sy), Math.abs(a.sx - b.sx), Math.abs(a.sy - b.sy));
  ctx.fillStyle = 'rgba(185, 224, 90, 0.16)';
  ctx.fill();
  for (const [colour, width] of [['rgba(10, 11, 15, 0.9)', 4], ['#b9e05a', 1.5]]) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

/** Beside the brush while it is dragged to a size. */
function drawBrushSize(ctx) {
  const at = view.project(gesture.at.x, gesture.at.y);
  const text = `${state.size} px · Fade ${state.fade}%`;
  ctx.font = `700 14px ${FONT}`;
  const width = ctx.measureText(text).width + 20;
  ctx.fillStyle = 'rgba(10, 11, 15, 0.88)';
  ctx.beginPath();
  ctx.roundRect(at.x - width / 2, at.y - 14, width, 28, 8);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, at.x, at.y);
}

function drawPath(ctx, points) {
  for (const [colour, width] of [['rgba(10, 11, 15, 0.9)', 5], ['#ffffff', 2]]) {
    ctx.beginPath();
    points.forEach((point) => {
      const at = view.project(point.x, point.y);
      if (at) ctx.lineTo(at.x, at.y);
    });
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke();
  }
}

function drawHandle(ctx, point, first, label = '') {
  const at = view.project(point.x, point.y);
  if (!at) return;
  ctx.beginPath();
  ctx.arc(at.x, at.y, first ? 6 : 4, 0, Math.PI * 2);
  ctx.fillStyle = first ? '#b9e05a' : '#ffffff';
  ctx.strokeStyle = 'rgba(10, 11, 15, 0.9)';
  ctx.lineWidth = 2;
  ctx.fill();
  ctx.stroke();
  if (!label) return;
  ctx.font = `700 14px ${FONT}`;
  ctx.lineWidth = 4;
  ctx.strokeText(label, at.x, at.y - 16);
  ctx.fillText(label, at.x, at.y - 16);
}

// --- state ----------------------------------------------------------------------

const listeners = new Set();
const store = { subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)) };
const touched = () => listeners.forEach((fn) => fn({ kind: 'document' }));

/** Map pixels to one unit of height, as the saved model will have it. */
const unitPixels = () => ((source?.width ?? 1) / state.model.width) * state.model.heightScale;

/** The same along the ground, where Height × plays no part. */
const flatPixels = () => (source?.width ?? 1) / state.model.width;

/** The ground stands up unless that is off, or it is being traced or shown flat for a moment. */
const showRaised = () => view.setRaised(state.raised && !state.trace && !flatHeld && !tiler.isOpen);

/** How the map was turned before it was traced, to go back to. */
let beforeTrace = null;
function turnToTrace() {
  const { tilt, turn } = view.camera;
  if (state.trace) beforeTrace ??= { tilt, turn };
  const to = state.trace ? { tilt: 90, turn: 0 } : beforeTrace;
  if (!state.trace) beforeTrace = null;
  if (to && field) view.glide(() => view.look(to));
}

function change(patch) {
  if (patch.tool) tiler.close();
  if ((patch.tool && patch.tool !== state.tool) || patch.preset) {
    outline = [];
    shape = null;
  }
  aiming = false;
  if ('part' in patch || (patch.tool && patch.tool !== state.tool)) areas.letGo();
  if (patch.form) patch = { ...formStart(patch.form), ...patch };
  const { links, ...rest } = patch;
  Object.assign(state, rest);
  state.links = holding({ ...state.links, ...links }, state, field?.variables ?? []);
  if (patch.tool && !showsAreas()) areas.select(null);
  // Walls are for one outline at a time.
  if (patch.tool === 'walls' && areas.ids.length > 1) areas.select(areas.selected.id);
  if (patch.tool) formForTool();
  if (['height', 'inset', 'sides', 'tint', 'inward', 'links', ...FORM_KEYS].some((key) => key in patch)) editSelected(patch);
  if (patch.model) view.setUnit(unitPixels(), flatPixels());
  if (patch.model || patch.light) relightSoon();
  if ('sideView' in patch) side.show(state.sideView);
  else if ('sideFrom' in patch) side.draw();
  if ('raised' in patch || 'trace' in patch) showRaised();
  if ('trace' in patch) turnToTrace();
  sync.update();
  updateCursor();
  requestRender();
  if (source) touched();
}

/** Height and Slope belong to the selected outline while there is one. One pull of a slider is one undo step. */
let sliderEdit = null;
/** The same for everything done with one key until it rests for a moment, so that is one undo step. */
function oneStep(key) {
  if (sliderEdit?.key !== key) sliderEdit = { key };
  clearTimeout(sliderEdit.timer);
  const mine = sliderEdit;
  mine.timer = setTimeout(() => {
    if (sliderEdit === mine) sliderEdit = null;
    heightsChanged(null, { final: true });
  }, 700);
  return mine;
}
const SHARED = ['height', 'inset', 'sides', 'tint'];
function editSelected(patch) {
  const area = showsAreas() && areas.selected;
  if (!area) return;
  const mine = oneStep(`${area.id}/${Object.keys(patch).join()}`);
  const stepped = 'inward' in patch ? steppedIn(area, state.inward) : {};
  if (!stepped) {
    state.inward = inwardOf(area);
    state.links = holding(state.links, state, field.variables);
    return;
  }
  const edits = new Map([[area.id, { ...stepped, links: linksForArea(), ...('height' in patch && { height: state.height }), ...('inset' in patch && { slope: state.inset }), ...('sides' in patch && { sides: state.sides }), ...('tint' in patch && { tint: state.tint }), ...Object.fromEntries(FORM_KEYS.filter((key) => key in patch).map((key) => [key, state[key]])) }]]);
  // The others get what can be the same for any outline; their shape on top is their own.
  for (const id of areas.ids.slice(1)) {
    const shared = SHARED.filter((key) => key in patch);
    const links = { ...field.area(id).links, ...Object.fromEntries(shared.map((key) => [key, state.links[key] ?? null])) };
    edits.set(id, { links, ...Object.fromEntries(shared.map((key) => [key === 'inset' ? 'slope' : key, state[key]])) });
  }
  heightsChanged(field.editAreas(edits, mine));
}

/** What an area takes along of the links in the panel: it has no brush. */
const linksForArea = () => {
  const { size, radius, ...links } = state.links;
  return links;
};

/** An area with the names and units the panel has. */
const settingsOf = (area) => ({ height: area.height, inset: Math.min(INSET_MAX, area.slope), sides: area.sides, tint: area.tint, inward: inwardOf(area), ...formOf(area) });
const inwardOf = (area) => Math.round((area.inward * state.model.width * 10) / source.width) / 10;

/** An outline with its edge so many TTS units inside the one it was drawn with. Null when it does not fit. */
function steppedIn(area, units) {
  const outer = area.outer ?? area.rings[0];
  const inward = (units * source.width) / state.model.width;
  const [ring] = units > 0 ? terraceRings({ points: outer }, { steps: 1, ledge: inward, roughness: 0, seed: 0, source }) : [outer];
  const holes = area.rings.slice(1);
  if (!ring) setStatus('It is too small to step in any further.');
  else if (!holes.every((hole) => contains({ points: ring }, { points: hole }))) setStatus('A hole in it is too near the edge to step in.');
  else return { rings: [ring, ...holes], outer: units > 0 ? outer : null, inward: units > 0 ? inward : 0 };
  return null;
}

let lastCrown = null;
/** The next outline is flat, without battlements. */
function formForTool() {
  if (areas.selected) return;
  Object.assign(state, { form: 'flat', turn: null, crown: null, walls: null, cut: false, inward: 0 });
  state.links = holding(state.links, state, field?.variables ?? []);
}

/** What it is called, or a number while it has no name. */
const nameOf = (area) => area.name || `Outline ${field.areas.indexOf(area) + 1}`;

const linksOf = (area) => holding(area.links, settingsOf(area), field.variables);

const wholeMap = () => ({ top: 0, bottom: field.rows - 1 });

let settle = null;
/** @param {?Object} box The ground that changed with them, if any did. */
function variablesChanged(box, now = false) {
  if (box) heightsChanged(box);
  showSelected();
  clearTimeout(settle);
  settle = setTimeout(() => heightsChanged(null, { final: true }), now ? 0 : 500);
}

function selectArea(id, others = []) {
  aiming = false;
  areas.select(id, others);
  showSelected();
  updateCursor();
}

/** The panel shows what the outline has; nothing about it changes. */
function showSelected() {
  const area = areas.selected;
  if (area) {
    Object.assign(state, settingsOf(area));
    state.links = holding({ size: state.links.size, radius: state.links.radius, ...area.links }, state, field.variables);
  }
  else formForTool();
  sync.update();
  requestRender();
}

let lightTimer = null;
let lightTook = 0;
function relight() {
  clearTimeout(lightTimer);
  lightTimer = null;
  if (!field) return;
  const started = performance.now();
  view.setLight(lightTerrain(field, unitPixels(), state.light));
  view.setWalls(wallColours(field, source));
  lightTook = performance.now() - started;
}
/** The light and the colours of walls. While painting, only as often as the computer keeps up with. */
const relightSoon = () => {
  lightTimer ??= setTimeout(relight, Math.max(40, lightTook * 3));
};

function heightsChanged(box, { final = false } = {}) {
  // Painting is under the pointer already; anything done in one go is seen to happen.
  view.updateHeights(box, { grow: final });
  if (!final) {
    relightSoon();
    side.draw();
    return;
  }
  relight();
  hasHeights = !field.isEmpty;
  levels = field.levels();
  sync.update();
  updateBar();
  side.draw();
  touched();
}

let statusTimer = null;
function setStatus(text, { stay = false, ms = 6000 } = {}) {
  byId('status-line').textContent = text;
  clearTimeout(statusTimer);
  if (text && !stay) statusTimer = setTimeout(() => setStatus(''), ms);
}

const settings = () => {
  const { x, y, distance, tilt, turn } = { ...view.camera, ...beforeTrace };
  return { ...state, variables: field?.variables ?? [], guides: field?.guides ?? [], view: { x, y, distance, tilt, turn } };
};

/** Field by field, since a file can hold anything. */
function readSettings(raw) {
  const number = (key, min, max) => (Number.isFinite(raw?.[key]) ? Math.min(max, Math.max(min, raw[key])) : DEFAULTS[key]);
  Object.assign(state, {
    // The two brushes were tools of their own before 0.3.
    tool: Object.hasOwn(TOOLS, raw?.tool ?? '') ? raw.tool : DEFAULTS.tool,
    tip: raw?.tip === 'square' || raw?.tool === 'square' ? 'square' : 'round',
    height: number('height', 0, MAX_HEIGHT),
    size: number('size', SIZE.min, SIZE.max),
    preset: Object.hasOwn(PRESETS, raw?.preset ?? '') ? raw.preset : DEFAULTS.preset,
    radius: number('radius', SIZE.min, SIZE.max),
    corners: Math.round(number('corners', CORNERS.min, CORNERS.max)),
    fade: number('fade', 0, 100),
    inset: number('inset', 0, INSET_MAX),
    overlay: OVERLAYS.some(([id]) => id === raw?.overlay) ? raw.overlay : DEFAULTS.overlay,
    opacity: number('opacity', 0, 100),
    raised: raw?.raised !== false,
    sides: KINDS.includes(raw?.sides) ? raw.sides : 'rock',
    tint: isTint(raw?.tint) ? raw.tint : null,
    locked: raw?.locked === true,
    // It opens as it is, not as something to trace.
    trace: false,
    sideView: raw?.sideView === true,
    sideFrom: SIDE_NAMES.includes(raw?.sideFrom) ? raw.sideFrom : 'south',
    ...readForm({ rise: raw?.rise, tread: raw?.tread }),
    magnet: raw?.magnet === 'off' || (Number.isFinite(raw?.magnet) && raw.magnet > 0 && raw.magnet <= MAX_HEIGHT) ? raw.magnet : 'any',
    points: number('points', DETAIL.min, DETAIL.max),
    light: normaliseLight(raw?.light),
    model: normaliseModel(raw?.model),
    tiles: readTiles(raw?.tiles),
    tileUnit: Number.isFinite(raw?.tileUnit) && raw.tileUnit > 0 ? raw.tileUnit : null,
    links: {},
    portals: false,
  });
}

// --- opening a map ----------------------------------------------------------------

function openTerrain(nextSource, items = [], raw = null) {
  if (source && source !== nextSource) releaseSourceMap(source);
  source = nextSource;
  field = createField(source, items, readVariables(raw?.variables), readGuides(raw?.guides));
  areas.select(null);
  tiler.close();
  // The tiles are those of the map before.
  readSettings(raw ?? { ...state, tiles: null });
  outline = [];
  shape = null;
  gesture = null;
  slopeLine = null;
  frame.setName(source.name);
  panel.closeVariables();
  side.show(state.sideView);
  view.setTerrain(field, source.image);
  view.setUnit(unitPixels(), flatPixels());
  beforeTrace = null;
  showRaised();
  const at = raw?.view;
  if (at && Object.values(at).every(Number.isFinite)) view.look(at);
  heightsChanged(null, { final: true });
  updateBar();
  updateCursor();
}

/** Painted work is never replaced without asking. */
async function mayReplace() {
  if (!hasHeights) return true;
  const answer = await askChoice({
    title: 'Replace this terrain?',
    message: `The heights you painted on ${source.name} are only kept in this app.`,
    choices: [
      { id: 'copy', label: 'Download a copy first', hint: 'Then replace it' },
      { id: 'replace', label: 'Replace it', hint: 'The painted heights are lost' },
    ],
  });
  if (answer?.choice === 'copy') await actions.saveCopy();
  return answer !== null;
}

const problem = (what) => (error) => setStatus(`Could not open ${what}: ${error.message}.`);

const actions = {
  canUndo: () => Boolean(field?.canUndo),
  hasTerrain: () => hasHeights,
  hasMap: () => Boolean(field),
  undo: () => travel('undo'),
  redo: () => travel('redo'),

  flatten() {
    if (!hasHeights || gesture) return;
    heightsChanged(field.clear(), { final: true });
    setStatus('Everything is back to 0. Ctrl+Z brings it back.');
  },

  async loadMap(file) {
    try {
      const next = await loadSourceMapFromBlob(file, fileStem(file.name));
      if (!hasHeights) {
        openTerrain(next);
        return;
      }
      const answer = await askChoice({
        title: 'Keep the heights?',
        message: 'You can swap the picture under your terrain, or start again on the new map.',
        choices: [
          { id: 'keep', label: 'Swap the picture', hint: 'The heights are stretched to fit it' },
          { id: 'fresh', label: 'Start again', hint: 'The painted heights are lost' },
        ],
      });
      if (!answer) {
        releaseSourceMap(next);
        return;
      }
      openTerrain(next, answer.choice === 'keep' ? stretchItems(field.save(), field.map, next) : []);
    } catch (error) {
      problem(file.name)(error);
    }
  },

  async openFile(file) {
    const saved = await terrainFromFile(file);
    if (!saved) {
      setStatus(`“${file.name}” is not a terrain file.`);
      return;
    }
    if (!(await mayReplace())) return;
    await loadSourceMapFromBlob(saved.blob, saved.name).then((map) => openTerrain(map, saved.itemsFor(map), saved.settings), problem(file.name));
  },

  async openExample() {
    if (await mayReplace()) await loadSourceMapFromUrl(EXAMPLE).then((map) => openTerrain(map), problem('the example map'));
  },

  /** The Diorama's map, with its layers as a height map to go on from. */
  async openDiorama() {
    const saved = await readWorkspace();
    if (!saved) {
      setStatus('There is no map in Diorama yet.');
      return;
    }
    if (!(await mayReplace())) return;
    const scale = (saved.document.version ?? 1) < 2 ? 0.1 : 1; // decision 52
    const shapes = (saved.document.shapes ?? []).map((shape) => ({ ...shape, height: (shape.height ?? 0) * scale, y: (shape.y ?? 0) * scale }));
    await loadSourceMapFromBlob(saved.map.blob, saved.map.name).then((map) => {
      openTerrain(map, itemsFromLayers(shapes, map));
      if (shapes.length) change({ tool: 'edit' });
      view.fit({ tilt: 42, turn: -24 });
      setStatus(shapes.length ? `Your ${shapes.length} Diorama layers are now outlines here. Click one to change it. The Diorama itself stays as it was.` : 'The Diorama had no layers yet, so the map is flat.');
    }, problem('the Diorama map'));
  },

  async saveCopy() {
    if (!source) return;
    downloadBlob(await terrainToFile({ source, items: field.save(), settings: settings() }), `${suggestProjectName(source.name)}.terrain.json`);
  },

  levels: () => levels,
  /** What to offer to paint with: the outlines' own heights, or those that were painted. */
  heights() {
    const own = [...new Set((field?.areas ?? []).flatMap((area) => (isWalled(area) ? [area.height, topOf(area)] : [topOf(area)])).map((height) => Number(height.toFixed(1))))].sort((a, b) => a - b);
    return own.length ? own : levels.length ? levels : [1, 2, 3, 4];
  },
  areas: () => field?.areas.length ?? 0,
  selectedArea: () => areas.selected,
  nameOf,
  nameArea(name) {
    if (areas.selected && areas.selected.name !== name) heightsChanged(field.editArea(areas.selected.id, { name }), { final: true });
  },
  howMany: () => areas.ids.length,
  deleteArea() {
    const box = !gesture && field.removeAreas(areas.ids);
    if (box) {
      selectArea(null);
      heightsChanged(box, { final: true });
    }
  },
  /** What the next click is for: 'stand', 'match', or null. */
  placing: () => areas.placing?.kind ?? null,
  /** The next click on a face puts the selected outline on it. */
  placeArea: () => actions.waitFor('stand'),
  /** The next click on an outline gives its height to those selected. */
  matchArea: () => actions.waitFor('match'),
  waitFor(kind) {
    if (gesture || !areas.selected) return;
    if (kind === 'stand' && areas.ids.length > 1) selectArea(areas.selected.id);
    aiming = false;
    areas.place(areas.placing?.kind === kind ? null : kind);
    if (areas.placing && hover) areas.face(hover.sx, hover.sy);
    sync.update();
    updateCursor();
    requestRender();
  },
  /** The point under the pointer. */
  deletePoint() {
    const box = areas.removePoints();
    if (box) {
      heightsChanged(box, { final: true });
      showSelected();
    } else setStatus('An outline needs its last three points.');
    return Boolean(box);
  },
  part: () => areas.part,
  isWalled: () => isWalled(areas.selected),
  /** Walls round it, up from the height it has, or solid again. The rooms are kept either way. */
  wallArea(on) {
    const area = areas.selected;
    if (!area || gesture || on === isWalled(area)) return;
    const walls = area.walls ?? newWalls(Math.max(field.cell * 3, (source.width / state.model.width) * 0.3));
    change({ ...(on && area.form !== 'flat' && { form: 'flat' }), walls: { ...walls, on }, ...(on && !changesAreas() && { tool: 'walls' }) });
    if (on) setStatus(state.tool === 'walls' ? 'Click a wall, then another one, to make rooms.' : 'With walls. Choose Walls to draw more of them inside.');
  },
  /** The pieces of wall that are chosen: what they have, and null for what is not the same in all. */
  pieces() {
    const all = areas.walls.chosen;
    const same = (key) => (all.every((piece) => piece[key] === all[0][key]) ? all[0][key] : null);
    return all.length ? { count: all.length, high: same('high'), thick: same('thick'), gone: all.every((piece) => piece.gone), own: all.some((piece) => piece.own), first: all[0] } : null;
  },
  /** The side of their line the chosen dividing walls are on, as `lean` in wall-edit.js. */
  wallLean: () => (isWalled(areas.selected) ? areas.walls.lean : undefined),
  setWallLean(lean) {
    if (gesture || areas.walls.lean === undefined) return;
    heightsChanged(areas.walls.setLean(lean), { final: true });
    showSelected();
  },
  /** The wall that is being drawn, or those that are chosen, to the other side of their line. */
  flipWall() {
    if (areas.walls.flip()) return lastMove && moveArea(lastMove);
    return actions.setWallLean(nextLean(areas.walls.lean));
  },
  portal: () => (isWalled(areas.selected) ? areas.walls.portal : null),
  setPortalWide(wide) {
    if (gesture || !areas.walls.portal) return;
    heightsChanged(areas.walls.setPortalWide(wide, oneStep('portal/wide')));
    showSelected();
  },
  removePortal() {
    if (gesture || !areas.walls.portal) return;
    heightsChanged(areas.walls.removePortal(), { final: true });
    showSelected();
  },
  setPieces(patch) {
    if (!areas.walls.chosen.length || gesture) return;
    heightsChanged(areas.walls.set(patch, patch && oneStep(`pieces/${areas.walls.chosen.map((piece) => piece.key + piece.from)}/${Object.keys(patch)}`)), { final: !patch });
    showSelected();
  },
  togglePieces() {
    if (!areas.walls.chosen.length || gesture) return;
    const gone = areas.walls.toggle();
    heightsChanged(wholeMap(), { final: true });
    showSelected();
    setStatus(gone ? 'Taken out. The dotted line brings it back.' : 'Back again.');
  },
  /** The floor the selected outline stands on inside walls, or null when it is not in any. */
  hallFloor: () => (areas.selected ? field.hallOf(areas.selected.id)?.floor ?? null : null),
  crossesWalls: () => Boolean(areas.selected && field.crossesWalls(areas.selected.id)),
  /** The room that is picked, as `room` in wall-edit.js has it. */
  room: () => (isWalled(areas.selected) ? areas.walls.room : null),
  nameRoom(name) {
    if (!areas.walls.room || gesture || name === areas.walls.room.name) return;
    heightsChanged(areas.walls.setName(name), { final: true });
    showSelected();
  },
  floorForAll() {
    if (!areas.walls.room || gesture) return;
    heightsChanged(areas.walls.floorForAll(), { final: true });
    showSelected();
    setStatus('All rooms have this floor now.');
  },
  setFloor(height) {
    if (!areas.walls.room || gesture) return;
    heightsChanged(areas.walls.setFloor(height, height === null ? undefined : oneStep('floor')), { final: height === null });
    showSelected();
  },
  openRoom() {
    if (!areas.walls.room || gesture) return;
    heightsChanged(areas.walls.openRoom(), { final: true });
    showSelected();
  },
  straighten() {
    if (!areas.selected || gesture) return;
    const box = areas.straighten();
    if (box) heightsChanged(box, { final: true });
    setStatus(box ? 'Every nearly level or upright line is exactly that now.' : 'It is straight already.');
    showSelected();
  },
  /**
   * The next level of a cliff: the same outline one unit higher, straight over the first so
   * that anything standing on it stays on top.
   */
  duplicateArea() {
    if (!areas.selected || gesture) return;
    const step = {};
    let box = null;
    const made = areas.ids.map((id) => {
      const area = field.area(id);
      const height = Math.min(MAX_HEIGHT, Number((area.height + 1).toFixed(1)));
      const added = field.addArea({ name: area.name && `${area.name} copy`, rings: area.rings.map((ring) => ring.map((p) => ({ ...p }))), height, slope: area.slope, sides: area.sides, tint: area.tint, links: area.links, ...formOf(area), ...raised(area, height - area.height), over: area.id, merge: step });
      box = added.box;
      return added.id;
    });
    heightsChanged(made.length > 1 ? wholeMap() : box, { final: true });
    if (state.tool !== 'edit') change({ tool: 'edit' });
    selectArea(made[0], made.slice(1));
    setStatus(made.length > 1 ? `Copied ${made.length} outlines, each 1 higher.` : `Copied, at height ${areas.selected.height}. Step in to leave a ledge round it, or drag its points.`);
  },
  variables: () => field?.variables ?? [],
  usesOf: (id) => field?.areas.filter((area) => Object.values(linksOf(area)).some((link) => link.id === id) || linkedIn(area).some(([key, value, link]) => link.id === id && holds(key, value, link, field.variables))).length ?? 0,
  /** What a setting is linked to, or null. */
  linkOf(key) {
    if (!isPlaced(key)) return state.links[key] ?? null;
    const place = areas.selected && isWalled(areas.selected) ? areas.walls.placeOf(key) : null;
    return place && holds(key, place.value, place.link, field.variables) ? place.link : null;
  },
  settingValue: (key) => (isPlaced(key) ? areas.walls.placeOf(key).value : readSetting(key, state)),
  /** @param {number} [offset] How much over the variable, or under it, the setting stays. */
  link(key, id, offset = 0) {
    const variable = id && field.variables.find((one) => one.id === id);
    const link = variable ? { id, offset } : null;
    if (isPlaced(key)) {
      const value = variable ? fitted(key, valueOf(link, variable)) : actions.settingValue(key);
      heightsChanged(field.editArea(areas.selected.id, areas.walls.placed(key, value, link)), { final: true });
      showSelected();
      return;
    }
    change({ ...(link && settingTo(key, valueOf(link, variable), state)), links: { [key]: link } });
  },
  saveVariable(key, name) {
    // Something a little over a variable is saved as just that, and follows it.
    const old = actions.linkOf(key);
    const from = old?.offset ? old : null;
    const variable = { ...newVariable(name, actions.settingValue(key), field.variables), ...(from && { from }) };
    const area = showsAreas() && areas.selected;
    if (isPlaced(key)) {
      const patch = areas.walls.placed(key, fitted(key, variable.value), { id: variable.id, offset: 0 });
      heightsChanged(field.setVariables([...field.variables, variable], new Map([[area.id, patch]])), { final: true });
      showSelected();
      return variable.id;
    }
    // Making it and linking it are one step.
    field.setVariables([...field.variables, variable], area && !TOOL_SETTINGS.includes(key) ? new Map([[area.id, { links: { ...linksOf(area), [key]: { id: variable.id, offset: 0 } } }]]) : undefined);
    state.links = { ...state.links, [key]: { id: variable.id, offset: 0 } };
    // A number finer than a variable keeps is brought to it, or the link would not hold.
    change({ ...settingTo(key, variable.value, state), links: state.links });
    return variable.id;
  },
  addVariable() {
    if (!field) return null;
    const variable = newVariable('Variable', 1, field.variables);
    field.setVariables([...field.variables, variable]);
    variablesChanged(null, true);
    return variable.id;
  },
  /** @param {string|string[]} ids One, or several. @param {Object} patch As `changed` in variables.js has it. @param {*} [merge] Changes in a row with the same one are a single undo step. */
  setVariable(ids, patch, merge = null) {
    const next = [ids].flat().reduce((all, id) => changed(all, id, patch), field.variables);
    const moved = new Map(next.filter((one, i) => one.value !== field.variables[i].value).map((one) => [one.id, one]));
    const patches = new Map();
    if (moved.size) {
      for (const area of field.areas) {
        const links = linksOf(area);
        const keys = Object.keys(links).filter((key) => moved.has(links[key].id));
        const holdsHere = (key, value, link) => moved.has(link.id) && holds(key, value, link, field.variables);
        const placed = linkedIn(area).some((one) => holdsHere(...one));
        if (!keys.length && !placed) continue;
        let now = settingsOf(area);
        for (const key of keys) now = { ...now, ...settingTo(key, valueOf(links[key], moved.get(links[key].id)), now) };
        const { inward, inset, height, form, rise, tread, crown, walls } = now;
        const stepped = keys.includes('inward') ? steppedIn(area, inward) : {};
        // The numbers of its rooms and pieces of wall, which are kept with them.
        const inside = placed ? { outer: area.outer, inward: area.inward, ...relinked({ rings: area.rings, walls }, (key, value, link) => (holdsHere(key, value, link) ? fitted(key, valueOf(link, moved.get(link.id))) : value)) } : { walls };
        patches.set(area.id, { links, height, form, rise, tread, crown, ...inside, ...stepped, ...(keys.includes('inset') && { slope: inset }) });
      }
    }
    const free = Object.keys(state.links).filter((key) => moved.has(state.links[key].id));
    const box = field.setVariables(next, patches, merge);
    for (const key of areas.selected ? free.filter((one) => TOOL_SETTINGS.includes(one)) : free) Object.assign(state, settingTo(key, valueOf(state.links[key], moved.get(state.links[key].id)), state));
    variablesChanged(patches.size ? box : null);
  },
  /** @param {Object} place As `placed` in variables.js has it. */
  placeVariables(ids, place) {
    field.setVariables(placed(field.variables, ids, place));
    variablesChanged(null, true);
  },
  removeVariable(id) {
    field.setVariables(without(field.variables, id));
    variablesChanged(null, true);
  },
  /** Battlements on the selected outline, on or off, a little under one square to a merlon. */
  crownArea(on) {
    const unit = source.width / state.model.width;
    change({ crown: on ? lastCrown ?? { height: 0.5, thick: Math.round(unit * 0.35), gap: Math.round(unit * 0.6) } : null });
  },
  changeCrown(patch) {
    lastCrown = { ...state.crown, ...patch };
    change({ crown: lastCrown });
  },
  steps: () => (areas.selected?.form === 'stairs' ? stepsOf(areas.selected, field.cell) : null),
  aiming: () => aiming,
  aimArea() {
    if (gesture || !areas.selected) return;
    aiming = !aiming;
    areas.place(null);
    if (aiming) setStatus('Drag across the outline, from low to high.');
    sync.update();
    updateCursor();
  },
  clearPaint() {
    const box = areas.selected && !gesture && field.clearPaint(areas.selected.id);
    if (box) heightsChanged(box, { final: true });
    else setStatus('There is no painting over this outline.');
  },
  raiseArea() {
    const box = areas.selected && field.raiseArea(areas.selected.id);
    if (box) heightsChanged(box, { final: true });
    else setStatus('It is on top already.');
  },

  seeModel: () => source && preview.open({ model: true }),

  async saveModel(built = null) {
    if (!source) return null;
    setStatus('Building the model…', { stay: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    let result;
    try {
      const model = built?.mesh ? built : buildModel();
      const project = suggestProjectName(source.name);
      const name = `${project}-terrain.glb`;
      const blob = await modelFile(model, `${project} terrain`);
      if (destination.available) {
        const written = await writeModelToServer({ project, fileName: name, blob });
        result = written.ok ? { ok: true, where: written.path, path: written.path, bytes: written.bytes, project, fileName: name } : written;
      } else {
        downloadBlob(blob, name);
        result = { ok: true, where: `${name} to your downloads`, bytes: blob.size };
      }
      if (result.ok) setStatus(`Saved ${result.where} · ${model.report.vertices.toLocaleString('en')} points, ${(result.bytes / 1e6).toFixed(1)} MB`, { stay: true });
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    if (!result.ok) setStatus(`The model was not saved: ${result.error}.`, { stay: true });
    return result;
  },

  sizeByTiles: () => tiler.open(),
  pressSend: (to) => byId('tool-send').press(to),

  /** Saves the model and puts it on the table in TTS. */
  async sendModel(built = null, to = 'here') {
    const saved = await actions.saveModel(built);
    if (!saved?.ok) return saved ?? { ok: false, error: 'there is no map yet' };
    setStatus(to === 'zaes' ? 'Uploading, then TTS…' : 'Waiting for TTS…', { stay: true });
    return putOnTable({ ...saved, to, tiles: state.tiles && { across: source.width / state.tiles.size, unit: state.tileUnit } });
  },
};

function travel(way) {
  if (gesture?.hanging) return cancel();
  if (!field || gesture) return;
  const box = field[way]();
  sliderEdit = null;
  if (box) heightsChanged(box, { final: true });
  const [first = null, ...others] = areas.ids;
  selectArea(first, others);
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
/** One pixel of the map at a time, or ten. */
function nudge([x, y], far) {
  const by = far ? 10 : 1;
  const box = areas.nudge(x * by, y * by, oneStep('nudge'));
  if (box) heightsChanged(box);
}

/** What Delete does depends on what is chosen. Only with nothing chosen it is the whole outline. */
function deleteChosen() {
  if (areas.ids.length > 1) return actions.deleteArea();
  const { part, picked } = areas;
  if (areas.walls.portal && areas.hot?.kind !== 'point') return actions.removePortal();
  if (part === 'solid') return setStatus('To delete an outline, choose Select first.');
  if (picked.pieces && areas.hot?.kind !== 'point') return actions.togglePieces();
  if (part === 'walls') return setStatus('To take a wall out, choose Select and click it.');
  if (actions.room()) return setStatus('To make it one room with the next, click the wall between them and delete that.');
  if (part === 'guide') {
    const box = areas.removeGuide();
    return box ? heightsChanged(box, { final: true }) : setStatus('Click a guide first.');
  }
  if (part === 'lines' && picked.count) return setStatus('Choose Points to take out corners.');
  if (part === 'points' && (areas.hot?.kind === 'point' || picked.count)) {
    if (actions.deletePoint() || picked.count) return undefined;
  }
  return actions.deleteArea();
}

const buildModel = () => buildTerrainModel({ field, source, model: state.model, light: state.light, points: state.points });

// --- what is round the map ---------------------------------------------------------

const sync = createSync();
const { watch } = sync;
const pickTool = (id) => (id === 'variables' ? panel.toggleVariables() : change({ tool: id, ...(id === 'walls' && { portals: false }) }));
/** Portals are drawn with Walls, and picking them again goes back to drawing walls. */
const pickPortals = () => {
  setStatus('');
  change({ tool: 'walls', portals: !(state.tool === 'walls' && state.portals) });
};
const traceButton = roundButton({ line: 'wire', id: 'view-trace', label: 'Tracing view', disabled: true, onClick: () => change({ trace: !state.trace }) });
watch(() => {
  traceButton.disabled = !field;
  traceButton.classList.toggle('is-on', state.trace);
  traceButton.setAttribute('aria-pressed', String(state.trace));
  traceButton.title = withKey(state.trace ? 'Back to the raised map' : 'Tracing view: the drawing flat, and outlines as lines', 'trace');
});
const frame = createFrame({
  tool: 'terrain',
  extra: traceButton,
  main: createSendButton({ id: 'tool-send', disabled: true, send: (to) => actions.sendModel(null, to), more: () => ['-', { id: 'send-tiles', text: 'Size it by tiles', note: state.tiles ? mapInTiles(state.tiles, source) : 'Fits your minis', run: actions.sizeByTiles }], say: (text) => setStatus(text, { ms: 15000 }) }),
  also: { id: 'tool-save-model', text: '3D model', icon: 'solid', title: 'Look round the finished model, set its size and save it', does: 'model', disabled: true, onClick: actions.seeModel },
  menu: [
    { id: 'tool-load-map', text: 'Load a map', line: 'fit' },
    { id: 'menu-diorama', text: 'Use my Diorama map', line: 'copy' },
    { id: 'tool-open', text: 'Open a terrain', line: 'open' },
    { id: 'tool-save-copy', text: 'Save a copy', line: 'down', key: 'Ctrl+S' },
    null,
    { id: 'terrain-reset', text: 'Flatten everything', line: 'minus', title: 'Put the whole map back to 0. You can undo it.' },
    { id: 'menu-example', text: 'Try the example map', line: 'star' },
  ],
  keys: () => [
    ['Tools', [['1 to 0', 'The tools, from left to right'], [toolLetters(), 'The same tools by letter'], ['Shift', 'Paints 0'], ['Enter', 'Fills the outline you are drawing'], ['Backspace', 'Takes back its last point'], ['Esc', 'Stops what you are doing']]],
    ['Brush', [['Alt + right drag', 'Sideways for size, up and down for fade'], ['[ and ]', 'Smaller and bigger'], ['{ and }', 'Softer and harder']]],
    ['Outlines', [['Drag', 'Selects all that is inside the box, points too'], ['Shift + click', 'Adds one, or takes it out'], ['Shift while dragging', 'Straight along one axis'], ['Arrows', 'Move what is chosen a pixel. Shift makes it ten'], [keyOf('stand'), 'Stands it on the face you click next'], [keyOf('match'), 'Gives it the height of the outline you click next'], ['Ctrl + D', 'Duplicate, 1 higher'], ['Delete', 'Deletes what is chosen: points, a guide, a piece of wall, or the outline'], [keyOf('flip'), 'Puts a wall on the other side of its line, or centred on it, also while you draw it'], [keyOf('magnet'), 'Snapping on and off'], ['Ctrl while dragging', 'No snapping this once']]],
    ['Looking round', [['Right drag', 'Turns and tilts'], ['Wheel', 'Zooms'], ['Space or middle button', 'Slides the map'], ['Home', 'The whole map from above'], [keyOf('tilt'), 'The whole map, tilted'], [keyOf('flat') && `${keyOf('flat')}, held`, 'Flat for a moment'], [keyOf('side'), 'Side view'], [keyOf('light'), 'Light'], [keyOf('lock'), 'Locks the view. The right button slides then'], [keyOf('trace'), 'Tracing view'], [keyOf('model'), 'The finished 3D model']]],
    ['File', [['Ctrl + Z', 'Undo'], ['Ctrl + Shift + Z', 'Redo'], ['Ctrl + S', 'Saves a copy']]],
  ],
});
const panel = createPanel({ host: document.body, state, change, actions, sync });
const tools = createToolBar({
  watch,
  tools: [...Object.entries(TOOLS).map(([id, { icon }]) => ({ id, icon, ...(id === 'walls' && { sub: { id: 'portal', icon: 'portal', title: 'Portal: an opening in a wall', isOn: () => state.portals, pick: pickPortals } }) })), { id: 'variables', icon: 'variable', title: 'Variables: numbers with a name', apart: true }],
  isOn: (id) => (id === 'variables' ? panel.variablesOpen() : state.tool === id),
  pick: pickTool,
  hint: () => hintFor(state, areas.selected, { many: areas.ids.length, placing: areas.placing?.kind, part: areas.part, room: Boolean(actions.room()), walled: isWalled(areas.selected) }),
});
const pill = createSnapPill({
  host: tools.element,
  read: () => ({
    shown: Boolean(field) && showsAreas() && state.magnet !== 'off' && !areas.placing && !(state.tool === 'walls' && state.portals) && (draws() || (areas.selected !== null && areas.part !== 'solid')),
    free: ctrlHeld,
    held: areas.snappedTo || drawnSnapped,
  }),
});
const sidePill = createKeyPill({
  host: tools.element,
  id: 'side-pill',
  read: () => {
    const where = (showsAreas() && areas.walls.sideInHand) || null;
    return { shown: Boolean(where && keyOf('flip')), key: keyOf('flip') ?? '', text: `${where}. Press to change sides` };
  },
});
const side = createSideView({
  host: document.body, getField: () => field, state, change, nameOf,
  selected: () => areas.selected,
  select(id) {
    if (!showsAreas()) change({ tool: 'edit' });
    selectArea(id);
    side.draw();
  },
  setHeight: (id, height, step) => {
    heightsChanged(field.editArea(id, { height }, step));
    showSelected();
  },
  settled: () => heightsChanged(null, { final: true }),
  onClose: () => change({ sideView: false }),
});
const gizmo = createGizmo({
  host: document.body, view, watch,
  isShown: () => Boolean(field) && !state.trace,
  isLocked: () => state.locked,
  onLock: () => change({ locked: !state.locked }),
  onTurned: touched,
});
const mapBox = createMapBox({
  host: document.body, view, watch, getSource: () => source,
  onSide: () => change({ sideView: !state.sideView }),
  onLight: () => {
    tiler.close();
    panel.showLight();
  },
  onFit: () => view.glide(view.fit),
  isSideOpen: () => state.sideView,
  isLightOpen: panel.isLightOpen,
});

const tiler = createTileTool({
  host: document.body, view,
  getSource: () => source,
  read: () => state,
  write: change,
  onChange: requestRender,
  onOpen(open) {
    if (open) {
      panel.showLight(false);
      setStatus('');
    }
    showRaised();
    updateCursor();
  },
});

const preview = createPreview3d({
  host: document.body,
  getSource: () => source,
  getShapes: () => [],
  buildModel,
  getModelSettings: () => state.model,
  setModelSettings: (patch) => change({ model: normaliseModel({ ...state.model, ...patch }) }),
  saveModel: (built) => actions.saveModel(built),
  sendModel: (built, to) => actions.sendModel(built, to),
  modelControls: ({ watch: watchModel, rebuild }) => [
    button({ id: 'model-tiles', text: state.tiles ? `Sized by tiles: ${mapInTiles(state.tiles, source)}` : 'Size it by tiles', title: 'Makes it the size at which a tile on the map is a square of your table', onClick: () => {
      preview.close();
      actions.sizeByTiles();
    } }),
    slider({ watch: watchModel, label: 'Points', id: 'terrain-points', read: () => state.points, write: (points) => change({ points }), done: rebuild, min: DETAIL.min, max: DETAIL.max, step: 500, title: 'TTS advises under 25,000.' }),
    note('More points follow your edges closer and make a bigger file. A map with many walls gets more by itself.'),
    toggle({ watch: watchModel, label: 'Sun and shadows in the picture', id: 'model-light', read: () => state.light.on, write: (on) => { change({ light: { ...state.light, on } }); rebuild(); } }),
  ],
});

function updateBar() {
  byId('canvas-empty').hidden = Boolean(source);
  for (const node of [panel.element, mapBox.element, tools.element]) node.hidden = !source;
  byId('tool-save-copy').disabled = !source;
  for (const id of ['tool-save-model', 'tool-send']) enable(byId(id), source, 'Load a map first');
  byId('terrain-reset').disabled = !hasHeights;
  frame.setHistory(field?.canUndo ? '' : null, field?.canRedo ? '' : null);
}

// --- the pointer --------------------------------------------------------------------

const local = (event) => {
  const box = canvas.getBoundingClientRect();
  return { sx: event.clientX - box.left, sy: event.clientY - box.top };
};
/** During a stroke the ground is followed as it was, or it would climb towards the brush. */
const point = (event) => {
  const { sx, sy } = local(event);
  const at = view.pick(sx, sy, gesture?.before);
  return at && { sx, sy, ...at };
};

/** The one height the magnet is set to, or null while it takes any. */
const magnetHeight = () => (typeof state.magnet === 'number' ? state.magnet : null);

let edges = null;
function snapped(at, event = null) {
  if (event?.ctrlKey || at.free || state.magnet === 'off') return { x: at.x, y: at.y };
  const reach = SNAP * view.scale();
  const ledge = areas.ledge(at, reach, magnetHeight());
  if (ledge) return { x: ledge.x, y: ledge.y, snapped: true };
  // Set to one height, it takes nothing else.
  if (magnetHeight() !== null) return { x: at.x, y: at.y };
  if (edges?.source !== source) edges = { source, field: edgeField(source) };
  const hit = snapToEdge(edges.field, at, Math.round(Math.min(LINE_SNAP_MAX, Math.max(3, reach))));
  return hit ? { x: hit.x, y: hit.y, snapped: true } : { x: at.x, y: at.y };
}

// The menu comes when the button is let go. After a drag, which turned the map or sized the
// brush, there is none, wherever on the page it ended.
let rightDrag = null;
window.addEventListener('contextmenu', (event) => {
  const dragged = rightDrag?.moved || gesture;
  rightDrag = null;
  if (dragged) event.preventDefault();
}, { capture: true });
window.addEventListener('pointermove', (event) => {
  if (rightDrag && Math.hypot(event.clientX - rightDrag.x, event.clientY - rightDrag.y) > 4) rightDrag.moved = true;
}, { capture: true });

setRightClick(terrainMenu({
  canvas,
  state,
  areas,
  actions,
  showsAreas,
  changesAreas,
  change,
  onArea: (id) => selectArea(id),
  heightAt: (sx, sy) => {
    const at = view.pick(sx, sy);
    return at?.inside ? Math.round(field.at(at.x, at.y) * 10) / 10 : null;
  },
  view: { fit: () => view.glide(view.fit), tilt: () => tilt() },
  drawing: () => (gesture?.hanging ? { wall: true, stop: cancel } : outline.length || shape) && {
    canFinish: Boolean(shape?.ring) || outline.length > 2,
    finish: () => (shape ? finishShape(false) : finishOutline(false)),
    back: !shape && (() => {
      outline.pop();
      requestRender();
    }),
    stop: cancel,
  },
}));

// Anything that is pressed beside the map stops a wall that is not finished.
window.addEventListener('pointerdown', (event) => {
  if (gesture?.hanging && event.target !== canvas) cancel();
}, { capture: true });

canvas.addEventListener('pointerdown', (event) => {
  // A wall that has its start waits for a click where it ends. Meanwhile the map can be turned and moved.
  const held = gesture?.hanging ? gesture : null;
  if (!field || (gesture && !held)) return;
  canvas.setPointerCapture(event.pointerId);
  document.activeElement?.blur?.();
  const last = { x: event.clientX, y: event.clientY };
  rightDrag = event.button === 2 ? { ...last, moved: false } : null;
  if (event.button === 2 && !held && (event.shiftKey || event.altKey) && hover && TOOLS[state.tool].uses.includes('size')) {
    // As in Photoshop: sideways for the size, up and down for how soft it is.
    gesture = { kind: 'resize', last, at: hover, size: state.size, fade: state.fade };
  } else if (event.button === 2) gesture = { kind: state.locked || state.trace ? 'slide' : 'look', last, held };
  else if (event.button === 1 || spaceHeld) gesture = { kind: 'slide', last, held };
  else if (event.button === 0 && held) {
    gesture = { ...held, hanging: false };
    moveArea(event);
  } else if (event.button === 0) press(event);
  updateCursor();
  requestRender();
});

/** The round buttons by the height, and what pointing at them says. */
const WAITS = new Map([['match', 'Same height as another outline: then click that one'], ['stand', 'Stand it on: then click a face']]);

function press(event) {
  const at = point(event);
  if (!at) return;
  if (tiler.isOpen) {
    gesture = { kind: 'tiles' };
    tiler.press(at);
    return;
  }
  const { tool } = state;
  const last = { x: event.clientX, y: event.clientY };
  if (tool === 'edit' && aiming && areas.selected) {
    aiming = false;
    if (areas.aim(at.sx, at.sy)) gesture = { kind: 'area', last };
    sync.update();
  } else if (showsAreas() && areas.placing) {
    (areas.placing.kind === 'match' ? matchTo : standOn)(areas.face(at.sx, at.sy));
  } else if (showsAreas() && !outline.length && !shape && WAITS.has(areas.hover(at.sx, at.sy, false)?.kind)) {
    actions.waitFor(areas.hot.kind);
  } else if (changesAreas()) {
    // A handle of the selected outline first, then whatever is on top here: the level above
    // a selected one has to be a click away. Only what is selected moves with a drag;
    // from anywhere else it draws a box.
    const did = areas.press(at.sx, at.sy, event.shiftKey);
    if (did === 'done') sync.update();
    else if (!did) {
      const id = areas.under(at.sx, at.sy);
      if (tool === 'walls') selectArea(id);
      else if (event.shiftKey || !areas.ids.includes(id) || !areas.grab(at.sx, at.sy, id)) gesture = { kind: 'box', last, from: at, to: at, id, add: event.shiftKey };
      else gesture = { kind: 'area', last, id, at };
    } else gesture = { kind: 'area', last, at };
  } else if (tool === 'outline' && !outline.length && !shape && areas.press(at.sx, at.sy)) {
    gesture = { kind: 'area', last };
  } else if (draws()) {
    if (shape) {
      finishShape(event.shiftKey);
      return;
    }
    if (!outline.length) selectArea(null);
    if (state.preset !== 'free') {
      shape = { from: state.preset === 'box' ? snapped(at, event) : { x: at.x, y: at.y }, ring: null, last };
      return;
    }
    const first = outline.length > 2 && view.project(outline[0].x, outline[0].y);
    if (first && Math.hypot(first.x - at.sx, first.y - at.sy) < 10) finishOutline(event.shiftKey);
    else outline.push(snapped(at, event));
  } else {
    gesture = { kind: tool === 'slope' ? 'slope' : 'paint', before: tool === 'erase' ? field.beginErase() : field.begin(state.sides, state.tint), at, height: event.shiftKey ? 0 : state.height };
    if (tool === 'slope') slopeLine = [at, at];
    else paint(at);
  }
}

function paint(to) {
  const options = { height: gesture.height, size: state.size, fade: state.fade / 100, square: isSquare() };
  const box = state.tool === 'erase' ? field.erase(gesture.at, to, options) : state.tool === 'sides' ? field.dress(gesture.at, to, options) : state.tool === 'smooth' ? field.smooth(gesture.at, to, options) : field.brush(gesture.at, to, options);
  gesture.at = to;
  heightsChanged(box);
}

canvas.addEventListener('pointermove', (event) => {
  if (!field) return;
  ctrlHeld = event.ctrlKey;
  lastMove = { clientX: event.clientX, clientY: event.clientY, shiftKey: event.shiftKey };
  if (gesture?.kind === 'look' || gesture?.kind === 'slide') {
    const [dx, dy] = [event.clientX - gesture.last.x, event.clientY - gesture.last.y];
    gesture.last = { x: event.clientX, y: event.clientY };
    if (gesture.kind === 'slide') view.slide(dx, dy);
    else view.look({ turn: view.camera.turn - dx * 0.35, tilt: view.camera.tilt + dy * 0.35 });
    return;
  }
  if (gesture?.kind === 'resize') {
    const [dx, dy] = [event.clientX - gesture.last.x, event.clientY - gesture.last.y];
    const up = Math.sign(-dy) * Math.max(0, Math.abs(dy) - 12);
    // The rim follows the pointer.
    change({ size: Math.round(Math.min(SIZE.max, Math.max(SIZE.min, gesture.size + dx * 2 * view.scale()))), fade: Math.round(Math.min(100, Math.max(0, gesture.fade + up * 0.5))) });
    return;
  }
  if (gesture?.kind === 'area') {
    moveArea(event);
    return;
  }
  if (gesture?.kind === 'box') {
    gesture.to = local(event);
    gesture.moving ||= Math.hypot(event.clientX - gesture.last.x, event.clientY - gesture.last.y) > 4;
    requestRender();
    return;
  }
  // A quick stroke arrives as several points in one event.
  const events = gesture ? event.getCoalescedEvents?.() ?? [] : [];
  const before = over;
  for (const each of events.length ? events : [event]) {
    const at = point(each);
    over = !at ? 'sky' : at.inside ? 'map' : 'beside';
    if (!at) continue;
    hover = { ...at, free: event.ctrlKey };
    if (gesture?.kind === 'paint') paint(at);
    else if (gesture?.kind === 'tiles') tiler.move(at);
  }
  if (over !== before) updateCursor();
  if (gesture?.kind === 'slope' && hover) {
    slopeLine = [gesture.at, hover];
    heightsChanged(field.slope(gesture.at, hover, { size: state.size, fade: state.fade / 100 }));
  }
  if (shape && !gesture && (shape.ring || Math.hypot(event.clientX - shape.last.x, event.clientY - shape.last.y) > 3)) stretch(event);
  if (showsAreas() && hover && !outline.length && !shape && !tiler.isOpen) {
    if (areas.placing) areas.face(hover.sx, hover.sy);
    else areas.hover(hover.sx, hover.sy, state.tool !== 'outline');
    updateCursor();
  }
  mapBox.setHere(hover?.inside ? field.at(hover.x, hover.y) : null);
  requestRender();
});

function moveArea(event) {
  const { sx, sy } = local(event);
  const far = Math.hypot(event.clientX - gesture.last.x, event.clientY - gesture.last.y);
  // A click that shakes a little is still a click.
  if (far > 3 || gesture.moving) {
    gesture.moving = true;
    const box = areas.move(sx, sy, (p) => snapped(p, event), event.ctrlKey || state.magnet === 'off' ? 0 : SNAP * view.scale(), magnetHeight(), event.shiftKey);
    if (box) heightsChanged(box);
  }
  requestRender();
}

/** Ctrl went down or up: whatever is being moved is put where it belongs now. */
function setCtrl(held) {
  if (held === ctrlHeld) return;
  ctrlHeld = held;
  const event = lastMove && { ...lastMove, ctrlKey: held };
  if (hover) hover.free = held;
  if (event && gesture?.kind === 'area') moveArea(event);
  else if (event && shape?.ring && !gesture) stretch(event);
  // The dot where a new wall would start goes along.
  else if (hover && !gesture && changesAreas() && !areas.placing) areas.hover(hover.sx, hover.sy, true);
  requestRender();
}

/** The corner a polygon had last, so a click makes the next one the same way round. */
let lastTurn = -Math.PI / 2;
const roundRing = (middle) => ringAround(middle, state.radius, state.preset === 'circle' ? cornersOfCircle(state.radius) : state.corners, state.preset === 'circle' ? 0 : lastTurn);

/** The rectangle, circle or polygon follows the pointer. */
function stretch(event) {
  const { sx, sy } = local(event);
  const { from } = shape;
  // Measured at the height it started on, or it would jump at every ledge the pointer passes.
  const at = view.pickAt(sx, sy, field.at(from.x, from.y));
  if (!at) return;
  const to = snapped({ x: at.x, y: at.y }, event);
  if (state.preset === 'box') {
    shape.ring = [from, { x: to.x, y: from.y }, { x: to.x, y: to.y }, { x: from.x, y: to.y }];
    return;
  }
  lastTurn = Math.atan2(to.y - from.y, to.x - from.x);
  change({ radius: Math.round(Math.min(SIZE.max, Math.max(SIZE.min, Math.hypot(to.x - from.x, to.y - from.y)))) });
  shape.ring = roundRing(from);
}

function finishShape(zero) {
  const { ring, from } = shape;
  if (state.preset === 'box') {
    if (!ring || Math.min(Math.abs(ring[2].x - from.x), Math.abs(ring[2].y - from.y)) < field.cell * 2) {
      setStatus('Now click the opposite corner of the rectangle.');
      return;
    }
    outline = ring.map(({ x, y }) => ({ x, y }));
  } else outline = roundRing(from);
  shape = null;
  finishOutline(zero);
}

function release() {
  if (!gesture) return;
  const { kind } = gesture;
  const ended = gesture;
  gesture = null;
  slopeLine = null;
  if (ended.held) {
    gesture = ended.held;
    if (lastMove) moveArea(lastMove);
  }
  if (kind === 'area' && areas.walls.started) {
    gesture = { ...ended, hanging: true, moving: true };
    return;
  }
  if (kind === 'tiles') tiler.release();
  else if (kind === 'paint' || kind === 'slope') {
    field.end();
    heightsChanged({ top: 0, bottom: field.rows - 1 }, { final: true });
  } else if (kind === 'area') {
    const { box, settled, guide } = areas.release();
    if (!ended.moving && ended.id) {
      areas.letGo();
      if (areas.ids.length > 1) selectArea(ended.id);
      else if (state.part !== 'guide') areas.walls.pickRoom(ended.at.sx, ended.at.sy);
    }
    if (guide) setStatus('There it is. Now choose Points or Lines and pull something to it.');
    // An arrow can change its height and rise as well.
    if (areas.selected) showSelected();
    heightsChanged(box, { final: true });
    if (settled) setStatus(SETTLED);
  } else if (kind === 'box') selectBy(ended);
  else touched();
  updateCursor();
  requestRender();
}
/** A click takes what is under it, a drag all that is inside its box. With Shift it adds to what there is. */
function selectBy({ id, add, moving, from, to }) {
  if (!moving) {
    if (!add) {
      selectArea(id);
      if (id && areas.pickWall(from.sx, from.sy)) sync.update();
    }
    else if (id) {
      areas.toggle(id);
      showSelected();
    }
    return;
  }
  if (areas.pickIn(from, to, add)) {
    sync.update();
    return;
  }
  const [first = null, ...others] = [...new Set([...(add ? areas.ids : []), ...areas.inBox(from, to)])];
  selectArea(first, others);
  if (others.length) setStatus(`${others.length + 1} outlines selected.`);
  else if (!first) setStatus('Nothing was wholly inside that box.');
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('pointerleave', () => {
  if (gesture) return;
  areas.leave();
  hover = null;
  mapBox.setHere(null);
  requestRender();
});

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  if (shape && !gesture && state.preset === 'polygon' && event.deltaY) {
    change({ corners: Math.min(CORNERS.max, Math.max(CORNERS.min, state.corners - Math.sign(event.deltaY))) });
    shape.ring = roundRing(shape.from);
    return;
  }
  if (!field || (gesture && !gesture.hanging)) return;
  const { sx, sy } = local(event);
  view.zoom(Math.exp(event.deltaY * 0.0012), sx, sy);
  touched();
}, { passive: false });

function updateCursor() {
  const moving = gesture?.kind === 'look' || gesture?.kind === 'slide';
  const part = showsAreas() && !outline.length && !shape && !areas.placing ? { point: 'move', edge: 'copy', turn: 'crosshair', inside: 'move', side: 'move', guide: 'pointer', piece: 'pointer', wall: 'move', end: 'move', portal: areas.hot?.edge ? 'col-resize' : 'move', room: 'pointer', draw: 'crosshair', still: 'default', lift: 'ns-resize', stand: 'pointer', match: 'pointer' }[areas.hot?.kind] ?? (areas.near ? 'pointer' : null) : null;
  // On the map a brush is its ring. Off it there is no ring, so the pointer shows instead.
  const ringed = TOOLS[state.tool].uses.includes('size') && over === 'map';
  canvas.title = part && WAITS.has(areas.hot?.kind) ? withKey(WAITS.get(areas.hot.kind), areas.hot.kind) : '';
  canvas.style.cursor = moving ? 'grabbing' : spaceHeld ? 'grab' : tiler.isOpen ? 'crosshair' : aiming || areas.placing ? 'crosshair' : part ? part : changesAreas() ? (areas.selected && areas.part === 'guide' ? 'crosshair' : 'default') : ringed ? 'none' : 'crosshair';
}

// --- areas ----------------------------------------------------------------------------

function fillArea(ring, zero) {
  const step = {};
  const { id, box } = field.addArea({ merge: step, rings: [ring], height: zero ? 0 : state.height, slope: state.inset, sides: state.sides, tint: state.tint, links: linksForArea(), ...formOf(state) });
  // One that goes round others is what they stand on. Drawing it and that are one step.
  const settled = field.settle(id, step);
  heightsChanged(settled ? wholeMap() : box, { final: true });
  if (showsAreas()) selectArea(id);
  return Boolean(settled);
}

const SETTLED = 'An outline inside another stands on top of it.';

/** Puts the selected outline on a face, as thick as it was, over where it is or over the click. */
function standOn(face) {
  const area = areas.selected;
  if (!face || !area) return;
  const own = field.ownHeight(area.id);
  const height = Math.min(MAX_HEIGHT, face.height + (isWalled(area) ? own : area.form === 'flat' ? own || 1 : 0));
  const { middle } = arrowOf(area);
  const there = !face.area || areas.holds(face.area, middle);
  // In a room it is the floor it stands on, which has nothing to do with how high the walls are.
  const room = isWalled(face.area) ? face.area.plan.rooms().at(face) : null;
  const under = room ? linkOfFloor(face.area, room) : face.area && linksOf(face.area).height;
  const links = under && { ...area.links, height: { id: under.id, offset: Number((under.offset + height - (room ? room.floor ?? face.area.height : isWalled(face.area) ? face.area.height : topOf(face.area))).toFixed(2)) } };
  const box = field.stand(area.id, { height, ...(!there && { dx: face.x - middle.x, dy: face.y - middle.y }), links });
  areas.place(null);
  heightsChanged(box, { final: true });
  showSelected();
  updateCursor();
  setStatus(`Stands on ${face.area ? nameOf(face.area) : 'the ground'}, at ${areas.selected.height}.`);
}

const linkOfFloor = (area, { floor, link }) => (floor === null ? linksOf(area).height ?? null : holds('floor', floor, link, field.variables) ? link : null);

/** Gives all that is selected the height of another outline or of a floor, and its variable when it has one. */
function matchTo(target) {
  if (!target) return setStatus('Click an outline to take its height.');
  const height = (target.room ? linkOfFloor(target.area, target.room) : linksOf(target.area).height) ?? null;
  const box = field.editAreas(new Map(areas.ids.map((id) => [id, { height: target.height, links: { ...field.area(id).links, height } }])));
  areas.place(null);
  heightsChanged(box, { final: true });
  showSelected();
  updateCursor();
  setStatus(`At ${target.height}, the same as ${target.room ? 'the floor in ' : ''}${nameOf(target.area)}.`);
}

/** What stands on a building, or climbs up to it, goes with its height when that is a variable. */
function linksToGround(self, { form, turn, height, rise }) {
  const linkAt = (p, level) => {
    const area = field.areas.findLast((one) => one.id !== self.id && Math.abs(one.height - level) < 0.01 && linksOf(one).height && contains({ points: one.rings[0] }, { points: [p] }));
    return area && linksOf(area).height;
  };
  const { middle, way, half } = arrowOf({ rings: self.rings, form, turn });
  const far = half + field.cell * 3;
  const low = linkAt(middle, height);
  const high = climbs(form) && height === 0 && linkAt({ x: middle.x + way.x * far, y: middle.y + way.y * far }, rise);
  return { ...linksOf(self), ...(low && { height: low }), ...(high && { rise: high }) };
}

/**
 * What else changes when the selected outline gets another shape: where it starts, which way
 * it goes and how far, from the ground under it and the ledges beside it.
 */
function formStart(form) {
  const area = showsAreas() && areas.selected;
  if (!area || area.form === form) return {};
  // Flat again, it is as high as its top was.
  if (form === 'flat') return climbs(area.form) ? { height: Math.min(MAX_HEIGHT, area.height + area.rise) } : {};
  if (area.form !== 'flat') return {};
  const others = field.without(area.id);
  let turn = null;
  let { height } = area;
  let { rise } = state;
  if (climbs(form)) {
    turn = wayUp(area.rings[0], form);
    const { on, low, high } = field.ends(area.rings, turn, others);
    if (low > high && low > on + 0.1) turn += Math.PI;
    // Up to the ledge at its end, or else to where the outline was.
    const top = Math.max(low, high) > on + 0.1 ? Math.max(low, high) : height;
    height = on;
    if (top > on + 0.1) rise = Math.min(RISE.max, Math.max(RISE.min, top - on));
  } else {
    // The eaves go where the building ends, unless the outline has walls above that.
    height = Math.max(height, field.levelIn(area.rings, others));
  }
  return { turn, height, rise, links: linksToGround(area, { form, turn, height, rise }) };
}

function finishOutline(zero = false) {
  if (outline.length < 3) {
    setStatus('An outline needs at least three points.');
    return;
  }
  const ring = outline;
  outline = [];
  const settled = fillArea(ring, zero);
  setStatus(settled ? `Filled. ${SETTLED}` : `Filled. Press ${numberOf('edit')} to reshape it, or to make it a ramp, stairs or a roof.`);
}

// --- the keyboard -----------------------------------------------------------------------

let lastMagnet = 'any';

window.addEventListener('keydown', (event) => {
  if (document.querySelector('.preview3d, .modal-veil, .switcher')) return;
  if (event.key === 'Control') setCtrl(true);
  if (event.key === 'Alt' && field) {
    // It sizes the brush with a right drag. On its own Windows would move to the browser's menu.
    event.preventDefault();
    return;
  }
  if (isTyping(event.target)) return;
  const command = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (command) {
    if (key === 'z') travel(event.shiftKey ? 'redo' : 'undo');
    else if (key === 'y') travel('redo');
    else if (key === 's') actions.saveCopy();
    else if (key === 'd') actions.duplicateArea();
    else return;
    event.preventDefault();
    return;
  }
  if (event.altKey || !field) return;
  const does = actionOf(event);
  // Over the map Space slides, even when the last click left a button with the focus.
  if (event.key === ' ' && (hover || event.target === document.body)) {
    spaceHeld = true;
    updateCursor();
  } else if (does === 'flat') {
    flatHeld = event.code;
    showRaised();
  } else if (event.key === 'Escape') cancel();
  else if (shape && event.key === 'Enter') finishShape(event.shiftKey);
  else if (outline.length && event.key === 'Enter') finishOutline(event.shiftKey);
  else if (outline.length && event.key === 'Backspace') outline.pop();
  else if ((event.key === 'Delete' || event.key === 'Backspace') && areas.selected && !gesture) {
    deleteChosen();
  } else if (event.key in ARROWS) {
    // A slider or a list that has the focus keeps them.
    if (!showsAreas() || !areas.selected || gesture || event.target.matches?.('input, select, [role=slider]')) return;
    nudge(ARROWS[event.key], event.shiftKey);
  } else if (event.key === '{' || event.key === '}') change({ fade: Math.min(100, Math.max(0, (Math.round(state.fade / 25) + (event.key === '{' ? 1 : -1)) * 25)) });
  else if (event.key === '[' || event.key === ']') change({ size: Math.round(Math.min(SIZE.max, Math.max(SIZE.min, state.size * (event.key === ']' ? 1.15 : 1 / 1.15)))) });
  else if (does === 'magnet' && showsAreas()) {
    if (state.magnet !== 'off') lastMagnet = state.magnet;
    change({ magnet: state.magnet === 'off' ? lastMagnet : 'off' });
    setStatus(state.magnet === 'off' ? 'Magnet off.' : state.magnet === 'any' ? 'Magnet on: the nearest ledge.' : `Magnet on: ledges at ${state.magnet} only.`);
  } else if (does === 'tilt') tilt();
  else if (event.key === 'Home') view.glide(view.fit);
  else if (does === 'model') actions.seeModel();
  else if (does === 'flip') actions.flipWall();
  else if (does === 'stand' && areas.selected) actions.placeArea();
  else if (does === 'match' && areas.selected) actions.matchArea();
  else if (does === 'side') change({ sideView: !state.sideView });
  else if (does === 'light') panel.showLight();
  else if (does === 'lock') change({ locked: !state.locked });
  else if (does === 'trace') change({ trace: !state.trace });
  else {
    if (!(['variables', 'portal'].includes(does) || does in TOOLS)) return;
    if (gesture?.hanging) cancel();
    if (gesture) return;
    if (does === 'portal') pickPortals();
    else     pickTool(does);
  }
  event.preventDefault();
  requestRender();
});
window.addEventListener('keyup', (event) => {
  if (event.key === 'Control') setCtrl(false);
  if (flatHeld && event.code === flatHeld) letGo();
  if (event.key === ' ') {
    spaceHeld = false;
    updateCursor();
  }
});
window.addEventListener('blur', letGo);

function letGo() {
  spaceHeld = false;
  setCtrl(false);
  if (!flatHeld) return;
  flatHeld = null;
  showRaised();
}

function cancel() {
  if (tiler.isOpen) {
    if (tiler.stop()) gesture = null;
    else if (!gesture) tiler.close();
    return;
  }
  if (gesture?.kind === 'resize') {
    change({ size: gesture.size, fade: gesture.fade });
    gesture = null;
    return;
  }
  if (gesture?.kind === 'area') {
    const moved = areas.stop();
    gesture = null;
    if (moved) travel('undo');
    return;
  }
  if (shape) {
    shape = null;
    requestRender();
    return;
  }
  if (gesture?.kind === 'box') {
    gesture = null;
    requestRender();
    return;
  }
  if (aiming || areas.placing) {
    aiming = false;
    areas.place(null);
    requestRender();
    sync.update();
    updateCursor();
    return;
  }
  if (!outline.length && !gesture) {
    // First what is chosen of the outline, then the outline itself.
    if (areas.letGo()) {
      sync.update();
      requestRender();
      return;
    }
    selectArea(null);
  }
  outline = [];
  if (gesture?.kind !== 'paint' && gesture?.kind !== 'slope') return;
  const box = field.cancel();
  gesture = null;
  slopeLine = null;
  heightsChanged(box, { final: true });
}

const tilt = () => {
  if (state.trace) change({ trace: false });
  view.glide(() => view.fit({ tilt: 42, turn: -24 }));
};

// --- the bar, files and starting ------------------------------------------------------------

const wire = (id, run) => byId(id).addEventListener('click', run);
wire('tool-undo', actions.undo);
wire('tool-redo', actions.redo);
wire('tool-save-copy', actions.saveCopy);
wire('terrain-reset', actions.flatten);
for (const id of ['menu-example', 'empty-example']) wire(id, actions.openExample);
for (const id of ['menu-diorama', 'empty-diorama']) wire(id, actions.openDiorama);
for (const [buttons, input, open] of [[['tool-load-map', 'empty-load'], 'map-file', actions.loadMap], [['tool-open', 'empty-open'], 'terrain-file', actions.openFile]]) {
  for (const id of buttons) wire(id, () => byId(input).click());
  byId(input).addEventListener('change', () => {
    const [file] = byId(input).files;
    byId(input).value = '';
    if (file) open(file);
  });
}

const holdsFile = (event) => event.dataTransfer?.types?.includes('Files');
window.addEventListener('dragover', (event) => {
  if (!holdsFile(event)) return;
  event.preventDefault();
  wrap.classList.add('is-dropping');
});
window.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) wrap.classList.remove('is-dropping');
});
window.addEventListener('drop', (event) => {
  wrap.classList.remove('is-dropping');
  if (!holdsFile(event)) return;
  event.preventDefault();
  const [file] = event.dataTransfer.files;
  if (!file) return;
  if (/\.json$/i.test(file.name)) actions.openFile(file);
  else if (file.type.startsWith('image/')) actions.loadMap(file);
  else setStatus(`“${file.name}” is not an image or a terrain file.`);
});
new ResizeObserver(() => field && view.look({})).observe(wrap);

const saveLabel = byId('save-status');
keepFullTextInTitle(saveLabel);
const autosave = createAutosave({
  store,
  save: () => (source ? writeTerrain({ source, items: field.save(), settings: settings() }) : true),
  onStatus: ({ state: now, at }) => {
    saveLabel.textContent = now === 'saving' ? 'Saving…' : now === 'saved' ? `Saved at ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `Not saving: ${storageProblem() ?? 'there is no room'}`;
    saveLabel.classList.toggle('is-failed', now === 'failed');
  },
});

keepLook('terrain', () => {
  if (!source || !view) return null;
  const picture = view.picture();
  renderNow();
  return picture;
});

window.terrain = {
  booted: false, state, view, actions, change, buildModel, renderNow, relight, autosave, preview,
  get field() { return field; },
  get source() { return source; },
};

async function boot() {
  if (!view) {
    byId('canvas-empty').querySelector('p').textContent = 'Terrain needs 3D graphics (WebGL 2), and this PC does not offer them.';
    return;
  }
  destination = await probeDestination();
  const given = await takeFile('terrain');
  if (!new URLSearchParams(location.search).has('fresh')) {
    const saved = await readTerrain();
    if (saved) await loadSourceMapFromBlob(saved.blob, saved.name).then((map) => openTerrain(map, saved.itemsFor(map), saved.settings), problem('your terrain'));
  }
  updateBar();
  if (given) await (/\.json$/i.test(given.name) ? actions.openFile(given) : actions.loadMap(given));
  window.terrain.booted = true;
}
boot();

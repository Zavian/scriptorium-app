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
import { DEFAULT_COLOUR_TOLERANCE, traceRegion } from '../diorama/detect/region.js';
import { probeDestination, suggestProjectName, writeModelToServer } from '../diorama/export/export-destination.js';
import { modelFile } from '../diorama/export/model-export.js';
import { loadSourceMapFromBlob, loadSourceMapFromUrl, fileStem, releaseSourceMap } from '../diorama/model/source-map.js';
import { DEFAULT_MODEL, normaliseModel } from '../diorama/model/surface.js';
import { contains, terraceRings } from '../diorama/model/terraces.js';
import { readWorkspace } from '../diorama/storage/diorama-workspace.js';
import { askChoice } from '../diorama/ui/choice-dialog.js';
import { createPreview3d } from '../diorama/ui/preview-3d.js';
import { downloadBlob } from '../export/export-png.js';
import { createAutosave } from '../storage/autosave.js';
import { storageProblem } from '../storage/idb.js';
import { attachMenu } from '../ui/menu.js';
import { setButtonIcon } from '../ui/icons.js';
import { keepFullTextInTitle } from '../ui/status-label.js';
import { createAreas, drawSnap } from './areas.js';
import { createField, itemsFromLayers, MAX_HEIGHT, stretchItems } from './field.js';
import { DEFAULT_LIGHT, lightTerrain, normaliseLight } from './light.js';
import { buildTerrainModel, DETAIL } from './model.js';
import { createPanel, OVERLAYS, TOOLS } from './panel.js';
import { KINDS, isTint } from './rock.js';
import { readTerrain, terrainFromFile, terrainToFile, writeTerrain } from './storage.js';
import { INSET_MAX, SIZE, TOOL_SETTINGS, freeName, holding, newVariable, readSetting, readVariables, settingTo, tidy, valueOf } from './variables.js';
import { CORNERS, FORM_KEYS, PRESETS, PLAIN, arrowOf, RISE, climbs, formOf, hasArrow, readForm, stepsOf, wayUp, cornersOfCircle, ringAround } from './shapes.js';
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

const DEFAULTS = { tool: 'round', height: 3, size: 400, fade: 40, inset: 0, tolerance: DEFAULT_COLOUR_TOLERANCE, overlay: 'numbers', opacity: 70, raised: true, points: DETAIL.default, magnet: 'any', sides: 'rock', tint: null, inward: 0, links: {}, preset: 'free', radius: 150, corners: 6, ...PLAIN };
const state = { ...DEFAULTS, light: { ...DEFAULT_LIGHT }, model: { ...DEFAULT_MODEL } };

let source = null;
let field = null;
let destination = { available: false };
let hover = null; // {sx, sy, x, y, inside}
let gesture = null;
/** The next drag across the selected outline draws which way is up. */
let aiming = false;
let outline = [];
/** A rectangle, circle or polygon between its two clicks: `from`, and its `ring` once the pointer has moved. */
let shape = null;
let slopeLine = null;
let flatHeld = false;
let spaceHeld = false;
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

const areas = createAreas({ getField: () => field, view });
/** Outlines are there to be changed in these two; the brushes paint over them unbothered. */
const draws = () => state.tool === 'outline';
const showsAreas = () => state.tool === 'edit' || draws();

function renderNow() {
  queued = false;
  if (!view) return;
  const uses = TOOLS[state.tool].uses;
  const brush = hover && field && uses.includes('size') && !['look', 'slide'].includes(gesture?.kind) ? { x: (gesture?.at ?? hover).x, y: (gesture?.at ?? hover).y, radius: state.size / 2, fade: uses.includes('fade') ? state.fade / 100 : 0, square: state.tool === 'square' } : null;
  const colours = state.overlay === 'both' || state.overlay === 'colours';
  view.draw({ overlay: state.opacity / 100, style: colours ? 1 : 0, brush });
  drawOverlay();
}

/** What is written over the terrain rather than on it: numbers, outlines, the slope line. */
function drawOverlay() {
  const ratio = window.devicePixelRatio || 1;
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  if (overlay.width !== Math.round(width * ratio) || overlay.height !== Math.round(height * ratio)) Object.assign(overlay, { width: Math.round(width * ratio), height: Math.round(height * ratio) });
  const ctx = overlay.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (!field) return;
  if (state.overlay === 'numbers' || state.overlay === 'both') drawNumbers(ctx, width, height);
  if (showsAreas()) areas.draw(ctx);
  if (gesture?.kind === 'resize') drawBrushSize(ctx);
  if (outline.length) {
    const points = [...outline, ...(hover ? [snapped(hover)] : [])];
    drawPath(ctx, points);
    outline.forEach((point, i) => drawHandle(ctx, point, i === 0));
    const next = points.at(-1);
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
  ctx.font = '600 12px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(10, 11, 15, 0.85)';
  for (const { x, y, value } of numbers) {
    ctx.globalAlpha = (state.opacity / 100) * (value < 0.05 ? 0.7 : 1);
    ctx.fillStyle = value < 0.05 ? '#cfd3de' : '#ffe08a';
    ctx.strokeText(value.toFixed(1), x, y);
    ctx.fillText(value.toFixed(1), x, y);
  }
  ctx.globalAlpha = 1;
}

/** Beside the brush while it is dragged to a size. */
function drawBrushSize(ctx) {
  const at = view.project(gesture.at.x, gesture.at.y);
  const text = `${state.size} px · Fade ${state.fade}%`;
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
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
  ctx.fillStyle = first ? '#c9a227' : '#ffffff';
  ctx.strokeStyle = 'rgba(10, 11, 15, 0.9)';
  ctx.lineWidth = 2;
  ctx.fill();
  ctx.stroke();
  if (!label) return;
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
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

function change(patch) {
  if ((patch.tool && patch.tool !== state.tool) || patch.preset) {
    outline = [];
    shape = null;
  }
  aiming = false;
  if (patch.form) patch = { ...formStart(patch.form), ...patch };
  const { links, ...rest } = patch;
  Object.assign(state, rest);
  state.links = holding({ ...state.links, ...links }, state, field?.variables ?? []);
  if (patch.tool && !showsAreas()) areas.select(null);
  if (patch.tool) formForTool();
  if (['height', 'inset', 'sides', 'tint', 'inward', 'links', ...FORM_KEYS].some((key) => key in patch)) editSelected(patch);
  if (patch.model) view.setUnit(unitPixels(), flatPixels());
  if (patch.model || patch.light) relightSoon();
  if ('raised' in patch) view.setRaised(state.raised && !flatHeld);
  panel.update();
  updateCursor();
  requestRender();
  if (source) touched();
}

/** Height and Slope belong to the selected outline while there is one. One pull of a slider is one undo step. */
let sliderEdit = null;
function editSelected(patch) {
  const area = showsAreas() && areas.selected;
  if (!area) return;
  const key = `${area.id}/${Object.keys(patch).join()}`;
  if (sliderEdit?.key !== key) sliderEdit = { key };
  clearTimeout(sliderEdit.timer);
  const mine = sliderEdit;
  mine.timer = setTimeout(() => {
    if (sliderEdit === mine) sliderEdit = null;
    heightsChanged(null, { final: true });
  }, 700);
  const stepped = 'inward' in patch ? steppedIn(area, state.inward) : {};
  if (!stepped) {
    state.inward = inwardOf(area);
    state.links = holding(state.links, state, field.variables);
    return;
  }
  heightsChanged(field.editArea(area.id, { ...stepped, links: linksForArea(), ...('height' in patch && { height: state.height }), ...('inset' in patch && { slope: state.inset }), ...('sides' in patch && { sides: state.sides }), ...('tint' in patch && { tint: state.tint }), ...Object.fromEntries(FORM_KEYS.filter((key) => key in patch).map((key) => [key, state[key]])) }, mine));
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
  Object.assign(state, { form: 'flat', turn: null, crown: null, inward: 0 });
  state.links = holding(state.links, state, field?.variables ?? []);
}

const linksOf = (area) => holding(area.links, settingsOf(area), field.variables);

let settle = null;
/** @param {?Object} box The ground that changed with them, if any did. */
function variablesChanged(box, now = false) {
  if (box) heightsChanged(box);
  showSelected();
  clearTimeout(settle);
  settle = setTimeout(() => heightsChanged(null, { final: true }), now ? 0 : 500);
}

function selectArea(id) {
  aiming = false;
  areas.select(id);
  showSelected();
}

/** The panel shows what the outline has; nothing about it changes. */
function showSelected() {
  const area = areas.selected;
  if (area) {
    Object.assign(state, settingsOf(area));
    state.links = holding({ size: state.links.size, radius: state.links.radius, ...area.links }, state, field.variables);
  }
  else formForTool();
  panel.update();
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
  view.updateHeights(box);
  if (!final) {
    relightSoon();
    return;
  }
  relight();
  hasHeights = !field.isEmpty;
  levels = field.levels();
  panel.update();
  updateBar();
  touched();
}

let statusTimer = null;
function setStatus(text, { stay = false } = {}) {
  byId('status-line').textContent = text;
  clearTimeout(statusTimer);
  if (text && !stay) statusTimer = setTimeout(() => setStatus(''), 6000);
}

const settings = () => {
  const { x, y, distance, tilt, turn } = view.camera;
  return { ...state, variables: field?.variables ?? [], view: { x, y, distance, tilt, turn } };
};

/** Field by field, since a file can hold anything. */
function readSettings(raw) {
  const number = (key, min, max) => (Number.isFinite(raw?.[key]) ? Math.min(max, Math.max(min, raw[key])) : DEFAULTS[key]);
  Object.assign(state, {
    tool: Object.hasOwn(TOOLS, raw?.tool ?? '') ? raw.tool : DEFAULTS.tool,
    height: number('height', 0, MAX_HEIGHT),
    size: number('size', SIZE.min, SIZE.max),
    preset: Object.hasOwn(PRESETS, raw?.preset ?? '') ? raw.preset : DEFAULTS.preset,
    radius: number('radius', SIZE.min, SIZE.max),
    corners: Math.round(number('corners', CORNERS.min, CORNERS.max)),
    fade: number('fade', 0, 100),
    inset: number('inset', 0, INSET_MAX),
    tolerance: number('tolerance', 1, 120),
    overlay: OVERLAYS.some(([id]) => id === raw?.overlay) ? raw.overlay : DEFAULTS.overlay,
    opacity: number('opacity', 0, 100),
    raised: raw?.raised !== false,
    sides: KINDS.includes(raw?.sides) ? raw.sides : 'rock',
    tint: isTint(raw?.tint) ? raw.tint : null,
    ...readForm({ rise: raw?.rise, tread: raw?.tread }),
    magnet: raw?.magnet === 'off' || (Number.isFinite(raw?.magnet) && raw.magnet > 0 && raw.magnet <= MAX_HEIGHT) ? raw.magnet : 'any',
    points: number('points', DETAIL.min, DETAIL.max),
    light: normaliseLight(raw?.light),
    model: normaliseModel(raw?.model),
    links: {},
  });
}

// --- opening a map ----------------------------------------------------------------

function openTerrain(nextSource, items = [], raw = null) {
  if (source && source !== nextSource) releaseSourceMap(source);
  source = nextSource;
  field = createField(source, items, readVariables(raw?.variables));
  areas.select(null);
  readSettings(raw ?? { ...state });
  outline = [];
  shape = null;
  gesture = null;
  slopeLine = null;
  view.setTerrain(field, source.image);
  view.setUnit(unitPixels(), flatPixels());
  view.setRaised(state.raised);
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
    host: document.body,
    title: 'Replace this terrain?',
    message: `The heights you painted on ${source.name} are only kept in this browser.`,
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
        host: document.body,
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
      setStatus('There is no map in the Diorama tab yet.');
      return;
    }
    if (!(await mayReplace())) return;
    const scale = (saved.document.version ?? 1) < 2 ? 0.1 : 1; // decision 52
    const shapes = (saved.document.shapes ?? []).map((shape) => ({ ...shape, height: (shape.height ?? 0) * scale, y: (shape.y ?? 0) * scale }));
    await loadSourceMapFromBlob(saved.map.blob, saved.map.name).then((map) => {
      openTerrain(map, itemsFromLayers(shapes, map));
      if (shapes.length) change({ tool: 'edit' });
      setStatus(shapes.length ? `Your Diorama layers are now outlines here (${shapes.length}). Click one to change it. The Diorama itself has not changed.` : 'The Diorama had no layers yet, so the map is flat.');
    }, problem('the Diorama map'));
  },

  async saveCopy() {
    if (!source) return;
    downloadBlob(await terrainToFile({ source, items: field.save(), settings: settings() }), `${suggestProjectName(source.name)}.terrain.json`);
  },

  levels: () => levels,
  areas: () => field?.areas.length ?? 0,
  selectedArea: () => areas.selected,
  deleteArea() {
    const box = areas.selected && field.removeArea(areas.selected.id);
    if (box) heightsChanged(box, { final: true });
  },
  /**
   * The next level of a cliff: the same outline one unit higher, straight over the first so
   * that anything standing on it stays on top.
   */
  duplicateArea() {
    const area = areas.selected;
    if (!area || gesture) return;
    const height = Math.min(MAX_HEIGHT, Number((area.height + 1).toFixed(1)));
    const { id, box } = field.addArea({ rings: area.rings.map((ring) => ring.map((p) => ({ ...p }))), height, slope: area.slope, sides: area.sides, tint: area.tint, links: area.links, ...formOf(area), over: area.id });
    heightsChanged(box, { final: true });
    if (state.tool !== 'edit') change({ tool: 'edit' });
    selectArea(id);
    setStatus(`Copied, at height ${height}. Step in to leave a ledge round it, or drag its points.`);
  },
  variables: () => field?.variables ?? [],
  usesOf: (id) => field?.areas.filter((area) => Object.values(linksOf(area)).some((link) => link.id === id)).length ?? 0,
  /** @param {number} [offset] How much over the variable, or under it, the setting stays. */
  link(key, id, offset = 0) {
    const variable = id && field.variables.find((one) => one.id === id);
    const link = variable ? { id, offset } : null;
    change({ ...(link && settingTo(key, valueOf(link, variable), state)), links: { [key]: link } });
  },
  saveVariable(key, name) {
    const variable = newVariable(name, readSetting(key, state), field.variables);
    const area = showsAreas() && areas.selected;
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
  /** @param {*} [merge] Changes in a row with the same one are a single undo step. */
  setVariable(id, { name, value }, merge = null) {
    const old = field.variables.find((one) => one.id === id);
    const next = { ...old, ...(name !== undefined && { name: freeName(name, field.variables, id) }), ...(value !== undefined && { value: tidy(value) }) };
    const patches = new Map();
    if (next.value !== old.value) {
      for (const area of field.areas) {
        const links = linksOf(area);
        const keys = Object.keys(links).filter((key) => links[key].id === id);
        if (!keys.length) continue;
        let now = settingsOf(area);
        for (const key of keys) now = { ...now, ...settingTo(key, valueOf(links[key], next), now) };
        const { inward, inset, height, form, rise, tread, crown } = now;
        const stepped = keys.includes('inward') ? steppedIn(area, inward) : {};
        patches.set(area.id, { ...stepped, links, height, form, rise, tread, crown, ...(keys.includes('inset') && { slope: inset }) });
      }
    }
    const free = Object.keys(state.links).filter((key) => state.links[key].id === id);
    const box = field.setVariables(field.variables.map((one) => (one === old ? next : one)), patches, merge);
    for (const key of areas.selected ? free.filter((one) => TOOL_SETTINGS.includes(one)) : free) Object.assign(state, settingTo(key, valueOf(state.links[key], next), state));
    variablesChanged(patches.size ? box : null);
  },
  removeVariable(id) {
    field.setVariables(field.variables.filter((one) => one.id !== id));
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
    if (aiming) setStatus('Drag across the outline, from low to high.');
    panel.update();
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

  describeSize() {
    if (!source) return '';
    const round = (value) => Number(value.toFixed(1));
    return `${round(state.model.width)} × ${round((source.height / source.width) * state.model.width)} units, ${round(field.tallest() * state.model.heightScale + 0.2)} tall.`;
  },

  seeModel: () => source && preview.open({ model: true }),

  async saveModel(built = null) {
    if (!source) return null;
    panel.setSaving(true);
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
        result = written.ok ? { ok: true, where: written.path, path: written.path, bytes: written.bytes } : written;
      } else {
        downloadBlob(blob, name);
        result = { ok: true, where: `${name} to your downloads`, bytes: blob.size };
      }
      if (result.ok) setStatus(`Saved ${result.where} · ${model.report.vertices.toLocaleString('en')} points, ${(result.bytes / 1e6).toFixed(1)} MB`, { stay: true });
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    if (!result.ok) setStatus(`The model was not saved: ${result.error}.`, { stay: true });
    panel.setSaving(false);
    return result;
  },
};

function travel(way) {
  if (!field || gesture) return;
  const box = field[way]();
  sliderEdit = null;
  if (box) heightsChanged(box, { final: true });
  if (areas.selected) selectArea(areas.selected.id);
}

const buildModel = () => buildTerrainModel({ field, source, model: state.model, light: state.light, points: state.points });

const panel = createPanel({ host: wrap, state, change, actions });
const preview = createPreview3d({
  host: document.body,
  getSource: () => source,
  getShapes: () => [],
  buildModel,
  getModelSettings: () => state.model,
  setModelSettings: (patch) => change({ model: normaliseModel({ ...state.model, ...patch }) }),
  saveModel: (built) => actions.saveModel(built),
});

function updateBar() {
  byId('canvas-empty').hidden = Boolean(source);
  panel.element.hidden = !source;
  for (const id of ['view-top', 'view-tilt', 'tool-save-copy']) byId(id).disabled = !source;
  byId('tool-undo').disabled = !field?.canUndo;
  byId('tool-redo').disabled = !field?.canRedo;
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

// On the whole page, not just the map: Windows opens the menu where the button is let go, and
// a right drag can end over the panel. Text boxes keep theirs, for copy and paste.
window.addEventListener('contextmenu', (event) => {
  if (!event.target.closest?.('input:not([type=range]):not([type=checkbox]), textarea') || gesture) event.preventDefault();
}, { capture: true });

canvas.addEventListener('pointerdown', (event) => {
  if (!field || gesture) return;
  canvas.setPointerCapture(event.pointerId);
  document.activeElement?.blur?.();
  const last = { x: event.clientX, y: event.clientY };
  if (event.button === 2 && (event.shiftKey || event.altKey) && hover && TOOLS[state.tool].uses.includes('size')) {
    // As in Photoshop: sideways for the size, up and down for how soft it is.
    gesture = { kind: 'resize', last, at: hover, size: state.size, fade: state.fade };
  } else if (event.button === 2) gesture = { kind: 'look', last };
  else if (event.button === 1 || spaceHeld) gesture = { kind: 'slide', last };
  else if (event.button === 0) press(event);
  updateCursor();
  requestRender();
});

function press(event) {
  const at = point(event);
  if (!at) return;
  const { tool } = state;
  const last = { x: event.clientX, y: event.clientY };
  if (tool === 'pick') {
    if (at.inside) change({ height: Math.round(field.at(at.x, at.y) * 10) / 10 });
  } else if (tool === 'edit' && aiming && areas.selected) {
    aiming = false;
    if (areas.aim(at.sx, at.sy)) gesture = { kind: 'area', last };
    panel.update();
  } else if (tool === 'edit') {
    // A line or point of the selected outline first, then whatever is on top here: the
    // level above a selected one has to be a click away.
    if (!areas.press(at.sx, at.sy, false)) {
      const id = areas.under(at.sx, at.sy);
      if (id !== areas.selected?.id) selectArea(id);
      if (id) areas.press(at.sx, at.sy, true);
    }
    if (areas.dragging) gesture = { kind: 'area', last };
  } else if (tool === 'outline' && !outline.length && !shape && areas.press(at.sx, at.sy, false)) {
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
  } else if (tool === 'detect') {
    if (at.inside) detect(at, event.shiftKey);
  } else {
    gesture = { kind: tool === 'slope' ? 'slope' : 'paint', before: tool === 'erase' ? field.beginErase() : field.begin(state.sides, state.tint), at, height: event.shiftKey ? 0 : state.height };
    if (tool === 'slope') slopeLine = [at, at];
    else paint(at);
  }
}

function paint(to) {
  const options = { height: gesture.height, size: state.size, fade: state.fade / 100, square: state.tool === 'square' };
  const box = state.tool === 'erase' ? field.erase(gesture.at, to, options) : state.tool === 'sides' ? field.dress(gesture.at, to, options) : state.tool === 'smooth' ? field.smooth(gesture.at, to, options) : field.brush(gesture.at, to, options);
  gesture.at = to;
  heightsChanged(box);
}

canvas.addEventListener('pointermove', (event) => {
  if (!field) return;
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
    const { sx, sy } = local(event);
    const far = Math.hypot(event.clientX - gesture.last.x, event.clientY - gesture.last.y);
    // A click that shakes a little is still a click.
    if (far > 3 || gesture.moving) {
      gesture.moving = true;
      const box = areas.move(sx, sy, (p) => snapped(p, event), event.ctrlKey || state.magnet === 'off' ? 0 : SNAP * view.scale(), magnetHeight());
      if (box) heightsChanged(box);
    }
    requestRender();
    return;
  }
  // A quick stroke arrives as several points in one event.
  const events = gesture ? event.getCoalescedEvents?.() ?? [] : [];
  for (const each of events.length ? events : [event]) {
    const at = point(each);
    if (!at) continue;
    hover = { ...at, free: event.ctrlKey };
    if (gesture?.kind === 'paint') paint(at);
  }
  if (gesture?.kind === 'slope' && hover) {
    slopeLine = [gesture.at, hover];
    heightsChanged(field.slope(gesture.at, hover, { size: state.size, fade: state.fade / 100 }));
  }
  if (shape && !gesture && (shape.ring || Math.hypot(event.clientX - shape.last.x, event.clientY - shape.last.y) > 3)) stretch(event);
  if (showsAreas() && hover && !outline.length && !shape) {
    areas.hover(hover.sx, hover.sy, state.tool !== 'outline');
    updateCursor();
  }
  panel.setUnder(hover?.inside ? field.at(hover.x, hover.y) : null);
  requestRender();
});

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
  gesture = null;
  slopeLine = null;
  if (kind === 'paint' || kind === 'slope') {
    field.end();
    heightsChanged({ top: 0, bottom: field.rows - 1 }, { final: true });
  } else if (kind === 'area') {
    const box = areas.release();
    // An arrow can change its height and rise as well.
    if (areas.selected) showSelected();
    heightsChanged(box, { final: true });
  } else touched();
  updateCursor();
  requestRender();
}
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('pointerleave', () => {
  if (gesture) return;
  hover = null;
  panel.setUnder(null);
  requestRender();
});

canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  if (shape && !gesture && state.preset === 'polygon' && event.deltaY) {
    change({ corners: Math.min(CORNERS.max, Math.max(CORNERS.min, state.corners - Math.sign(event.deltaY))) });
    shape.ring = roundRing(shape.from);
    return;
  }
  if (!field || gesture) return;
  const { sx, sy } = local(event);
  view.zoom(Math.exp(event.deltaY * 0.0012), sx, sy);
  touched();
}, { passive: false });

function updateCursor() {
  const moving = gesture?.kind === 'look' || gesture?.kind === 'slide';
  const over = showsAreas() && !outline.length && !shape ? { point: 'move', edge: 'copy', turn: 'crosshair', inside: 'move' }[areas.hot?.kind] : null;
  canvas.style.cursor = moving ? 'grabbing' : spaceHeld ? 'grab' : aiming ? 'crosshair' : over ? over : state.tool === 'edit' ? 'default' : TOOLS[state.tool].uses.includes('size') ? 'none' : 'crosshair';
}

// --- areas ----------------------------------------------------------------------------

function fillArea(ring, zero) {
  const { id, box } = field.addArea({ rings: [ring], height: zero ? 0 : state.height, slope: state.inset, sides: state.sides, tint: state.tint, links: linksForArea(), ...formOf(state) });
  heightsChanged(box, { final: true });
  if (showsAreas()) selectArea(id);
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
  fillArea(ring, zero);
  setStatus('Filled. Press V to reshape it, or to make it a ramp, stairs or a roof.');
}

function detect(at, zero) {
  const result = traceRegion(source, at, { tolerance: state.tolerance, vertexBudget: 200 });
  if (result.error) {
    setStatus(`Nothing filled: ${result.error}.`);
    return;
  }
  fillArea(result.points, zero);
  setStatus('Filled. If it ran too far, press Ctrl+Z and lower Colours. Press V to edit its outline.');
}

// --- the keyboard -----------------------------------------------------------------------

let lastMagnet = 'any';
const typing = (target) => target instanceof HTMLElement && target.matches('input:not([type=range]):not([type=checkbox]), select, textarea');

window.addEventListener('keydown', (event) => {
  if (document.querySelector('.preview3d, .export-overlay')) return;
  if (event.key === 'Alt' && field) {
    // It sizes the brush with a right drag. On its own Windows would move to the browser's menu.
    event.preventDefault();
    return;
  }
  if (typing(event.target)) return;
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
  // Over the map Space slides, even when the last click left a button with the focus.
  if (event.key === ' ' && (hover || event.target === document.body)) {
    spaceHeld = true;
    updateCursor();
  } else if (key === 'f') {
    flatHeld = true;
    view.setRaised(false);
  } else if (event.key === 'Escape') cancel();
  else if (shape && event.key === 'Enter') finishShape(event.shiftKey);
  else if (outline.length && event.key === 'Enter') finishOutline(event.shiftKey);
  else if (outline.length && event.key === 'Backspace') outline.pop();
  else if ((event.key === 'Delete' || event.key === 'Backspace') && areas.selected && !gesture) {
    const box = areas.removePoint();
    if (box) heightsChanged(box, { final: true });
    else actions.deleteArea();
  } else if (event.key === '{' || event.key === '}') change({ fade: Math.min(100, Math.max(0, (Math.round(state.fade / 25) + (event.key === '{' ? 1 : -1)) * 25)) });
  else if (event.key === '[' || event.key === ']') change({ size: Math.round(Math.min(SIZE.max, Math.max(SIZE.min, state.size * (event.key === ']' ? 1.15 : 1 / 1.15)))) });
  else if (key === 'm' && showsAreas()) {
    if (state.magnet !== 'off') lastMagnet = state.magnet;
    change({ magnet: state.magnet === 'off' ? lastMagnet : 'off' });
    setStatus(state.magnet === 'off' ? 'Magnet off.' : state.magnet === 'any' ? 'Magnet on: the nearest ledge.' : `Magnet on: ledges at ${state.magnet} only.`);
  } else if (key === 't') tilt();
  else if (key === '0') view.fit();
  else if (key === '4') actions.seeModel();
  else {
    const tool = Object.keys(TOOLS).find((id) => TOOLS[id].key.toLowerCase() === key);
    if (!tool || gesture) return;
    change({ tool });
  }
  event.preventDefault();
  requestRender();
});
window.addEventListener('keyup', (event) => {
  if (event.key.toLowerCase() === 'f' && flatHeld) letGo();
  if (event.key === ' ') {
    spaceHeld = false;
    updateCursor();
  }
});
window.addEventListener('blur', letGo);

function letGo() {
  spaceHeld = false;
  if (!flatHeld) return;
  flatHeld = false;
  view.setRaised(state.raised);
}

function cancel() {
  if (gesture?.kind === 'resize') {
    change({ size: gesture.size, fade: gesture.fade });
    gesture = null;
    return;
  }
  if (gesture?.kind === 'area') {
    areas.stop();
    const moved = gesture.moving;
    gesture = null;
    if (moved) travel('undo');
    return;
  }
  if (shape) {
    shape = null;
    requestRender();
    return;
  }
  if (aiming) {
    aiming = false;
    panel.update();
    updateCursor();
    return;
  }
  if (!outline.length && !gesture) selectArea(null);
  outline = [];
  if (gesture?.kind !== 'paint' && gesture?.kind !== 'slope') return;
  const box = field.cancel();
  gesture = null;
  slopeLine = null;
  heightsChanged(box, { final: true });
}

const tilt = () => view.fit({ tilt: 42, turn: -24 });

// --- the bar, files and starting ------------------------------------------------------------

const wire = (id, run) => byId(id).addEventListener('click', run);
wire('view-top', () => view.fit());
wire('view-tilt', tilt);
wire('tool-undo', actions.undo);
wire('tool-redo', actions.redo);
wire('tool-save-copy', actions.saveCopy);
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
setButtonIcon('tool-undo', 'undo');
setButtonIcon('tool-redo', 'redo');
attachMenu(byId('file-menu'));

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
    saveLabel.textContent = now === 'saving' ? 'Saving…' : now === 'saved' ? `Saved ${at.toLocaleTimeString()}` : `Not saving: ${storageProblem() ?? 'the browser refused'}`;
    saveLabel.classList.toggle('is-failed', now === 'failed');
  },
});

window.terrain = {
  booted: false, state, view, actions, change, buildModel, renderNow, relight, autosave, preview,
  get field() { return field; },
  get source() { return source; },
};

async function boot() {
  if (!view) {
    byId('canvas-empty').querySelector('p').textContent = 'This browser has no 3D graphics (WebGL 2), which this tab needs.';
    return;
  }
  destination = await probeDestination();
  if (!new URLSearchParams(location.search).has('fresh')) {
    const saved = await readTerrain();
    if (saved) await loadSourceMapFromBlob(saved.blob, saved.name).then((map) => openTerrain(map, saved.itemsFor(map), saved.settings), problem('your terrain'));
  }
  updateBar();
  window.terrain.booted = true;
}
boot();

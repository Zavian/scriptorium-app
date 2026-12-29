/**
 * claude.js -- what Claude can do here: the same things the buttons do, asked for by name.
 *
 * The app calls `run(tool, wanted)` for a request that came in through its own door
 * (src-tauri/src/claude.rs); src-tauri/src/claude-tools.json is how each one is described to
 * Claude. EVERYTHING IS CHECKED BEFORE ANYTHING IS CHANGED, and one request is one undo step,
 * so a request that cannot be met leaves the page alone and one that can is one Ctrl+Z.
 */

import { characterById, characters, addCharacter, styleFor, updateCharacter, writingOf } from './characters.js';
import { defaultFace, fonts, loadFonts, pickOf } from '../ui/font-library.js';
import { ensureFaceLoaded } from '../font-loader.js';
import { addOverlayLayer, addPaperLayer, ensureTextureAsset, loadLibrary } from '../model/papers.js';
import { PAGE_SIZES } from '../model/handout.js';
import { ROLES } from '../model/content.js';
import { ensureFontsReady, EXPORT_SCALES, renderArtboard } from '../export/render-artboard.js';
import { canvasToBlob } from '../export/export-png.js';
import { suggestProjectName } from '../diorama/export/export-names.js';
import { formatColour, parseColour } from '../util/colour.js';

const TEXT_ROLES = ROLES.filter(({ defaultType }) => defaultType === 'text').map(({ id }) => id);
const ALIGN = ['left', 'center', 'right'];
/** How long to wait for the user to finish a drag or a word. */
const PATIENCE_MS = 10_000;
/** The long side of the picture Claude is shown. */
const LOOK_PX = 1200;

const round = (value) => Math.round(value * 100) / 100;
const same = (a, b) => a.trim().toLowerCase() === String(b).trim().toLowerCase();
const list = (names) => names.map((name) => `“${name}”`).join(', ');

/** A number that has to make sense, or nothing when none was given. */
function number(value, name, [min, max]) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error(`${name} has to be a number from ${min} to ${max}.`);
  return value;
}
function oneOf(value, name, allowed) {
  if (value === undefined || value === null) return undefined;
  if (!allowed.includes(value)) throw new Error(`${name} has to be one of ${allowed.join(', ')}.`);
  return value;
}
function colour(value, name) {
  if (value === undefined || value === null) return undefined;
  const parsed = parseColour(value);
  if (!parsed) throw new Error(`${name} “${value}” is not a colour. Write it like #2b2014.`);
  return formatColour(parsed);
}
function found(all, name, what) {
  const one = all.find((entry) => entry.id === name || same(entry.label ?? entry.name, name));
  if (!one) throw new Error(`There is no ${what} called “${name}”. There is ${list(all.map((entry) => entry.label ?? entry.name)) || 'none yet'}.`);
  return one;
}

/** @param {Object} app What the page has: store, getScenes, measure, isBusy, show, say. */
export function createClaude({ store, getScenes, measure, isBusy, show, say }) {
  const sceneOf = (page) => {
    const id = page ?? store.activeHandoutId;
    const scene = getScenes().find(({ handout }) => handout.id === id) ?? getScenes().find(({ handout }) => same(handout.name, id));
    if (!scene) throw new Error(`There is no page called “${page}”. There is ${list(getScenes().map(({ handout }) => handout.name)) || 'none yet'}.`);
    return scene;
  };

  const describe = ({ handout, resolved }) => ({
    id: handout.id,
    name: handout.name,
    width: handout.size.width,
    height: handout.size.height,
    background: resolved.page.background,
    layers: resolved.layers.map((layer) => {
      const { frame, style } = layer;
      const place = { x: round(frame.x), y: round(frame.y), width: round(frame.w), height: round(frame.h), rotation: round(frame.rotation) };
      const off = frame.x < -1 || frame.y < -1 || frame.x + frame.w > handout.size.width + 1 || frame.y + frame.h > handout.size.height + 1;
      const about = { id: layer.id, role: layer.role, ...place, ...(off && layer.type === 'text' && { runs_off_the_page: true }), ...(layer.hidden && { hidden: true }) };
      if (layer.type !== 'text') return { ...about, name: layer.name };
      const needed = measure({ type: 'text', text: layer.text, style, width: frame.w });
      return { ...about, text: layer.text, font: style.fontFaceLabel || 'plain', size: style.size, ink: style.colour, align: style.align, line_height: style.lineHeight, letter_spacing: style.letterSpacing, ...(needed > frame.h + 1 && { text_needs_height: round(needed) }), ...(characterById(style.writer) && { character: characterById(style.writer).name }) };
    }),
  });

  function fontPick(name, style) {
    const { families } = fonts();
    const family = families.find((one) => same(one.name, name));
    if (!family) {
      const near = families.filter((one) => one.name.toLowerCase().includes(String(name).toLowerCase())).slice(0, 5).map((one) => one.name);
      throw new Error(`The font “${name}” is not on this PC. ${near.length ? `There is ${list(near)}.` : 'find_fonts lists what is.'}`);
    }
    const face = style ? family.faces.find((one) => same(one.subfamily, style)) : defaultFace(family);
    if (!face) throw new Error(`${family.name} has no style called “${style}”. It has ${list(family.faces.map((one) => one.subfamily))}.`);
    return pickOf(family, face);
  }

  /** How a text is to be written, checked. */
  function writing(wanted) {
    const own = {};
    if (wanted.font) {
      const { faceId, label } = fontPick(wanted.font, wanted.font_style);
      Object.assign(own, { fontFaceId: faceId, fontFaceLabel: label });
    }
    const rest = {
      size: number(wanted.size, 'size', [4, 600]),
      colour: colour(wanted.ink, 'ink'),
      align: oneOf(wanted.align, 'align', ALIGN),
      lineHeight: number(wanted.line_height, 'line_height', [0.5, 4]),
      letterSpacing: number(wanted.letter_spacing, 'letter_spacing', [-20, 100]),
      opacity: number(wanted.opacity, 'opacity', [0, 1]),
      shadow: wanted.shadow === undefined ? undefined : Boolean(wanted.shadow),
    };
    for (const [key, value] of Object.entries(rest)) if (value !== undefined) own[key] = value;
    if (!wanted.character) return own;
    const one = found(characters(), wanted.character, 'character');
    // What was asked for on top of the character is for this text only.
    const differs = Object.keys(writingOf(own)).some((key) => own[key] !== undefined && key !== 'fontFaceLabel');
    return { ...styleFor(one), ...own, writerOwn: differs || undefined };
  }

  function placeOf(wanted) {
    const place = {
      x: number(wanted.x, 'x', [-10_000, 10_000]),
      y: number(wanted.y, 'y', [-10_000, 10_000]),
      w: number(wanted.width, 'width', [8, 10_000]),
      h: number(wanted.height, 'height', [8, 10_000]),
      rotation: number(wanted.rotation, 'rotation', [-360, 360]),
    };
    return Object.fromEntries(Object.entries(place).filter(([, value]) => value !== undefined));
  }

  const checkText = (wanted, isNew) => {
    if ((isNew || wanted.text !== undefined) && typeof wanted.text !== 'string') throw new Error('Every text needs its words, in “text”.');
    return { text: wanted.text, role: oneOf(wanted.role, 'role', TEXT_ROLES), style: writing(wanted), place: placeOf(wanted) };
  };

  async function checkTextures({ paper, wear }) {
    if (!paper && !wear?.length) return { wear: [] };
    const library = await loadLibrary();
    if (library.error) throw new Error(library.error);
    const chosen = { paper: paper && found(library.papers, paper, 'paper'), wear: (wear ?? []).map((name) => found(library.overlays, name, 'wear')) };
    for (const texture of [chosen.paper, ...chosen.wear].filter(Boolean)) if (!(await ensureTextureAsset(texture))) throw new Error(`“${texture.label}” could not be loaded.`);
    return chosen;
  }

  /** Puts a text where it was asked for. A box with no height given is as tall as its words. */
  function put(handoutId, blockId, place) {
    if (Object.keys(place).length === 0) return;
    const layer = sceneOf(handoutId).resolved.layers.find(({ id }) => id === blockId);
    const frame = { ...layer.frame, ...place };
    if (place.h === undefined) frame.h = Math.max(8, measure({ type: 'text', text: layer.text, style: layer.style, width: frame.w }));
    store.setFrame(handoutId, blockId, frame);
  }

  function addText(handoutId, { text, role = 'body', style, place }) {
    const block = store.addBlock(handoutId, { role, type: 'text', value: text });
    if (Object.keys(style).length) store.setStyleOverride(handoutId, [block.id], style);
    put(handoutId, block.id, place);
  }

  async function addTextures(handoutId, { paper, wear }) {
    if (paper) {
      const before = sceneOf(handoutId).resolved.layers.filter(({ role }) => role === 'paper').map(({ id }) => id);
      store.removeBlocks(handoutId, before);
      await addPaperLayer({ store, scene: sceneOf(handoutId), paper });
    }
    for (const overlay of wear) await addOverlayLayer({ store, scene: sceneOf(handoutId), overlay });
  }

  /** One undo step, once the user's hands are off the page. */
  async function change(label, run) {
    const start = Date.now();
    while (isBusy()) {
      if (Date.now() - start > PATIENCE_MS) throw new Error('The user is in the middle of changing something. Try again in a moment.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    store.begin(label);
    try {
      const result = await run();
      store.commit();
      return result;
    } catch (error) {
      store.rollback();
      throw error;
    }
  }

  const fontsOf = (texts) => Promise.all(texts.map(({ style }) => style.fontFaceId && ensureFaceLoaded(style.fontFaceId)));

  const tools = {
    async look_at_project() {
      const library = await loadLibrary();
      return {
        project: store.document.name,
        open_page: store.activeHandoutId,
        pages: getScenes().map(describe),
        characters: characters().map(({ name, style }) => ({ name, font: style.fontFaceLabel || 'plain', size: style.size, ink: style.colour })),
        papers: library.papers.map(({ label, note }) => ({ name: label, note })),
        wear: library.overlays.map(({ label, note }) => ({ name: label, note })),
        page_sizes: PAGE_SIZES,
      };
    },

    find_fonts({ words, kind, how_many: many = 30 }) {
      const { families, categories } = fonts();
      const kinds = categories.map(({ id }) => id);
      oneOf(kind, 'kind', kinds);
      const all = families.filter((family) => (!kind || family.category === kind) && (!words || family.name.toLowerCase().includes(String(words).toLowerCase())));
      return { found: all.length, fonts: all.slice(0, number(many, 'how_many', [1, 500])).map((family) => ({ name: family.name, kind: family.category, styles: family.faces.map(({ subfamily }) => subfamily) })) };
    },

    async make_page(wanted) {
      const size = wanted.size === undefined ? {} : { sizeId: oneOf(wanted.size, 'size', PAGE_SIZES.map(({ id }) => id)) };
      const width = number(wanted.width, 'width', [50, 6000]);
      const height = number(wanted.height, 'height', [50, 6000]);
      const background = colour(wanted.background, 'background');
      const texts = (wanted.texts ?? []).map((text) => checkText(text, true));
      const [textures] = await Promise.all([checkTextures(wanted), fontsOf(texts)]);
      const id = await change('page made by Claude', async () => {
        const handout = store.addHandout({ name: wanted.name || null, ...size, width, height });
        if (background) store.setPageOverride(handout.id, { background });
        for (const text of texts) addText(handout.id, text);
        await addTextures(handout.id, textures);
        store.select([]);
        return handout.id;
      });
      show(id);
      say(`Claude made “${sceneOf(id).handout.name}”`);
      return describe(sceneOf(id));
    },

    async change_page(wanted) {
      const { handout, resolved } = sceneOf(wanted.page);
      const layerOf = (id) => {
        const layer = resolved.layers.find((one) => one.id === id);
        if (!layer) throw new Error(`This page has no layer “${id}”. look_at_project lists them.`);
        return layer;
      };
      const background = colour(wanted.background, 'background');
      const added = (wanted.add_texts ?? []).map((text) => checkText(text, true));
      const changed = (wanted.change_texts ?? []).map((text) => {
        if (layerOf(text.layer).type !== 'text') throw new Error(`The layer “${text.layer}” is not a text.`);
        return { id: text.layer, ...checkText(text, false) };
      });
      const moved = (wanted.move_layers ?? []).map((one) => ({ frame: { ...layerOf(one.layer).frame, ...placeOf(one) }, id: one.layer }));
      const removed = (wanted.remove_layers ?? []).map((id) => layerOf(id).id);
      const [textures] = await Promise.all([checkTextures(wanted), fontsOf([...added, ...changed])]);
      await change('changed by Claude', async () => {
        if (wanted.name) store.updateHandout(handout.id, { name: String(wanted.name) });
        if (background) store.setPageOverride(handout.id, { background });
        store.removeBlocks(handout.id, removed);
        for (const { id, frame } of moved) store.setFrame(handout.id, id, frame);
        for (const { id, text, role, style, place } of changed) {
          if (role) store.setBlockRole(handout.id, id, role);
          if (text !== undefined) store.setBlockText(handout.id, id, text);
          if (Object.keys(style).length) store.setStyleOverride(handout.id, [id], style);
          put(handout.id, id, place);
        }
        for (const text of added) addText(handout.id, text);
        await addTextures(handout.id, textures);
      });
      show(handout.id);
      say(`Claude changed “${sceneOf(handout.id).handout.name}”`);
      return describe(sceneOf(handout.id));
    },

    async save_character(wanted) {
      const name = String(wanted.name ?? '').trim();
      if (!name) throw new Error('A character needs a name.');
      if (characters().some((one) => same(one.name, name))) throw new Error(`There is already a character called “${name}”. Pick another name, or change it in the app.`);
      if (!wanted.font) throw new Error('A character needs a font.');
      const style = { size: 24, colour: '#2b2014', letterSpacing: 0, lineHeight: 1.45, ...writing({ ...wanted, character: undefined }) };
      addCharacter(name, style);
      return { saved: name, font: style.fontFaceLabel, size: style.size, ink: style.colour };
    },

    async see_page({ page }) {
      const scene = sceneOf(page);
      const { unavailable } = await ensureFontsReady([scene]);
      const { width, height } = scene.handout.size;
      const canvas = renderArtboard(sceneOf(scene.handout.id), { scale: Math.min(1, LOOK_PX / Math.max(width, height)) });
      return { picture: canvas.toDataURL('image/png').split(',')[1], page: scene.handout.name, ...(unavailable.length && { fonts_that_could_not_be_loaded: unavailable.map(({ label }) => label) }) };
    },

    async export_pages({ pages, scale = 2, see_through: transparent = false }) {
      oneOf(scale, 'scale', EXPORT_SCALES);
      const scenes = pages?.length ? pages.map(sceneOf) : [sceneOf()];
      const { unavailable } = await ensureFontsReady(scenes);
      const used = new Set();
      const files = [];
      for (const scene of scenes) {
        const stem = suggestProjectName(scene.handout.name).slice(0, 60).replace(/[^A-Za-z0-9_]+$/, '');
        let name = `${stem}.png`;
        for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${stem}-${n}.png`;
        used.add(name.toLowerCase());
        const blob = await canvasToBlob(renderArtboard(scene, { scale, transparent }));
        const response = await fetch(`/api/diorama/export?${new URLSearchParams({ project: suggestProjectName(store.document.name), name })}`, { method: 'POST', body: blob });
        const answer = await response.json();
        if (!response.ok) throw new Error(answer.error);
        files.push(answer.path);
      }
      say(`Claude saved ${files.length === 1 ? '1 picture' : `${files.length} pictures`}`);
      return { files, ...(unavailable.length && { fonts_that_could_not_be_loaded: unavailable.map(({ label }) => label) }) };
    },
  };

  return {
    names: Object.keys(tools),
    /** @returns {Promise<{ok: Object}|{error: string}>} */
    async run(tool, wanted) {
      try {
        if (!Object.hasOwn(tools, tool)) throw new Error(`There is no tool called ${tool}.`);
        await loadFonts();
        return { ok: await tools[tool](wanted ?? {}) };
      } catch (error) {
        return { error: error.message };
      }
    },
  };
}

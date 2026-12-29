/**
 * preset.js -- what a handout LOOKS LIKE. Never what it says.
 *
 * A preset maps a content *role* to a style, and supplies the page background
 * and the default placement of each role on the sheet. Two handouts that share
 * content and differ only in `presetId` are variants of each other -- the same
 * letter in a legible hand and in an invented script.
 *
 * WHY PLACEMENT LIVES HERE (an amendment to docs/data-model.md, recorded in
 * CLAUDE.md decision 8): the original design had no layout layer at all, so
 * nothing said where a signature sits. Putting a default frame on the role
 * means a freshly created variant is already laid out, and a preset can move
 * the signature as part of its look. A frame the user drags becomes an
 * override on the handout -- a diff against the preset, per data-model rule 3.
 *
 * Frames are normalised to the page (0..1 of width/height) so one preset works
 * on any artboard size. Sizes are in CSS px at 1x zoom, which decision 4
 * (screen-resolution export only) licenses.
 */

import { newId } from './ids.js';
import { ROLE_IDS } from './content.js';

/**
 * Every style key a layer can have, with the value used when neither the role
 * nor an override says anything. Kept in one place so `resolveStyle` can never
 * produce an undefined key and the inspector can enumerate what is editable.
 *
 * Shadow and glow are still absent: they are the rest of stage 4 and slot in as
 * further keys here, with no model change, which is why they are not stubbed.
 * `blendMode` arrived the same way in stage 4 and needed nothing but this line,
 * an inspector field and render/compositor.js -- which is the claim the "stage 4
 * is unblocked" note in CLAUDE.md was making.
 */
export const STYLE_DEFAULTS = {
  // Text
  fontFaceId: null, // host font face id from the stage 1 font pipeline
  fontFaceLabel: '', // human name, kept so a missing font can be named
  fallbackFamily: 'Georgia, "Times New Roman", serif', // used when fontFaceId is null
  size: 20,
  colour: '#2b2014',
  align: 'left', // left | center | right
  valign: 'top', // top | middle | bottom -- within the layer's box
  lineHeight: 1.45, // multiple of size
  letterSpacing: 0, // px, may be negative
  paragraphGap: 0.55, // multiple of size, between flowed blocks of one role
  /** The character whose writing this is, and whether it differs from theirs on purpose (handouts/characters.js). */
  writer: null,
  writerOwn: false,
  // Image
  fit: 'contain', // contain | cover | fill
  // Both
  opacity: 1,
  /**
   * How this layer combines with everything under it on the page. An id from
   * render/blend-modes.js, which is the only place the list lives.
   *
   * It is a style key, not per-sheet state, because docs/data-model.md says
   * effects belong in the role style -- "add a glow to every title" has to be
   * one edit in one preset. The paper picker writes it as a per-layer override
   * (decision 12: the user works a layer at a time), which is a diff like any
   * other and does not stop the preset side working.
   */
  blendMode: 'normal',
  /**
   * Photoshop's Fill (decision 46): fades the layer's own paint and NOT its
   * effects. Meaningless until effects existed, which is why decision 36 left it
   * out; with a shadow it is how you get "just the shadow of the words".
   */
  fill: 1,
  /**
   * LAYER EFFECTS (decision 46). Style keys like everything else here, so "every
   * title casts a shadow" is one preset edit (docs/data-model.md) and a single
   * layer's is an ordinary override. Photoshop's own defaults where it has them.
   */
  shadow: false,
  shadowColour: '#000000',
  shadowOpacity: 0.75,
  /** Degrees, Photoshop's convention: where the LIGHT comes from; 120 is upper left. */
  shadowAngle: 120,
  shadowDistance: 5, // page px
  shadowSize: 5, // page px of softness
  shadowBlend: 'multiply', // multiply | normal | screen
  glow: false,
  glowColour: '#ffe7a3',
  glowOpacity: 0.75,
  glowSize: 10, // page px
  glowBlend: 'screen', // screen | normal | multiply
};

export const STYLE_KEYS = Object.keys(STYLE_DEFAULTS);

/** Page-level style, separate from roles because it belongs to the sheet. */
export const PAGE_DEFAULTS = {
  background: '#efe2c4',
  padding: 0.08, // fraction of the shorter page edge; used by auto-placement
};

/**
 * Default stacking order by role, lowest first. A watermark belongs behind the
 * text and a seal on top of it, and that is a statement about the *look*, so
 * the preset is where it goes. Per-layer reordering overrides this on the
 * handout.
 */
const DEFAULT_ROLE_Z = {
  // The paper sits under everything, including the watermark. The reasoning for
  // "under" rather than "over" is in CLAUDE.md decision 36; the short version is
  // that "select the paper type" describes the stuff the handout is printed on,
  // and a layer that cannot cover the text cannot look like a bug. It is a
  // default, not a rule -- the paper picker offers the overlay position and
  // reordering by hand works on it like any other layer.
  paper: -200,
  watermark: -100,
  // The mirror image of `paper`, and for the mirror reason: wear is the last
  // thing that happened to the sheet, so it sits above everything including the
  // seal. 60 rather than 100 leaves room between it and the seal for anything
  // later that wants to be above the ink but below the damage.
  overlay: 60,
  figure: -50,
  body: 0,
  heading: 5,
  note: 5,
  title: 10,
  signature: 10,
  seal: 50,
};

/**
 * Normalised frames a role falls back to when no preset names one.
 *
 * THIS EXISTS FOR BACKWARD COMPATIBILITY as much as for convenience. Adding a
 * role means every preset already saved in a user's autosave or project file
 * has no entry for it, so `preset.roles.paper` is undefined on every document
 * made before stage 4. Without a fallback those layers would be auto-placed in
 * the padded column -- a paper texture in a letterbox two-thirds down the page,
 * which looks like a broken feature rather than a missing preset entry.
 *
 * Only `paper` needs one. Every other role's auto-placement is a reasonable, if
 * plain, answer; a paper texture that is not the size of the page is not.
 */
const DEFAULT_ROLE_FRAME = {
  paper: { x: 0, y: 0, w: 1, h: 1, rotation: 0 },
  /**
   * An overlay's real frame is always written explicitly when it is inserted
   * (`model/papers.js`), sized and rotated from the manifest -- being freely
   * placeable is the point of the kind, so a locked full-page frame would be
   * the bug. This entry is only the fallback for a layer whose frame override
   * has gone missing, and full page is the least surprising answer there for
   * the same reason it is for `paper`: a damage texture in the padded column
   * reads as a broken feature.
   */
  overlay: { x: 0, y: 0, w: 1, h: 1, rotation: 0 },
};

/**
 * Builds a preset, filling in any role the caller did not describe.
 *
 * @param {{id?: string, name: string, page?: Object, defaults?: Object, roles?: Object}} spec
 */
export function createPreset({ id, name, page = {}, defaults = {}, roles = {} }) {
  const filledRoles = {};
  for (const role of ROLE_IDS) {
    const given = roles[role] ?? {};
    filledRoles[role] = {
      // `style` is a *partial* style: only the keys this preset has an opinion
      // about. Everything else falls through to `defaults` then STYLE_DEFAULTS,
      // so adding a style key never requires editing every preset.
      style: { ...(given.style ?? {}) },
      // normalised {x,y,w,h,rotation}, or null meaning auto-place
      frame: given.frame ?? DEFAULT_ROLE_FRAME[role] ?? null,
      z: given.z ?? DEFAULT_ROLE_Z[role] ?? 0,
    };
  }
  return {
    id: id ?? newId('pre'),
    name,
    page: { ...PAGE_DEFAULTS, ...page },
    defaults: { ...defaults },
    roles: filledRoles,
  };
}

/**
 * Resolves the style for one layer: defaults, then the preset's own defaults,
 * then the role's style, then the handout's per-block overrides.
 *
 * @param {Object} preset
 * @param {string} role
 * @param {Object} overrides Per-block style diff from the handout ({} if none).
 * @returns {{style: Object, overriddenKeys: string[], fromPreset: Object}}
 */
export function resolveStyle(preset, role, overrides = {}) {
  const fromPreset = {
    ...STYLE_DEFAULTS,
    ...preset.defaults,
    ...(preset.roles[role]?.style ?? {}),
  };
  const overriddenKeys = Object.keys(overrides).filter(
    (key) => STYLE_KEYS.includes(key) && overrides[key] !== undefined,
  );
  const style = { ...fromPreset };
  for (const key of overriddenKeys) style[key] = overrides[key];
  return { style, overriddenKeys, fromPreset };
}

/**
 * The preset's normalised frame for a role, or null when it auto-places.
 *
 * Falls back to `DEFAULT_ROLE_FRAME` so a preset saved before a role existed
 * still places it; see the note on that table.
 */
export function roleFrame(preset, role) {
  return preset.roles[role]?.frame ?? DEFAULT_ROLE_FRAME[role] ?? null;
}

/** The preset's stacking value for a role, with the same backward-compatible fallback. */
export function roleZ(preset, role) {
  return preset.roles[role]?.z ?? DEFAULT_ROLE_Z[role] ?? 0;
}

/**
 * The presets the app starts with. Three, not one, because the whole point of
 * the model is the swap -- you cannot tell whether variants work until you can
 * switch between two looks on the same words.
 *
 * `fontFaceId` is null in all of them: face ids are hashes of this machine's
 * font file paths, so a built-in preset cannot name one. The resolver reports
 * the fallback visibly (data-model rule 4) and the inspector's font picker
 * fills it in.
 */
export function createStarterPresets() {
  return [
    createPreset({
      id: 'aged-parchment',
      name: 'Aged Parchment',
      page: { background: '#e8d9b5' },
      defaults: { colour: '#3a2a15' },
      roles: {
        title: {
          style: { size: 46, align: 'center', letterSpacing: 1.5, lineHeight: 1.15 },
          frame: { x: 0.1, y: 0.08, w: 0.8, h: 0.12, rotation: 0 },
        },
        heading: { style: { size: 26, lineHeight: 1.25 } },
        body: {
          style: { size: 19, lineHeight: 1.55, align: 'left' },
          frame: { x: 0.12, y: 0.24, w: 0.76, h: 0.56, rotation: 0 },
        },
        signature: {
          style: { size: 30, align: 'right', colour: '#4a3113' },
          frame: { x: 0.5, y: 0.82, w: 0.38, h: 0.1, rotation: -1.5 },
        },
        note: {
          style: { size: 14, colour: '#5b4526' },
          frame: { x: 0.08, y: 0.86, w: 0.34, h: 0.08, rotation: 0 },
        },
        watermark: {
          style: { opacity: 0.12, fit: 'contain' },
          frame: { x: 0.2, y: 0.28, w: 0.6, h: 0.44, rotation: 0 },
        },
        seal: {
          style: { opacity: 0.9, fit: 'contain' },
          frame: { x: 0.1, y: 0.76, w: 0.18, h: 0.18, rotation: 0 },
        },
        figure: { frame: { x: 0.3, y: 0.3, w: 0.4, h: 0.3, rotation: 0 } },
      },
    }),
    createPreset({
      id: 'dark-vellum',
      name: 'Dark Vellum',
      page: { background: '#1b1713' },
      defaults: { colour: '#e6d6ae' },
      roles: {
        title: {
          style: { size: 52, align: 'center', colour: '#d9b75a', letterSpacing: 2 },
          frame: { x: 0.08, y: 0.07, w: 0.84, h: 0.13, rotation: 0 },
        },
        heading: { style: { size: 28, colour: '#d9b75a' } },
        body: {
          style: { size: 20, lineHeight: 1.7 },
          frame: { x: 0.14, y: 0.25, w: 0.72, h: 0.54, rotation: 0 },
        },
        signature: {
          style: { size: 32, align: 'right', colour: '#c9a227' },
          frame: { x: 0.48, y: 0.8, w: 0.4, h: 0.12, rotation: -2 },
        },
        note: {
          style: { size: 14, colour: '#a08e68' },
          frame: { x: 0.1, y: 0.88, w: 0.34, h: 0.07, rotation: 0 },
        },
        watermark: {
          style: { opacity: 0.1, fit: 'contain' },
          frame: { x: 0.22, y: 0.3, w: 0.56, h: 0.4, rotation: 0 },
        },
        seal: {
          style: { opacity: 0.9, fit: 'contain' },
          frame: { x: 0.12, y: 0.74, w: 0.16, h: 0.16, rotation: 0 },
        },
        figure: { frame: { x: 0.28, y: 0.32, w: 0.44, h: 0.32, rotation: 0 } },
      },
    }),
    createPreset({
      id: 'hasty-scrawl',
      name: 'Hasty Scrawl',
      page: { background: '#dcd2bd' },
      defaults: { colour: '#23201c', lineHeight: 1.3 },
      roles: {
        title: {
          style: { size: 38, align: 'left', letterSpacing: 0 },
          frame: { x: 0.1, y: 0.09, w: 0.78, h: 0.11, rotation: -1.2 },
        },
        body: {
          style: { size: 22, lineHeight: 1.35 },
          frame: { x: 0.1, y: 0.22, w: 0.78, h: 0.58, rotation: -0.4 },
        },
        signature: {
          style: { size: 26, align: 'left' },
          frame: { x: 0.12, y: 0.82, w: 0.4, h: 0.1, rotation: -3.5 },
        },
        note: {
          style: { size: 15 },
          frame: { x: 0.58, y: 0.84, w: 0.3, h: 0.08, rotation: 2.5 },
        },
        watermark: {
          style: { opacity: 0.14, fit: 'contain' },
          frame: { x: 0.18, y: 0.3, w: 0.62, h: 0.42, rotation: -2 },
        },
        seal: {
          style: { opacity: 0.85, fit: 'contain' },
          frame: { x: 0.66, y: 0.1, w: 0.2, h: 0.2, rotation: 6 },
        },
        figure: { frame: { x: 0.3, y: 0.34, w: 0.42, h: 0.3, rotation: -1 } },
      },
    }),
  ];
}

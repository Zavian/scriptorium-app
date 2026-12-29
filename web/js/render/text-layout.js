/**
 * text-layout.js -- wrapping and line metrics for canvas text.
 *
 * Text is the primary object in this app, so its layout lives in one module
 * that both the renderer and the model's resolver use. The resolver needs
 * heights before anything is drawn (a body box grows with its text); the
 * renderer needs the same line breaks it measured, or the box and the text
 * disagree. Same code, one answer.
 *
 * KNOWN LIMITATIONS, stated here rather than discovered later:
 *
 *  - Wrapping is greedy on spaces, with a character-level break for a single
 *    word wider than the box. No hyphenation, no Unicode line-breaking
 *    algorithm, no CJK rules. For Latin handout text that is indistinguishable
 *    from the browser's own wrapping; for CJK it would not be.
 *  - Tracking (letter-spacing) uses `ctx.letterSpacing`. Where a browser does
 *    not support it the value is ignored and a warning is logged once, because
 *    the alternative -- placing every glyph by hand -- throws away kerning,
 *    which costs more than tracking buys.
 *  - The overlay used for editing text is a real <textarea>, so during editing
 *    the browser wraps, and on commit this module wraps. The two agree on
 *    ordinary prose; a long unbroken string can break one character earlier or
 *    later. Living with the seam is cheaper than writing a caret, a selection
 *    model and IME support on canvas.
 */

import { cssFamilyFor, fontOfFace, fontReady } from '../font-loader.js';

/** Logged once, not per frame. */
let warnedAboutLetterSpacing = false;

/** A context used only for measuring, so measuring never disturbs a render. */
let measuringContext = null;

function getMeasuringContext() {
  if (!measuringContext) {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    measuringContext = canvas.getContext('2d');
  }
  return measuringContext;
}

/**
 * The CSS font shorthand for a resolved style.
 *
 * Host faces are registered one-face-per-family at weight 400 / normal by
 * font-loader.js, so this never asks for a weight or a style: the face *is* the
 * weight and the style, and asking would invite the browser to synthesise a
 * fake bold on top of a real one.
 */
export function fontStringFor(style) {
  return `${style.size}px ${familyFor(style)}`;
}

/** Font -> what stands in for it until its file is here. */
const standIns = new Map();

/** Whether a text would be drawn in a font that is not here yet, with nothing better known. */
export const needsStandIn = (style) => Boolean(style.fontFaceId) && fontReady(fontOfFace(style.fontFaceId)) === null && !standIns.has(style.fontFaceId);

/** A text keeps the look it had until its new font can be drawn, so choosing one never flashes a plain font. */
export function standIn(style, before) {
  standIns.set(style.fontFaceId, familyFor(before));
}

/** The CSS family a text is written in right now. */
export function familyFor(style) {
  const { fontFaceId } = style;
  if (!fontFaceId) return style.fallbackFamily;
  if (fontReady(fontOfFace(fontFaceId)) === null && standIns.has(fontFaceId)) return standIns.get(fontFaceId);
  return `"${cssFamilyFor(fontFaceId)}"`;
}

/** Puts a resolved text style onto a context, ready to measure or to draw. */
export function applyTextStyle(ctx, style) {
  ctx.font = fontStringFor(style);
  ctx.textAlign = 'left'; // we place lines ourselves; canvas alignment would fight us
  ctx.textBaseline = 'alphabetic';
  if ('letterSpacing' in ctx) {
    ctx.letterSpacing = `${style.letterSpacing ?? 0}px`;
  } else if (style.letterSpacing && !warnedAboutLetterSpacing) {
    warnedAboutLetterSpacing = true;
    console.warn('[text] this browser has no ctx.letterSpacing; tracking will be ignored');
  }
}

/** Ascent/descent for the current font, with a sane guess when unavailable. */
function verticalMetrics(ctx, size) {
  const metrics = ctx.measureText('Hpg');
  const ascent = metrics.fontBoundingBoxAscent ?? metrics.actualBoundingBoxAscent ?? size * 0.8;
  const descent = metrics.fontBoundingBoxDescent ?? metrics.actualBoundingBoxDescent ?? size * 0.2;
  return { ascent, descent };
}

/**
 * Breaks text into lines that fit `width`.
 *
 * @param {string} text Explicit newlines are honoured as paragraph breaks.
 * @param {Object} style Resolved style.
 * @param {number} width Box width in px.
 * @param {CanvasRenderingContext2D} [ctx] Defaults to the shared measuring context.
 * @returns {{lines: Array<{text: string, width: number}>, lineHeight: number,
 *            height: number, ascent: number, descent: number}}
 */
export function layoutText(text, style, width, ctx = getMeasuringContext()) {
  applyTextStyle(ctx, style);
  const lineHeight = style.size * (style.lineHeight ?? 1.4);
  const { ascent, descent } = verticalMetrics(ctx, style.size);
  const limit = Math.max(1, width);
  const lines = [];

  for (const paragraph of String(text ?? '').split('\n')) {
    if (paragraph === '') {
      lines.push({ text: '', width: 0 });
      continue;
    }
    let current = '';
    const push = (value) => lines.push({ text: value, width: ctx.measureText(value).width });

    for (const word of paragraph.split(' ')) {
      const candidate = current === '' ? word : `${current} ${word}`;
      if (ctx.measureText(candidate).width <= limit) {
        current = candidate;
        continue;
      }
      if (current !== '') {
        push(current);
        current = '';
      }
      if (ctx.measureText(word).width <= limit) {
        current = word;
        continue;
      }
      // One word wider than the whole box: break it by characters, and carry
      // the remainder forward so the next word can still join it.
      for (const piece of breakLongWord(ctx, word, limit)) {
        if (piece.final) current = piece.text;
        else push(piece.text);
      }
    }
    push(current);
  }

  // An empty text layer still occupies one line, so it can be clicked, selected
  // and typed into instead of being an invisible zero-height box.
  if (lines.length === 0) lines.push({ text: '', width: 0 });

  return { lines, lineHeight, height: lines.length * lineHeight, ascent, descent };
}

/** Splits a word too wide for the box. The last piece is returned as `final`. */
function breakLongWord(ctx, word, limit) {
  const pieces = [];
  let current = '';
  for (const character of word) {
    const candidate = current + character;
    if (current !== '' && ctx.measureText(candidate).width > limit) {
      pieces.push({ text: current, final: false });
      current = character;
    } else {
      current = candidate;
    }
  }
  pieces.push({ text: current, final: true });
  return pieces;
}

/**
 * A measurement function for model/resolve.js.
 *
 * Kept as a factory so the model never imports the DOM: the editor builds one
 * of these and hands it in.
 */
export function createMeasurer() {
  return function measure({ type, text, style, width }) {
    if (type !== 'text') return Math.max(8, width * 0.6);
    return layoutText(text, style, width).height;
  };
}

/** Natural width of the longest line -- used by "shrink box to text". */
export function naturalTextWidth(text, style, ctx = getMeasuringContext()) {
  applyTextStyle(ctx, style);
  let widest = 0;
  for (const paragraph of String(text ?? '').split('\n')) {
    widest = Math.max(widest, ctx.measureText(paragraph).width);
  }
  return widest;
}

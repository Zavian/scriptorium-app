/**
 * colour.js -- colour maths, with no DOM in it.
 *
 * One module so the picker, the renderer and the export path all agree on what
 * a colour string means. The model stores colours as CSS hex: `#rrggbb` when
 * opaque and `#rrggbbaa` when not. Two reasons for hex over an object:
 *
 *  - it drops straight into `ctx.fillStyle`, so nothing has to serialise a
 *    colour on the hot path of every frame;
 *  - a save file stays readable, and a colour copied from anywhere else in the
 *    world can be typed straight into the hex box.
 *
 * Eight-digit hex is supported by every browser that supports the canvas APIs
 * this app already requires, so there is no rgba() fallback to maintain.
 *
 * Decision 4 (screen-resolution export only) means everything here is sRGB and
 * there is no colour management. If print ever arrives, this is one of the
 * files that stops being adequate.
 */

const HEX3 = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX4 = /^#?([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX6 = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const HEX8 = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const RGB_FUNC = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.%]+))?\s*\)$/i;

export const TRANSPARENT = '#00000000';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const byte = (value) => clamp(Math.round(value), 0, 255);

/**
 * Parses anything the app or the user might produce into `{r, g, b, a}` with
 * channels 0..255 and alpha 0..1.
 *
 * @returns {?{r: number, g: number, b: number, a: number}} null when unparseable,
 *   so a caller can tell "the user is mid-typing" from "the user typed black".
 */
export function parseColour(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text === '') return null;
  if (text.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  const short = HEX3.exec(text);
  if (short) return { r: dup(short[1]), g: dup(short[2]), b: dup(short[3]), a: 1 };

  const shortAlpha = HEX4.exec(text);
  if (shortAlpha) {
    return {
      r: dup(shortAlpha[1]),
      g: dup(shortAlpha[2]),
      b: dup(shortAlpha[3]),
      a: dup(shortAlpha[4]) / 255,
    };
  }

  const long = HEX6.exec(text);
  if (long) {
    return { r: parseInt(long[1], 16), g: parseInt(long[2], 16), b: parseInt(long[3], 16), a: 1 };
  }

  const longAlpha = HEX8.exec(text);
  if (longAlpha) {
    return {
      r: parseInt(longAlpha[1], 16),
      g: parseInt(longAlpha[2], 16),
      b: parseInt(longAlpha[3], 16),
      a: parseInt(longAlpha[4], 16) / 255,
    };
  }

  const func = RGB_FUNC.exec(text);
  if (func) {
    const raw = func[4];
    const alpha = raw === undefined ? 1 : raw.endsWith('%') ? parseFloat(raw) / 100 : parseFloat(raw);
    return {
      r: byte(parseFloat(func[1])),
      g: byte(parseFloat(func[2])),
      b: byte(parseFloat(func[3])),
      a: clamp(Number.isFinite(alpha) ? alpha : 1, 0, 1),
    };
  }
  return null;
}

function dup(character) {
  return parseInt(character + character, 16);
}

/** `{r,g,b,a}` -> `#rrggbb`, or `#rrggbbaa` when the colour is not opaque. */
export function formatColour({ r, g, b, a = 1 }) {
  const base = `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return a >= 1 ? base : `${base}${hex2(Math.round(clamp(a, 0, 1) * 255))}`;
}

function hex2(value) {
  return byte(value).toString(16).padStart(2, '0');
}

/** The `#rrggbb` part on its own -- what a native `<input type="color">` needs. */
export function opaqueHex(value) {
  const rgb = parseColour(value);
  if (!rgb) return '#000000';
  return `#${hex2(rgb.r)}${hex2(rgb.g)}${hex2(rgb.b)}`;
}

/** Alpha of a colour string, 0..1. An unparseable colour is treated as opaque. */
export function alphaOf(value) {
  return parseColour(value)?.a ?? 1;
}

/** True when a colour would let whatever is behind it show through at all. */
export function isTranslucent(value) {
  return alphaOf(value) < 1;
}

// --- HSV -------------------------------------------------------------------
// The picker works in HSV because that is the shape of the control: a
// saturation/value square with a hue strip beside it. Converting on every
// pointer move is cheaper than keeping a second representation that can drift
// out of step with the hex the model actually stores.

/**
 * @param {{r: number, g: number, b: number}} rgb channels 0..255
 * @returns {{h: number, s: number, v: number}} h 0..360, s and v 0..1
 */
export function rgbToHsv({ r, g, b }) {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === red) h = ((green - blue) / delta) % 6;
    else if (max === green) h = (blue - red) / delta + 2;
    else h = (red - green) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : delta / max, v: max };
}

/**
 * @param {{h: number, s: number, v: number}} hsv h 0..360, s and v 0..1
 * @returns {{r: number, g: number, b: number}} channels 0..255
 */
export function hsvToRgb({ h, s, v }) {
  const hue = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = v - c;
  const sector = Math.floor(hue / 60) % 6;
  const [r, g, b] = [
    [c, x, 0],
    [x, c, 0],
    [0, c, x],
    [0, x, c],
    [x, 0, c],
    [c, 0, x],
  ][sector];
  return { r: byte((r + m) * 255), g: byte((g + m) * 255), b: byte((b + m) * 255) };
}

/**
 * Relative luminance. Used to decide whether a swatch needs a light or a dark
 * outline. The sRGB coefficients, not a naive average: pure green is far
 * brighter than pure blue and an average claims they are the same.
 */
export function luminance({ r, g, b }) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/** A readable foreground colour for a given background. */
export function contrastingInk(colour) {
  const rgb = parseColour(colour);
  if (!rgb) return '#ffffff';
  return luminance(rgb) > 0.55 ? '#14151a' : '#ffffff';
}

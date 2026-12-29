/**
 * font-loader.js -- loads host fonts into the page on demand.
 *
 * A machine with a thousand families cannot load a thousand font files at
 * once; the page would stall for many seconds and eat hundreds of megabytes.
 * So: each face gets a generated CSS family name, and the binary is only
 * fetched when something is written in it, or is about to scroll into view.
 *
 * This module is deliberately editor-agnostic. Later stages (canvas text
 * layers, presets) use the same two calls -- `cssFamilyFor` to name a face in
 * CSS, `ensureFaceLoaded` to guarantee it is actually available.
 */

import { faceFileUrl } from './api.js';

/** CSS name -> `{ promise, ok }`, so a font is only ever fetched once. `ok` is null until it is here. */
const asked = new Map();

/**
 * The CSS `font-family` name for a face. Generated rather than using the real
 * family name, because (a) real names collide with fonts the browser already
 * knows and (b) it keeps one FontFace per face, which is what we want for
 * exact weight/style control instead of synthetic bolding.
 */
export function cssFamilyFor(faceId) {
  return `sc-face-${faceId}`;
}

/** A face of this PC, for the calls below. */
export const fontOfFace = (faceId) => ({ name: cssFamilyFor(faceId), url: faceFileUrl(faceId) });

/** Whether it can be written in at once: true, false when its file is broken, null when it is not here yet. */
export const fontReady = ({ name }) => asked.get(name)?.ok ?? null;
/** What is on its way, or undefined when nobody asked for it. */
export const fontComing = ({ name }) => asked.get(name)?.promise;

/**
 * Loads a font into `document.fonts` if it isn't there yet.
 *
 * @param {{name: string, url: string}} font
 * @returns {Promise<boolean>} true when it is usable.
 */
export function loadFont({ name, url }) {
  if (asked.has(name)) return asked.get(name).promise;
  const entry = { ok: null };
  // The generated family holds exactly one face, so it must describe itself as normal/400 --
  // otherwise the browser would synthesise.
  entry.promise = new FontFace(name, `url("${url}")`, { weight: '400', style: 'normal', display: 'swap' }).load().then(
    (face) => {
      document.fonts.add(face);
      return (entry.ok = true);
    },
    (error) => {
      console.warn(`[fonts] could not load ${name}:`, error.message);
      return (entry.ok = false);
    },
  );
  asked.set(name, entry);
  return entry.promise;
}

export const ensureFaceLoaded = (faceId) => loadFont(fontOfFace(faceId));

/**
 * Fetches the fonts of a list before their rows are on screen. `want` is given the rows from
 * the most wanted to the least, each time the list moves. What was wanted before and has not
 * begun is forgotten, so flinging through a thousand of them does not fetch a thousand.
 */
export function createFontQueue(fontOf) {
  const AT_ONCE = 8;
  let waiting = [];
  let busy = 0;
  function next() {
    while (busy < AT_ONCE && waiting.length) {
      const font = waiting.shift();
      if (fontComing(font)) continue;
      busy += 1;
      loadFont(font).finally(() => {
        busy -= 1;
        next();
      });
    }
  }
  return {
    want(rows) {
      waiting = rows.map(fontOf).filter((font) => font && !fontComing(font));
      next();
    },
  };
}

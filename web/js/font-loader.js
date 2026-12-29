/**
 * font-loader.js -- loads host fonts into the page on demand.
 *
 * A machine with a thousand families cannot load a thousand font files at
 * once; the page would stall for many seconds and eat hundreds of megabytes.
 * So: each face gets a generated CSS family name, and the binary is only
 * fetched when something that uses it scrolls into view.
 *
 * This module is deliberately editor-agnostic. Later stages (canvas text
 * layers, presets) use the same two calls -- `cssFamilyFor` to name a face in
 * CSS, `ensureFaceLoaded` to guarantee it is actually available.
 */

import { faceFileUrl } from './api.js';

/** faceId -> Promise<FontFace>, so a face is only ever fetched once. */
const loading = new Map();
/** faceIds that failed, so we don't retry forever on a broken file. */
const failed = new Set();

/**
 * The CSS `font-family` name for a face. Generated rather than using the real
 * family name, because (a) real names collide with fonts the browser already
 * knows and (b) it keeps one FontFace per face, which is what we want for
 * exact weight/style control instead of synthetic bolding.
 */
export function cssFamilyFor(faceId) {
  return `sc-face-${faceId}`;
}

/**
 * Loads a face into `document.fonts` if it isn't there yet.
 *
 * @param {string} faceId
 * @returns {Promise<boolean>} true when the face is usable.
 */
export function ensureFaceLoaded(faceId) {
  if (failed.has(faceId)) return Promise.resolve(false);
  if (loading.has(faceId)) return loading.get(faceId);

  const promise = (async () => {
    try {
      const face = new FontFace(cssFamilyFor(faceId), `url("${faceFileUrl(faceId)}")`, {
        // The generated family holds exactly one face, so it must describe
        // itself as normal/400 -- otherwise the browser would synthesise.
        weight: '400',
        style: 'normal',
        display: 'swap',
      });
      await face.load();
      document.fonts.add(face);
      return true;
    } catch (error) {
      failed.add(faceId);
      console.warn(`[fonts] could not load face ${faceId}:`, error.message);
      return false;
    }
  })();

  loading.set(faceId, promise);
  return promise;
}

/** True if a previous load attempt failed. Used to show a "broken" badge. */
export function faceFailed(faceId) {
  return failed.has(faceId);
}

/**
 * Loads faces as their elements scroll into view.
 *
 * @param {(element: Element, ok: boolean) => void} onLoaded
 * @returns {{observe: (el: Element, faceId: string) => void, disconnect: () => void}}
 */
export function createLazyFaceLoader(onLoaded) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target;
        observer.unobserve(element);
        const faceId = element.dataset.faceId;
        if (!faceId) continue;
        ensureFaceLoaded(faceId).then((ok) => onLoaded(element, ok));
      }
    },
    // Start a screenful early so previews are ready before they're visible.
    { rootMargin: '600px 0px' },
  );

  return {
    observe(element, faceId) {
      element.dataset.faceId = faceId;
      observer.observe(element);
    },
    disconnect: () => observer.disconnect(),
  };
}

/**
 * text-editor.js -- editing text in place, on top of the canvas.
 *
 * A real <textarea>, positioned and transformed over the layer and styled with
 * the layer's resolved style, rather than a caret drawn on the canvas.
 *
 * WHY. A canvas text editor means implementing a caret, selection, shift-arrow
 * ranges, double-click word selection, clipboard, undo inside the text, IME and
 * screen-reader support -- several weeks of work, each part of which is a known
 * source of bugs, to end up with something slightly worse than what the browser
 * already has. The browser's text editing is also the text editing the user's
 * hands already know.
 *
 * THE SEAM, stated plainly: during editing the browser wraps the text, and on
 * commit render/text-layout.js wraps it. Both use the same font, size, tracking
 * and box width, so ordinary prose breaks identically; a single word longer than
 * the box can break one character differently. The alternative is the canvas
 * caret above. See text-layout.js for the rest of that note.
 *
 * Typing is one undo step, not one per keystroke: the edit opens a store
 * transaction and commits it when the overlay closes.
 */

import { layoutText } from '../render/text-layout.js';
import { cssFamilyFor } from '../font-loader.js';

/**
 * @param {Object} options
 * @param {HTMLElement} options.container Positioned ancestor of the canvas.
 * @param {Object} options.camera
 * @param {Object} options.store
 * @param {() => Array<{handout: Object, resolved: Object}>} options.getScenes
 * @param {(patch: Object) => void} options.setInteraction
 * @param {() => void} options.requestRender
 */
export function createTextEditor({ container, camera, store, getScenes, setInteraction, requestRender }) {
  const textarea = document.createElement('textarea');
  textarea.className = 'canvas-text-editor';
  textarea.hidden = true;
  textarea.spellcheck = false;
  container.append(textarea);

  let editing = null; // { handoutId, blockId }

  function currentLayer() {
    if (!editing) return null;
    const scene = getScenes().find((entry) => entry.handout.id === editing.handoutId);
    if (!scene) return null;
    const layer = scene.resolved.layers.find((entry) => entry.id === editing.blockId);
    return layer ? { layer, handout: scene.handout } : null;
  }

  /** Puts the overlay exactly over the layer. Called on every render. */
  function reposition() {
    const found = currentLayer();
    if (!found) return;
    const { layer, handout } = found;
    const { frame, style } = layer;
    const origin = camera.worldToScreen(handout.position.x + frame.x, handout.position.y + frame.y);

    // One CSS transform does the zoom and the rotation, so the overlay is laid
    // out in page pixels -- identical numbers to the canvas path.
    textarea.style.left = `${origin.x}px`;
    textarea.style.top = `${origin.y}px`;
    textarea.style.width = `${frame.w}px`;
    textarea.style.transformOrigin = '0 0';
    // Rotation is about the box centre, to match draw-layer.js. With
    // transform-origin at the top-left that means: out to the centre, rotate,
    // scale, and back -- read right to left.
    textarea.style.transform =
      `translate(${(frame.w / 2) * camera.zoom}px, ${(frame.h / 2) * camera.zoom}px)` +
      ` rotate(${frame.rotation ?? 0}deg)` +
      ` scale(${camera.zoom})` +
      ` translate(${-frame.w / 2}px, ${-frame.h / 2}px)`;

    // Weight and style stay normal: a host face is registered as its own
    // one-face family, so asking for bold here would get a synthesised bold on
    // top of whatever the face already is (see font-loader.js).
    textarea.style.fontWeight = 'normal';
    textarea.style.fontStyle = 'normal';
    textarea.style.fontFamily = style.fontFaceId
      ? `"${cssFamilyFor(style.fontFaceId)}"`
      : style.fallbackFamily;
    textarea.style.fontSize = `${style.size}px`;
    textarea.style.lineHeight = `${style.size * style.lineHeight}px`;
    textarea.style.letterSpacing = `${style.letterSpacing ?? 0}px`;
    textarea.style.textAlign = style.align;
    textarea.style.color = style.colour;

    // Match the renderer's vertical alignment by padding the top.
    const layout = layoutText(textarea.value, style, frame.w);
    const slack = Math.max(0, frame.h - layout.height);
    const offset = style.valign === 'middle' ? slack / 2 : style.valign === 'bottom' ? slack : 0;
    textarea.style.paddingTop = `${offset}px`;
    textarea.style.height = `${Math.max(frame.h, layout.height + offset)}px`;
  }

  function start(blockId) {
    const handoutId = store.activeHandoutId;
    const scene = getScenes().find((entry) => entry.handout.id === handoutId);
    const layer = scene?.resolved.layers.find((entry) => entry.id === blockId);
    if (!layer || layer.type !== 'text' || layer.locked) return;

    if (editing) stop({ commit: true });
    editing = { handoutId, blockId };
    store.begin('edit text');
    textarea.value = layer.text ?? '';
    textarea.hidden = false;
    setInteraction({ editingBlockId: blockId });
    reposition();
    textarea.focus();
    textarea.select();
    requestRender();
  }

  function stop({ commit = true } = {}) {
    if (!editing) return;
    const { handoutId, blockId } = editing;
    editing = null;
    textarea.hidden = true;
    if (commit) store.setBlockText(handoutId, blockId, textarea.value);
    else store.rollback();
    store.commit();
    setInteraction({ editingBlockId: null });
    requestRender();
  }

  textarea.addEventListener('input', () => {
    if (!editing) return;
    // Live, so the box grows and re-wraps as you type instead of surprising you
    // on commit. Still one undo step, because of the open transaction.
    store.setBlockText(editing.handoutId, editing.blockId, textarea.value);
    reposition();
    requestRender();
  });

  textarea.addEventListener('blur', () => stop({ commit: true }));

  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      stop({ commit: false });
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      stop({ commit: true });
      return;
    }
    // Everything else belongs to the textarea: arrows, selection, clipboard and
    // undo inside the text must not be stolen by the canvas shortcuts.
    event.stopPropagation();
  });

  return {
    start,
    stop,
    reposition,
    get editingBlockId() {
      return editing?.blockId ?? null;
    },
  };
}

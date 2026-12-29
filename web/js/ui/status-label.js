/**
 * status-label.js -- a status line of FIXED width that never hides what it says
 * (decision 51).
 *
 * The save indicators are fixed-width so their text can change without moving the
 * toolbar (a shrinking "Saving…" used to re-wrap the bar and jump the canvas). The
 * price is that a long message -- "Not saving — this browser refused storage" --
 * is cut with an ellipsis. This puts the whole text in the tooltip whenever it is
 * cut, ahead of whatever tooltip the element already had, so a truncated warning
 * is one hover away rather than lost.
 */

/** @param {HTMLElement} element */
export function keepFullTextInTitle(element) {
  const base = element.title;
  const sync = () => {
    const cut = element.scrollWidth > element.clientWidth;
    element.title = cut ? (base ? `${element.textContent}\n\n${base}` : element.textContent) : base;
  };
  new MutationObserver(sync).observe(element, { childList: true, characterData: true, subtree: true });
  sync();
}

/** The name of an undo step, in the words the windows use. */
export const inWords = (label) => label.replace(/\bhandout\b/g, 'page').replace(/\bshape(s?)\b/g, 'layer$1').replace(/\bcreate variant\b/g, 'same words, new look').replace(/\bvertex\b/g, 'point').replace(/\bvertices\b/g, 'points');

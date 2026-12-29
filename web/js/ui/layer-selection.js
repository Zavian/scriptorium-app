/**
 * layer-selection.js -- what a click on a layer ROW selects, in both
 * workspaces' layer lists (2026-10-08, CLAUDE.md decision 44).
 *
 * Photoshop's rules, because that is where the habit comes from:
 *   click          just this layer
 *   Ctrl+click     add it to, or take it out of, the selection
 *   Shift+click    everything between the last clicked layer and this one
 *   Ctrl+Shift     add that range to what is already selected
 *
 * Shift used to toggle in the handout editor's list, as it does on the canvas.
 * On the canvas it still does -- a canvas has no "between" -- but in a list a
 * range is what Shift means, and it is what makes "select these eight and
 * group them" two clicks rather than eight.
 *
 * Pure: it is handed the order and the current selection and returns the next
 * one, so the two panels cannot drift into two different ideas of "range".
 *
 * @param {{order: string[], current: string[], anchor: ?string, clicked: string,
 *          event: {shiftKey: boolean, ctrlKey: boolean, metaKey: boolean}}} input
 *   `order` is the list's top-first order; `anchor` the last row clicked.
 * @returns {{ids: string[], anchor: string}}
 */
export function nextLayerSelection({ order, current, anchor, clicked, event }) {
  const add = event.ctrlKey || event.metaKey;
  const from = anchor && order.includes(anchor) ? anchor : current.at(-1);
  if (event.shiftKey && from && order.includes(from) && order.includes(clicked)) {
    const a = order.indexOf(from);
    const b = order.indexOf(clicked);
    const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
    return { ids: add ? [...new Set([...current, ...range])] : range, anchor: from };
  }
  if (add) {
    const ids = current.includes(clicked) ? current.filter((id) => id !== clicked) : [...current, clicked];
    return { ids, anchor: clicked };
  }
  return { ids: [clicked], anchor: clicked };
}

/**
 * virtual-list.js -- a scrolling list that only builds the rows you can see.
 *
 * WHY. The font panel lists 423 families, and expanding them gives 1,036 face
 * rows. Each row carries a sample rendered in a real font, a favourite toggle
 * and a class dropdown; building a thousand of those costs a visible freeze and
 * holds a thousand DOM subtrees alive for a panel showing fifteen of them.
 * Building only the visible window keeps the cost flat whatever the list length,
 * which is the whole point -- browsing four hundred fonts by feel means
 * scrolling fast, and a list that stutters cannot be browsed by feel.
 *
 * ROWS MAY DIFFER IN HEIGHT, because a family row and a face row are not the
 * same size. Offsets are a prefix-sum array built once per `setRows`, and
 * finding the first visible row is a binary search over it -- O(log n) per
 * scroll event and no per-row measurement.
 *
 * ROWS ARE KEPT, NOT REBUILT. A scroll of one row's worth adds one element and
 * removes one; the fourteen in between are left alone. Rebuilding them all
 * would restart every font sample's fade-in and close any open dropdown.
 *
 * COLUMNS. With `columns` the items stand next to each other, as cards. A line of
 * them is then what has a height, and every index still counts items.
 *
 * It knows nothing about fonts. `renderRow` is the caller's; this file only
 * does geometry.
 */

const DEFAULT_OVERSCAN = 4;
/** How many screens `onNear` looks ahead, and back. */
const AHEAD = 3;
const BACK = 1;

/**
 * @param {Object} options
 * @param {HTMLElement} options.container Gets `position:relative` and its own scrolling.
 * @param {(item: *, index: number) => HTMLElement} options.renderRow
 * @param {(item: *, index: number) => number} [options.rowHeight] Defaults to 32px.
 * @param {() => number} [options.columns] How many stand next to each other. Asked again when the
 *   container changes size. The items of one line have the height of its first.
 * @param {number} [options.overscan] Lines built beyond each edge of the viewport.
 * @param {(items: Array) => void} [options.onNear] Told on every move what is on screen and near it,
 *   the most wanted first: what is seen, then where the list is going, then where it came from.
 */
export function createVirtualList({ container, renderRow, rowHeight = () => 32, columns = () => 1, overscan = DEFAULT_OVERSCAN, onNear = null }) {
  const spacer = document.createElement('div');
  spacer.className = 'vlist-spacer';
  spacer.style.position = 'relative';
  spacer.style.width = '100%';
  container.classList.add('vlist');
  container.replaceChildren(spacer);

  let rows = [];
  let perLine = 1;
  /** offsets[i] is the top of line i; the last one is the total height. */
  let offsets = [0];
  /** index -> the element currently mounted for it. */
  const mounted = new Map();
  let frameRequested = false;
  let lastRange = { first: -1, last: -1 };
  let lastTop = 0;
  let down = true;

  function measure() {
    perLine = Math.max(1, columns());
    offsets = [0];
    for (let index = 0; index < rows.length; index += perLine) {
      offsets.push(offsets.at(-1) + Math.max(1, rowHeight(rows[index], index)));
    }
    spacer.style.height = `${offsets.at(-1)}px`;
  }

  const lineOf = (index) => Math.floor(index / perLine);
  const lastOf = (line) => Math.min(rows.length, (line + 1) * perLine) - 1;

  /** Last line whose top is <= y. Binary search over the prefix sums. */
  function lineAtOffset(y) {
    let low = 0;
    let high = offsets.length - 2;
    let best = 0;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (offsets[mid] <= y) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return best;
  }

  function visibleRange() {
    if (rows.length === 0) return { first: 0, last: -1 };
    const top = container.scrollTop;
    const height = container.clientHeight || 1;
    const first = Math.max(0, lineAtOffset(top) - overscan) * perLine;
    const last = lastOf(lineAtOffset(top + height) + overscan);
    return { first, last };
  }

  function tellNear() {
    if (!onNear || rows.length === 0) return;
    const top = container.scrollTop;
    if (top !== lastTop) down = top > lastTop;
    lastTop = top;
    const first = lineAtOffset(top) * perLine;
    const last = lastOf(lineAtOffset(top + (container.clientHeight || 1)));
    const screen = last - first + 1;
    const below = rows.slice(last + 1, last + 1 + screen * (down ? AHEAD : BACK));
    const above = rows.slice(Math.max(0, first - screen * (down ? BACK : AHEAD)), first).reverse();
    onNear([...rows.slice(first, last + 1), ...(down ? [...below, ...above] : [...above, ...below])]);
  }

  function mount(index) {
    const element = renderRow(rows[index], index);
    const line = lineOf(index);
    const column = index % perLine;
    element.style.position = 'absolute';
    element.style.top = `${offsets[line]}px`;
    element.style.left = `${(column / perLine) * 100}%`;
    element.style.right = `${((perLine - 1 - column) / perLine) * 100}%`;
    element.style.height = `${offsets[line + 1] - offsets[line]}px`;
    element.dataset.index = String(index);
    spacer.append(element);
    mounted.set(index, element);
  }

  function paint() {
    frameRequested = false;
    // Before the rows are made, so each finds its font already on the way.
    tellNear();
    const { first, last } = visibleRange();
    for (const [index, element] of mounted) {
      if (index < first || index > last) {
        element.remove();
        mounted.delete(index);
      }
    }
    for (let index = first; index <= last; index += 1) {
      if (!mounted.has(index)) mount(index);
    }
    lastRange = { first, last };
  }

  function requestPaint() {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(paint);
  }

  container.addEventListener('scroll', requestPaint, { passive: true });
  const resizeObserver = new ResizeObserver(() => {
    if (Math.max(1, columns()) === perLine) return requestPaint();
    // Another number next to each other: what was at the top stays there.
    const top = lineAtOffset(container.scrollTop) * perLine;
    unmount();
    measure();
    container.scrollTop = offsets[lineOf(top)] ?? 0;
    paint();
  });
  resizeObserver.observe(container);

  function unmount() {
    for (const element of mounted.values()) element.remove();
    mounted.clear();
    lastRange = { first: -1, last: -1 };
  }

  return {
    /** Replaces the contents. Every mounted row is discarded: indices moved. */
    setRows(nextRows) {
      rows = nextRows;
      unmount();
      measure();
      paint();
    },

    /** Rebuilds the visible rows in place -- after a state change, not a scroll. */
    refresh() {
      for (const element of mounted.values()) element.remove();
      mounted.clear();
      paint();
    },

    /** Rebuilds one row, if it happens to be on screen. */
    invalidate(index) {
      const element = mounted.get(index);
      if (!element) return;
      element.remove();
      mounted.delete(index);
      mount(index);
    },

    /**
     * Brings a row into view.
     *
     * `nearest` is the default because it is what arrow-key browsing wants: a
     * highlight moving down one row should scroll by one row, not jump the list
     * so the row lands in the middle. `centre` is for jumps (a search result).
     *
     * @param {number} index
     * @param {{align?: 'nearest'|'centre'}} [options]
     */
    scrollToIndex(index, { align = 'nearest' } = {}) {
      if (index < 0 || index >= rows.length) return;
      const top = offsets[lineOf(index)];
      const bottom = offsets[lineOf(index) + 1];
      const viewTop = container.scrollTop;
      const viewBottom = viewTop + container.clientHeight;

      if (align === 'centre') {
        container.scrollTop = top - (container.clientHeight - (bottom - top)) / 2;
      } else if (top < viewTop) {
        container.scrollTop = top;
      } else if (bottom > viewBottom) {
        container.scrollTop = bottom - container.clientHeight;
      } else {
        return; // already visible; scrolling anyway would fight the user's wheel
      }
      paint();
    },

    /** The element for a row, when it is mounted. Used to focus or measure one. */
    elementAt(index) {
      return mounted.get(index) ?? null;
    },

    get length() {
      return rows.length;
    },

    /** How many stand next to each other now. */
    get columns() {
      return perLine;
    },

    /** For tests: which rows actually exist in the DOM right now. */
    get mountedRange() {
      return { ...lastRange, count: mounted.size };
    },

    destroy() {
      resizeObserver.disconnect();
      container.removeEventListener('scroll', requestPaint);
      mounted.clear();
      spacer.remove();
    },
  };
}

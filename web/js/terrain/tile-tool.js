/**
 * tile-tool.js -- "Size by tiles": says how large the tiles on the map are, so that the model
 * gets the size at which one of them is a square of the table in TTS. It looks for them itself
 * and draws what it found over the map; dragging over a few tiles puts it right.
 *
 * Nothing about the map or the model changes here. The size is only for TTS, which makes the whole
 * model larger or smaller, so it looks as it does in the app.
 */

import { el } from '../ui/dom.js';
import { numberBox } from '../ui/number-box.js';
import { apart, between, box, button, choice, createSync, note, setText } from '../ui/parts.js';
import { darkLines, findTiles, lookScale, scaled, tilesBetween } from './tiles.js';

/** Under this the picture hardly repeats, and what was found is a guess. */
const SURE = 0.12;
const UNIT = Object.freeze({ min: 0.1, max: 20 });
const MOST = 60;
const ACCENT = '#b9e05a';
const DARK = 'rgba(10, 11, 15, 0.7)';

const round = (value) => Math.round(value * 10) / 10;
/** How many tiles a map is, for a sentence. */
export const mapInTiles = ({ size }, { width, height }) => `${round(width / size)} by ${round(height / size)} tiles`;

/**
 * @param {Object} options.view Where the map is on the screen.
 * @param {() => {tiles: ?Object, tileUnit: ?number}} options.read What is set. A `tileUnit` of
 *   null is the size of the grid on the table.
 * @param {(patch: Object) => void} options.write
 * @param {() => void} options.onChange The map has to be drawn again.
 * @param {(open: boolean) => void} options.onOpen
 */
export function createTileTool({ host, view, getSource, read, write, onChange, onOpen }) {
  let open = false;
  /** The grid that is on the map now, in map pixels. */
  let grid = null;
  let sure = 0;
  /** The last drag over some tiles: `from` and `to` in map pixels, and how many there are. */
  let drawn = null;
  let dragging = false;
  let looking = false;
  let known = null;
  const { watch, update } = createSync();

  /** The lines of this map, which take a moment to find and stay the same. */
  function linesOf(source) {
    if (known?.source === source) return known;
    const by = lookScale(source.width, source.height);
    const small = new OffscreenCanvas(Math.round(source.width / by), Math.round(source.height / by));
    const ctx = small.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, 0, 0, small.width, small.height);
    known = { source, by, lines: darkLines(ctx.getImageData(0, 0, small.width, small.height)) };
    return known;
  }

  function look() {
    looking = true;
    drawn = null;
    changed();
    // So that it says so first.
    setTimeout(() => {
      looking = false;
      if (!open) return;
      const { lines, by } = linesOf(getSource());
      const found = findTiles(lines);
      grid = found && scaled(found, by);
      sure = found?.sure ?? 0;
      changed();
    }, 40);
  }

  function fromDrag(count = null) {
    const { lines, by } = linesOf(getSource());
    const small = (p) => ({ x: p.x / by, y: p.y / by });
    const { across, down, ...found } = tilesBetween(lines, small(drawn.from), small(drawn.to), count);
    grid = scaled(found, by);
    Object.assign(drawn, { across, down });
  }

  function changed() {
    update();
    onChange();
  }

  function says() {
    if (looking) return 'Looking for the tiles…';
    if (dragging) return 'To the corner across. The further, the more exact.';
    if (drawn) return 'Do the lines fall on the tiles? If not, put the right numbers below.';
    if (!grid) return 'No tiles found. Drag over a few of them, from one corner to the corner across.';
    if (sure === null) return 'This is what it is set to. Drag over a few tiles to change it.';
    return `${sure > SURE ? 'Found them. Do the lines fall on the tiles?' : 'This is a guess. Do the lines fall on the tiles?'} If not, drag over a few tiles, from one corner to the corner across.`;
  }

  const about = note('', { id: 'tiles-says', role: 'status' });
  watch(() => setText(about, says()));
  const count = (key, label) => between(label, numberBox({ class: 'box', id: `tiles-${key}`, 'aria-label': label, min: 0, max: MOST, step: 1, read: () => drawn?.[key] ?? 0, write: (value) => {
    const next = { across: drawn.across, down: drawn.down, [key]: Math.round(value) };
    if (!(next.across || next.down)) return;
    fromDrag(next);
    changed();
  } }).box);
  const counts = el('div', { class: 'block' }, count('across', 'Across'), count('down', 'Down'));
  watch(() => {
    counts.hidden = !drawn || dragging;
    for (const key of ['across', 'down']) {
      const node = counts.querySelector(`#tiles-${key}`);
      if (document.activeElement !== node) node.value = String(drawn?.[key] ?? 0);
    }
  });
  const unit = numberBox({ class: 'box', id: 'tiles-unit', 'aria-label': 'One tile in TTS', min: UNIT.min, max: UNIT.max, step: 0.1, read: () => read().tileUnit ?? 1, write: (tileUnit) => {
    write({ tileUnit });
    update();
  } });
  const own = between('How wide', unit.box);
  watch(() => {
    own.hidden = read().tileUnit === null;
    unit.update();
  });
  const total = note('', { id: 'tiles-total' });
  watch(() => {
    const { tileUnit } = read();
    const wide = grid && getSource() ? getSource().width / grid.size : 0;
    total.hidden = !wide;
    if (wide) total.textContent = `The map is ${mapInTiles(grid, getSource())}${tileUnit ? `, so ${round(wide * tileUnit)} wide in TTS` : ''}.`;
  });
  const use = button({ id: 'tiles-use', text: 'Use this size', main: true, onClick: () => {
    write({ tiles: { size: grid.size, angle: grid.angle, x: grid.x, y: grid.y } });
    close();
  } });
  const again = button({ id: 'tiles-find', text: 'Find them again', onClick: look });
  const none = button({ id: 'tiles-none', text: 'Stop sizing by tiles', title: 'It keeps the size you give it on the table', onClick: () => {
    write({ tiles: null });
    close();
  } });
  watch(() => {
    use.disabled = !grid || looking || dragging;
    again.hidden = !drawn && sure !== null;
    none.hidden = !read().tiles;
  });
  const element = box({ place: 'panel', id: 'tiles-panel', title: 'Size by tiles', about, onClose: close, inside: [
    counts,
    choice({ watch, label: 'Tile in TTS', id: 'tiles-as', title: 'As the grid: a square of the grid on your table, which is looked up when you send it', items: [['table', 'As the grid'], ['own', 'My own size']], read: () => (read().tileUnit === null ? 'table' : 'own'), write: (as) => {
      write({ tileUnit: as === 'table' ? null : 1 });
      update();
    } }),
    own, total,
    apart(el('div', { class: 'block' }, use, again, none)),
  ] });
  element.hidden = true;
  element.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') close();
  });
  host.append(element);

  function close() {
    if (!open) return;
    open = dragging = looking = false;
    drawn = null;
    element.hidden = true;
    onOpen(false);
    onChange();
  }

  /** A line across the whole map: where `along` times the direction from `from` is on it. */
  function across(from, dir, { width, height }) {
    let [low, high] = [-Infinity, Infinity];
    for (const [at, by, end] of [[from.x, dir.x, width], [from.y, dir.y, height]]) {
      if (Math.abs(by) < 1e-9) {
        if (at < 0 || at > end) return null;
        continue;
      }
      const [a, b] = [-at / by, (end - at) / by];
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }
    return high > low ? [low, high].map((far) => ({ x: from.x + dir.x * far, y: from.y + dir.y * far })) : null;
  }

  return {
    get isOpen() {
      return open;
    },
    open() {
      if (open || !getSource()) return;
      open = true;
      grid = read().tiles;
      sure = null;
      element.hidden = false;
      onOpen(true);
      if (grid) changed();
      else look();
    },
    close,
    /** @returns {boolean} Whether there was a drag to let go of. */
    stop() {
      const was = dragging;
      if (was) {
        dragging = false;
        drawn = null;
        changed();
      }
      return was;
    },
    press({ x, y }) {
      if (looking) return;
      drawn = { from: { x, y }, to: { x, y }, across: 0, down: 0 };
      dragging = true;
      changed();
    },
    move({ x, y }) {
      if (!dragging) return;
      drawn.to = { x, y };
      if (Math.hypot(x - drawn.from.x, y - drawn.from.y) > 8 * view.scale()) fromDrag();
      changed();
    },
    release() {
      if (!dragging) return;
      dragging = false;
      if (!drawn.across && !drawn.down) drawn = null;
      changed();
    },
    draw(ctx) {
      const source = getSource();
      if (!grid || looking) return;
      const [cos, sin] = [Math.cos(grid.angle), Math.sin(grid.angle)];
      const many = Math.ceil(Math.hypot(source.width, source.height) / grid.size) + Math.ceil(Math.hypot(grid.x, grid.y) / grid.size) + 1;
      const path = (points) => {
        const [a, b] = points.map(({ x, y }) => view.project(x, y, 0));
        if (!a || !b) return;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      };
      // Tiles of a few pixels would only be a green haze.
      if (grid.size / view.scale() > 4) {
        ctx.beginPath();
        for (let n = -many; n <= many; n += 1) {
          for (const [step, dir] of [[{ x: cos, y: sin }, { x: -sin, y: cos }], [{ x: -sin, y: cos }, { x: cos, y: sin }]]) {
            const line = across({ x: grid.x + step.x * n * grid.size, y: grid.y + step.y * n * grid.size }, dir, source);
            if (line) path(line);
          }
        }
        for (const [width, colour] of [[3, DARK], [1.2, ACCENT]]) Object.assign(ctx, { lineWidth: width, strokeStyle: colour }) && ctx.stroke();
      }
      if (!drawn) return;
      const { from, to } = drawn;
      const wide = (to.x - from.x) * cos + (to.y - from.y) * sin;
      const corners = [from, { x: from.x + cos * wide, y: from.y + sin * wide }, to, { x: to.x - cos * wide, y: to.y - sin * wide }].map(({ x, y }) => view.project(x, y, 0));
      if (corners.some((at) => !at)) return;
      ctx.beginPath();
      corners.forEach((at, i) => ctx[i ? 'lineTo' : 'moveTo'](at.x, at.y));
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();
      for (const [width, colour] of [[5, DARK], [2.5, '#fff']]) Object.assign(ctx, { lineWidth: width, strokeStyle: colour }) && ctx.stroke();
    },
  };
}

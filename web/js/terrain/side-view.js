/**
 * side-view.js -- the map from the side, along the foot of the window: every outline at its
 * own height, to drag up or down. What is nearer covers what is further, as it would look,
 * and painted ground stands behind all of it.
 */

import { contains } from '../diorama/model/terraces.js';
import { el } from '../ui/dom.js';
import { button } from '../ui/parts.js';
import { MAX_HEIGHT } from './field.js';

/** Which way is left to right, and which way is nearer, seen from each side. */
const FROM = {
  south: { name: 'From the south', across: (p) => p.x, near: (p) => p.y, wide: (map) => map.width },
  north: { name: 'From the north', across: (p, map) => map.width - p.x, near: (p) => -p.y, wide: (map) => map.width },
  east: { name: 'From the east', across: (p, map) => map.height - p.y, near: (p) => p.x, wide: (map) => map.height },
  west: { name: 'From the west', across: (p) => p.y, near: (p) => -p.x, wide: (map) => map.height },
};
export const SIDE_NAMES = Object.keys(FROM);
const LEFT = 46;
const RIGHT = 24;
const FOOT = 20;
const HEAD = 16;
const FONT = "'Bricolage Grotesque', 'Segoe UI', sans-serif";

export function createSideView({ host, getField, state, change, select, selected, setHeight, settled, nameOf, onClose }) {
  const canvas = el('canvas', { 'aria-label': 'The map from the side. Drag anything up or down.' });
  const from = el('select', { id: 'side-from', 'aria-label': 'Seen from', on: { change: () => change({ sideFrom: from.value }) } }, Object.entries(FROM).map(([value, { name }]) => el('option', { value, text: name })));
  const node = el('section', { class: 'floating side-view', id: 'side-view', 'aria-label': 'Side view', hidden: true },
    el('div', { class: 'side-top' }, el('h2', { text: 'Side view' }), el('span', { class: 'note', text: 'Drag anything up or down to set its height' }), from, button({ text: 'Close', id: 'side-close', onClick: onClose })),
    canvas);
  host.append(node);

  let drag = null;
  let hot = null;
  let places = [];
  let colours = null;

  /** How high an area stands at each place across it. Kept for as long as it stays as it is. */
  const outlines = new WeakMap();
  function outlineOf(area, field) {
    const kept = outlines.get(area);
    if (kept?.from === state.sideFrom) return kept.line;
    const { box, mask, lift, wall, merlon } = area;
    const width = box.right - box.left + 1;
    const flat = state.sideFrom === 'south' || state.sideFrom === 'north';
    const tops = new Float32Array(flat ? width : box.bottom - box.top + 1).fill(-1);
    for (let i = 0; i < mask.length; i += 1) {
      if (mask[i] < 0.5) continue;
      const at = flat ? i % width : Math.floor(i / width);
      const top = (wall ? (wall.cover[i] >= 0.5 ? wall.value[i] / wall.cover[i] - area.height : 0) : lift ? lift[i] : 0) + (merlon?.[i] ? merlon[i] * area.crown.height : 0);
      if (top > tops[at]) tops[at] = top;
    }
    const line = [];
    const map = field.map;
    tops.forEach((top, at) => {
      if (top < 0) return;
      const place = (flat ? box.left : box.top) + at;
      const p = flat ? { x: (place / (field.cols - 1)) * map.width, y: 0 } : { x: 0, y: (place / (field.rows - 1)) * map.height };
      line.push([FROM[state.sideFrom].across(p, map), top]);
    });
    line.sort((a, b) => a[0] - b[0]);
    outlines.set(area, { from: state.sideFrom, line });
    return line;
  }

  /** The ground's own outline, painting included, at most one place to a pixel. */
  function groundLine(field) {
    const flat = state.sideFrom === 'south' || state.sideFrom === 'north';
    const count = flat ? field.cols : field.rows;
    const tops = new Float32Array(count);
    for (let row = 0; row < field.rows; row += 1) {
      for (let col = 0; col < field.cols; col += 1) {
        const at = flat ? col : row;
        const height = field.heights[row * field.cols + col];
        if (height > tops[at]) tops[at] = height;
      }
    }
    return state.sideFrom === 'north' || state.sideFrom === 'east' ? tops.reverse() : tops;
  }

  function draw() {
    const field = getField();
    if (node.hidden || !field) return;
    from.value = state.sideFrom;
    const ratio = window.devicePixelRatio || 1;
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    if (!width) return;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) Object.assign(canvas, { width: Math.round(width * ratio), height: Math.round(height * ratio) });
    const style = getComputedStyle(node);
    colours ??= Object.fromEntries(['hi', 'on', 'edge', 'dim', 'tile', 'tile-up', 'i-l', 'i-g'].map((name) => [name, style.getPropertyValue(`--${name}`).trim()]));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const view = FROM[state.sideFrom];
    const tallest = drag?.tallest ?? Math.min(MAX_HEIGHT, Math.max(4, Math.ceil(field.tallest() + 0.4)));
    const X = (at) => LEFT + (at / view.wide(field.map)) * (width - LEFT - RIGHT);
    const unit = (height - FOOT - HEAD) / tallest;
    const Y = (at) => height - FOOT - at * unit;

    ctx.font = `700 13px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    const every = tallest > 6 ? 2 : 1;
    for (let at = 0; at <= tallest; at += every) {
      ctx.strokeStyle = at ? colours['tile-up'] : colours['i-g'];
      ctx.lineWidth = at ? 1 : 2;
      ctx.beginPath();
      ctx.moveTo(LEFT, Y(at));
      ctx.lineTo(width - RIGHT, Y(at));
      ctx.stroke();
      ctx.fillStyle = colours.dim;
      ctx.fillText(String(at), LEFT - 12, Y(at));
    }

    const ground = groundLine(field);
    ctx.beginPath();
    ctx.moveTo(LEFT, Y(0));
    ground.forEach((top, i) => ctx.lineTo(LEFT + (i / (ground.length - 1)) * (width - LEFT - RIGHT), Y(top)));
    ctx.lineTo(width - RIGHT, Y(0));
    ctx.closePath();
    ctx.fillStyle = '#4c7a5b';
    ctx.fill();

    const chosen = selected();
    const areas = field.areas;
    const baseOf = (area) => {
      let base = 0;
      for (const under of areas) {
        if (under === area) break;
        if (under.height < area.height && under.height > base && contains({ points: under.rings[0] }, { points: area.rings[0].slice(0, 1) })) base = under.height;
      }
      return base;
    };
    places = areas
      .map((area) => ({ area, line: outlineOf(area, field), near: Math.max(...area.rings[0].map(view.near)), base: baseOf(area) }))
      .filter(({ line }) => line.length > 1)
      // The selected one last, in front of all of it, so it can be seen and dragged.
      .sort((a, b) => (a.area === chosen) - (b.area === chosen) || a.near - b.near)
      .map((place) => {
        const path = new Path2D();
        const { area, line, base } = place;
        path.moveTo(X(line[0][0]), Y(base));
        line.forEach(([at, top], i) => {
          // A merlon and a step go straight up.
          if (i && Math.abs(top - line[i - 1][1]) > 0.15) path.lineTo(X(at), Y(area.height + line[i - 1][1]));
          path.lineTo(X(at), Y(area.height + top));
        });
        path.lineTo(X(line.at(-1)[0]), Y(base));
        path.closePath();
        const [left, right] = [X(line[0][0]), X(line.at(-1)[0])];
        const mine = area === chosen;
        ctx.globalAlpha = mine ? 0.88 : 1;
        ctx.fillStyle = mine ? colours.hi : area.id === hot ? '#ffffff' : area.form === 'hip' || area.form === 'gable' ? '#6f8a7c' : base > 0 || area.height > 1.2 ? colours['i-l'] : '#93a99d';
        ctx.fill(path);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colours.edge;
        ctx.lineWidth = mine ? 2.5 : 1.5;
        ctx.lineJoin = 'round';
        ctx.stroke(path);
        const name = nameOf(area);
        ctx.textAlign = 'center';
        ctx.font = `700 13px ${FONT}`;
        if (!mine && right - left > ctx.measureText(name).width + 16 && Y(base) - Y(area.height) > 15) {
          ctx.fillStyle = colours.on;
          ctx.fillText(name, (left + right) / 2, (Y(base) + Y(area.height)) / 2);
        }
        return { ...place, path, left, right };
      });
    const mine = places.at(-1)?.area === chosen ? places.at(-1) : null;
    if (mine) drawGrip(ctx, Math.min(width - RIGHT - 30, Math.max(LEFT + 30, (mine.left + mine.right) / 2)), Y(chosen.height), width, chosen.height);
  }

  function drawGrip(ctx, x, y, width, height) {
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = colours.hi;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(LEFT, y);
    ctx.lineTo(width - RIGHT, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const [style, thick] of [[colours.edge, 7], ['#ffffff', 3]]) {
      ctx.strokeStyle = style;
      ctx.lineWidth = thick;
      ctx.beginPath();
      for (const way of [-1, 1]) {
        ctx.moveTo(x - 6, y + way * 21);
        ctx.lineTo(x, y + way * 27);
        ctx.lineTo(x + 6, y + way * 21);
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.roundRect(x - 25, y - 15, 50, 30, 15);
    ctx.fillStyle = colours.edge;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = `800 16px ${FONT}`;
    ctx.fillText(String(Number(height.toFixed(1))), x, y + 1);
  }

  /** The one in front under the pointer. The selected one also takes its grip. */
  function under(event) {
    const box = canvas.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    const ratio = window.devicePixelRatio || 1;
    const ctx = canvas.getContext('2d');
    const chosen = places.at(-1);
    if (chosen && chosen.area === selected() && x > chosen.left - 8 && x < chosen.right + 8) {
      const top = canvas.clientHeight - FOOT - chosen.area.height * unitNow();
      if (Math.abs(y - top) < 30 && Math.abs(x - (chosen.left + chosen.right) / 2) < 30) return chosen.area;
    }
    // Paths are measured in the pixels of the screen itself.
    return places.findLast(({ path }) => ctx.isPointInPath(path, x * ratio, y * ratio))?.area ?? null;
  }
  const unitNow = () => (canvas.clientHeight - FOOT - HEAD) / (drag?.tallest ?? Math.min(MAX_HEIGHT, Math.max(4, Math.ceil(getField().tallest() + 0.4))));

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const area = under(event);
    select(area?.id ?? null);
    if (!area) return;
    canvas.setPointerCapture(event.pointerId);
    // The scale holds still while something is dragged.
    drag = { id: area.id, from: event.clientY, height: area.height, tallest: Math.min(MAX_HEIGHT, Math.max(4, Math.ceil(getField().tallest() + 0.4))), key: {} };
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!drag) {
      const now = under(event)?.id ?? null;
      canvas.style.cursor = now ? 'ns-resize' : 'default';
      if (now !== hot) {
        hot = now;
        draw();
      }
      return;
    }
    const height = Math.min(MAX_HEIGHT, Math.max(0, Math.round((drag.height + (drag.from - event.clientY) / unitNow()) * 10) / 10));
    if (height !== getField().area(drag.id)?.height) setHeight(drag.id, height, drag.key);
  });
  const release = () => {
    if (!drag) return;
    drag = null;
    settled();
    draw();
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => {
    hot = null;
    draw();
  });
  new ResizeObserver(draw).observe(canvas);

  return {
    element: node,
    draw,
    show(on) {
      node.hidden = !on;
      document.body.classList.toggle('has-side', on);
      draw();
    },
  };
}

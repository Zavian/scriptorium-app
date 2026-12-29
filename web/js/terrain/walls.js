/**
 * walls.js -- one even colour for each cliff (CLAUDE.md decision 64).
 *
 * A cliff takes the colour of what it holds up: the map just inside its top edge, averaged
 * all the way round. A blur of the map near a wall brought in the grass at its foot, and a
 * colour for each place along the edge ran down it like a curtain. One that was chosen in
 * the panel wins over all of that.
 *
 * ONE ANSWER FOR THE SCREEN AND THE FILE, as with the rock (decision 63): the view and the
 * model both read the picture made here. It has every second point of the grid, because it is
 * made again and again while painting.
 */

import { tintIn } from './rock.js';
import { MERLON } from './field.js';

/** Ground that climbs more than this from one place to the next is a cliff's face, in units of height. */
const STEEP = 0.2;
/** How far in from the edge the colour is taken, in places. */
const RIM = 6;
/** Fewer places than this are part of a cliff's face, not of anything on top of one. */
const LEAST = 10;
/** The fourth byte of a colour that was chosen, and of one that was worked out. */
export const CHOSEN = 128;
const FOUND = 255;

/** The map with one pixel to each place. */
const arts = new WeakMap();
function artOf(source, cols, rows) {
  if (!arts.has(source)) {
    const canvas = document.createElement('canvas');
    Object.assign(canvas, { width: cols, height: rows });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, 0, 0, cols, rows);
    arts.set(source, ctx.getImageData(0, 0, cols, rows).data);
  }
  return arts.get(source);
}

/** `{cols, rows, data}`: the colour of a cliff whose top is there, clear where there is none. */
export function wallColours(field, source) {
  const [cols, rows] = [Math.ceil(field.cols / 2), Math.ceil(field.rows / 2)];
  const total = cols * rows;
  const data = new Uint8Array(total * 4);
  const [kinds, heights, roofs] = [new Uint8Array(total), new Float32Array(total), new Uint8Array(total)];
  for (let i = 0; i < total; i += 1) {
    const from = Math.floor(i / cols) * 2 * field.cols + (i % cols) * 2;
    kinds[i] = field.kinds[from];
    heights[i] = field.heights[from];
    roofs[i] = field.roofs[from];
    // Merlons are part of the wall under them, or each would colour its own strip of it.
    if (roofs[i] >= MERLON) heights[i] -= (roofs[i] - MERLON) / 10;
  }
  const art = artOf(source, cols, rows);
  const chosen = field.tints.map((tint) => tint && [1, 3, 5].map((at) => parseInt(tint.slice(at, at + 2), 16)));
  /** The places beside one, written into `beside`. */
  const beside = [0, 0, 0, 0];
  const look = (i) => {
    const col = i % cols;
    let n = 0;
    if (col > 0) beside[n++] = i - 1;
    if (col < cols - 1) beside[n++] = i + 1;
    if (i >= cols) beside[n++] = i - cols;
    if (i < total - cols) beside[n++] = i + cols;
    return n;
  };

  // What has been looked at: 1 is level ground still to do, 2 is done, 3 is a face.
  const state = new Uint8Array(total);
  const faces = [];
  for (let i = 0; i < total; i += 1) {
    const colour = chosen[tintIn(kinds[i])];
    if (colour) {
      data.set(colour, i * 4);
      data[i * 4 + 3] = CHOSEN;
      continue;
    }
    state[i] = 1;
    for (let n = look(i) - 1; n >= 0; n -= 1) if (!(roofs[i] === 1 && roofs[beside[n]] === 1) && Math.abs(heights[beside[n]] - heights[i]) > STEEP) state[i] = 3;
    if (state[i] === 3) faces.push(i);
  }

  const queue = new Int32Array(total);
  const inwards = new Uint8Array(total);
  for (let start = 0; start < total; start += 1) {
    if (state[start] !== 1) continue;
    // Everything of one kind that can be walked to without climbing a face.
    let end = 1;
    queue[0] = start;
    state[start] = 2;
    let ring = [];
    for (let head = 0; head < end; head += 1) {
      const i = queue[head];
      let edge = false;
      for (let n = look(i) - 1; n >= 0; n -= 1) {
        const j = beside[n];
        if (state[j] === 1 && kinds[j] === kinds[i]) {
          state[j] = 2;
          queue[end] = j;
          end += 1;
        } else if (heights[j] < heights[i] && (state[j] !== 2 || kinds[j] !== kinds[i])) edge = true;
      }
      if (edge) {
        ring.push(i);
        inwards[i] = 1;
      }
    }
    if (end < LEAST) {
      for (let head = 0; head < end; head += 1) faces.push(queue[head]);
      continue;
    }
    // Then inwards from the faces that go down from it.
    const sum = [0, 0, 0, 0];
    const add = (i) => {
      for (let c = 0; c < 3; c += 1) sum[c] += art[i * 4 + c];
      sum[3] += 1;
    };
    for (let step = 2; step <= RIM && ring.length; step += 1) {
      const next = [];
      for (const i of ring) {
        for (let n = look(i) - 1; n >= 0; n -= 1) {
          const j = beside[n];
          if (inwards[j] || state[j] !== 2 || kinds[j] !== kinds[i]) continue;
          inwards[j] = step;
          next.push(j);
          add(j);
        }
      }
      ring = next;
    }
    if (!sum[3]) for (let head = 0; head < end; head += 1) add(queue[head]);
    const colour = [0, 1, 2].map((c) => Math.round(sum[c] / sum[3]));
    for (let head = 0; head < end; head += 1) {
      data.set(colour, queue[head] * 4);
      data[queue[head] * 4 + 3] = FOUND;
    }
  }

  // Faces from the top down, so there is always a colour above to take.
  faces.sort((a, b) => heights[b] - heights[a]);
  for (const i of faces) {
    let best = -1;
    for (let n = look(i) - 1; n >= 0; n -= 1) {
      const j = beside[n];
      if (data[j * 4 + 3] === FOUND && heights[j] >= heights[i] && (best < 0 || heights[j] > heights[best])) best = j;
    }
    if (best >= 0) data.copyWithin(i * 4, best * 4, best * 4 + 4);
  }
  return { cols, rows, data };
}

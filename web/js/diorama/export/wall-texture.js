/**
 * wall-texture.js -- the picture on the model's cliffs and walls (CLAUDE.md
 * decision 59).
 *
 * The map is painted from above, so a cliff has no picture of its own: stretched down
 * a wall, its edge pixels become the streaks TTS tokens have. Here every wall gets its
 * own strip instead, in the map's colour at that spot with rock or stone drawn over it.
 *
 * STRIPS, NOT A REPEATING TILE, so each wall can take its colour from the map beside
 * it, and the file needs nothing but an ordinary picture. All the walls share one
 * image: rows as tall as a layer, filled left to right.
 */

const WIDTH = 2048;
const ROW = 64;
/** Spare pixels round a strip, so its neighbour never shows at the seam. */
const GUARD = 2;
const MAX_ROWS = Math.floor(2048 / (ROW + GUARD * 2));
/** Sharpest a wall is drawn, in pixels along it per unit. */
const SHARPEST = 64;
/** The map is shrunk to this before a colour is read, which is what evens it out. */
const COLOUR_MAP = 256;

/**
 * @param {Array<Object>} walls From `buildModelMesh`.
 * @returns {{canvas: ?HTMLCanvasElement, placed: Array<Object>}} `placed` is for `addWalls`.
 */
export function paintWalls(walls, { source, unit }) {
  if (walls.length === 0) return { canvas: null, placed: [] };
  const { pieces, rows, density } = pack(walls, unit);
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = 2 ** Math.ceil(Math.log2(rows * (ROW + GUARD * 2)));
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  const colourAt = mapColours(source);
  for (const piece of pieces) paintPiece(image, piece, { unit, density, colourAt });
  ctx.putImageData(image, 0, 0);

  const placed = pieces.map(({ wall, a, b, x, width, row }) => {
    const y = row * (ROW + GUARD * 2) + GUARD;
    return { wall, a, b, u0: x / WIDTH, u1: (x + width) / WIDTH, v0: (y + 0.5) / canvas.height, v1: (y + ROW - 0.5) / canvas.height };
  });
  return { canvas, placed };
}

/** Where each wall goes; long ones are cut at the end of a row. Less sharp until they all fit. */
function pack(walls, unit) {
  const total = walls.reduce((sum, { a, b }) => sum + Math.hypot(b.x - a.x, b.y - a.y) * unit, 0);
  for (let density = Math.min(SHARPEST, (MAX_ROWS * WIDTH) / total); ; density *= 0.85) {
    const pieces = [];
    let row = 0;
    let x = GUARD;
    for (const wall of walls) {
      const { a, b } = wall;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const parts = Math.ceil((length * unit * density) / (WIDTH - GUARD * 2));
      const width = (length * unit * density) / parts;
      for (let part = 0; part < parts; part += 1) {
        if (x + width + GUARD > WIDTH) {
          row += 1;
          x = GUARD;
        }
        const at = (t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
        pieces.push({ wall, a: at(part / parts), b: at((part + 1) / parts), along: wall.along + (length * part) / parts, x, width, row });
        x += width + GUARD * 2;
      }
    }
    if (row < MAX_ROWS) return { pieces, rows: row + 1, density };
  }
}

function paintPiece(image, { wall, a, b, along, x, width, row }, { unit, density, colourAt }) {
  const { data } = image;
  const top = row * (ROW + GUARD * 2);
  const pattern = PATTERNS[wall.side] ?? PATTERNS.plain;
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  // Read just inside the layer: on the line itself it would be half the neighbour.
  const [nx, ny] = [-(b.y - a.y) / length, (b.x - a.x) / length];
  const fixed = wall.colour ? [1, 3, 5].map((i) => parseInt(wall.colour.slice(i, i + 2), 16)) : null;
  const from = Math.max(0, Math.floor(x - GUARD));
  const to = Math.min(image.width, Math.ceil(x + width + GUARD));
  for (let px = from; px < to; px += 1) {
    const t = Math.min(1, Math.max(0, (px + 0.5 - x) / width));
    let colour = fixed;
    if (!colour) {
      const art = colourAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, nx, ny);
      const grey = art[0] * 0.3 + art[1] * 0.59 + art[2] * 0.11;
      colour = art.map((value) => value + (grey - value) * (GREYER[wall.side] ?? 0));
    }
    const s = along * unit + (px + 0.5 - x) / density;
    for (let py = 0; py < ROW + GUARD * 2; py += 1) {
      const up = Math.min(1, Math.max(0, 1 - (py - GUARD + 0.5) / ROW));
      // A little darker towards the foot, as if the ground were in the way of the light.
      const light = pattern(s, up * wall.height, wall.height) * (0.72 + 0.28 * up);
      const i = ((top + py) * image.width + px) * 4;
      for (let c = 0; c < 3; c += 1) data[i + c] = Math.min(255, colour[c] * light);
    }
  }
}

/** How much of the map's own colour is taken out: a cliff under a tree is not bright green. */
const GREYER = { plain: 0, rock: 0.45, blocks: 0.65 };

const PATTERNS = {
  plain: () => 0.9,
  /** Broken rock: uneven facets, each its own shade, with dark cracks between them. */
  rock(s, z, height) {
    const size = Math.min(0.9, Math.max(0.12, height * 0.4));
    const [x, y] = [s / size / 1.5 + noise(s / size, z / size) * 0.6, z / size + noise(z / size + 60, s / size) * 0.6];
    const [ix, iy] = [Math.floor(x), Math.floor(y)];
    let [first, second, facet] = [9, 9, 0];
    for (let cy = iy - 1; cy <= iy + 1; cy += 1) {
      for (let cx = ix - 1; cx <= ix + 1; cx += 1) {
        const far = Math.hypot(cx + hash(cx, cy) - x, cy + hash(cy + 31, cx) - y);
        if (far < first) [second, first, facet] = [first, far, hash(cx + 7, cy + 13)];
        else if (far < second) second = far;
      }
    }
    const gap = second - first;
    return (0.68 + facet * 0.26 + noise((s / size) * 6, (z / size) * 6) * 0.2) * Math.min(1, 0.55 + gap * 4);
  },
  /** Courses of cut stone, each stone its own shade. */
  blocks(s, z, height) {
    const courses = Math.min(10, Math.max(2, Math.round(height / 0.3)));
    const tall = height / courses;
    const course = Math.min(courses - 1, Math.floor(z / tall));
    const long = tall * 1.9;
    const along = s / long + (course % 2) * 0.5;
    const stone = Math.floor(along);
    const joint = Math.min((along - stone) * long, (1 - along + stone) * long, z - course * tall, (course + 1) * tall - z) / tall;
    if (joint < 0.06) return 0.5;
    return 0.74 + hash(stone, course) * 0.3 + noise((s / tall) * 5, (z / tall) * 5) * 0.14 - (joint < 0.12 ? 0.1 : 0);
  },
};

function hash(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function noise(x, y) {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const ease = (t) => t * t * (3 - 2 * t);
  const [fx, fy] = [ease(x - ix), ease(y - iy)];
  const low = hash(ix, iy) * (1 - fx) + hash(ix + 1, iy) * fx;
  const high = hash(ix, iy + 1) * (1 - fx) + hash(ix + 1, iy + 1) * fx;
  return low * (1 - fy) + high * fy;
}

/** The map's colours, evened out: read from a small copy, one of its pixels inside the edge. */
function mapColours(source) {
  const scale = COLOUR_MAP / Math.max(source.width, source.height);
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(source.width * scale));
  small.height = Math.max(1, Math.round(source.height * scale));
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source.image, 0, 0, small.width, small.height);
  const { data } = ctx.getImageData(0, 0, small.width, small.height);
  const clamp = (value, max) => Math.min(max, Math.max(0, value));
  return (x, y, nx, ny) => {
    const sx = clamp((x / source.width) * small.width + nx - 0.5, small.width - 1);
    const sy = clamp((y / source.height) * small.height + ny - 0.5, small.height - 1);
    const [x0, y0] = [Math.floor(sx), Math.floor(sy)];
    const [x1, y1] = [Math.min(small.width - 1, x0 + 1), Math.min(small.height - 1, y0 + 1)];
    const [fx, fy] = [sx - x0, sy - y0];
    const at = (cx, cy, c) => data[(cy * small.width + cx) * 4 + c];
    return [0, 1, 2].map((c) => (at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx) * (1 - fy) + (at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx) * fy);
  };
}

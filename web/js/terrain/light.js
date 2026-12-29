/**
 * light.js -- how light or dark each spot of the terrain is: one sun, the shadows it
 * throws, and a darker tone in the corners (CLAUDE.md decision 60).
 *
 * Worked out once and used twice, as the light on screen and as the light painted into
 * the saved model's picture. That is what keeps the two the same.
 */

export const DEFAULT_LIGHT = Object.freeze({ on: true, angle: 45, sun: 40, strength: 45, crevice: 40 });

/** A value of 1 in the result is this byte; brighter goes above it. */
export const LIGHT_ONE = 170;
const LONGEST = 512;

export function normaliseLight(raw) {
  const number = (key, min, max) => (Number.isFinite(raw?.[key]) ? Math.min(max, Math.max(min, raw[key])) : DEFAULT_LIGHT[key]);
  return { on: raw?.on !== false, angle: ((number('angle', -3600, 3600) % 360) + 360) % 360, sun: number('sun', 10, 80), strength: number('strength', 0, 100), crevice: number('crevice', 0, 100) };
}

/**
 * @param {Object} field From field.js.
 * @param {number} rise Map pixels to one unit of height.
 * @returns {{width: number, height: number, data: Uint8Array}}
 */
export function lightTerrain(field, rise, rawSettings) {
  const { on, angle, sun, strength, crevice } = normaliseLight(rawSettings);
  const every = Math.max(1, Math.ceil(Math.max(field.cols, field.rows) / LONGEST));
  const width = Math.ceil(field.cols / every);
  const height = Math.ceil(field.rows / every);
  const data = new Uint8Array(width * height).fill(LIGHT_ONE);
  if (!on) return { width, height, data };

  // Heights in the grid's own steps, so a slope is just a difference.
  const cell = field.cell * every;
  const z = new Float32Array(width * height);
  let tallest = 0;
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const value = (field.heights[Math.min(field.rows - 1, row * every) * field.cols + Math.min(field.cols - 1, col * every)] * rise) / cell;
      z[row * width + col] = value;
      tallest = Math.max(tallest, value);
    }
  }
  if (tallest === 0) return { width, height, data };

  // `angle` is where shadows fall, as in the Diorama; the light comes from the other side.
  const [dx, dy] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const climb = Math.tan((sun * Math.PI) / 180);
  const [flat, side] = [Math.sin((sun * Math.PI) / 180), Math.cos((sun * Math.PI) / 180)];
  const wide = blur(z, width, height, Math.max(2, Math.round(width / 60)));
  const near = blur(z, width, height, 2);
  const shade = new Float32Array(z.length);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      let covered = 0;
      const steps = Math.min(400, (tallest - z[i]) / climb);
      for (let step = 1; step <= steps && covered < 1; step += 1) {
        const [x, y] = [Math.round(col - dx * step), Math.round(row - dy * step)];
        if (x < 0 || y < 0 || x >= width || y >= height) break;
        // Softer further from what throws it.
        covered = Math.max(covered, (z[y * width + x] - z[i] - step * climb) / (0.6 + step * 0.08));
      }
      const gx = (z[row * width + Math.min(width - 1, col + 1)] - z[row * width + Math.max(0, col - 1)]) / 2;
      const gy = (z[Math.min(height - 1, row + 1) * width + col] - z[Math.max(0, row - 1) * width + col]) / 2;
      const facing = (gx * dx + gy * dy) * side;
      const lit = (flat + facing) / Math.hypot(gx, gy, 1) / flat - 1;
      const dark = Math.max(Math.min(1, covered), Math.min(1, -lit));
      const corner = Math.min(1, Math.max(0, near[i] - z[i]) * 0.35 + (Math.max(0, wide[i] - z[i]) * 6) / width ** 0.5);
      shade[i] = (1 - dark * (strength / 100)) * (1 - corner * (crevice / 100)) * (1 + Math.max(0, Math.min(0.5, lit)) * (strength / 100) * 0.6 * (1 - Math.min(1, covered)));
    }
  }
  const soft = blur(shade, width, height, 1);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.min(255, soft[i] * LIGHT_ONE);
  return { width, height, data };
}

/** Two passes of a box, sideways and down. */
function blur(from, width, height, radius) {
  let source = from;
  for (const [length, lines, along, across] of [[width, height, 1, width], [height, width, width, 1]]) {
    const out = new Float32Array(from.length);
    for (let line = 0; line < lines; line += 1) {
      const start = line * across;
      const at = (i) => source[start + Math.min(length - 1, Math.max(0, i)) * along];
      let sum = 0;
      for (let i = -radius; i <= radius; i += 1) sum += at(i);
      for (let i = 0; i < length; i += 1) {
        out[start + i * along] = sum / (radius * 2 + 1);
        sum += at(i + radius + 1) - at(i - radius);
      }
    }
    source = out;
  }
  return source;
}

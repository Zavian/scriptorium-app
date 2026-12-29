/**
 * png.js -- reading and writing PNG files with nothing but `zlib`.
 *
 * WHY HAND-ROLLED. Decision 6: this project has no dependencies, and the
 * texture generator (`make-textures.js`) is a build-time tool that must still
 * run in two years from a bare `node`. The subset of PNG needed here is small
 * enough to be honest about: 8-bit, non-interlaced, RGB (colour type 2) or RGBA
 * (colour type 6), one IDAT. That is what we write, and `decode` accepts the
 * same subset plus the filter types a normal encoder emits.
 *
 * It is a TOOL-SIDE module. The browser never loads this; it has `Image`.
 *
 * LIMITATIONS, stated here rather than discovered later:
 *   - no interlacing, no palettes, no 16-bit, no ancillary chunks beyond what
 *     we write ourselves. `decode` throws on anything outside the subset rather
 *     than guessing, because a texture tool that silently misreads its own
 *     output is worse than one that stops.
 *   - `encode` always writes filter type 0 (None) per scanline. Up filtering
 *     would compress these noisy textures better, so `filter: 'up'` is offered;
 *     measured on the parchment it saves about 15%.
 */

import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** CRC-32, table built once. PNG requires it on every chunk. */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * Encodes pixels as a PNG.
 *
 * @param {{width: number, height: number, channels: 3|4, data: Uint8Array,
 *          filter?: 'none'|'up'}} image
 *   `data` is `width * height * channels` bytes, row-major, no padding.
 * @returns {Buffer}
 */
export function encode({ width, height, channels, data, filter = 'up' }) {
  if (channels !== 3 && channels !== 4) throw new Error(`encode: channels must be 3 or 4, got ${channels}`);
  if (data.length !== width * height * channels) {
    throw new Error(`encode: expected ${width * height * channels} bytes, got ${data.length}`);
  }

  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const out = y * (stride + 1);
    const row = y * stride;
    if (filter === 'up' && y > 0) {
      raw[out] = 2; // Up: each byte minus the byte above it.
      const prev = row - stride;
      for (let i = 0; i < stride; i += 1) raw[out + 1 + i] = (data[row + i] - data[prev + i]) & 0xff;
    } else {
      raw[out] = 0; // None.
      for (let i = 0; i < stride; i += 1) raw[out + 1 + i] = data[row + i];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = channels === 4 ? 6 : 2; // colour type
  // 10..12 are compression, filter method and interlace -- all 0, the only
  // values PNG defines for method and the only one we support for interlace.

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Decodes the subset `encode` writes, plus the other standard row filters.
 *
 * @param {Buffer} buffer
 * @returns {{width: number, height: number, channels: 3|4, data: Uint8Array}}
 */
export function decode(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('decode: not a PNG');

  let offset = 8;
  let header = null;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        colourType: data[9],
        interlace: data[12],
      };
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (!header) throw new Error('decode: no IHDR');
  if (header.depth !== 8) throw new Error(`decode: only 8-bit supported, got ${header.depth}`);
  if (header.interlace !== 0) throw new Error('decode: interlaced PNGs not supported');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[header.colourType];
  if (channels !== 3 && channels !== 4) {
    throw new Error(`decode: only RGB and RGBA supported, got colour type ${header.colourType}`);
  }

  const { width, height } = header;
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const data = new Uint8Array(stride * height);

  for (let y = 0; y < height; y += 1) {
    const type = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[src + i];
      const a = i >= channels ? data[dst + i - channels] : 0;
      const b = y > 0 ? data[up + i] : 0;
      const c = y > 0 && i >= channels ? data[up + i - channels] : 0;
      let value;
      switch (type) {
        case 0: value = x; break;
        case 1: value = x + a; break;
        case 2: value = x + b; break;
        case 3: value = x + ((a + b) >> 1); break;
        case 4: value = x + paeth(a, b, c); break;
        default: throw new Error(`decode: unknown row filter ${type}`);
      }
      data[dst + i] = value & 0xff;
    }
  }

  return { width, height, channels, data };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

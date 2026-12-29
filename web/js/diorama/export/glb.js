/**
 * TTS brings a .glb in a hundred times bigger than it says: a map 30 wide had to be
 * scaled to 0.01 on the table (2026-12-29). So the file is written that much smaller, and
 * everywhere else 1 stays 1 TTS unit.
 */
export const FILE_SCALE = 0.01;

/**
 * glb.js -- a mesh and its two pictures as one .glb file (glTF 2.0 binary), the
 * format TTS 2.0's Custom Object takes with the textures inside.
 *
 * One mesh with two surfaces over ONE set of vertices; see model-mesh.js for why.
 * The materials are plain Unity ones: no metal, fully rough, nothing see-through.
 *
 * @param {Object} mesh From `addWalls`.
 * @param {{top: Uint8Array, walls: ?Uint8Array}} images JPEG bytes.
 * @returns {Uint8Array}
 */
export function buildGlb(mesh, images, name = 'Diorama') {
  const count = mesh.positions.length / 3;
  const Index = count > 65535 ? Uint32Array : Uint16Array;
  const chunks = [];
  let size = 0;
  const views = [];
  const view = (typed, target) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    views.push({ buffer: 0, byteOffset: size, byteLength: bytes.length, ...(target ? { target } : {}) });
    chunks.push([size, bytes]);
    size += Math.ceil(bytes.length / 4) * 4;
    return views.length - 1;
  };
  const accessors = [];
  const accessor = (typed, type, componentType, target, extra = {}) => {
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
    accessors.push({ bufferView: view(typed, target), componentType, count: typed.length / width, type, ...extra });
    return accessors.length - 1;
  };

  const positions = Float32Array.from(mesh.positions, (value) => value * FILE_SCALE);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((value, i) => {
    min[i % 3] = Math.min(min[i % 3], value);
    max[i % 3] = Math.max(max[i % 3], value);
  });
  const attributes = {
    POSITION: accessor(positions, 'VEC3', 5126, 34962, { min, max }),
    NORMAL: accessor(new Float32Array(mesh.normals), 'VEC3', 5126, 34962),
    TEXCOORD_0: accessor(new Float32Array(mesh.uvs), 'VEC2', 5126, 34962),
  };
  const surfaces = [['Map', mesh.top, images.top], ['Sides', mesh.wallIndices, images.walls]].filter(([, indices, image]) => indices.length && image);
  const json = {
    asset: { version: '2.0', generator: 'Scriptorium' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{
      name,
      primitives: surfaces.map(([, indices], material) => ({
        attributes,
        indices: accessor(new Index(indices), 'SCALAR', Index === Uint32Array ? 5125 : 5123, 34963),
        material,
      })),
    }],
    materials: surfaces.map(([label], index) => ({ name: label, pbrMetallicRoughness: { baseColorTexture: { index }, metallicFactor: 0, roughnessFactor: 1 } })),
    textures: surfaces.map((_, source) => ({ sampler: source, source })),
    // Rock on a painted terrain repeats sideways; a Diorama wall has its own strip.
    samplers: surfaces.map(([label]) => ({ magFilter: 9729, minFilter: 9987, wrapS: label === 'Sides' && mesh.repeats ? 10497 : 33071, wrapT: 33071 })),
    images: surfaces.map(([label, , image]) => ({ name: label, mimeType: 'image/jpeg', bufferView: view(image) })),
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: 0 }],
  };
  json.buffers[0].byteLength = size;

  const text = new TextEncoder().encode(JSON.stringify(json));
  const textSize = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(12 + 8 + textSize + 8 + size);
  const header = new DataView(out.buffer);
  const word = (at, value) => header.setUint32(at, value, true);
  [0x46546c67, 2, out.length, textSize, 0x4e4f534a].forEach((value, i) => word(i * 4, value));
  out.fill(0x20, 20, 20 + textSize);
  out.set(text, 20);
  word(20 + textSize, size);
  word(24 + textSize, 0x004e4942);
  for (const [offset, bytes] of chunks) out.set(bytes, 28 + textSize + offset);
  return out;
}

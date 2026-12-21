/**
 * Site AR: turns an IFC into small glTF tiles that the Site AR page streams to
 * a phone, a few at a time, as the person walks.
 *
 * The phone never reads the IFC. This runs once, on a computer: web-ifc reads
 * the IFC, every placed shape goes into the grid cell its centre falls in, and
 * each cell is written as one small .glb with one mesh per colour. The page
 * reads manifest.json, which lists every tile and the box it fills, and fetches
 * only the tiles within the load radius of the phone.
 *
 * QR anchors: each QR code on site stands on a known point of the model (point
 * 1) and a second floor mark gives the direction (point 2). Give both in the
 * IFC's own coordinates, in metres, Z up, the way the IFC was exported from
 * Revit. The page lines these two points up with the two marks on site.
 *
 * Run:
 *   npm i --no-save web-ifc@0.0.78
 *   node tools/make_site_ar_tiles.mjs <model.ifc> <out-dir> [options]
 *
 * Options:
 *   --name "Text"            name shown on the page (default: the file name)
 *   --tile 4                 tile size in metres (default 4)
 *   --radius 10              load radius in metres (default 10)
 *   --anchor "A1|Label|x,y,z|x,y,z"   one per QR code; points in IFC metres, Z up
 *
 * Example (the sample on the site):
 *   node tools/make_site_ar_tiles.mjs toolbox/bim-viewer/sample-villa.ifc site-ar/sample \
 *     --name "Sample villa" --anchor "A1|Ground floor, front|2,1.5,0|6,1.5,0"
 */

import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'fs';
import { basename, join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
let WebIFC;
try { WebIFC = require('web-ifc'); } catch {
  console.error('web-ifc is not installed. Run: npm i --no-save web-ifc@0.0.78');
  process.exit(1);
}

// ------------------------------------------------------------------ arguments
const args = process.argv.slice(2);
const pos = [], opt = { tile: 4, radius: 10, name: '', anchors: [] };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--tile') opt.tile = +args[++i];
  else if (a === '--radius') opt.radius = +args[++i];
  else if (a === '--name') opt.name = args[++i];
  else if (a === '--anchor') opt.anchors.push(args[++i]);
  else pos.push(a);
}
if (pos.length !== 2 || !(opt.tile > 0) || !(opt.radius > 0)) {
  console.error('Usage: node tools/make_site_ar_tiles.mjs <model.ifc> <out-dir> [--name N] [--tile 4] [--radius 10] [--anchor "A1|Label|x,y,z|x,y,z"]');
  process.exit(1);
}
const [IFC_FILE, OUT] = pos;
const TILES = join(OUT, 'tiles');

// never shown: rooms, openings, annotations, Revit's room separation lines
const SKIP = new Set([WebIFC.IFCSPACE, WebIFC.IFCOPENINGELEMENT, WebIFC.IFCOPENINGSTANDARDCASE,
  WebIFC.IFCANNOTATION, WebIFC.IFCVIRTUALELEMENT].filter((t) => typeof t === 'number'));
// IFC glass can be almost fully clear; below this it is hard to see in AR
const GLASS_MIN = 0.2;

// ------------------------------------------------------------------ read the IFC
const api = new WebIFC.IfcAPI();
await api.Init();
const id = api.OpenModel(new Uint8Array(readFileSync(IFC_FILE)), {
  COORDINATE_TO_ORIGIN: true,   // shared coordinates can put a model km from 0,0,0
  CIRCLE_SEGMENTS: 12,          // fewer points on round pipes and ducts: lighter on a phone
});
if (!(id >= 0)) { console.error('web-ifc could not open ' + IFC_FILE); process.exit(1); }
// web-ifc moved the model near 0,0,0 (Y up, metres); the anchors move with it
const coord = Array.from(api.GetCoordinationMatrix(id));

const shapes = new Map();       // geometry id -> { pos, nor, idx } in shape space, or null
const cells = new Map();        // "i,j" -> Map(colourKey -> { color, parts: [] })

api.StreamAllMeshes(id, (mesh) => {
  if (SKIP.has(api.GetLineType(id, mesh.expressID))) return;
  const placed = mesh.geometries;
  for (let i = 0; i < placed.size(); i++) {
    const pg = placed.get(i);
    let s = shapes.get(pg.geometryExpressID);
    if (s === undefined) { s = readShape(pg.geometryExpressID); shapes.set(pg.geometryExpressID, s); }
    if (!s) continue;
    const m = Array.from(pg.flatTransformation);
    const world = place(s, m);
    const cx = (world.min[0] + world.max[0]) / 2, cz = (world.min[2] + world.max[2]) / 2;
    const key = `${Math.floor(cx / opt.tile)},${Math.floor(cz / opt.tile)}`;
    const c = pg.color;
    const a = c.w < 1 ? Math.max(GLASS_MIN, c.w) : 1;
    const ckey = [c.x, c.y, c.z, a].map((v) => Math.round(v * 255)).join(',');
    if (!cells.has(key)) cells.set(key, new Map());
    const byColour = cells.get(key);
    if (!byColour.has(ckey)) byColour.set(ckey, { color: [c.x, c.y, c.z, a], parts: [] });
    byColour.get(ckey).parts.push(world);
  }
});
api.CloseModel(id);

function readShape(gid) {
  const geom = api.GetGeometry(id, gid);
  try {
    const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
    const idx = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
    if (!v.length || idx.length < 3) return null;
    return { v: Float32Array.from(v), idx: Uint32Array.from(idx.subarray(0, idx.length - (idx.length % 3))) };
  } finally {
    geom.delete();
  }
}

// a shape put in its place: positions and normals in model metres, Y up.
// A mirrored copy (negative determinant) gets its triangles turned round.
function place(s, m) {
  const n = s.v.length / 6;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0, j = 0; k < s.v.length; k += 6, j += 3) {
    const x = s.v[k], y = s.v[k + 1], z = s.v[k + 2];
    const px = m[0] * x + m[4] * y + m[8] * z + m[12];
    const py = m[1] * x + m[5] * y + m[9] * z + m[13];
    const pz = m[2] * x + m[6] * y + m[10] * z + m[14];
    pos[j] = px; pos[j + 1] = py; pos[j + 2] = pz;
    if (px < min[0]) min[0] = px; if (py < min[1]) min[1] = py; if (pz < min[2]) min[2] = pz;
    if (px > max[0]) max[0] = px; if (py > max[1]) max[1] = py; if (pz > max[2]) max[2] = pz;
    const nx = s.v[k + 3], ny = s.v[k + 4], nz = s.v[k + 5];
    let ox = m[0] * nx + m[4] * ny + m[8] * nz, oy = m[1] * nx + m[5] * ny + m[9] * nz, oz = m[2] * nx + m[6] * ny + m[10] * nz;
    const l = Math.hypot(ox, oy, oz) || 1;
    nor[j] = ox / l; nor[j + 1] = oy / l; nor[j + 2] = oz / l;
  }
  const det = m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  let idx = s.idx;
  if (det < 0) {
    idx = Uint32Array.from(s.idx);
    for (let t = 0; t < idx.length; t += 3) { const b = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = b; }
  }
  return { pos, nor, idx, min, max };
}

// ------------------------------------------------------------------ write tiles
mkdirSync(TILES, { recursive: true });
for (const f of readdirSync(TILES)) if (f.endsWith('.glb')) unlinkSync(join(TILES, f));

const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const tiles = [];
const all = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
let totalTris = 0, totalBytes = 0;

for (const [key, byColour] of [...cells].sort()) {
  const [i, j] = key.split(',').map(Number);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const meshes = [];
  let tris = 0;
  for (const { color, parts } of byColour.values()) {
    const nv = parts.reduce((a, p) => a + p.pos.length / 3, 0);
    const ni = parts.reduce((a, p) => a + p.idx.length, 0);
    const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let ov = 0, oi = 0;
    for (const p of parts) {
      pos.set(p.pos, ov * 3);
      nor.set(p.nor, ov * 3);
      for (let k = 0; k < p.idx.length; k++) idx[oi + k] = p.idx[k] + ov;
      ov += p.pos.length / 3;
      oi += p.idx.length;
      for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], p.min[a]); max[a] = Math.max(max[a], p.max[a]); }
    }
    tris += ni / 3;
    meshes.push({ color, pos, nor, idx });
  }
  const glb = writeGLB(meshes);
  const file = `tiles/t_${i}_${j}.glb`;
  writeFileSync(join(OUT, file), glb);
  for (let a = 0; a < 3; a++) { all.min[a] = Math.min(all.min[a], min[a]); all.max[a] = Math.max(all.max[a], max[a]); }
  totalTris += tris;
  totalBytes += glb.length;
  tiles.push({ id: `t_${i}_${j}`, file, min: min.map(r3), max: max.map(r3), bytes: glb.length, tris });
}

function writeGLB(meshes) {
  const chunks = [], views = [], accessors = [], materials = [], gmeshes = [];
  let offset = 0;
  const add = (arr, target) => {
    const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    const pad = (4 - (buf.length % 4)) % 4;
    chunks.push(buf, Buffer.alloc(pad));
    views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length, target });
    offset += buf.length + pad;
    return views.length - 1;
  };
  for (const m of meshes) {
    const n = m.pos.length / 3;
    const pmin = [Infinity, Infinity, Infinity], pmax = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < m.pos.length; k += 3) for (let a = 0; a < 3; a++) {
      pmin[a] = Math.min(pmin[a], m.pos[k + a]); pmax[a] = Math.max(pmax[a], m.pos[k + a]);
    }
    const vp = add(m.pos, 34962), vn = add(m.nor, 34962), vi = add(m.idx, 34963);
    accessors.push({ bufferView: vp, componentType: 5126, count: n, type: 'VEC3', min: pmin, max: pmax });
    accessors.push({ bufferView: vn, componentType: 5126, count: n, type: 'VEC3' });
    accessors.push({ bufferView: vi, componentType: m.idx instanceof Uint32Array ? 5125 : 5123, count: m.idx.length, type: 'SCALAR' });
    const [r, g, b, a] = m.color;
    materials.push({
      pbrMetallicRoughness: { baseColorFactor: [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), a].map((v) => +v.toFixed(4)), metallicFactor: 0, roughnessFactor: 0.9 },
      doubleSided: true,
      ...(a < 1 ? { alphaMode: 'BLEND' } : {}),
    });
    const k = accessors.length - 3;
    gmeshes.push({ primitives: [{ attributes: { POSITION: k, NORMAL: k + 1 }, indices: k + 2, material: materials.length - 1 }] });
  }
  const bin = Buffer.concat(chunks);
  const json = {
    asset: { version: '2.0', generator: 'ajmalps.com make_site_ar_tiles.mjs' },
    scene: 0, scenes: [{ nodes: gmeshes.map((_, i) => i) }],
    nodes: gmeshes.map((_, i) => ({ mesh: i })),
    meshes: gmeshes, materials, accessors, bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  let jbuf = Buffer.from(JSON.stringify(json));
  jbuf = Buffer.concat([jbuf, Buffer.alloc((4 - (jbuf.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + jbuf.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jbuf.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jh, jbuf, bh, bin]);
}

function r3(v) { return Math.round(v * 1000) / 1000; }

// ------------------------------------------------------------------ anchors
// IFC metres, Z up -> the tiles' space: Y up (x, z, -y), then web-ifc's shift
function toModel([x, y, z]) {
  const p = [x, z, -y];
  const m = coord;
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
          m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
          m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]].map(r3);
}
const anchors = {};
for (const a of opt.anchors) {
  const [key, label, p1, p2] = a.split('|');
  const pt = (s) => s.split(',').map(Number);
  if (!key || !p1 || !p2 || pt(p1).length !== 3 || pt(p2).length !== 3 || pt(p1).concat(pt(p2)).some(isNaN)) {
    console.error(`Bad --anchor "${a}". Use "A1|Label|x,y,z|x,y,z"`);
    process.exit(1);
  }
  const m1 = toModel(pt(p1)), m2 = toModel(pt(p2));
  const apart = Math.hypot(m2[0] - m1[0], m2[2] - m1[2]);
  if (apart < 1) { console.error(`Anchor ${key}: the two points are ${apart.toFixed(2)} m apart. Put them at least 2 m apart.`); process.exit(1); }
  anchors[key] = { label: label || key, p1: m1, p2: m2, ifc1: pt(p1), ifc2: pt(p2), apart: r3(apart) };
}

// ------------------------------------------------------------------ manifest
const manifest = {
  format: 'site-ar-1',
  name: opt.name || basename(IFC_FILE).replace(/\.ifc$/i, ''),
  source: basename(IFC_FILE),
  units: 'metres, Y up',
  tileSize: opt.tile,
  radius: opt.radius,
  bounds: { min: all.min.map(r3), max: all.max.map(r3) },
  totals: { tiles: tiles.length, bytes: totalBytes, tris: totalTris },
  anchors,
  tiles,
};
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');

const size = [all.max[0] - all.min[0], all.max[2] - all.min[2], all.max[1] - all.min[1]].map((v) => v.toFixed(1));
console.log(`${manifest.name}: ${tiles.length} tiles, ${(totalBytes / 1048576).toFixed(2)} MB, ${totalTris.toLocaleString('en')} triangles`);
console.log(`model ${size[0]} x ${size[1]} m, ${size[2]} m high; largest tile ${(Math.max(...tiles.map((t) => t.bytes)) / 1024).toFixed(0)} kB`);
for (const [k, a] of Object.entries(anchors)) console.log(`anchor ${k}: points ${a.apart} m apart`);
if (!existsSync(join(OUT, 'manifest.json'))) process.exit(1);

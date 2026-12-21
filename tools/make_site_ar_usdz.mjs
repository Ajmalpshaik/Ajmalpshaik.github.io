// Makes the iPhone file for Site AR: one USDZ of the model round a QR point,
// opened by Apple's AR viewer (AR Quick Look) from the site-ar page.
//
//   npm i --no-save three@0.186.1
//   node tools/make_site_ar_usdz.mjs site-ar/<model> [--anchor A1] [--radius 10]
//
// It reads the tiles that tools/make_site_ar_tiles.mjs wrote, so run that first.
// - Takes the tiles within --radius metres (flat) of the QR point, the same part
//   Android loads round you when you stand at the QR code.
// - Moves the model so the QR point is at 0,0,0. AR Quick Look puts the model on
//   the floor, so whatever lies below the QR floor (footings, pits, base plates
//   under the slab) is cut off at floor level: it would lift the model off the
//   floor, and it is underground on site anyway.
// - Joins all parts of one colour into one mesh, so the phone draws a few big
//   meshes instead of thousands of small ones.
// - Adds a green disc at the QR point and a blue disc at the second mark, so
//   the person can drag and turn the model onto the two marks by hand.
// - Writes <anchor>.usdz next to manifest.json and adds its name and size to the
//   anchor in the manifest ("usdz", "usdzBytes"), which turns on the iPhone
//   button on the page.
// AR Quick Look has no fixed site position: placing is by hand, so it is rough.

import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';

const args = process.argv.slice(2);
const dir = args[0];
const opt = (name, def) => { const i = args.indexOf('--' + name); return i > 0 ? args[i + 1] : def; };
if (!dir || !fs.existsSync(path.join(dir, 'manifest.json'))) {
  console.error('usage: node tools/make_site_ar_usdz.mjs <folder with manifest.json> [--anchor A1] [--radius 10]');
  process.exit(1);
}
const manifestPath = path.join(dir, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const key = opt('anchor', Object.keys(manifest.anchors || {})[0]);
const anchor = manifest.anchors && manifest.anchors[key];
if (!anchor) { console.error('no QR point ' + key + ' in ' + manifestPath); process.exit(1); }
const radius = parseFloat(opt('radius', manifest.radius || 10));
const [px, py, pz] = anchor.p1;
// below the floor by more than this is cut off (metres); a few mm of slack keeps
// floor finishes that sit exactly on the QR level
const FLOOR_SLACK = 0.005;
const MARK_R = 0.15, MARK_H = 0.01;

// ---------------------------------------------------------------- read the tiles
// The GLB files are the tiler's own simple kind: one primitive per mesh, float
// positions and normals, 16- or 32-bit indices, a base colour, no node transforms.
function readGLB(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(file + ' is not a GLB file');
  const jsonLen = b.readUInt32LE(12);
  const gltf = JSON.parse(b.toString('utf8', 20, 20 + jsonLen));
  const binStart = 20 + jsonLen + 8;
  const view = (i) => {
    const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
    const off = binStart + (v.byteOffset || 0) + (a.byteOffset || 0);
    const n = a.count * (a.type === 'VEC3' ? 3 : 1);
    const src = b.buffer.slice(b.byteOffset + off, b.byteOffset + off + n * (a.componentType === 5123 ? 2 : 4));
    if (a.componentType === 5126) return new Float32Array(src);
    if (a.componentType === 5125) return new Uint32Array(src);
    if (a.componentType === 5123) return new Uint16Array(src);
    throw new Error('unexpected component type ' + a.componentType + ' in ' + file);
  };
  const parts = [];
  for (const m of gltf.meshes) for (const p of m.primitives) {
    const mat = gltf.materials[p.material] || {};
    const c = (mat.pbrMetallicRoughness && mat.pbrMetallicRoughness.baseColorFactor) || [0.8, 0.8, 0.8, 1];
    parts.push({ pos: view(p.attributes.POSITION), nrm: p.attributes.NORMAL != null ? view(p.attributes.NORMAL) : null, idx: view(p.indices), color: c });
  }
  return parts;
}

const flat = (t) => Math.hypot(Math.max(t.min[0] - px, 0, px - t.max[0]), Math.max(t.min[2] - pz, 0, pz - t.max[2]));
const tiles = manifest.tiles.filter((t) => flat(t) <= radius);

// one bucket per colour; positions are moved so the QR point is 0,0,0
const buckets = new Map();
let cut = 0, kept = 0;
for (const t of tiles) {
  for (const part of readGLB(path.join(dir, t.file))) {
    const k = part.color.map((v) => v.toFixed(4)).join(',');
    if (!buckets.has(k)) buckets.set(k, { color: part.color, pos: [], nrm: [], idx: [] });
    const B = buckets.get(k);
    clipInto(B, part);
  }
}

// Adds a part's triangles to a bucket, cutting each one at the floor plane.
function clipInto(B, part) {
  const base = B.pos.length / 3;
  const n = part.pos.length / 3;
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    B.pos.push(part.pos[i * 3] - px, part.pos[i * 3 + 1] - py, part.pos[i * 3 + 2] - pz);
    if (part.nrm) B.nrm.push(part.nrm[i * 3], part.nrm[i * 3 + 1], part.nrm[i * 3 + 2]); else B.nrm.push(0, 1, 0);
    ys[i] = part.pos[i * 3 + 1] - py;
  }
  const lo = -FLOOR_SLACK;
  // a new corner on the floor plane, between corners a and b (bucket indices)
  const between = (a, b) => {
    const ya = B.pos[a * 3 + 1], yb = B.pos[b * 3 + 1];
    const s = (lo - ya) / (yb - ya);
    for (const arr of [B.pos, B.nrm]) {
      for (let c = 0; c < 3; c++) arr.push(arr[a * 3 + c] + (arr[b * 3 + c] - arr[a * 3 + c]) * s);
    }
    B.pos[B.pos.length - 2] = lo;
    return B.pos.length / 3 - 1;
  };
  for (let t = 0; t < part.idx.length; t += 3) {
    const v = [part.idx[t], part.idx[t + 1], part.idx[t + 2]];
    const up = v.map((i) => ys[i] >= lo);
    const nUp = up.filter(Boolean).length;
    if (nUp === 3) { B.idx.push(base + v[0], base + v[1], base + v[2]); kept++; continue; }
    if (nUp === 0) { cut++; continue; }
    // walk the corners in order and keep the part above the floor (one plane:
    // a triangle becomes a triangle or a four-sided shape), same winding
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const a = base + v[i], b = base + v[(i + 1) % 3];
      if (up[i]) poly.push(a);
      if (up[i] !== up[(i + 1) % 3]) poly.push(between(a, b));
    }
    for (let i = 1; i + 1 < poly.length; i++) B.idx.push(poly[0], poly[i], poly[i + 1]);
    kept++;
  }
}

// ---------------------------------------------------------------- build and export
const scene = new THREE.Group();
scene.name = 'SiteModel';
let tris = 0, colourIndex = 0;
for (const B of buckets.values()) {
  if (!B.idx.length) continue;
  // drop corners no triangle uses (all those below the floor)
  const used = new Int32Array(B.pos.length / 3).fill(-1);
  const pos = [], nrm = [], idx = [];
  for (const i of B.idx) {
    if (used[i] < 0) { used[i] = pos.length / 3; pos.push(B.pos[i * 3], B.pos[i * 3 + 1], B.pos[i * 3 + 2]); nrm.push(B.nrm[i * 3], B.nrm[i * 3 + 1], B.nrm[i * 3 + 2]); }
    idx.push(used[i]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  const [r, gr, bl, a] = B.color;
  // glTF base colours are linear, as three.js works, so they go straight in.
  // Faces are one-sided: USDZ has no double-sided material, and IFC solids from
  // web-ifc face outward.
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(r, gr, bl), roughness: 0.9, metalness: 0 });
  if (a < 1) { m.transparent = true; m.opacity = a; }
  m.name = 'Colour' + (++colourIndex);
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'Part' + colourIndex;
  scene.add(mesh);
  tris += idx.length / 3;
}
// the two floor marks
const [qx, qy, qz] = anchor.p2;
for (const [name, colour, x, z] of [['QRPoint', 0x1f7a3a, 0, 0], ['SecondMark', 0x1d4ed8, qx - px, qz - pz]]) {
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(MARK_R, MARK_R, MARK_H, 40).translate(0, MARK_H / 2, 0),
    new THREE.MeshStandardMaterial({ color: colour, roughness: 0.6, metalness: 0 }));
  disc.name = name;
  disc.position.set(x, 0, z);
  scene.add(disc);
}
void qy;
scene.updateMatrixWorld(true);

const data = await new USDZExporter().parseAsync(scene, { quickLookCompatible: true });
const outName = key + '.usdz';
fs.writeFileSync(path.join(dir, outName), Buffer.from(data));
anchor.usdz = outName;
anchor.usdzBytes = data.byteLength;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1) + '\n');

const box = new THREE.Box3().setFromObject(scene);
console.log(`${outName}: ${tiles.length} of ${manifest.tiles.length} tiles, ${tris} triangles, ${buckets.size} colours, ` +
  `${(data.byteLength / 1048576).toFixed(2)} MB`);
console.log(`cut at the floor: ${cut} triangles left out below it; size ${box.getSize(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).join(' x ')} m (x, y up, z)`);

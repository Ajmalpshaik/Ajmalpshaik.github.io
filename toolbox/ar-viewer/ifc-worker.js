/* AR Viewer - IFC reader. Runs in a worker so a big model does not freeze the
   page while web-ifc reads it. Sends back each shape once and every place it is
   used: which shape, which colour, and the matrix that puts it in place in
   metres with Y up. The page turns these into three.js meshes and prepares them
   for AR the same way it prepares an FBX, so a family Revit placed a hundred
   times arrives as one shape used a hundred times, and a mirrored copy keeps
   its mirror for the page to turn the right way round.

   Colours come from the IFC's surface styles. Revit writes each material's
   Shading colour there (Material Browser > Graphics > Shading).

   The worker is started for one file and stopped after it, so the memory
   web-ifc took to read the file goes back to the phone. */

import * as WebIFC from '../../vendor/web-ifc/web-ifc-api.js';

const WASM_DIR = new URL('../../vendor/web-ifc/', import.meta.url).href;

// Never shown in AR. web-ifc already leaves rooms and openings out; this keeps
// them out whatever the export holds, with annotations and Revit's room
// separation lines (virtual elements).
const SKIP = new Set([WebIFC.IFCSPACE, WebIFC.IFCOPENINGELEMENT, WebIFC.IFCOPENINGSTANDARDCASE,
  WebIFC.IFCANNOTATION, WebIFC.IFCVIRTUALELEMENT].filter((t) => typeof t === 'number'));

const post = (m, transfer) => self.postMessage(m, transfer || []);

self.onmessage = async (e) => {
  if (!e.data || e.data.cmd !== 'open') return;
  try {
    await open(e.data.buffer);
  } catch (err) {
    post({ type: 'error', message: String((err && err.message) || err) });
  }
};

async function open(buffer) {
  post({ type: 'progress', stage: 'engine' });
  const api = new WebIFC.IfcAPI();
  api.SetWasmPath(WASM_DIR, true);
  // GitHub Pages cannot send the headers a multithreaded build needs
  await api.Init(undefined, true);

  post({ type: 'progress', stage: 'parse' });
  const id = api.OpenModel(new Uint8Array(buffer), {
    COORDINATE_TO_ORIGIN: true,     // shared coordinates put a model km from 0,0,0
    CIRCLE_SEGMENTS: 16,
  });
  if (!(id >= 0)) throw new Error('web-ifc could not open it');
  const schema = String(api.GetModelSchema(id) || '');
  const unit = lengthUnit(api, id);

  const shapes = [], shapeOf = new Map();     // geometry expressID -> index in shapes, or -1 when empty
  const colors = [], colorOf = new Map();     // quantised rgba -> index
  const useShape = [], useColor = [], useMatrix = [];
  const elements = new Set();
  let last = 0;

  api.StreamAllMeshes(id, (mesh, index, total) => {
    if (index - last > 40 || index === total - 1) {
      last = index;
      post({ type: 'progress', stage: 'geometry', done: index + 1, total });
    }
    if (SKIP.has(api.GetLineType(id, mesh.expressID))) return;
    const placed = mesh.geometries;
    for (let i = 0; i < placed.size(); i++) {
      const pg = placed.get(i);
      let s = shapeOf.get(pg.geometryExpressID);
      if (s === undefined) {
        s = readShape(api, id, pg.geometryExpressID, shapes);
        shapeOf.set(pg.geometryExpressID, s);
      }
      if (s < 0) continue;
      const c = pg.color;
      const key = `${q(c.x)},${q(c.y)},${q(c.z)},${q(c.w)}`;
      let ci = colorOf.get(key);
      if (ci === undefined) {
        ci = colors.length / 4;
        colorOf.set(key, ci);
        colors.push(c.x, c.y, c.z, c.w);
      }
      useShape.push(s);
      useColor.push(ci);
      const m = pg.flatTransformation;
      for (let k = 0; k < 16; k++) useMatrix.push(m[k]);
      elements.add(mesh.expressID);
    }
  });
  api.CloseModel(id);

  const out = {
    type: 'model', schema, unit, elements: elements.size,
    shapes, colors: Float32Array.from(colors),
    useShape: Int32Array.from(useShape), useColor: Int32Array.from(useColor), useMatrix: Float64Array.from(useMatrix),
  };
  const transfer = [out.colors.buffer, out.useShape.buffer, out.useColor.buffer, out.useMatrix.buffer];
  for (const s of shapes) transfer.push(s.pos.buffer, s.nor.buffer, s.idx.buffer);
  post(out, transfer);
}

const q = (v) => Math.round(v * 255);

// one shape: corner points and normals in the file's own units, three corners per triangle
function readShape(api, id, geometryID, shapes) {
  const geom = api.GetGeometry(id, geometryID);
  try {
    const v = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
    const idx = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
    if (!v.length || idx.length < 3) return -1;
    const n = v.length / 6;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    for (let k = 0, j = 0; k < v.length; k += 6, j += 3) {
      pos[j] = v[k]; pos[j + 1] = v[k + 1]; pos[j + 2] = v[k + 2];
      nor[j] = v[k + 3]; nor[j + 1] = v[k + 4]; nor[j + 2] = v[k + 5];
    }
    shapes.push({ pos, nor, idx: Uint32Array.from(idx.subarray(0, idx.length - (idx.length % 3))) });
    return shapes.length - 1;
  } finally {
    geom.delete();
  }
}

// the length unit the file says it uses, in words; web-ifc returns metres whatever it is
function lengthUnit(api, id) {
  const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);
  try {
    const si = api.GetLineIDsWithType(id, WebIFC.IFCSIUNIT);
    for (let i = 0; i < si.size(); i++) {
      const line = api.GetLine(id, si.get(i));
      if (val(line.UnitType) !== 'LENGTHUNIT') continue;
      const prefix = val(line.Prefix);
      return { MILLI: 'millimetres', CENTI: 'centimetres', DECI: 'decimetres', KILO: 'kilometres' }[prefix] || (prefix ? '' : 'metres');
    }
    const conv = api.GetLineIDsWithType(id, WebIFC.IFCCONVERSIONBASEDUNIT);
    for (let i = 0; i < conv.size(); i++) {
      const line = api.GetLine(id, conv.get(i));
      if (val(line.UnitType) !== 'LENGTHUNIT') continue;
      const name = String(val(line.Name) || '').toLowerCase();
      return name.startsWith('inch') ? 'inches' : name.startsWith('foot') || name.startsWith('feet') ? 'feet' : '';
    }
  } catch { /* the unit is only for the message; the sizes are already in metres */ }
  return '';
}

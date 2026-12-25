// (v390) Bind-pose positions for GLBs whose vertex data is quantized (KHR_mesh_quantization).
// CE-41's rebuilt characters store POSITION normalized in each mesh's own local frame; the mesh node's skin
// inverse-bind matrices carry the de-quantization scale. Raw accessor values are therefore not metres.
// bindPositions(j, acc, nodeIndex) returns the vertices skinned at bind pose (jointWorld * inverseBind * p),
// which is exactly what the raw accessor held for the older un-quantized exports.
'use strict';
function local(n) {
  const M = new Float64Array(16);
  if (n.matrix) { for (let i = 0; i < 16; i++) M[i] = n.matrix[i]; return M; }
  let x = 0, y = 0, z = 0, w = 1;
  if (n.rotation) [x, y, z, w] = n.rotation;
  const s = n.scale || [1, 1, 1], t = n.translation || [0, 0, 0];
  const r = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w),
             2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w),
             2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)];
  // column-major
  M[0] = r[0] * s[0]; M[1] = r[1] * s[0]; M[2] = r[2] * s[0];
  M[4] = r[3] * s[1]; M[5] = r[4] * s[1]; M[6] = r[5] * s[1];
  M[8] = r[6] * s[2]; M[9] = r[7] * s[2]; M[10] = r[8] * s[2];
  M[12] = t[0]; M[13] = t[1]; M[14] = t[2]; M[15] = 1;
  return M;
}
function mul(A, B) { const O = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let v = 0; for (let k = 0; k < 4; k++) v += A[k * 4 + r] * B[c * 4 + k]; O[c * 4 + r] = v; } return O; }
function parents(j) { const p = new Map(); j.nodes.forEach((n, i) => (n.children || []).forEach(c => p.set(c, i))); return p; }
function world(j, i, par, cache) {
  if (cache.has(i)) return cache.get(i);
  let M = local(j.nodes[i]);
  if (par.has(i)) M = mul(world(j, par.get(i), par, cache), M);
  cache.set(i, M); return M;
}
function isQuantized(j, prim) { const a = j.accessors[prim.attributes.POSITION]; return a.componentType !== 5126; }
function bindPositions(j, acc, nodeIndex) {
  const node = j.nodes[nodeIndex], prim = j.meshes[node.mesh].primitives[0];
  const P = acc(prim.attributes.POSITION);
  if (node.skin == null) return P;
  const skin = j.skins[node.skin];
  const ibm = acc(skin.inverseBindMatrices);
  const par = parents(j), cache = new Map();
  const SM = skin.joints.map((jn, k) => { const I = new Float64Array(16); for (let q = 0; q < 16; q++) I[q] = ibm[k * 16 + q]; return mul(world(j, jn, par, cache), I); });
  const JI = prim.attributes.JOINTS_0 != null ? acc(prim.attributes.JOINTS_0) : null;
  const WT = prim.attributes.WEIGHTS_0 != null ? acc(prim.attributes.WEIGHTS_0) : null;
  const out = new Float32Array(P.length), n = P.length / 3;
  for (let v = 0; v < n; v++) {
    const px = P[v * 3], py = P[v * 3 + 1], pz = P[v * 3 + 2];
    let ox = 0, oy = 0, oz = 0, wsum = 0;
    for (let c = 0; c < 4; c++) {
      const w = WT ? WT[v * 4 + c] : (c === 0 ? 1 : 0);
      if (!(w > 0)) continue;
      const M = SM[JI ? Math.round(JI[v * 4 + c]) : 0];
      ox += w * (M[0] * px + M[4] * py + M[8] * pz + M[12]);
      oy += w * (M[1] * px + M[5] * py + M[9] * pz + M[13]);
      oz += w * (M[2] * px + M[6] * py + M[10] * pz + M[14]);
      wsum += w;
    }
    if (wsum > 0 && Math.abs(wsum - 1) > 1e-3) { ox /= wsum; oy /= wsum; oz /= wsum; }
    out[v * 3] = ox; out[v * 3 + 1] = oy; out[v * 3 + 2] = oz;
  }
  return out;
}
module.exports = { bindPositions, isQuantized };

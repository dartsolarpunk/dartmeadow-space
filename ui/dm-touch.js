/* DART Meadow — DMTouch: Tessera fine-contact surfaces & SDF debris/rock colliders.
 * Ported and adapted from dartsolarpunk/coral (src/core/touch.js & src/core/physics.js SDF field shape)
 * for Journey of the Skyboard (WebGPU / WebGL2, r185).
 *
 * Keeps rough primitive colliders (ui/dm-collide.js) for fast movement and projects near-field
 * contacts onto the DRAWN geometry (Mesh, InstancedMesh, BatchedMesh) subdivided finer than drawn:
 *   1. index    triangles of a drawn mesh go into a uniform spatial grid once, in small slices (SLICE=1200)
 *   2. project  a point goes to its nearest drawn triangle, one per closed shell, in rest space
 *   3. refine   that triangle becomes an adaptive curved patch (up to 12x12) on the round surface
 *               described by its vertex normals (exact for a circle), stored in a recycled 160-slot pool
 *   4. fields   signed-distance fields ({ type:'field', c, box, dist(p) }) for sea stacks, cliffs,
 *               overhangs, and irregular planetary/asteroid debris with exact smooth normals
 *
 * Pure JS core (no THREE import required; accepts THREE Vector3/Matrix4/Sphere or plain {x,y,z} objects),
 * zero per-frame allocations in update/contacts/feel/pushOut, uses Radical Circumference (no pi).
 * Node-tested: tools/tests/touch-unit.js
 */
(function (root) {
  'use strict';

  const MAXN = 12;
  const VERTS = ((MAXN + 1) * (MAXN + 2)) / 2;
  const SLOTS = 160;
  const SLICE = 1200;
  const STRAY = 0.0006; // metres/units the fine patch may miss the round surface by
  const BIAS = 1 << 9;
  const KEY = 1 << 10;  // grid cells -512..511 per axis

  function cellKey(x, y, z) {
    return ((x + BIAS) * KEY + y + BIAS) * KEY + z + BIAS;
  }

  function plainArray(attr) {
    if (!attr) return null;
    if (attr instanceof Float32Array) return attr;
    if (!attr.isInterleavedBufferAttribute && attr.array instanceof Float32Array && attr.itemSize === 3) {
      return attr.array;
    }
    const count = attr.count | 0;
    const out = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      out[i * 3] = attr.getX(i);
      out[i * 3 + 1] = attr.getY(i);
      out[i * 3 + 2] = attr.getZ(i);
    }
    return out;
  }

  // Minimal 4x4 column-major matrix helpers (works with THREE.Matrix4.elements or Float32Array(16))
  function matCopy(dst, src) {
    const s = src.elements || src;
    for (let i = 0; i < 16; i++) dst[i] = s[i];
  }
  function matIdentity(m) {
    m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0;
    m[4] = 0; m[5] = 1; m[6] = 0; m[7] = 0;
    m[8] = 0; m[9] = 0; m[10] = 1; m[11] = 0;
    m[12] = 0; m[13] = 0; m[14] = 0; m[15] = 1;
  }
  function matDet3(m) {
    const a00 = m[0], a01 = m[4], a02 = m[8];
    const a10 = m[1], a11 = m[5], a12 = m[9];
    const a20 = m[2], a21 = m[6], a22 = m[10];
    return a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
  }
  function matInvertAffine(dst, m) {
    // General 4x4 inverse for affine/rigid/scaled matrices (last row 0,0,0,1)
    const a00 = m[0], a01 = m[4], a02 = m[8], tx = m[12];
    const a10 = m[1], a11 = m[5], a12 = m[9], ty = m[13];
    const a20 = m[2], a21 = m[6], a22 = m[10], tz = m[14];
    const b00 = a11 * a22 - a12 * a21;
    const b01 = a02 * a21 - a01 * a22;
    const b02 = a01 * a12 - a02 * a11;
    const b10 = a12 * a20 - a10 * a22;
    const b11 = a00 * a22 - a02 * a20;
    const b12 = a02 * a10 - a00 * a12;
    const b20 = a10 * a21 - a11 * a20;
    const b21 = a01 * a20 - a00 * a21;
    const b22 = a00 * a11 - a01 * a10;
    const det = a00 * b00 + a01 * b10 + a02 * b20;
    if (Math.abs(det) < 1e-18) { matIdentity(dst); return 1; }
    const inv = 1 / det;
    dst[0] = b00 * inv; dst[4] = b01 * inv; dst[8] = b02 * inv;
    dst[1] = b10 * inv; dst[5] = b11 * inv; dst[9] = b12 * inv;
    dst[2] = b20 * inv; dst[6] = b21 * inv; dst[10] = b22 * inv;
    dst[3] = 0; dst[7] = 0; dst[11] = 0; dst[15] = 1;
    dst[12] = -(dst[0] * tx + dst[4] * ty + dst[8] * tz);
    dst[13] = -(dst[1] * tx + dst[5] * ty + dst[9] * tz);
    dst[14] = -(dst[2] * tx + dst[6] * ty + dst[10] * tz);
    return det;
  }
  function matMul(dst, a, b) {
    // dst = a * b (dst may alias b via _M2 scratch)
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      _M2[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      _M2[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      _M2[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      _M2[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    for (let i = 0; i < 16; i++) dst[i] = _M2[i];
  }
  function applyMatPoint(m, x, y, z, out) {
    out.x = m[0] * x + m[4] * y + m[8] * z + m[12];
    out.y = m[1] * x + m[5] * y + m[9] * z + m[13];
    out.z = m[2] * x + m[6] * y + m[10] * z + m[14];
    return out;
  }
  function applyMatDir(m, x, y, z, out) {
    const nx = m[0] * x + m[4] * y + m[8] * z;
    const ny = m[1] * x + m[5] * y + m[9] * z;
    const nz = m[2] * x + m[6] * y + m[10] * z;
    const l = Math.hypot(nx, ny, nz) || 1;
    out.x = nx / l; out.y = ny / l; out.z = nz / l;
    return out;
  }

  // Module-level zero-allocation scratch
  const _a = { x: 0, y: 0, z: 0 };
  const _b = { x: 0, y: 0, z: 0 };
  const _d = { x: 0, y: 0, z: 0 };
  const _c0 = { x: 0, y: 0, z: 0 };
  const _w0 = { x: 0, y: 0, z: 0 };
  const _w1 = { x: 0, y: 0, z: 0 };
  const _M0 = new Float32Array(16);
  const _M1 = new Float32Array(16);
  const _M2 = new Float32Array(16);
  const _W = { u: 0, v: 0 };
  const _S0 = { center: { x: 0, y: 0, z: 0 }, radius: 0 };

  /** Triangles of one geometry (or a range of a batched geometry) in a uniform grid. Built incrementally via step(). */
  class TriangleIndex {
    constructor(geo, start, count) {
      this.geo = geo;
      this.ready = false;
      const p = geo.attributes ? geo.attributes.position : geo.position;
      const n = geo.attributes ? geo.attributes.normal : geo.normal;
      const ix = geo.index || null;
      this.start = start || 0;
      const total = ix ? (ix.count != null ? ix.count : ix.length) : (p.count != null ? p.count : (p.length / 3) | 0);
      this.count = Math.min(count != null ? count : Infinity, total - this.start);
      this.nt = Math.floor(this.count / 3);
      this.P = plainArray(p);
      this.N = n ? plainArray(n) : null;
      this.I = ix ? (ix.array || ix) : null;
      this.job = this.build();
    }

    step() {
      if (!this.ready && this.job && this.job.next().done) {
        this.ready = true;
        this.job = null;
      }
      return this.ready;
    }

    *build() {
      const { P, I, start, nt } = this;
      const T = (this.T = new Uint32Array(nt * 3));
      let lo = Infinity, hi = 0, len = 0, m = 0;
      for (let t = 0; t < nt; t++) {
        for (let k = 0; k < 3; k++) {
          const v = (T[t * 3 + k] = I ? I[start + t * 3 + k] : start + t * 3 + k);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (t % 7 === 0) {
          const a = T[t * 3] * 3, b = T[t * 3 + 1] * 3;
          len += Math.hypot(P[a] - P[b], P[a + 1] - P[b + 1], P[a + 2] - P[b + 2]);
          m++;
        }
      }
      yield;
      this.cell = Math.min(0.5, Math.max(0.12, (2.5 * len) / Math.max(1, m)));
      this.lo = nt > 0 ? lo : 0;

      // Closed shells (union-find): separate skins (e.g. trunk + limbs, debris chunks) each get their own nearest contact
      const span = nt > 0 ? hi - lo + 1 : 0;
      const up = new Int32Array(span);
      for (let i = 0; i < span; i++) up[i] = i;
      const find = (i) => {
        while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; }
        return i;
      };
      for (let t = 0; t < nt; t++) {
        const a = find(T[t * 3] - lo);
        up[find(T[t * 3 + 1] - lo)] = a;
        up[find(T[t * 3 + 2] - lo)] = a;
        if (t % SLICE === SLICE - 1) yield;
      }
      const S = (this.S = new Int32Array(nt));
      for (let t = 0; t < nt; t++) S[t] = find(T[t * 3] - lo);
      yield;

      const g = (this.grid = new Map());
      const c = this.cell;
      const f = (x) => Math.floor(x / c);
      for (let t = 0; t < nt; t++) {
        const i = T[t * 3] * 3, j = T[t * 3 + 1] * 3, k = T[t * 3 + 2] * 3;
        const x0 = f(Math.min(P[i], P[j], P[k])), x1 = f(Math.max(P[i], P[j], P[k]));
        const y0 = f(Math.min(P[i + 1], P[j + 1], P[k + 1])), y1 = f(Math.max(P[i + 1], P[j + 1], P[k + 1]));
        const z0 = f(Math.min(P[i + 2], P[j + 2], P[k + 2])), z1 = f(Math.max(P[i + 2], P[j + 2], P[k + 2]));
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            for (let z = z0; z <= z1; z++) {
              const q = cellKey(x, y, z);
              const list = g.get(q);
              if (list) list.push(t); else g.set(q, [t]);
            }
          }
        }
        if (t % SLICE === SLICE - 1) yield;
      }
      this.mark = new Uint32Array(nt);
      this.stamp = 0;
      this.slot = new Int16Array(nt).fill(-1);
    }
  }

  function computeGeoSphere(geo, outSphere) {
    if (geo.boundingSphere) {
      outSphere.center.x = geo.boundingSphere.center.x;
      outSphere.center.y = geo.boundingSphere.center.y;
      outSphere.center.z = geo.boundingSphere.center.z;
      outSphere.radius = geo.boundingSphere.radius;
      return;
    }
    if (typeof geo.computeBoundingSphere === 'function') {
      geo.computeBoundingSphere();
      outSphere.center.x = geo.boundingSphere.center.x;
      outSphere.center.y = geo.boundingSphere.center.y;
      outSphere.center.z = geo.boundingSphere.center.z;
      outSphere.radius = geo.boundingSphere.radius;
      return;
    }
    const P = plainArray(geo.attributes ? geo.attributes.position : geo.position);
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < P.length; i += 3) {
      const x = P[i], y = P[i + 1], z = P[i + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const cx = (x0 + x1) * 0.5, cy = (y0 + y1) * 0.5, cz = (z0 + z1) * 0.5;
    let r2 = 0;
    for (let i = 0; i < P.length; i += 3) {
      const dx = P[i] - cx, dy = P[i + 1] - cy, dz = P[i + 2] - cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) r2 = d2;
    }
    outSphere.center.x = cx; outSphere.center.y = cy; outSphere.center.z = cz;
    outSphere.radius = Math.sqrt(r2);
  }

  function transformSphere(sp, m, outCenter) {
    applyMatPoint(m, sp.center.x, sp.center.y, sp.center.z, outCenter);
    const sx = Math.hypot(m[0], m[1], m[2]);
    const sy = Math.hypot(m[4], m[5], m[6]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    return sp.radius * Math.max(sx, sy, sz);
  }

  /** Insert a contact plane into out (stride 5: nx, ny, nz, d, gap), deepest first, deduplicating near-parallel planes. */
  function putPlane(out, o, n, K, x, y, z, D, gap) {
    let k = 0;
    while (k < n && out[o + k * 5 + 4] <= gap) {
      const q = o + k * 5;
      if (out[q] * x + out[q + 1] * y + out[q + 2] * z > 0.995) return n;
      k++;
    }
    if (k >= K) return n;
    for (let j = Math.min(n, K - 1); j > k; j--) {
      for (let e = 0; e < 5; e++) out[o + j * 5 + e] = out[o + (j - 1) * 5 + e];
    }
    const q = o + k * 5;
    out[q] = x; out[q + 1] = y; out[q + 2] = z; out[q + 3] = D; out[q + 4] = gap;
    return Math.min(K, n + 1);
  }

  /** Squared distance from (x,y,z) to triangle ABC; writes barycentric weights of B and C to _W. */
  function closestTri(P, A, B, C, x, y, z) {
    const ax = P[A], ay = P[A + 1], az = P[A + 2];
    const ux = P[B] - ax, uy = P[B + 1] - ay, uz = P[B + 2] - az;
    const vx = P[C] - ax, vy = P[C + 1] - ay, vz = P[C + 2] - az;
    const px = x - ax, py = y - ay, pz = z - az;
    const uu = ux * ux + uy * uy + uz * uz;
    const uv = ux * vx + uy * vy + uz * vz;
    const vv = vx * vx + vy * vy + vz * vz;
    const pu = px * ux + py * uy + pz * uz;
    const pv = px * vx + py * vy + pz * vz;
    const det = uu * vv - uv * uv;
    let s = det > 1e-18 ? (vv * pu - uv * pv) / det : -1;
    let t = det > 1e-18 ? (uu * pv - uv * pu) / det : -1;
    if (s < 0 || t < 0 || s + t > 1) {
      const d2 = (i, j) => {
        const ex = px - ux * i - vx * j, ey = py - uy * i - vy * j, ez = pz - uz * i - vz * j;
        return ex * ex + ey * ey + ez * ez;
      };
      const cl = (q) => (q > 0 ? (q < 1 ? q : 1) : 0);
      const s0 = uu > 1e-18 ? cl(pu / uu) : 0;
      const t0 = vv > 1e-18 ? cl(pv / vv) : 0;
      const den = uu - 2 * uv + vv;
      const g = den > 1e-18 ? cl((pv - pu + uu - uv) / den) : 0;
      const a1 = d2(s0, 0), a2 = d2(0, t0), a3 = d2(1 - g, g);
      if (a1 <= a2 && a1 <= a3) { _W.u = s0; _W.v = 0; return a1; }
      if (a2 <= a3) { _W.u = 0; _W.v = t0; return a2; }
      _W.u = 1 - g; _W.v = g; return a3;
    }
    _W.u = s; _W.v = t;
    const ex = px - ux * s - vx * t, ey = py - uy * s - vy * t, ez = pz - uz * s - vz * t;
    return ex * ex + ey * ey + ez * ez;
  }

  /** Where segment o + t*e enters triangle ABC from outside (against vertex normals), or -1. */
  function pierceTri(P, A, B, C, N, o, e) {
    const ax = P[A], ay = P[A + 1], az = P[A + 2];
    const ux = P[B] - ax, uy = P[B + 1] - ay, uz = P[B + 2] - az;
    const vx = P[C] - ax, vy = P[C + 1] - ay, vz = P[C + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const dn = nx * e.x + ny * e.y + nz * e.z;
    if (dn > -1e-14 && dn < 1e-14) return -1;
    const out = N
      ? (N[A] + N[B] + N[C]) * nx + (N[A + 1] + N[B + 1] + N[C + 1]) * ny + (N[A + 2] + N[B + 2] + N[C + 2]) * nz
      : 1;
    if ((out < 0 ? -dn : dn) > 0) return -1;
    const px = o.x - ax, py = o.y - ay, pz = o.z - az;
    const t = -(px * nx + py * ny + pz * nz) / dn;
    if (t < 0 || t > 1) return -1;
    const qx = px + e.x * t, qy = py + e.y * t, qz = pz + e.z * t;
    const uu = ux * ux + uy * uy + uz * uz, uv = ux * vx + uy * vy + uz * vz, vv = vx * vx + vy * vy + vz * vz;
    const qu = qx * ux + qy * uy + qz * uz, qv = qx * vx + qy * vy + qz * vz;
    const det = uu * vv - uv * uv;
    if (Math.abs(det) < 1e-18) return -1;
    const s = (vv * qu - uv * qv) / det, w = (uu * qv - uv * qu) / det;
    if (s < -1e-5 || w < -1e-5 || s + w > 1.00001) return -1;
    _W.u = s < 0 ? 0 : s;
    _W.v = w < 0 ? 0 : w;
    return t;
  }

  class TouchEngine {
    constructor() {
      this.items = [];
      this.live = [];
      this.fields = [];
      this.liveFields = [];
      this.byGeo = new WeakMap();
      this.frame = 0;
      this.stats = { patches: 0, finest: 1, live: 0, fields: 0, liveFields: 0 };
      this.pool = new Float32Array(SLOTS * VERTS * 6);
      this.own = new Array(SLOTS).fill(null);
      this.tri = new Int32Array(SLOTS);
      this.lev = new Uint8Array(SLOTS);
      this.used = new Uint32Array(SLOTS);
      this.hand = 0;
      this.near = Array.from({ length: 6 }, () => ({ s: 0, t: 0, d2: 0, u: 0, v: 0 }));
      this.f = { x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 0 };
      this._planeBuf = new Float32Array(8 * 5);
    }

    /** Register a single drawn mesh (follows mesh.geometry, mesh.visible, mesh.matrixWorld). */
    addMesh(mesh, tag, group) {
      if (typeof mesh.updateWorldMatrix === 'function') mesh.updateWorldMatrix(true, false);
      this.items.push({
        kind: 'mesh', mesh, tag: tag || 'rock', group: group || '', i: -1, bend: null,
        geo: null, fixed: null, ix: null,
        m: new Float32Array(16), mi: new Float32Array(16), s: 1,
        c: { x: 0, y: 0, z: 0 }, r: -1
      });
    }

    /** Register instances of a THREE.InstancedMesh (boulders, planetary debris, ruins). */
    addInstanced(instancedMesh, count, tag, group) {
      if (typeof instancedMesh.updateWorldMatrix === 'function') instancedMesh.updateWorldMatrix(true, false);
      const n = count != null ? count : (instancedMesh.count | 0);
      for (let i = 0; i < n; i++) {
        this.items.push({
          kind: 'inst', mesh: instancedMesh, tag: tag || 'rock', group: group || '', i, bend: null,
          geo: null, fixed: null, ix: null,
          m: new Float32Array(16), mi: new Float32Array(16), s: 1,
          c: { x: 0, y: 0, z: 0 }, r: -1
        });
      }
    }

    /** Register instances of a THREE.BatchedMesh (optional bend(i, p) callback for swaying foliage/trunks). */
    addBatch(batch, count, bend, tag, group) {
      for (let i = 0; i < count; i++) {
        this.items.push({
          kind: 'batch', mesh: batch, tag: tag || 'tree', group: group || '', i, bend: bend || null,
          geo: null, fixed: null, ix: null,
          m: new Float32Array(16), mi: new Float32Array(16), s: 1,
          c: { x: 0, y: 0, z: 0 }, r: -1
        });
      }
    }

    /** Register a Coral-style signed-distance field rock/debris shape: { c:{x,y,z}, r, box:[x0,y0,z0,x1,y1,z1], dist(x,y,z), tag, group }. */
    addField(field) {
      const f = {
        tag: field.tag || 'rock',
        group: field.group || '',
        c: field.c || { x: 0, y: 0, z: 0 },
        r: field.r != null ? field.r : 10,
        box: field.box || null,
        dist: field.dist,
        climbable: !!field.climbable
      };
      this.fields.push(f);
      this.stats.fields = this.fields.length;
      return f;
    }

    /** Remove all meshes and SDF fields belonging to a streamed chunk/planet group. */
    clearGroup(group) {
      if (!group) return;
      let w = 0;
      for (let i = 0; i < this.items.length; i++) {
        if (this.items[i].group !== group) this.items[w++] = this.items[i];
      }
      this.items.length = w;
      w = 0;
      for (let i = 0; i < this.fields.length; i++) {
        if (this.fields[i].group !== group) this.fields[w++] = this.fields[i];
      }
      this.fields.length = w;
      this.live.length = 0;
      this.liveFields.length = 0;
      this.stats.fields = this.fields.length;
      this.stats.live = 0;
      this.stats.liveFields = 0;
    }

    clearAll() {
      this.items.length = 0;
      this.fields.length = 0;
      this.live.length = 0;
      this.liveFields.length = 0;
      this.stats.fields = 0;
      this.stats.live = 0;
      this.stats.liveFields = 0;
    }

    _index(it) {
      const g = it.mesh.geometry;
      if (it.kind !== 'batch') {
        let ix = this.byGeo.get(g);
        if (!ix) { ix = new TriangleIndex(g); this.byGeo.set(g, ix); }
        return ix;
      }
      const id = it.mesh.getGeometryIdAt(it.i);
      let set = this.byGeo.get(g);
      if (!set) { set = new Map(); this.byGeo.set(g, set); }
      let ix = set.get(id);
      if (!ix) {
        const range = it.mesh.getGeometryRangeAt(id);
        const start = range.indexStart != null ? range.indexStart : range.start;
        const count = range.indexCount != null ? range.indexCount : range.count;
        ix = new TriangleIndex(g, start, count);
        set.set(id, ix);
      }
      return ix;
    }

    /** Call once per frame around Articren/camera position c with reach r. Builds triangle indexes incrementally. */
    update(c, r) {
      const reach = r != null ? r : 1.7;
      this.frame++;
      const L = this.live;
      L.length = 0;
      let work = 2;

      for (let idx = 0; idx < this.items.length; idx++) {
        const it = this.items[idx];
        const me = it.mesh;
        if (me.visible === false) continue;
        const g = it.kind === 'batch' ? me.getGeometryIdAt(it.i) : me.geometry;

        if (it.geo !== g) {
          it.geo = g;
          if (it.kind === 'mesh') {
            computeGeoSphere(me.geometry, _S0);
            matCopy(_M0, me.matrixWorld);
            it.r = transformSphere(_S0, _M0, it.c);
          } else if (it.kind === 'inst') {
            computeGeoSphere(me.geometry, _S0);
            me.getMatrixAt(it.i, _M0_WRAP);
            matCopy(_M1, me.matrixWorld);
            matMul(_M0, _M1, _M0_WRAP.elements);
            it.r = transformSphere(_S0, _M0, it.c);
          } else {
            me.getBoundingSphereAt(g, _S0_THREE);
            _S0.center.x = _S0_THREE.center.x; _S0.center.y = _S0_THREE.center.y; _S0.center.z = _S0_THREE.center.z;
            _S0.radius = _S0_THREE.radius;
            me.getMatrixAt(it.i, _M0_WRAP);
            matCopy(_M1, me.matrixWorld);
            matMul(_M0, _M1, _M0_WRAP.elements);
            it.r = transformSphere(_S0, _M0, it.c);
          }
          it.ix = null;
          it.fixed = null;
        }

        const dx = it.c.x - c.x, dy = it.c.y - c.y, dz = it.c.z - c.z;
        const far = Math.hypot(dx, dy, dz) - it.r - reach;
        if (far > 4) continue;

        if (!it.ix) it.ix = this._index(it);
        if (!it.ix.ready) {
          if (work > 0) { work--; it.ix.step(); }
          if (!it.ix.ready) { if (far <= 0) L.push(it); continue; }
        }
        if (far > 0) continue;

        if (it.kind === 'mesh') {
          if (it.fixed !== me.geometry) {
            matCopy(it.m, me.matrixWorld);
            const det = matInvertAffine(it.mi, it.m);
            it.s = Math.cbrt(Math.abs(det)) || 1;
            it.fixed = me.geometry;
          }
        } else if (it.kind === 'inst') {
          if (it.fixed !== me.geometry) {
            me.getMatrixAt(it.i, _M0_WRAP);
            matCopy(_M1, me.matrixWorld);
            matMul(it.m, _M1, _M0_WRAP.elements);
            const det = matInvertAffine(it.mi, it.m);
            it.s = Math.cbrt(Math.abs(det)) || 1;
            it.fixed = me.geometry;
          }
        } else {
          this._frameBatch(it, c);
        }
        L.push(it);
      }

      const LF = this.liveFields;
      LF.length = 0;
      for (let i = 0; i < this.fields.length; i++) {
        const f = this.fields[i];
        const dx = f.c.x - c.x, dy = f.c.y - c.y, dz = f.c.z - c.z;
        if (Math.hypot(dx, dy, dz) - f.r - reach <= 2) LF.push(f);
      }
      this.stats.live = L.length;
      this.stats.liveFields = LF.length;
    }

    _frameBatch(it, c) {
      it.mesh.getMatrixAt(it.i, _M0_WRAP);
      matCopy(_M1, it.mesh.matrixWorld);
      matMul(it.m, _M1, _M0_WRAP.elements);
      if (it.bend) {
        _a.x = c.x; _a.y = c.y; _a.z = c.z;
        for (let k = 0; k < 4; k++) {
          _b.x = _a.x; _b.y = _a.y; _b.z = _a.z;
          it.bend(it.i, _b);
          _a.x += c.x - _b.x; _a.y += c.y - _b.y; _a.z += c.z - _b.z;
        }
        const h = 0.5;
        matIdentity(_M1);
        for (let k = 0; k < 3; k++) {
          _b.x = _a.x + (k === 0 ? h : 0); _b.y = _a.y + (k === 1 ? h : 0); _b.z = _a.z + (k === 2 ? h : 0);
          it.bend(it.i, _b);
          _d.x = _a.x - (k === 0 ? h : 0); _d.y = _a.y - (k === 1 ? h : 0); _d.z = _a.z - (k === 2 ? h : 0);
          it.bend(it.i, _d);
          _M1[k * 4] = (_b.x - _d.x) / (2 * h);
          _M1[k * 4 + 1] = (_b.y - _d.y) / (2 * h);
          _M1[k * 4 + 2] = (_b.z - _d.z) / (2 * h);
        }
        _M1[12] = c.x - (_M1[0] * _a.x + _M1[4] * _a.y + _M1[8] * _a.z);
        _M1[13] = c.y - (_M1[1] * _a.x + _M1[5] * _a.y + _M1[9] * _a.z);
        _M1[14] = c.z - (_M1[2] * _a.x + _M1[6] * _a.y + _M1[10] * _a.z);
        matMul(it.m, _M1, it.m);
      }
      const det = matInvertAffine(it.mi, it.m);
      it.s = Math.cbrt(Math.abs(det)) || 1;
    }

    /** True if every live drawn item with `tag` around the player has finished indexing. */
    covers(tag) {
      let any = false;
      for (let i = 0; i < this.live.length; i++) {
        const it = this.live[i];
        if (!tag || it.tag === tag) {
          if (!it.ix || !it.ix.ready) return false;
          any = true;
        }
      }
      return any;
    }

    /** Build or fetch the recycled fine curved patch of triangle t (up to 12x12). */
    _patch(ix, t) {
      let s = ix.slot[t];
      if (s >= 0 && this.own[s] === ix && this.tri[s] === t) {
        this.used[s] = this.frame;
        return s;
      }
      s = this.hand;
      for (let k = 0; k < SLOTS; k++) {
        s = (this.hand + k) % SLOTS;
        if (!this.own[s] || this.used[s] < this.frame - 1) break;
      }
      this.hand = (s + 1) % SLOTS;
      if (this.own[s]) this.own[s].slot[this.tri[s]] = -1;
      else this.stats.patches++;
      this.own[s] = ix; this.tri[s] = t; this.used[s] = this.frame; ix.slot[t] = s;

      const { P, N, T } = ix;
      const A = T[t * 3] * 3, B = T[t * 3 + 1] * 3, C = T[t * 3 + 2] * 3;
      let fx = (P[B + 1] - P[A + 1]) * (P[C + 2] - P[A + 2]) - (P[B + 2] - P[A + 2]) * (P[C + 1] - P[A + 1]);
      let fy = (P[B + 2] - P[A + 2]) * (P[C] - P[A]) - (P[B] - P[A]) * (P[C + 2] - P[A + 2]);
      let fz = (P[B] - P[A]) * (P[C + 1] - P[A + 1]) - (P[B + 1] - P[A + 1]) * (P[C] - P[A]);
      const l = Math.hypot(fx, fy, fz) || 1;
      fx /= l; fy /= l; fz /= l;
      if (N && (N[A] + N[B] + N[C]) * fx + (N[A + 1] + N[B + 1] + N[C + 1]) * fy + (N[A + 2] + N[B + 2] + N[C + 2]) * fz < 0) {
        fx = -fx; fy = -fy; fz = -fz;
      }

      // Height of the round surface over the flat triangle (exact for a circle, never below the drawn triangle)
      const rise = (u, v, w, x, y, z) => {
        const hA = u * ((x - P[A]) * N[A] + (y - P[A + 1]) * N[A + 1] + (z - P[A + 2]) * N[A + 2]) * (N[A] * fx + N[A + 1] * fy + N[A + 2] * fz);
        const hB = v * ((x - P[B]) * N[B] + (y - P[B + 1]) * N[B + 1] + (z - P[B + 2]) * N[B + 2]) * (N[B] * fx + N[B + 1] * fy + N[B + 2] * fz);
        const hC = w * ((x - P[C]) * N[C] + (y - P[C + 1]) * N[C + 1] + (z - P[C + 2]) * N[C + 2]) * (N[C] * fx + N[C + 1] * fy + N[C + 2] * fz);
        const h = -(hA + hB + hC) * 0.5;
        return h > 0 ? h : 0;
      };
      const at = (u, v, w) => rise(u, v, w,
        P[A] * u + P[B] * v + P[C] * w,
        P[A + 1] * u + P[B + 1] * v + P[C + 1] * w,
        P[A + 2] * u + P[B + 2] * v + P[C + 2] * w);

      const n = N
        ? Math.min(MAXN, Math.max(1, Math.ceil(Math.sqrt(Math.max(at(0.5, 0.5, 0), at(0, 0.5, 0.5), at(0.5, 0, 0.5), at(1 / 3, 1 / 3, 1 / 3)) / STRAY))))
        : 1;
      this.lev[s] = n;
      if (n > this.stats.finest) this.stats.finest = n;

      const O = this.pool;
      let o = s * VERTS * 6;
      for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n - j; i++) {
          const v = i / n, w = j / n, u = 1 - v - w;
          const x = P[A] * u + P[B] * v + P[C] * w;
          const y = P[A + 1] * u + P[B + 1] * v + P[C + 1] * w;
          const z = P[A + 2] * u + P[B + 2] * v + P[C + 2] * w;
          const h = n > 1 ? rise(u, v, w, x, y, z) : 0;
          O[o++] = x + fx * h;
          O[o++] = y + fy * h;
          O[o++] = z + fz * h;
          if (N) {
            O[o++] = N[A] * u + N[B] * v + N[C] * w;
            O[o++] = N[A + 1] * u + N[B + 1] * v + N[C + 1] * w;
            O[o++] = N[A + 2] * u + N[B + 2] * v + N[C + 2] * w;
          } else {
            O[o++] = fx; O[o++] = fy; O[o++] = fz;
          }
        }
      }
      return s;
    }

    _fine(ix, t, v, w) {
      const s = this._patch(ix, t);
      const n = this.lev[s], O = this.pool, F = this.f;
      const x = Math.min(v * n, n - 1e-6), y = Math.min(w * n, n - 1e-6);
      let i = Math.floor(x), j = Math.floor(y);
      if (i + j > n - 1) { if (i > 0) i = n - 1 - j; else j = n - 1; }
      let p = x - i, q = y - j;
      const row = (j2) => (j2 * (2 * n + 3 - j2)) / 2;
      const base = s * VERTS * 6;
      let a0, a1, a2, w0;
      if (p + q <= 1 || i + j >= n - 1) {
        a0 = row(j) + i; a1 = a0 + 1; a2 = row(j + 1) + i; w0 = 1 - p - q;
      } else {
        a0 = row(j + 1) + i + 1; a1 = row(j + 1) + i; a2 = row(j) + i + 1;
        p = 1 - p; q = 1 - q; w0 = 1 - p - q;
      }
      a0 = base + a0 * 6; a1 = base + a1 * 6; a2 = base + a2 * 6;
      F.x = O[a0] * w0 + O[a1] * p + O[a2] * q;
      F.y = O[a0 + 1] * w0 + O[a1 + 1] * p + O[a2 + 1] * q;
      F.z = O[a0 + 2] * w0 + O[a1 + 2] * p + O[a2 + 2] * q;
      const nx = O[a0 + 3] * w0 + O[a1 + 3] * p + O[a2 + 3] * q;
      const ny = O[a0 + 4] * w0 + O[a1 + 4] * p + O[a2 + 4] * q;
      const nz = O[a0 + 5] * w0 + O[a1 + 5] * p + O[a2 + 5] * q;
      const l = Math.hypot(nx, ny, nz) || 1;
      F.nx = nx / l; F.ny = ny / l; F.nz = nz / l;
      return F;
    }

    _nearest(ix, q, R) {
      const { P, T, S, grid, cell, mark } = ix;
      const st = ++ix.stamp;
      const f = (x) => Math.floor(x / cell);
      const x0 = f(q.x - R), x1 = f(q.x + R);
      const y0 = f(q.y - R), y1 = f(q.y + R);
      const z0 = f(q.z - R), z1 = f(q.z + R);
      const H = this.near, R2 = R * R;
      let n = 0;
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            const list = grid.get(cellKey(x, y, z));
            if (!list) continue;
            for (let i = 0; i < list.length; i++) {
              const t = list[i];
              if (mark[t] === st) continue;
              mark[t] = st;
              const d2 = closestTri(P, T[t * 3] * 3, T[t * 3 + 1] * 3, T[t * 3 + 2] * 3, q.x, q.y, q.z);
              if (d2 > R2) continue;
              const sh = S[t];
              let k = 0;
              while (k < n && H[k].s !== sh) k++;
              if (k === n) {
                if (n === H.length) continue;
                n++; H[k].s = sh; H[k].d2 = 1e9;
              }
              const h = H[k];
              if (d2 < h.d2) { h.d2 = d2; h.t = t; h.u = _W.u; h.v = _W.v; }
            }
          }
        }
      }
      return n;
    }

    /** Contact planes for a sphere at world p, radius r (drawn meshes + SDF fields). Stride 5: nx,ny,nz,d,gap. */
    contacts(p, r, slack, out, o, K, tagFilter) {
      let n = 0;
      const seek = r + Math.max(slack, 0.13);

      for (let idx = 0; idx < this.live.length; idx++) {
        const it = this.live[idx];
        if (tagFilter && it.tag !== tagFilter) continue;
        const ix = it.ix;
        if (!ix || !ix.ready) continue;
        applyMatPoint(it.mi, p.x, p.y, p.z, _c0);
        const R = seek / it.s;
        const m = this._nearest(ix, _c0, R);
        for (let k = 0; k < m; k++) {
          const q = this.near[k];
          const F = this._fine(ix, q.t, q.u, q.v);
          const dx = _c0.x - F.x, dy = _c0.y - F.y, dz = _c0.z - F.z;
          const l = Math.hypot(dx, dy, dz);
          const side = dx * F.nx + dy * F.ny + dz * F.nz;
          let nx = F.nx, ny = F.ny, nz = F.nz;
          if (side > 0 && l > 1e-4) {
            const cs = side / l;
            if (cs < 0.97) {
              const e = Math.min(1, (0.97 - cs) / 0.2);
              nx += (dx / l - nx) * e;
              ny += (dy / l - ny) * e;
              nz += (dz / l - nz) * e;
            }
          }
          applyMatDir(it.m, nx, ny, nz, _w0);
          applyMatPoint(it.m, F.x, F.y, F.z, _w1);
          const D = _w0.x * _w1.x + _w0.y * _w1.y + _w0.z * _w1.z;
          const gap = (_w0.x * p.x + _w0.y * p.y + _w0.z * p.z) - D - r;
          if (gap > slack) continue;
          n = putPlane(out, o, n, K, _w0.x, _w0.y, _w0.z, D, gap);
        }
      }

      // SDF rock/debris fields (Coral physics.js {type:'field'} pattern)
      const eps = 0.04;
      for (let i = 0; i < this.liveFields.length; i++) {
        const f = this.liveFields[i];
        if (tagFilter && f.tag !== tagFilter) continue;
        if (f.box) {
          const bx = f.box;
          if (p.x + seek < bx[0] || p.x - seek > bx[3] || p.y + seek < bx[1] || p.y - seek > bx[4] || p.z + seek < bx[2] || p.z - seek > bx[5]) continue;
        }
        const d0 = f.dist(p.x, p.y, p.z);
        const gap = d0 - r;
        if (gap > slack) continue;
        const gx = f.dist(p.x + eps, p.y, p.z) - f.dist(p.x - eps, p.y, p.z);
        const gy = f.dist(p.x, p.y + eps, p.z) - f.dist(p.x, p.y - eps, p.z);
        const gz = f.dist(p.x, p.y, p.z + eps) - f.dist(p.x, p.y, p.z - eps);
        const gl = Math.hypot(gx, gy, gz) || 1;
        const nx = gx / gl, ny = gy / gl, nz = gz / gl;
        const sx = p.x - nx * d0, sy = p.y - ny * d0, sz = p.z - nz * d0;
        const D = nx * sx + ny * sy + nz * sz;
        n = putPlane(out, o, n, K, nx, ny, nz, D, gap);
      }

      return n;
    }

    /** Push a sphere at p (mutated in-place) out of all live fine surfaces + SDF fields. Returns penetration depth resolved. */
    pushOut(p, r, tagFilter) {
      const n = this.contacts(p, r, 0, this._planeBuf, 0, 8, tagFilter);
      let pushed = 0;
      for (let i = 0; i < n; i++) {
        const q = i * 5;
        const nx = this._planeBuf[q], ny = this._planeBuf[q + 1], nz = this._planeBuf[q + 2], D = this._planeBuf[q + 3];
        const gap = (nx * p.x + ny * p.y + nz * p.z) - D - r;
        if (gap < 0) {
          p.x -= nx * gap; p.y -= ny * gap; p.z -= nz * gap;
          pushed -= gap;
        }
      }
      return pushed;
    }

    /** Feel along a line from p + up*reach down to p - up*depth. Returns height of first outer surface over p, or null; writes world normal to nOut. */
    feel(p, up, reach, depth, nOut, tagFilter) {
      let best = null;
      for (let idx = 0; idx < this.live.length; idx++) {
        const it = this.live[idx];
        if (tagFilter && it.tag !== tagFilter) continue;
        const ix = it.ix;
        if (!ix || !ix.ready) continue;
        applyMatPoint(it.mi, p.x + up.x * reach, p.y + up.y * reach, p.z + up.z * reach, _a);
        applyMatPoint(it.mi, p.x - up.x * depth, p.y - up.y * depth, p.z - up.z * depth, _b);
        _b.x -= _a.x; _b.y -= _a.y; _b.z -= _a.z;
        const { P, T, grid, cell, mark } = ix;
        const st = ++ix.stamp;
        const f = (x) => Math.floor(x / cell);
        let bt = 1, tri = -1, bu = 0, bv = 0;
        const segLen = Math.hypot(_b.x, _b.y, _b.z);
        const steps = Math.max(1, Math.ceil((segLen / cell) * 1.5));
        let lx = 1e9, ly = 0, lz = 0;
        const checkCell = (x, y, z) => {
          const list = grid.get(cellKey(x, y, z));
          if (!list) return;
          for (let i = 0; i < list.length; i++) {
            const t = list[i];
            if (mark[t] === st) continue;
            mark[t] = st;
            const h = pierceTri(P, T[t * 3] * 3, T[t * 3 + 1] * 3, T[t * 3 + 2] * 3, ix.N, _a, _b);
            if (h >= 0 && h < bt) { bt = h; tri = t; bu = _W.u; bv = _W.v; }
          }
        };
        for (let i = 0; i <= steps; i++) {
          const s = i / steps;
          const x = f(_a.x + _b.x * s), y = f(_a.y + _b.y * s), z = f(_a.z + _b.z * s);
          if (x === lx && y === ly && z === lz) continue;
          if (lx !== 1e9 && (x !== lx) + (y !== ly) + (z !== lz) > 1) {
            checkCell(x, ly, lz); checkCell(lx, y, lz); checkCell(lx, ly, z);
            checkCell(x, y, lz); checkCell(x, ly, z); checkCell(lx, y, z);
          }
          checkCell(x, y, z);
          lx = x; ly = y; lz = z;
        }
        if (tri < 0) continue;
        const F = this._fine(ix, tri, bu, bv);
        applyMatPoint(it.m, F.x, F.y, F.z, _w1);
        const h = (_w1.x - p.x) * up.x + (_w1.y - p.y) * up.y + (_w1.z - p.z) * up.z;
        if (best === null || h > best) {
          best = h;
          if (nOut) applyMatDir(it.m, F.nx, F.ny, F.nz, nOut);
        }
      }

      // Ray-march SDF fields along the same feel segment
      const total = reach + depth;
      for (let i = 0; i < this.liveFields.length; i++) {
        const f = this.liveFields[i];
        if (tagFilter && f.tag !== tagFilter) continue;
        let t = 0;
        for (let k = 0; k < 24 && t <= total; k++) {
          const qx = p.x + up.x * (reach - t), qy = p.y + up.y * (reach - t), qz = p.z + up.z * (reach - t);
          const d = f.dist(qx, qy, qz);
          if (d <= 0.004) {
            const h = reach - t;
            if (best === null || h > best) {
              best = h;
              if (nOut) {
                const eps = 0.04;
                const gx = f.dist(qx + eps, qy, qz) - f.dist(qx - eps, qy, qz);
                const gy = f.dist(qx, qy + eps, qz) - f.dist(qx, qy - eps, qz);
                const gz = f.dist(qx, qy, qz + eps) - f.dist(qx, qy, qz - eps);
                const gl = Math.hypot(gx, gy, gz) || 1;
                nOut.x = gx / gl; nOut.y = gy / gl; nOut.z = gz / gl;
              }
            }
            break;
          }
          t += Math.max(0.02, d);
        }
      }
      return best;
    }
  }

  // Wrapper objects for THREE.InstancedMesh / THREE.BatchedMesh getMatrixAt / getBoundingSphereAt
  const _M0_WRAP = {
    elements: _M0,
    fromArray(arr, offset) {
      const o = offset || 0;
      for (let i = 0; i < 16; i++) _M0[i] = arr[o + i];
      return this;
    },
    copy(m) {
      const e = m.elements || m;
      for (let i = 0; i < 16; i++) _M0[i] = e[i];
      return this;
    }
  };
  const _S0_THREE = {
    center: {
      x: 0, y: 0, z: 0,
      copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; },
      set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    },
    radius: 0,
    copy(s) {
      this.center.copy(s.center);
      this.radius = s.radius;
      return this;
    }
  };

  const defaultInstance = new TouchEngine();
  const api = {
    TouchEngine,
    TriangleIndex,
    putPlane,
    closestTri,
    pierceTri,
    create: () => new TouchEngine(),
    instance: defaultInstance,
    // Convenience delegation to default singleton
    addMesh: (m, t, g) => defaultInstance.addMesh(m, t, g),
    addInstanced: (im, c, t, g) => defaultInstance.addInstanced(im, c, t, g),
    addBatch: (b, c, bend, t, g) => defaultInstance.addBatch(b, c, bend, t, g),
    addField: (f) => defaultInstance.addField(f),
    clearGroup: (g) => defaultInstance.clearGroup(g),
    clearAll: () => defaultInstance.clearAll(),
    update: (c, r) => defaultInstance.update(c, r),
    covers: (t) => defaultInstance.covers(t),
    contacts: (p, r, s, out, o, K, tf) => defaultInstance.contacts(p, r, s, out, o, K, tf),
    pushOut: (p, r, tf) => defaultInstance.pushOut(p, r, tf),
    feel: (p, up, reach, depth, nOut, tf) => defaultInstance.feel(p, up, reach, depth, nOut, tf),
    stats: defaultInstance.stats
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMTouch = api;
})(typeof window !== 'undefined' ? window : globalThis);

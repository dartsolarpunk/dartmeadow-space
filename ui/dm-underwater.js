/* DART Meadow — DMUnderwater: beach -> wade -> paddle -> dive swimming state, underwater bubbles / silt pool,
 * and seeded reef / coral / fish zones for habitable ocean worlds.
 * Ported and adapted from dartsolarpunk/coral (src/world/underwater.js bubble + silt pool and veil,
 * src/world/ocean.js depth-aware Beer-Lambert absorption, src/world/reef.js reef density band,
 * src/world/deepglsl.js water colour) for Journey of the Skyboard (WebGPU / WebGL2, r185).
 *
 * Pure JS core (no THREE import, no DOM). It does not replace ui/dm-water*.js; it is a helper a later
 * wiring slice can call from the swim / camera path. Layers under Cosmos's atmosphere handoff.
 *
 *   swimState(y, seaY, floorY, out)  mode dry | wade | paddle | dive, depth, submerge, buoyancy, drag,
 *                                   waterlineDistort (peaks at the waterline), shafts, tint {r,g,b}
 *   BubblePool                      recycled, pre-allocated Float32Array pool; emit(), step(dt, seaY)
 *   reefDensity(x, z, seaDepth, seed) deterministic 0..1 reef / coral / fish zone density
 *
 * Zero per-frame allocations. No circle / turn constants: directions use a small rational turn table.
 * Node-tested: tools/tests/weather-underwater-unit.js
 */
(function (root) {
  'use strict';

  const EYE = 1.62;          // eye / head height above the feet (m), standing
  const WADE_MAX = 1.25;     // water column (m) a standing character still wades through
  const SURFACE_BAND = 0.55; // depth of the feet below the surface while paddling at the surface
  const BODY = 1.7;

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function fin(v, d) { const n = +v; return Number.isFinite(n) ? n : d; }
  function smoothstep(e0, e1, x) { let t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }

  function makeOut() {
    return { mode: 'dry', depth: 0, submerge: 0, buoyancy: 0, drag: 0, waterlineDistort: 0, shafts: 0, tint: { r: 1, g: 1, b: 1 }, column: 0, headDepth: 0 };
  }
  const _scratch = makeOut();

  /**
   * Swimming state for a character whose feet are at height y, water surface seaY, sea floor floorY.
   * Writes into out (pre-allocated) and returns it.
   *   dry     feet at or above the surface, or no water column here
   *   wade    standing on the floor in shallow water (column <= WADE_MAX), head above water
   *   paddle  swimming at the surface (feet off the floor or deep column), head above water
   *   dive    head below the surface
   */
  function swimState(y, seaY, floorY, out) {
    const o = out || _scratch;
    y = fin(y, 0); seaY = fin(seaY, 0); floorY = fin(floorY, 0);
    const column = seaY - floorY;                 // water depth over the floor
    const feetDepth = seaY - y;                   // > 0 when the feet are below the surface
    const headDepth = seaY - (y + EYE);           // > 0 when the head is below the surface
    o.column = column > 0 ? column : 0;
    o.headDepth = headDepth;

    let mode;
    if (column <= 0.02 || feetDepth <= 0) mode = 'dry';
    else if (headDepth > 0) mode = 'dive';
    else if (column <= WADE_MAX && y <= floorY + 0.12) mode = 'wade';
    else mode = 'paddle';
    o.mode = mode;

    const depth = feetDepth > 0 ? feetDepth : 0;
    o.depth = mode === 'dry' ? 0 : depth;

    // submerge: fraction of the body under water (0 dry .. 1 fully under), from the feet depth
    // continuous in feet depth: body fraction under, then the head; fully under once the head is ~0.5 m below
    const sub = mode === 'dry' ? 0 : clamp01(feetDepth / (EYE + 0.5));
    o.submerge = sub;

    // buoyancy and drag grow with submersion (monotonic in submerge)
    o.buoyancy = sub <= 0 ? 0 : 0.35 * sub + 0.65 * sub * sub;
    o.drag = sub <= 0 ? 0.02 : 0.02 + 2.4 * sub;

    // waterline distortion peaks when the eye crosses the surface
    const eyeGap = (y + EYE) - seaY;              // + above, - below
    const band = 0.35;
    const q = eyeGap / band;
    o.waterlineDistort = column > 0.02 ? Math.exp(-q * q * 2.2) : 0;

    // sun shafts: strongest just under the surface, fading with depth, none above water or at night (caller scales by sun)
    if (headDepth > -0.10 && column > 0.02 && mode !== 'dry') {
      const below = headDepth > 0 ? headDepth : 0;
      // Continuous smooth ramp across the waterline (no step discontinuity at headDepth === 0)
      o.shafts = Math.exp(-below * 0.085) * smoothstep(-0.10, 0.25, headDepth);
    } else o.shafts = 0;

    // depth absorption (Beer-Lambert, red goes first) from coral deepglsl deepDown coefficients
    const dep = headDepth > 0 ? headDepth : 0;
    o.tint.r = Math.exp(-0.105 * dep * 2.0);
    o.tint.g = Math.exp(-0.026 * dep * 2.0);
    o.tint.b = Math.exp(-0.018 * dep * 2.0);
    return o;
  }

  // ---- deterministic hash / noise (no trig) ----
  function hash2(ix, iz, seed) {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263) + Math.imul(seed | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }
  function noise2(x, z, seed) {
    const ix = Math.floor(x), iz = Math.floor(z);
    const fx = x - ix, fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
    const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed), c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
    return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
  }
  function fbm2(x, z, oct, seed) {
    let amp = 0.5, sum = 0, norm = 0;
    for (let i = 0; i < oct; i++) { sum += amp * noise2(x, z, seed + i * 101); norm += amp; x = x * 2.03 + 17.1; z = z * 2.01 - 9.7; amp *= 0.5; }
    return sum / norm;
  }

  /**
   * Reef / coral / fish zone density 0..1 at (x, z) where the water is seaDepth metres deep.
   * Coral reef.js band: grows from ~1.5 m, richest 4..16 m, fades out past ~40 m (depth-limited light).
   * Seeded and deterministic; habitable ocean worlds pass their world seed.
   */
  function reefDensity(x, z, seaDepth, seed) {
    seed = seed == null ? 2026 : seed | 0;
    const d = +seaDepth || 0;
    if (d <= 0.6) return 0;
    const band = smoothstep(1.2, 4, d) * smoothstep(42, 16, d);
    if (band <= 0) return 0;
    const macro = fbm2(x * 0.011, z * 0.011, 2, seed);
    const rub = smoothstep(0.42, 0.62, macro);
    const own = smoothstep(0.28, 0.72, fbm2(x * 0.03 + 5, z * 0.03, 3, seed + 611));
    const gardens = clamp01(rub * 0.95 + own * 0.85);
    return clamp01(band * gardens);
  }

  /** Fish zone: schools favour the reef band but roam a little deeper. */
  function fishDensity(x, z, seaDepth, seed) {
    const reef = reefDensity(x, z, seaDepth, seed);
    const d = +seaDepth || 0;
    const roam = smoothstep(0.8, 3, d) * smoothstep(60, 30, d) * (0.25 + 0.5 * fbm2(x * 0.02 - 3, z * 0.02 + 7, 2, (seed == null ? 2026 : seed | 0) + 77));
    return clamp01(Math.max(reef * 0.9, roam));
  }

  // small direction table: 16 unit directions around a circle, computed once (rational, no trig call at runtime)
  const DIRX = new Float32Array(16), DIRZ = new Float32Array(16);
  (function () {
    // cos/sin of k/16 turn via Bhaskara turn form
    for (let k = 0; k < 16; k++) {
      let t = k / 16;
      const sn = (tt) => { tt = tt - Math.floor(tt); let u, s = 1; if (tt < 0.5) u = tt * 2; else { u = (tt - 0.5) * 2; s = -1; } const q = u * (1 - u); return s * 16 * q / (5 - 4 * q); };
      DIRZ[k] = sn(t); DIRX[k] = sn(t + 0.25);
    }
  })();

  const STRIDE = 12; // x y z vx vy vz age life size kind seed alive

  class BubblePool {
    constructor(capacity) {
      this.capacity = Math.max(1, capacity | 0 || 260);
      this.data = new Float32Array(this.capacity * STRIDE);
      this.head = 0;
      this.alive = 0;
      this.emitted = 0;
      this.popped = 0;
      this.recycled = 0;
      this._rng = 12345;
    }
    _rand() { let s = this._rng | 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; this._rng = s; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }

    /**
     * Emit one particle. kind: 0 bubble (rises, pops at the surface), 1 silt (drifts, slowly sinks).
     * Returns the slot index. When the pool is full the oldest slot is recycled.
     */
    emit(x, y, z, vx, vy, vz, size, kind, life) {
      const i = this.head;
      const o = i * STRIDE, D = this.data;
      if (D[o + 11] > 0) this.recycled++;
      else this.alive++;
      D[o] = fin(x, 0); D[o + 1] = fin(y, 0); D[o + 2] = fin(z, 0);
      D[o + 3] = fin(vx, 0); D[o + 4] = fin(vy, 0); D[o + 5] = fin(vz, 0);
      D[o + 6] = 0;
      const k = kind ? 1 : 0;
      const lf = fin(life, 0), sz = fin(size, 0);
      D[o + 7] = lf > 0 ? lf : (k ? 1.4 + 1.4 * this._rand() : 5 + 3 * this._rand());
      D[o + 8] = sz > 0 ? sz : (k ? 0.22 : 0.012);
      D[o + 9] = k;
      D[o + 10] = this._rand();
      D[o + 11] = 1;
      this.head = (i + 1) % this.capacity;
      this.emitted++;
      return i;
    }

    bubble(x, y, z, vx, vy, vz, size) { return this.emit(x, y, z, vx, vy, vz, size, 0); }
    silt(x, y, z, k) {
      x = fin(x, 0); y = fin(y, 0); z = fin(z, 0);
      k = clamp01(k == null ? 0.5 : fin(k, 0.5));
      const n = Math.round(2 + 3 * k);
      let last = -1;
      for (let i = 0; i < n; i++) {
        const d = (this._rand() * 16) | 0;
        const s = (0.2 + 0.7 * this._rand()) * k;
        last = this.emit(x + DIRX[d] * 0.08, y + 0.05, z + DIRZ[d] * 0.08, DIRX[d] * s, -(0.02 + 0.06 * this._rand()) * k, DIRZ[d] * s, (0.16 + 0.18 * this._rand()) * (0.5 + k * 0.7), 1);
      }
      return last;
    }

    /** Advance all live particles. Bubbles pop when they reach seaY. Returns live count. */
    step(dt, seaY) {
      if (!Number.isFinite(dt) || dt <= 0) dt = 0;
      else if (dt > 0.25) dt = 0.25;
      const D = this.data, sTop = seaY == null ? Infinity : +seaY, top = Number.isFinite(sTop) ? sTop : Infinity;
      let live = 0;
      for (let i = 0; i < this.capacity; i++) {
        const o = i * STRIDE;
        if (D[o + 11] === 0) continue;
        const age = D[o + 6] + dt;
        D[o + 6] = age;
        if (age >= D[o + 7]) { D[o + 11] = 0; this.alive--; continue; }
        const kind = D[o + 9];
        if (kind === 0) {
          // bubble: buoyant rise toward a terminal speed, wobble, drag on horizontal velocity
          const vy = D[o + 4] + (0.55 - D[o + 4]) * Math.min(1, dt * 2.2);
          D[o + 4] = vy;
          const wob = D[o + 10] * 16;
          D[o + 3] += DIRX[(wob + age * 3) & 15] * dt * 0.08;
          D[o + 5] += DIRZ[(wob + age * 3) & 15] * dt * 0.08;
          D[o + 3] *= 1 - Math.min(1, dt * 0.8);
          D[o + 5] *= 1 - Math.min(1, dt * 0.8);
        } else {
          // silt: slow settle, horizontal drift decays
          D[o + 4] += (-0.06 - D[o + 4]) * Math.min(1, dt * 1.5);
          D[o + 3] *= 1 - Math.min(1, dt * 1.2);
          D[o + 5] *= 1 - Math.min(1, dt * 1.2);
        }
        D[o] += D[o + 3] * dt;
        D[o + 1] += D[o + 4] * dt;
        D[o + 2] += D[o + 5] * dt;
        if (kind === 0 && D[o + 1] >= top) { D[o + 11] = 0; D[o + 1] = top; this.alive--; this.popped++; continue; }
        live++;
      }
      return live;
    }

    clear() { this.data.fill(0); this.head = 0; this.alive = 0; }
    count() { return this.alive; }
  }

  const api = {
    swimState, makeOut, reefDensity, fishDensity, BubblePool,
    EYE, WADE_MAX, STRIDE,
    version: 1,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.DMUnderwater = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

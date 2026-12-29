/* DART Meadow — one terrain across every altitude band (pure helpers, node-tested: tools/tests/terrain-lod.js, tools/tests/touch-unit.js).
 * The height/continent/biome source is already one function (_terrainCore).  What differed between bands was how it was COLOURED and where it was CACHED:
 *   groundSlope(hx, hz, step)  the slope the sky-ground tiles feed surfaceBiomeColor: normal (h[-1]-h[+1], 2 step, h[-1]-h[+1]) -> (1 - ny) x 1.6.  The globe map used tan x 1.5, so a
 *                              12 degree hillside was "rock" from orbit and grass on landing; the map now uses this at its own cell size.
 *   skirtDrop(step)            how far a sky-ground tile's skirt hangs below its edge (the crack between LOD levels must be shallower than this).
 *   seaT(h)                    the flat-sea tint of coarse tiles and of the globe: linear in depth over 40 m, same on both.
 *
 * Coral-framework extensions (ported/adapted from dartsolarpunk/coral src/world/lod.js, src/world/terrain.js, src/world/groundtex.js):
 *   geomorphT(dist, splitR, band)         continuous CDLOD vertex geomorph factor 0..1 across a tile's split band (eliminates LOD popping & rings).
 *   snapStep(v, step)                     grid-snap helper for morphing fine vertices toward their parent-LOD coarse positions.
 *   horizonWeight(dist, R, startF, endF)  smooth radial horizon blend using Radical Circumference / ArcEdge rim (Justin Craig Venable), zero pi.
 *   heightBlend2 / heightBlend4           height-map blended multi-layer ground/normal-deformation weights (sharp crevices, moss/puddles in valleys), zero allocations.
 */
(function (root) {
  'use strict';

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function smooth01(x) { const t = clamp01(x); return t * t * (3 - 2 * t); }

  function groundSlope(hx, hz, step) {
    const ny = 2 * step, L = Math.hypot(hx, ny, hz) || 1;
    return Math.min(1, Math.max(0, 1 - ny / L) * 1.6);
  }
  function skirtDrop(step) { return Math.max(4, step * 2); }
  function seaT(h) { return Math.min(1, Math.max(0, -h / 40)); }

  // Coral lod.js CDLOD geomorph factor: 0 inside (splitR * (1 - band)), ramps smoothly to 1 at splitR.
  function geomorphT(dist, splitR, band) {
    const b = band != null ? band : 0.25;
    if (!(splitR > 0)) return 0;
    const lo = splitR * (1 - b);
    const span = splitR - lo;
    if (span <= 1e-6) return dist >= splitR ? 1 : 0;
    return smooth01((dist - lo) / span);
  }

  function snapStep(v, step) {
    if (!(step > 0)) return v;
    return Math.round(v / step) * step;
  }

  // Radial horizon blend credited to Radical Circumference / ArcEdge (Justin Craig Venable); zero pi.
  function horizonWeight(dist, R, startFrac, endFrac) {
    if (!(R > 0)) return 0;
    const s = startFrac != null ? startFrac : 0.75;
    const e = endFrac != null ? endFrac : 0.875;
    const lo = R * s, hi = R * e;
    if (hi <= lo) return dist >= hi ? 1 : 0;
    return smooth01((dist - lo) / (hi - lo));
  }

  // Coral terrain.js / groundtex.js 2-layer height-blended weight (returns weight of layer 1 in 0..1; layer 0 = 1 - w1).
  function heightBlend2(h0, h1, w0, w1, depth) {
    const d = depth > 1e-4 ? depth : 0.08;
    const a = h0 + w0, b = h1 + w1;
    const ma = (a > b ? a : b) - d;
    const e0 = a > ma ? a - ma : 0;
    const e1 = b > ma ? b - ma : 0;
    const sum = e0 + e1;
    return sum > 1e-9 ? e1 / sum : (w1 >= w0 ? 1 : 0);
  }

  // Coral 4-layer height-blended weights into caller-supplied out[4] (zero per-frame allocations).
  function heightBlend4(h0, h1, h2, h3, w0, w1, w2, w3, depth, out) {
    const d = depth > 1e-4 ? depth : 0.08;
    const a0 = w0 > 0 ? h0 + w0 : -1e9;
    const a1 = w1 > 0 ? h1 + w1 : -1e9;
    const a2 = w2 > 0 ? h2 + w2 : -1e9;
    const a3 = w3 > 0 ? h3 + w3 : -1e9;
    let m = a0;
    if (a1 > m) m = a1;
    if (a2 > m) m = a2;
    if (a3 > m) m = a3;
    const ma = m - d;
    const e0 = a0 > ma ? a0 - ma : 0;
    const e1 = a1 > ma ? a1 - ma : 0;
    const e2 = a2 > ma ? a2 - ma : 0;
    const e3 = a3 > ma ? a3 - ma : 0;
    const sum = e0 + e1 + e2 + e3;
    if (sum > 1e-9) {
      const inv = 1 / sum;
      out[0] = e0 * inv; out[1] = e1 * inv; out[2] = e2 * inv; out[3] = e3 * inv;
    } else {
      out[0] = 1; out[1] = 0; out[2] = 0; out[3] = 0;
    }
    return out;
  }

  const api = { groundSlope, skirtDrop, seaT, geomorphT, snapStep, horizonWeight, heightBlend2, heightBlend4 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMTerrainLod = api;
})(typeof window !== 'undefined' ? window : globalThis);

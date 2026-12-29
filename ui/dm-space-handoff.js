/* DART Meadow — DMSpaceHandoff: seamless vacuum-of-space <-> atmosphere <-> terrain transition.
 *
 * Adapted from:
 *   - dartsolarpunk/coral (src/world/sky.js analytic atmosphere / altitude haze coupling)
 *   - Radical Deepscale Visible Universe Engine (visible-universe-space.js dual-mode
 *     inner Rayleigh/Mie sky dome <-> outer orbital atmospheric limb complementarity)
 *
 * WHY:
 *   1. Previously, the surface sky dome faded on a fixed 400..1800 u ramp while the inner
 *      world-frame shell (PW.atmo) rose with (1 - dome) * reveal and the outer flight-body
 *      atmosphere shell stayed at 100% opacity until b.mesh.visible snapped off at
 *      reveal >= 0.999. That stacked two additive atmospheres through the handoff band
 *      (double-bright flash) and popped the orbit globe out in a single frame.
 *   2. Thin-air worlds (Mars, small moons) had downAlt below 1800 u, leaving the flat dome
 *      partially opaque at the space switch.
 *   3. Camera near-clip jumped discontinuously across the space <-> sky mode switch.
 *
 * This module computes an energy-conserving, monotonic, zero-allocation blend across all
 * three regimes (vacuum -> outer limb -> inner shell -> surface sky dome) and smoothly
 * fades the flight body's outer atmosphere mesh(es) as the inner world reveals.
 *
 * Classic script (window.DMSpaceHandoff) + module.exports for Node unit tests.
 * Zero per-frame allocations. No pi.
 */
(function (root) {
  'use strict';

  const DEF = {
    domeStart: 400,      // surface sky dome begins thinning above this altitude (world units)
    domeSpan: 1400,      // default full-thinning span on Earth/Solenne-scale atmospheres
    minSpan: 220,        // minimum thinning span on thin-air worlds so the fade never snaps
    ceilFrac: 0.92,      // dome reaches 0 before downAlt * ceilFrac so sky->space never pops
    outerCutoff: 0.002,  // hide outer atmo mesh below this weight
  };

  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function smooth01(x) { const t = clamp01(x); return t * t * (3 - 2 * t); }

  /**
   * Compute energy-conserving atmosphere weights for one frame (writes into `out`, no allocation).
   *
   * @param {number} alt       Camera altitude above sea level (world units, may be <= 0)
   * @param {number} reveal    PWF.reveal in [0..1] (0 in vacuum / outside showR, 1 at/below downR)
   * @param {object} ho        DMPwHandoff state ({ downAlt, showAlt, ... }) or null
   * @param {boolean} hasAtmos Whether this world has an atmosphere
   * @param {object} out       Caller-owned state object
   * @returns {object} out: { dome, innerShell, outerShell, fogLift }
   */
  function computeBlend(alt, reveal, ho, hasAtmos, out) {
    const o = out || { dome: 0, innerShell: 0, outerShell: 0, fogLift: 0 };
    if (!hasAtmos) {
      o.dome = 0;
      o.innerShell = 0;
      o.outerShell = 0;
      o.fogLift = 1;
      return o;
    }
    const r = clamp01(isFinite(reveal) ? reveal : 0);
    const a = isFinite(alt) ? alt : 0;

    // Tie the inner sky dome ceiling to the world's real handoff altitude when lower than
    // Earth/Solenne's 1800 u default, so Mars / thin-air worlds finish fading before downAlt.
    const downAlt = (ho && isFinite(ho.downAlt) && ho.downAlt > 0) ? ho.downAlt : (DEF.domeStart + DEF.domeSpan);
    const ceil = Math.min(DEF.domeStart + DEF.domeSpan, Math.max(DEF.minSpan, downAlt * DEF.ceilFrac));
    const start = Math.min(DEF.domeStart, ceil * 0.35);
    const span = Math.max(DEF.minSpan * 0.5, ceil - start);

    const dome = (1 - smooth01((a - start) / span)) * r;
    // Complementarity: outer limb fades out as reveal -> 1; inner shell takes over smoothly
    // between the dome and the outer limb, so outerShell + innerShell + dome never spikes > 1.
    const innerShell = (1 - dome) * r;
    const outerShell = 1 - r;
    const fogLift = 1 - dome;

    o.dome = dome;
    o.innerShell = innerShell;
    o.outerShell = outerShell;
    o.fogLift = fogLift;
    return o;
  }

  /**
   * Collect and cache a flight body's outer atmosphere meshes once (no per-frame traversal).
   */
  function _collectOuter(body) {
    if (!body || !body.mesh) return null;
    if (body._dmOuterAtmo && body._dmOuterAtmoMesh === body.mesh) return body._dmOuterAtmo;
    const list = [];
    try {
      body.mesh.traverse(function (o) {
        if (!o || !o.isMesh || !o.userData || !o.userData.jotsAtmo) return;
        const mat = o.material;
        const baseOp = (mat && typeof mat.opacity === 'number') ? mat.opacity : 1;
        list.push({
          mesh: o,
          fadeU: o.userData.outerFadeU || null,
          mat: mat || null,
          baseOp: baseOp,
        });
      });
    } catch (e) {}
    body._dmOuterAtmo = list;
    body._dmOuterAtmoMesh = body.mesh;
    return list;
  }

  /**
   * Apply the outer atmosphere fade weight [0..1] to a flight body's atmosphere meshes.
   * Zero allocations; restores full opacity when outerK === 1.
   */
  function applyOuterFade(body, outerK) {
    const list = _collectOuter(body);
    if (!list || !list.length) return;
    const k = clamp01(isFinite(outerK) ? outerK : 1);
    if (body._dmOuterAtmoK === k) return;
    body._dmOuterAtmoK = k;
    const vis = k > DEF.outerCutoff;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (it.fadeU) {
        it.fadeU.value = k;
      } else if (it.mat && typeof it.mat.opacity === 'number') {
        it.mat.opacity = it.baseOp * k;
      }
      it.mesh.visible = vis;
    }
  }

  /**
   * Restore a flight body's outer atmosphere meshes and drop the cache (call on world close/reset).
   */
  function resetBody(body) {
    if (!body) return;
    try { applyOuterFade(body, 1); } catch (e) {}
    body._dmOuterAtmo = null;
    body._dmOuterAtmoMesh = null;
    body._dmOuterAtmoK = -1;
  }

  /**
   * Continuous camera near-clip across the space <-> sky handoff boundary.
   */
  function nearClip(space, fc, calt, k) {
    const c = isFinite(calt) ? Math.max(0, calt) : 0;
    const skyNear = 0.1 + (Math.max(0.5, Math.min(6, c * 0.01)) - 0.1) * clamp01(k);
    if (!space) return skyNear;
    const f = isFinite(fc) ? Math.max(0, fc) : 1;
    const spaceNear = Math.max(0.1, Math.min(50, f * 20));
    // Blend toward skyNear as the board approaches the handoff scale (f -> 0) so the
    // space -> sky switch never jumps the depth buffer.
    const w = smooth01((f - 0.05) / 0.35);
    return skyNear + (spaceNear - skyNear) * w;
  }

  const API = {
    DEF,
    computeBlend,
    applyOuterFade,
    resetBody,
    nearClip,
    smooth01,
    clamp01,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (typeof window !== 'undefined') window.DMSpaceHandoff = API;
})(typeof window !== 'undefined' ? window : globalThis);

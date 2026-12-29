/* ═══════════════════════════════════════════════════════════════════════════
 *  ui/dm-hybrid-shadows.js — Hybrid Shadow Maps + Real-Time Screen-Space
 *  Contact Shadows (SSCS) & Environment IBL Controller (v389 + Coral upgrade).
 *
 *  Ported and adapted from dartsolarpunk/coral:
 *    - Light-space orthonormal texel-grid snapping, sun-direction quantization,
 *      minimum elevation clamp, and elevation-adaptive normalBias:
 *        dartsolarpunk/coral — src/world/weather.js (shadow())
 *
 *  Combines:
 *    1. Dynamic macro shadow maps (PCFSoftShadowMap, tight frustum tracking
 *       the active character & key light direction with light-space texel-grid
 *       snapping, adaptive normalBias, and zero per-frame allocations).
 *    2. Real-time single-pass TSL contact/horizon micro-shadow occlusion +
 *       energy-conserved environment IBL boost for character skin, cloth,
 *       and eyes (WebGPU/TSL + WebGL2 safe fallback; never calls PMREMGenerator).
 *
 *  A/B toggle: ?hybridshadows=off (defaults to ON).
 * ═══════════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMHybridShadows = api;
})(typeof window !== 'undefined' ? window : globalThis, function (W) {
  'use strict';

  const DEFAULTS = Object.freeze({
    contactStrength: 0.56,   // horizon + grazing contact shadow depth (0..1)
    creaseStrength:  0.38,   // downward-facing cavity/crevice darkening (neck, collarbone, chin, armpit, knee)
    iblBoost:        1.22,   // environment IBL irradiance & specular lift
    minVis:          0.34,   // floor so shadowed crevices keep rich ambient bounce (never crushed black)
    defaultBias:     -0.00025,
    defaultNormalBias: 0.028,
    defaultRadius:   2.5,
  });

  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const sstep = (e0, e1, x) => {
    const t = clamp((x - e0) / Math.max(1e-6, e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  function search() {
    try { return (W && W.location && W.location.search) || ''; } catch (e) { return ''; }
  }

  function enabled() {
    return !/[?&]hybridshadows=(off|0|false)\b/i.test(search());
  }

  function config(overrides) {
    const c = Object.assign({}, DEFAULTS, overrides || {});
    c.contactStrength = clamp(+c.contactStrength || 0, 0, 1);
    c.creaseStrength  = clamp(+c.creaseStrength  || 0, 0, 1);
    c.iblBoost        = clamp(+c.iblBoost        || 1, 0.5, 2.0);
    c.minVis          = clamp(+c.minVis          || 0.34, 0.15, 0.85);
    return c;
  }

  // Pure-JS reference of the contact/horizon micro-shadow occlusion term (used by unit tests)
  function contactOcclusionCPU(N, V, L, occ, cfg) {
    const c = config(cfg);
    const o = occ == null ? 1 : clamp(occ, 0, 1);
    const ndl = N[0] * L[0] + N[1] * L[1] + N[2] * L[2];
    const ndv = Math.max(0, N[0] * V[0] + N[1] * V[1] + N[2] * V[2]);
    const horizon = sstep(-0.24, 0.38, ndl);
    const up = sstep(-0.55, 0.45, N[1]);
    const crease = 1 - c.creaseStrength * (1 - up);
    const graze = sstep(0.0, 0.48, ndv * 0.55 + Math.max(0, ndl) * 0.45);
    const contact = 1 - c.contactStrength * (1 - horizon * (0.65 + 0.35 * graze));
    return clamp(o * crease * contact, c.minVis, 1.0);
  }

  function makeUniforms(THREE, cfg) {
    const U = THREE && THREE.TSL && THREE.TSL.uniform;
    if (!U) return null;
    const c = config(cfg);
    const on = enabled() ? 1 : 0;
    return {
      uHybridContact: U(c.contactStrength * on),
      uHybridCrease:  U(c.creaseStrength * on),
      uHybridIbl:     U(on ? c.iblBoost : 1.0),
      uHybridMinVis:  U(c.minVis),
    };
  }

  function writeUniforms(u, cfg, strength) {
    if (!u || !u.uHybridContact) return;
    const c = config(cfg);
    const k = enabled() ? clamp(strength == null ? 1 : strength, 0, 1) : 0;
    u.uHybridContact.value = c.contactStrength * k;
    u.uHybridCrease.value  = c.creaseStrength * k;
    u.uHybridIbl.value     = 1.0 + (c.iblBoost - 1.0) * k;
    u.uHybridMinVis.value  = c.minVis;
  }

  // TSL contact/horizon micro-shadow occlusion factor (0.34 .. 1.0).
  // Pure expression using existing N, Vv, L, ndv, occ — zero extra textures or passes.
  function buildContactVisNode(THREE, E, ctx) {
    const T = THREE && THREE.TSL;
    if (!T || !E || !E.u || !E.u.uHybridContact) return ctx.occ;
    const { float, dot, saturate, smoothstep, max, clamp: tClamp } = T;
    const U = E.u;
    const ndl = dot(ctx.N, ctx.L);
    const horizon = smoothstep(float(-0.24), float(0.38), ndl);
    const up = smoothstep(float(-0.55), float(0.45), ctx.N.y);
    const crease = float(1.0).sub(U.uHybridCrease.mul(float(1.0).sub(up)));
    const graze = smoothstep(float(0.0), float(0.48), ctx.ndv.mul(0.55).add(saturate(ndl).mul(0.45)));
    const litFrac = horizon.mul(float(0.65).add(graze.mul(0.35)));
    const contact = float(1.0).sub(U.uHybridContact.mul(float(1.0).sub(litFrac)));
    const raw = ctx.occ.mul(crease).mul(contact);
    return tClamp ? tClamp(raw, U.uHybridMinVis, float(1.0)) : max(U.uHybridMinVis, saturate(raw));
  }

  // Configure a key DirectionalLight or SpotLight for crisp, acne-free hybrid shadow maps.
  function configureKeyShadow(light, opts) {
    if (!light) return false;
    const o = opts || {};
    light.castShadow = true;
    const sh = light.shadow;
    if (!sh) return true;
    const sz = o.mapSize || 1024;
    if (sh.mapSize && sh.mapSize.set) sh.mapSize.set(sz, sz);
    sh.bias = o.bias != null ? o.bias : DEFAULTS.defaultBias;
    sh.normalBias = o.normalBias != null ? o.normalBias : DEFAULTS.defaultNormalBias;
    if ('radius' in sh) sh.radius = o.radius != null ? o.radius : DEFAULTS.defaultRadius;
    const cam = sh.camera;
    if (cam) {
      if (o.near != null) cam.near = o.near;
      if (o.far != null) cam.far = o.far;
      if (light.isDirectionalLight) {
        const half = o.half != null ? o.half : 2.2;
        cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
      } else if (light.isSpotLight && o.focus != null) {
        sh.focus = o.focus;
      }
      if (cam.updateProjectionMatrix) cam.updateProjectionMatrix();
    }
    if (light.userData) light.userData.hybridShadowKey = true;
    return true;
  }

  // Dynamic zero-allocation shadow frustum tracker: repositions a directional key light
  // around targetPos along lightDir (pointing TOWARD the light), snapping in light-space
  // orthonormal texel coordinates (dartsolarpunk/coral src/world/weather.js) to eliminate
  // shadow edge swimming and adapting normalBias for grazing solar elevations.
  const _trackOpts = { half: 2.2, distance: 5.0, mapSize: 1024, snap: true, adaptiveBias: true, minElevation: 0.06, quantize: true };
  function trackShadowFocus(light, targetPos, lightDir, opts) {
    if (!light || !targetPos || !lightDir) return false;
    const o = opts || {};
    const coral = W && W.DMCoralLighting;
    if (coral && coral.fitDirectionalShadow) {
      _trackOpts.half = o.half != null ? o.half : 2.2;
      _trackOpts.distance = o.distance != null ? o.distance : 5.0;
      _trackOpts.mapSize = (light.shadow && light.shadow.mapSize && light.shadow.mapSize.x) || o.mapSize || 1024;
      _trackOpts.snap = o.snap !== false;
      _trackOpts.adaptiveBias = o.adaptiveBias !== false;
      _trackOpts.minElevation = o.minElevation != null ? o.minElevation : 0.06;
      _trackOpts.quantize = o.quantize !== false;
      return coral.fitDirectionalShadow(light, targetPos, lightDir, _trackOpts);
    }
    const dist = o.distance != null ? o.distance : 5.0;
    const half = o.half != null ? o.half : 2.2;
    const mapSize = (light.shadow && light.shadow.mapSize && light.shadow.mapSize.x) || o.mapSize || 1024;
    let dx = lightDir.x, dy = lightDir.y, dz = lightDir.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-5)) { dx = 0.4; dy = 0.75; dz = 0.5; }
    else { dx /= len; dy /= len; dz /= len; }
    const minElev = o.minElevation != null ? o.minElevation : 0.06;
    if (minElev > 0 && dy < minElev) {
      const hl = Math.hypot(dx, dz) || 1;
      const k = Math.sqrt(Math.max(1 - minElev * minElev, 0)) / hl;
      dx *= k; dy = minElev; dz *= k;
    }

    // Light-space orthonormal texel snap (dartsolarpunk/coral src/world/weather.js)
    const texel = (2 * half) / Math.max(64, mapSize);
    let tx = targetPos.x, ty = targetPos.y, tz = targetPos.z;
    if (o.snap !== false) {
      const ux = 0, uy = 1, uz = 0.001;
      let lxx = uy * dz - uz * dy, lxy = uz * dx - ux * dz, lxz = ux * dy - uy * dx;
      const lxl = Math.hypot(lxx, lxy, lxz) || 1;
      lxx /= lxl; lxy /= lxl; lxz /= lxl;
      const lyx = dy * lxz - dz * lxy, lyy = dz * lxx - dx * lxz, lyz = dx * lxy - dy * lxx;
      const a = tx * lxx + ty * lxy + tz * lxz;
      const b = tx * lyx + ty * lyy + tz * lyz;
      const da = Math.round(a / texel) * texel - a;
      const db = Math.round(b / texel) * texel - b;
      tx += lxx * da + lyx * db;
      ty += lxy * da + lyy * db;
      tz += lxz * da + lyz * db;
    }

    if (light.target && light.target.position) {
      light.target.position.set(tx, ty, tz);
      if (light.target.updateMatrixWorld) light.target.updateMatrixWorld();
    }
    light.position.set(tx + dx * dist, ty + dy * dist, tz + dz * dist);
    if (light.shadow && light.shadow.camera && light.isDirectionalLight) {
      if (o.adaptiveBias !== false) {
        const elev = clamp(Math.abs(dy), 0, 1);
        light.shadow.normalBias = texel * (0.4 + 1.6 * Math.pow(1 - elev, 4));
      }
      const cam = light.shadow.camera;
      if (Math.abs(cam.right - half) > 1e-4) {
        cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
        if (cam.updateProjectionMatrix) cam.updateProjectionMatrix();
      }
    }
    return true;
  }

  // Ensure every non-hair mesh on a character casts and receives shadows cleanly.
  function enableCharacterShadows(rootObj) {
    if (!rootObj || !rootObj.traverse) return 0;
    let count = 0;
    rootObj.traverse((n) => {
      if (!n || (!n.isMesh && !n.isSkinnedMesh)) return;
      const isHair = /hair|strand/i.test(n.name || '');
      const isGlass = /cornea|lens/i.test(n.name || '');
      n.castShadow = !isHair && !isGlass;
      n.receiveShadow = !isHair;
      if (n.isSkinnedMesh) n.frustumCulled = false;
      count++;
    });
    return count;
  }

  return {
    DEFAULTS,
    enabled,
    config,
    contactOcclusionCPU,
    makeUniforms,
    writeUniforms,
    buildContactVisNode,
    configureKeyShadow,
    trackShadowFocus,
    enableCharacterShadows,
  };
});

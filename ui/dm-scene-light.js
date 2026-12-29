/* ============================================================================
 *  ui/dm-scene-light.js — Coral-framework global environment-map (PMREM/IBL)
 *  lighting + shadow-budget sweep across all JOTS scenes.
 *
 *  Ported and adapted from dartsolarpunk/coral:
 *    - Dynamic sky + ground-bounce equirectangular / PMREM IBL & throttled refresh:
 *        dartsolarpunk/coral — src/world/sky.js (env(), mEqui), src/world/weather.js
 *    - Shadow bias / normalBias / radius calibration:
 *        dartsolarpunk/coral — src/world/weather.js (quality(), shadow())
 *
 *  Every JOTS scene (splash / desert-rock intro, cargo bay, Articren & Skyboard
 *  Builder, planetary day/night/storm/lightning/underwater, orbital space) gets:
 *    1. A dynamic PMREM-prefiltered environment map on scene.environment matched
 *       to its live profile (with equirectangular fallback & full GPU disposal).
 *    2. castShadow = true on shadow-capable lights (DirectionalLight, SpotLight,
 *       PointLight) with texel-calibrated bias / normalBias and sane map budgets.
 *  Sweep is throttled and allocation-free after first init.
 * ========================================================================== */
(function (root) {
  'use strict';
  const S = root.DMSceneLight = root.DMSceneLight || {};
  let THREE = null, envTex = null, envKind = null, envFailed = false;
  const lastSweep = new WeakMap();
  const envControllers = new WeakMap();
  const sceneStates = new WeakMap();
  const activeScenes = new Set();
  S.seen = [];

  function init(T) { if (T && !THREE) THREE = T; return THREE; }
  function getCoral() { return root.DMCoralLighting || null; }

  function gradientEquirect() {
    const w = 64, h = 32, data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const t = y / (h - 1);
      let r, g, b;
      if (t < 0.5) { const k = t / 0.5; r = 0.55 + 0.35 * k; g = 0.62 + 0.30 * k; b = 0.80 + 0.18 * k; }
      else { const k = (t - 0.5) / 0.5; r = 0.90 - 0.55 * k; g = 0.92 - 0.62 * k; b = 0.98 - 0.70 * k; }
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        data[i] = Math.round(r * 255); data[i + 1] = Math.round(g * 255); data[i + 2] = Math.round(b * 255); data[i + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  function buildEnv(renderer) {
    if (envTex || envFailed || !THREE || !renderer) return envTex;
    if (renderer.backend && renderer.backend.initialized === false) return null;
    let envScene = null;
    try {
      envScene = new THREE.Scene();
      const sky = new THREE.Mesh(new THREE.SphereGeometry(30, 24, 16), new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true }));
      const pos = sky.geometry.attributes.position, col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getY(i) / 30;
        const k = (t + 1) * 0.5;
        col[i * 3] = 0.30 + 0.62 * k; col[i * 3 + 1] = 0.24 + 0.66 * k; col[i * 3 + 2] = 0.22 + 0.74 * k;
      }
      sky.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
      envScene.add(sky);
      const sun = new THREE.Mesh(new THREE.SphereGeometry(3.2, 12, 8), new THREE.MeshBasicMaterial({ color: 0xfff1d6 }));
      sun.position.set(12, 16, 10); envScene.add(sun);
      const pm = new THREE.PMREMGenerator(renderer);
      envTex = pm.fromScene(envScene, 0.04).texture;
      pm.dispose();
      envKind = 'pmrem';
    } catch (e) {
      try { envTex = gradientEquirect(); envKind = 'equirect-fallback'; }
      catch (e2) { envFailed = true; }
      if (!S._warned) { S._warned = 1; console.warn('[scene-light] PMREM environment unavailable, using gradient environment', e && e.message); }
    } finally {
      if (envScene) envScene.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    }
    return envTex;
  }

  function inferProfile(scene, opts) {
    if (opts && opts.profile) return opts.profile;
    if (opts && opts.underwaterDepth > 0) return 'underwater';
    if (scene && scene.userData && scene.userData._dmLightProfile) return scene.userData._dmLightProfile;
    if (typeof root !== 'undefined') {
      if (root.PW && root.PW.scene === scene) return 'planet';
      if (root.flightScene === scene) return 'space';
    }
    if (scene && scene.fog && scene.fog.isFogExp2) return 'splash';
    return 'builder';
  }

  const _evalOpts = {
    profile: 'planet',
    sunDir: null,
    moonDir: null,
    atmos: true,
    mie: 1.0,
    over: 0,
    storm: 0,
    flash: 0,
    sunVis: null,
    underwaterDepth: 0,
    isPond: false,
    bounce: null,
  };
  const _envOpts = { minIntervalMs: 2000, force: false };

  function shadowFor(light) {
    const sh = light.shadow;
    if (!sh) return;
    const ud = light.userData || (light.userData = {});
    if (ud._dmAllShadow) return;
    ud._dmAllShadow = 1;
    const cur = sh.mapSize ? sh.mapSize.x : 0;
    const gfxCap = (root.GFX && root.GFX.shadowSize > 0) ? root.GFX.shadowSize : 2048;
    let size = cur > 0 ? Math.min(cur, gfxCap, 2048) : Math.min(1024, gfxCap);
    if (light.isPointLight) size = Math.min(size, 256);   // cube maps are 6 faces; keep secondary point shadows small on phones
    if (sh.mapSize && (sh.mapSize.x !== size)) { sh.mapSize.set(size, size); if (sh.map) { sh.map.dispose(); sh.map = null; } }
    const cam = sh.camera;
    if (cam) {
      if (light.isDirectionalLight) {
        // Preserve wide planetary shadowKey frustums while tightening unconfigured menu/builder lights
        if (!ud.shadowKey && (cam.right - cam.left > 24)) { cam.left = -8; cam.right = 8; cam.top = 8; cam.bottom = -8; }
        if (!ud.shadowKey && cam.far > 400) cam.far = 120;
        if (cam.near < 0.1) cam.near = 0.1;
      } else if (light.isSpotLight || light.isPointLight) {
        if (cam.near < 0.1) cam.near = 0.1;
        if (light.distance > 0 && cam.far > light.distance * 1.5) cam.far = light.distance * 1.5;
      }
      cam.updateProjectionMatrix();
    }
    // Coral texel-scaled bias calibration (dartsolarpunk/coral src/world/weather.js)
    const span = (cam && light.isDirectionalLight && (cam.right - cam.left) > 0) ? (cam.right - cam.left) : 16;
    const tx = span / Math.max(64, size);
    if (!(sh.bias < 0)) sh.bias = -0.00006;
    if (!(sh.normalBias > 0)) sh.normalBias = Math.max(0.008, Math.min(0.08, tx * 0.4));
    if ('radius' in sh && !(sh.radius > 0)) sh.radius = 1.1;
  }

  S.apply = function (scene, renderer, T, opts) {
    if (!scene || !init(T || root.THREE)) return null;
    opts = opts || {};
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const prev = lastSweep.get(scene);
    const interval = opts.minIntervalMs != null ? opts.minIntervalMs : 1000;
    if (prev !== undefined && now - prev < interval && !opts.force) return null;
    lastSweep.set(scene, now);
    if (S.seen.indexOf(scene) < 0) S.seen.push(scene);
    activeScenes.add(scene);

    const coral = getCoral();
    if (coral && renderer) {
      let st = sceneStates.get(scene);
      if (!st) { st = coral.createState(); sceneStates.set(scene, st); }
      _evalOpts.profile = inferProfile(scene, opts);
      _evalOpts.sunDir = opts.sunDir || null;
      _evalOpts.moonDir = opts.moonDir || null;
      _evalOpts.atmos = opts.atmos !== false;
      _evalOpts.mie = opts.mie != null ? opts.mie : 1.0;
      _evalOpts.over = opts.over || 0;
      _evalOpts.storm = opts.storm || 0;
      _evalOpts.flash = opts.flash || 0;
      _evalOpts.sunVis = opts.sunVis != null ? opts.sunVis : null;
      _evalOpts.underwaterDepth = opts.underwaterDepth || 0;
      _evalOpts.isPond = !!opts.isPond;
      _evalOpts.bounce = opts.bounce || null;
      coral.evaluate(_evalOpts, st);

      let ctrl = envControllers.get(scene);
      if (!ctrl) { ctrl = coral.createEnvController(THREE, renderer); envControllers.set(scene, ctrl); }
      _envOpts.minIntervalMs = opts.envIntervalMs != null ? opts.envIntervalMs : 2000;
      _envOpts.force = !!opts.force;
      const t = ctrl.update(st, _envOpts);
      if (t) {
        scene.environment = t;
        envKind = ctrl.kind || envKind;
        scene.environmentIntensity = opts.envIntensity != null ? opts.envIntensity : st.envIntensity;
      }
    } else if (!scene.environment) {
      const t = buildEnv(renderer);
      if (t) { scene.environment = t; if (scene.environmentIntensity == null || scene.environmentIntensity === 1) scene.environmentIntensity = opts.envIntensity != null ? opts.envIntensity : 0.6; }
    }

    if (!opts.skipShadowSweep) {
      const gfxShadowsOn = !(root.GFX && root.GFX.shadows === false);
      scene.traverse(function (o) {
        if (!(o.isDirectionalLight || o.isSpotLight || o.isPointLight)) return;
        if (o.userData && (o.userData._dmNoShadow || o.userData.unshadowed)) return;
        if (o.name === 'JOTS_MoonFillPW' || o.name === 'JOTS_NatPool') return;
        if (!gfxShadowsOn) return;
        if (o.castShadow === false && !opts.forceAllShadows) return;
        if (!o.castShadow) o.castShadow = true;
        shadowFor(o);
      });
    }
    return (opts.skipStats || opts.skipShadowSweep) ? null : S.stats(scene);
  };

  S.state = function (scene) { return scene ? (sceneStates.get(scene) || null) : null; };

  S.dispose = function (scene) {
    if (!scene) return;
    const ctrl = envControllers.get(scene);
    if (ctrl) {
      if (scene.environment === ctrl.texture) scene.environment = null;
      ctrl.dispose();
      envControllers.delete(scene);
    }
    sceneStates.delete(scene);
    lastSweep.delete(scene);
    activeScenes.delete(scene);
    const idx = S.seen.indexOf(scene);
    if (idx >= 0) S.seen.splice(idx, 1);
  };

  S.disposeAll = function () {
    activeScenes.forEach(function (sc) { S.dispose(sc); });
    if (envTex) { try { envTex.dispose(); } catch (e) {} envTex = null; }
    envKind = null;
  };

  S.stats = function (scene) {
    const out = { environment: !!(scene && scene.environment), envKind: envKind, lights: 0, shadowLights: 0 };
    if (scene) scene.traverse(function (o) {
      if (o.isDirectionalLight || o.isSpotLight || o.isPointLight) { out.lights++; if (o.castShadow) out.shadowLights++; }
    });
    return out;
  };
  S.envKind = function () { return envKind; };
})(typeof window !== 'undefined' ? window : globalThis);

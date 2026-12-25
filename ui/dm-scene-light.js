/* ============================================================================
 *  ui/dm-scene-light.js — v390 global environment-map lighting + all-light shadows.
 *
 *  Every JOTS scene (main menu / desert-rock intro + fly-off, cargo bay, Articren
 *  selector, space gameplay) gets:
 *    1. A PMREM-prefiltered environment map on scene.environment (kept active;
 *       an existing environment is never replaced). On a backend where
 *       PMREMGenerator fails, a gradient equirectangular environment is used.
 *    2. castShadow = true on EVERY shadow-capable light (DirectionalLight,
 *       SpotLight, PointLight), with tight shadow frustums, sane bias /
 *       normalBias and 1024-2048 maps. Secondary lights are never turned off.
 *  Sweep is throttled and allocation-free after the first call.
 * ========================================================================== */
(function (root) {
  'use strict';
  const S = root.DMSceneLight = root.DMSceneLight || {};
  let THREE = null, envTex = null, envKind = null, envFailed = false;
  const lastSweep = new WeakMap();
  S.seen = [];

  function init(T) { if (T && !THREE) THREE = T; return THREE; }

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

  function shadowFor(light) {
    const sh = light.shadow;
    if (!sh) return;
    const ud = light.userData || (light.userData = {});
    if (ud._dmAllShadow) return;
    ud._dmAllShadow = 1;
    const cur = sh.mapSize ? sh.mapSize.x : 0;
    let size = cur >= 1024 ? Math.min(cur, 2048) : 1024;
    if (light.isPointLight) size = Math.min(size, 256);   // cube maps are 6 faces; keep secondary point shadows small on phones
    if (sh.mapSize && (sh.mapSize.x !== size)) { sh.mapSize.set(size, size); if (sh.map) { sh.map.dispose(); sh.map = null; } }
    if (!(sh.bias < 0)) sh.bias = -0.0003;
    if (!(sh.normalBias > 0)) sh.normalBias = 0.026;
    const cam = sh.camera;
    if (cam) {
      if (light.isDirectionalLight) {
        if (cam.right - cam.left > 24) { cam.left = -8; cam.right = 8; cam.top = 8; cam.bottom = -8; }
        if (cam.far > 400) cam.far = 120;
        if (cam.near < 0.1) cam.near = 0.1;
      } else if (light.isSpotLight || light.isPointLight) {
        if (cam.near < 0.1) cam.near = 0.1;
        if (light.distance > 0 && cam.far > light.distance * 1.5) cam.far = light.distance * 1.5;
      }
      cam.updateProjectionMatrix();
    }
  }

  S.apply = function (scene, renderer, T, opts) {
    if (!scene || !init(T || root.THREE)) return null;
    opts = opts || {};
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const prev = lastSweep.get(scene);
    if (prev !== undefined && now - prev < (opts.minIntervalMs != null ? opts.minIntervalMs : 1000)) return S.stats(scene);
    lastSweep.set(scene, now);
    if (S.seen.indexOf(scene) < 0) S.seen.push(scene);
    if (!scene.environment) {
      const t = buildEnv(renderer);
      if (t) { scene.environment = t; if (scene.environmentIntensity == null || scene.environmentIntensity === 1) scene.environmentIntensity = opts.envIntensity != null ? opts.envIntensity : 0.6; }
    }
    scene.traverse(function (o) {
      if (!(o.isDirectionalLight || o.isSpotLight || o.isPointLight)) return;
      if (!o.castShadow) o.castShadow = true;
      shadowFor(o);
    });
    return S.stats(scene);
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

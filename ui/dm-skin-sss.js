/* ============================================================================
   ui/dm-skin-sss.js - Real-time WebGPU/TSL Subsurface Scattering (SSS) & High-Resolution
   Youthful Skin Micro-Detail for Journey of the Skyboard characters (Emma, Ariel, etc.).

   Credits & conceptual inspirations (100% clean-room WebGPU/TSL implementation):
     - Fast translucency model: Colin Barré-Brisebois & Marc Bouchard (GDC 2011),
       "Approximating Translucency for a Fast, Cheap and Convincing Subsurface Scattering Look",
       and Three.js SubsurfaceScatteringShader (with art support from Shaochun Lin;
       threejs.org/examples/webgl_materials_subsurface_scattering.html).
     - Procedural thickness & multi-light SSS tuning: Bobby Roe (github.com/bobbyroe/sss-material-play).
     - Layered human skin shading & wavelength-dependent RGB SSS radius ratio ([1.0, 0.2, 0.1],
       color variation, dermal pores, unevenness micro-bump, subtle freckles):
       MPFB 2 (MakeHuman Community / Joel Palmius, github.com/makehumancommunity/mpfb2).
     - WebP high-resolution texture reduction: Squoosh (Google Chrome Labs / shaochun/squoosh).

   High-resolution youthful skin micro-detail maps (characterassests/skin_micro/, 1024x1024 WebP):
     - skin_micro_albedo.webp : subtle youthful skin tone variation + delicate sparse freckles
     - skin_micro_normal.webp : fine pore structure, skin grain, subtle youthful micro-creases
     - skin_micro_rdt.webp    : R = specular/roughness micro-variation (T-zone sheen vs matte)
                                G = height/displacement/deformation micro-relief & cavity
                                B = dermal thickness map feeding the SSS shader

   Zero extra render passes, zero extra lights, zero per-frame allocations.
   Shared single-instance micro-maps with explicit disposeMicroMaps() for GPU budget hygiene.
   Wired into ui/dm-charlook.js for kind === 'skin' materials ONLY
   (never clothes, shoes, eyes, corneas, teeth, glasses, or hair).

   Runtime tuning:
     DMCharLook.setSSS({ distortion, ambient, attenuation, power, scale, wrap, color, sssRadius,
                         microScale, microNormal, microAlbedo, specSheen, dispDepth, enabled })
     DMCharLook.setSSS('emma' | 'ariel' | 'natural' | 'studio' | 'bunny' | 'off')
     URL override: ?sss=off|natural|emma|ariel|studio|bunny
   ========================================================================== */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DMSkinSSS = api;
})(typeof window !== 'undefined' ? window : this, function (W) {
  'use strict';

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

  const MICRO_URLS = Object.freeze({
    albedo: 'characterassests/skin_micro/skin_micro_albedo.webp',
    normal: 'characterassests/skin_micro/skin_micro_normal.webp',
    rdt:    'characterassests/skin_micro/skin_micro_rdt.webp',
  });

  // Calibrated presets for JOTS linear PBR light units (plus 'bunny' matching Three.js's demo sliders)
  const PRESETS = Object.freeze({
    natural: Object.freeze({
      enabled: 1,
      distortion: 0.24,
      ambient: 0.18,
      attenuation: 0.55,
      power: 2.6,
      scale: 2.2,
      wrap: 0.52,
      color: Object.freeze([1.0, 0.34, 0.22]),
      sssRadius: Object.freeze([1.0, 0.24, 0.12]),
      microScale: 14.0,
      microNormal: 0.26,
      microAlbedo: 0.55,
      specSheen: 0.16,
      dispDepth: 0.14,
    }),
    emma: Object.freeze({
      enabled: 1,
      distortion: 0.26,
      ambient: 0.18,
      attenuation: 0.58,
      power: 2.5,
      scale: 2.4,
      wrap: 0.54,
      color: Object.freeze([1.0, 0.35, 0.23]),
      sssRadius: Object.freeze([1.0, 0.25, 0.13]),
      microScale: 15.0,
      microNormal: 0.25,
      microAlbedo: 0.65,
      specSheen: 0.17,
      dispDepth: 0.14,
    }),
    ariel: Object.freeze({
      enabled: 1,
      distortion: 0.24,
      ambient: 0.16,
      attenuation: 0.54,
      power: 2.6,
      scale: 2.2,
      wrap: 0.50,
      color: Object.freeze([1.0, 0.32, 0.20]),
      sssRadius: Object.freeze([1.0, 0.22, 0.11]),
      microScale: 14.0,
      microNormal: 0.26,
      microAlbedo: 0.50,
      specSheen: 0.16,
      dispDepth: 0.14,
    }),
    studio: Object.freeze({
      enabled: 1,
      distortion: 0.28,
      ambient: 0.20,
      attenuation: 0.62,
      power: 2.4,
      scale: 2.6,
      wrap: 0.56,
      color: Object.freeze([1.0, 0.36, 0.24]),
      sssRadius: Object.freeze([1.0, 0.25, 0.13]),
      microScale: 15.0,
      microNormal: 0.28,
      microAlbedo: 0.62,
      specSheen: 0.18,
      dispDepth: 0.15,
    }),
    // Matches Three.js webgl_materials_subsurface_scattering.html Thickness Control sliders
    bunny: Object.freeze({
      enabled: 1,
      distortion: 0.10,
      ambient: 0.40,
      attenuation: 0.80,
      power: 2.0,
      scale: 16.0,
      wrap: 0.40,
      color: Object.freeze([1.0, 0.45, 0.20]),
      sssRadius: Object.freeze([1.0, 0.35, 0.15]),
      microScale: 14.0,
      microNormal: 0.20,
      microAlbedo: 0.40,
      specSheen: 0.12,
      dispDepth: 0.10,
    }),
    off: Object.freeze({
      enabled: 0,
      distortion: 0.24,
      ambient: 0.18,
      attenuation: 0.55,
      power: 2.6,
      scale: 2.2,
      wrap: 0.52,
      color: Object.freeze([1.0, 0.34, 0.22]),
      sssRadius: Object.freeze([1.0, 0.24, 0.12]),
      microScale: 14.0,
      microNormal: 0.0,
      microAlbedo: 0.0,
      specSheen: 0.0,
      dispDepth: 0.0,
    }),
  });

  const LIMITS = Object.freeze({
    enabled: [0, 1],
    distortion: [0.0, 1.5],
    ambient: [0.0, 1.0],
    attenuation: [0.0, 2.0],
    power: [0.5, 16.0],
    scale: [0.0, 32.0],
    wrap: [0.0, 1.0],
    microScale: [1.0, 48.0],
    microNormal: [0.0, 1.0],
    microAlbedo: [0.0, 1.5],
    specSheen: [0.0, 0.5],
    dispDepth: [0.0, 0.5],
  });

  function parseColor(c, fallback) {
    const fb = fallback || PRESETS.natural.color;
    if (Array.isArray(c) && c.length >= 3) {
      return [
        clamp(num(c[0], fb[0]), 0, 2),
        clamp(num(c[1], fb[1]), 0, 2),
        clamp(num(c[2], fb[2]), 0, 2),
      ];
    }
    if (c && typeof c === 'object' && 'r' in c && 'g' in c && 'b' in c) {
      return [
        clamp(num(c.r, fb[0]), 0, 2),
        clamp(num(c.g, fb[1]), 0, 2),
        clamp(num(c.b, fb[2]), 0, 2),
      ];
    }
    if (typeof c === 'string') {
      const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
      if (m) {
        const n = parseInt(m[1], 16);
        return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
      }
    }
    return [fb[0], fb[1], fb[2]];
  }

  function normalizeConfig(input, base) {
    const b = base || PRESETS.natural;
    if (typeof input === 'string') {
      const key = input.trim().toLowerCase();
      const preset = PRESETS[key] || PRESETS.natural;
      return {
        enabled: preset.enabled,
        distortion: preset.distortion,
        ambient: preset.ambient,
        attenuation: preset.attenuation,
        power: preset.power,
        scale: preset.scale,
        wrap: preset.wrap,
        color: [preset.color[0], preset.color[1], preset.color[2]],
        sssRadius: [preset.sssRadius[0], preset.sssRadius[1], preset.sssRadius[2]],
        microScale: preset.microScale,
        microNormal: preset.microNormal,
        microAlbedo: preset.microAlbedo,
        specSheen: preset.specSheen,
        dispDepth: preset.dispDepth,
      };
    }
    const o = input && typeof input === 'object' ? input : {};
    return {
      enabled: clamp(num(o.enabled, b.enabled), LIMITS.enabled[0], LIMITS.enabled[1]),
      distortion: clamp(num(o.distortion, b.distortion), LIMITS.distortion[0], LIMITS.distortion[1]),
      ambient: clamp(num(o.ambient, b.ambient), LIMITS.ambient[0], LIMITS.ambient[1]),
      attenuation: clamp(num(o.attenuation, b.attenuation), LIMITS.attenuation[0], LIMITS.attenuation[1]),
      power: clamp(num(o.power, b.power), LIMITS.power[0], LIMITS.power[1]),
      scale: clamp(num(o.scale, b.scale), LIMITS.scale[0], LIMITS.scale[1]),
      wrap: clamp(num(o.wrap, b.wrap), LIMITS.wrap[0], LIMITS.wrap[1]),
      color: parseColor(o.color, b.color),
      sssRadius: parseColor(o.sssRadius, b.sssRadius || [1.0, 0.24, 0.12]),
      microScale: clamp(num(o.microScale, b.microScale), LIMITS.microScale[0], LIMITS.microScale[1]),
      microNormal: clamp(num(o.microNormal, b.microNormal), LIMITS.microNormal[0], LIMITS.microNormal[1]),
      microAlbedo: clamp(num(o.microAlbedo, b.microAlbedo), LIMITS.microAlbedo[0], LIMITS.microAlbedo[1]),
      specSheen: clamp(num(o.specSheen, b.specSheen), LIMITS.specSheen[0], LIMITS.specSheen[1]),
      dispDepth: clamp(num(o.dispDepth, b.dispDepth), LIMITS.dispDepth[0], LIMITS.dispDepth[1]),
    };
  }

  function effectiveTint(c) {
    const r = c.sssRadius || [1.0, 0.24, 0.12];
    return [
      c.color[0] * (0.5 + 0.5 * r[0]),
      c.color[1] * (0.5 + 0.5 * r[1]),
      c.color[2] * (0.5 + 0.5 * r[2]),
    ];
  }

  function pickPresetFromSearch(search) {
    const m = /[?&]sss=([^&#]*)/.exec(search || '');
    if (!m) return null;
    const k = decodeURIComponent(m[1]).trim().toLowerCase();
    if (k === '0' || k === 'false' || k === 'no') return 'off';
    if (k === '1' || k === 'true') return 'natural';
    return PRESETS[k] ? k : null;
  }

  function tierStrength(tier, cfg) {
    if (!cfg || !(cfg.enabled > 0)) return 0;
    if (tier === 'off') return 0;
    if (tier === 'low') return 0.45 * cfg.enabled;
    return 1.0 * cfg.enabled;
  }

  /* ───────── pure CPU reference evaluator (matches the TSL shader math exactly) ───────── */
  function v3norm(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }
  function v3dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function evaluateSSS(cfgIn, inp) {
    const cfg = normalizeConfig(cfgIn);
    const kSSS = inp.kSSS == null ? cfg.enabled : clamp(num(inp.kSSS, 1), 0, 2);
    if (kSSS <= 0) return { rgb: [0, 0, 0], thickness: 0, backScatter: 0, wrapTerm: 0, cavity: 1 };

    const N = v3norm(inp.N || [0, 1, 0]);
    const V = v3norm(inp.V || [0, 0, 1]);
    const L = v3norm(inp.L || [0, 1, 0]);
    const dirB = v3norm(inp.dirB || [-L[0], 0.25, -L[2]]);
    const key = inp.key || [1, 0.95, 0.86];
    const rim = inp.rim || [0.3, 0.35, 0.45];
    const alb = inp.albedo || [0.75, 0.56, 0.48];
    const ao = clamp(num(inp.ao, 1.0), 0, 1);
    const ndv = clamp(v3dot(N, V), 0, 1);
    const oneMinusNdv = 1 - ndv;

    const rdtThick = inp.rdtThickness == null ? 1.0 : clamp(num(inp.rdtThickness, 1.0), 0.2, 1.0);
    const thickness = inp.thicknessMapVal != null
      ? clamp(num(inp.thicknessMapVal, 1.0), 0, 1)
      : clamp((0.35 + 0.65 * ao) * (0.65 + 0.50 * Math.pow(oneMinusNdv, 1.4)) * rdtThick, 0.12, 1.0);

    const rdtH = inp.rdtHeight == null ? 1.0 : clamp(num(inp.rdtHeight, 1.0), 0, 1);
    const cavity = (1.0 - cfg.dispDepth) + cfg.dispDepth * rdtH;

    const H = v3norm([L[0] + N[0] * cfg.distortion, L[1] + N[1] * cfg.distortion, L[2] + N[2] * cfg.distortion]);
    const vDotNegH = clamp(v3dot(V, [-H[0], -H[1], -H[2]]), 0, 1);
    const backScatter = Math.pow(vDotNegH, cfg.power) * cfg.scale;
    const translucency = (backScatter + cfg.ambient) * thickness * cfg.attenuation;

    const nl = v3dot(N, L);
    const wr = clamp((nl + cfg.wrap) / (1 + cfg.wrap), 0, 1);
    const wrapTerm = Math.max(wr - clamp(nl, 0, 1), 0) * (1 - smoothstep(0.1, 0.65, nl));

    const Hb = v3norm([dirB[0] + N[0] * cfg.distortion, dirB[1] + N[1] * cfg.distortion, dirB[2] + N[2] * cfg.distortion]);
    const rimBack = Math.pow(clamp(v3dot(V, [-Hb[0], -Hb[1], -Hb[2]]), 0, 1), cfg.power) * cfg.scale * 0.25 * thickness * cfg.attenuation;

    const INV_PI = 1 / Math.PI;
    const keyGain = (translucency * 0.28 + wrapTerm * 0.85) * cavity * kSSS * INV_PI;
    const rimGain = rimBack * 0.28 * cavity * kSSS * INV_PI;
    const tint = effectiveTint(cfg);

    const rgb = [
      alb[0] * tint[0] * (key[0] * keyGain + rim[0] * rimGain),
      alb[1] * tint[1] * (key[1] * keyGain + rim[1] * rimGain),
      alb[2] * tint[2] * (key[2] * keyGain + rim[2] * rimGain),
    ];
    return { rgb, thickness, backScatter, wrapTerm, rimBack, cavity };
  }

  /* ───────── Shared high-res skin micro-detail textures (single instance across all characters) ───────── */
  let _microCache = null;
  function resolveUrl(rel) {
    try {
      if (W && W.__GAME && W.__GAME.base) return W.__GAME.base + rel + (W.__GAME.bust || '');
    } catch (e) {}
    return rel;
  }

  function ensureMicroMaps(THREE) {
    if (_microCache) return _microCache;
    if (!THREE || !THREE.TextureLoader) return null;
    const loader = new THREE.TextureLoader();
    const prep = (url, srgb) => {
      const tex = loader.load(resolveUrl(url));
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping || 1000;
      tex.flipY = false;
      tex.generateMipmaps = true;
      tex.anisotropy = 8;
      if (srgb && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
      else if (!srgb && THREE.NoColorSpace) tex.colorSpace = THREE.NoColorSpace;
      return tex;
    };
    _microCache = {
      albedo: prep(MICRO_URLS.albedo, true),
      normal: prep(MICRO_URLS.normal, false),
      rdt:    prep(MICRO_URLS.rdt, false),
    };
    return _microCache;
  }

  function disposeMicroMaps() {
    if (!_microCache) return;
    try { if (_microCache.albedo && _microCache.albedo.dispose) _microCache.albedo.dispose(); } catch (e) {}
    try { if (_microCache.normal && _microCache.normal.dispose) _microCache.normal.dispose(); } catch (e) {}
    try { if (_microCache.rdt && _microCache.rdt.dispose) _microCache.rdt.dispose(); } catch (e) {}
    _microCache = null;
  }

  /* ───────── Three.js r185 WebGPU/TSL uniform + node builders ───────── */
  function makeUniforms(THREE, cfgIn) {
    const T = THREE.TSL;
    const u = T.uniform;
    const c = normalizeConfig(cfgIn);
    const tint = effectiveTint(c);
    return {
      sssDistortion: u(c.distortion),
      sssAmbient: u(c.ambient),
      sssAttenuation: u(c.attenuation),
      sssPower: u(c.power),
      sssScale: u(c.scale),
      sssWrap: u(c.wrap),
      sssColor: u(new THREE.Vector3(tint[0], tint[1], tint[2])),
      sssMicroScale: u(c.microScale),
      sssMicroNormal: u(c.microNormal),
      sssMicroAlbedo: u(c.microAlbedo),
      sssSpecSheen: u(c.specSheen),
      sssDispDepth: u(c.dispDepth),
      kSSS: u(c.enabled),
    };
  }

  function writeUniforms(U, cfgIn, kOverride) {
    if (!U || !U.sssDistortion) return;
    const c = normalizeConfig(cfgIn);
    const tint = effectiveTint(c);
    U.sssDistortion.value = c.distortion;
    U.sssAmbient.value = c.ambient;
    U.sssAttenuation.value = c.attenuation;
    U.sssPower.value = c.power;
    U.sssScale.value = c.scale;
    U.sssWrap.value = c.wrap;
    if (U.sssColor && U.sssColor.value && U.sssColor.value.set) {
      U.sssColor.value.set(tint[0], tint[1], tint[2]);
    }
    if (U.sssMicroScale) U.sssMicroScale.value = c.microScale;
    if (U.sssMicroNormal) U.sssMicroNormal.value = c.microNormal;
    if (U.sssMicroAlbedo) U.sssMicroAlbedo.value = c.microAlbedo;
    if (U.sssSpecSheen) U.sssSpecSheen.value = c.specSheen;
    if (U.sssDispDepth) U.sssDispDepth.value = c.dispDepth;
    if (kOverride != null && U.kSSS) U.kSSS.value = kOverride;
  }

  function applySkinMicroDetail(THREE, E, m, tierNow) {
    if (!THREE || !THREE.TSL || !m || !m.isNodeMaterial || tierNow === 'off') return false;
    const maps = ensureMicroMaps(THREE);
    if (!maps) return false;
    const T = THREE.TSL;
    const { Fn, float, vec2, vec3, uv, texture, mix, clamp: tClamp, normalize, normalWorld, normalMap, materialColor, materialRoughness, saturate, pow, dot, cameraPosition, positionWorld } = T;
    if (!uv || !texture || !Fn) return false;
    const U = E.u;

    if (materialColor) {
      const baseCol = m.userData && m.userData.dmCLBaseColor ? m.userData.dmCLBaseColor : materialColor;
      if (m.userData && !m.userData.dmCLBaseColor) m.userData.dmCLBaseColor = baseCol;
      // (v389) Calibrate skin tone & restore Ariel's natural brightness:
      // - Normalize microAlb around its linear mean [0.967, 0.948, 0.936] and center micro-cavity around 1.0 so micro-detail never globally darkens skin.
      // - Ariel's vertex-colored skin (!m.map) gets a gentle restorative lift; Emma's mapped skin gets a subtle warm Nomad-Sculpt tone shift.
      const isMappedSkin = !!(m.map && m.map.isTexture);
      const isEmmaSkin = /emma/i.test(m.name || '') || isMappedSkin;
      const toneGain = isEmmaSkin ? vec3(0.94, 0.87, 0.83) : vec3(1.26, 1.24, 1.22);
      m.colorNode = Fn(() => {
        const mUv = uv().mul(U.sssMicroScale);
        const microAlb = texture(maps.albedo, mUv).rgb.div(vec3(0.967, 0.948, 0.936));
        const rdtH = texture(maps.rdt, mUv).g;
        const sunWeight = mix(float(0.45), float(1.0), saturate(normalWorld.y.mul(0.5).add(0.5)));
        const albMod = mix(vec3(1.0, 1.0, 1.0), microAlb, saturate(U.sssMicroAlbedo.mul(sunWeight)));
        const cavity = tClamp(float(1.0).add(rdtH.sub(0.53).mul(U.sssDispDepth.mul(0.95))), float(0.84), float(1.06));
        return baseCol.mul(toneGain).mul(albMod).mul(cavity);
      })();
    }

    if (materialRoughness) {
      const baseRough = m.userData && m.userData.dmCLBaseRough ? m.userData.dmCLBaseRough : materialRoughness;
      if (m.userData && !m.userData.dmCLBaseRough) m.userData.dmCLBaseRough = baseRough;
      m.roughnessNode = Fn(() => {
        const mUv = uv().mul(U.sssMicroScale);
        const rMicro = texture(maps.rdt, mUv).r;
        const rDelta = rMicro.sub(0.5).mul(0.24);
        const N = normalize(normalWorld);
        const V = normalize(cameraPosition.sub(positionWorld));
        const sheenMask = saturate(N.y.mul(0.55).add(0.45)).mul(pow(saturate(dot(N, V)), 1.5));
        const sheenPull = sheenMask.mul(U.sssSpecSheen);
        return tClamp(baseRough.add(rDelta).sub(sheenPull), float(0.28), float(0.88));
      })();
    }

    if (normalMap && T.normalView) {
      const microStrength = U.sssMicroNormal;
      if (m.normalMap) {
        const baseN = m.normalMap;
        m.normalNode = Fn(() => {
          const b = texture(baseN, uv()).rgb.mul(2.0).sub(1.0);
          const d = texture(maps.normal, uv().mul(U.sssMicroScale)).rgb.mul(2.0).sub(1.0);
          const blended = normalize(vec3(b.x.add(d.x.mul(microStrength)), b.y.add(d.y.mul(microStrength)), b.z));
          return normalMap(blended.mul(0.5).add(0.5));
        })();
      } else {
        m.normalNode = normalMap(texture(maps.normal, uv().mul(U.sssMicroScale)), vec2(microStrength, microStrength));   // (v388) NormalMapNode scale is vec2 (as ui/dm-bt-pbr.js:210); a vec3 overflowed vec3(n.xy * scale, n.z)
      }
    }

    return true;
  }

  function buildSSSNode(THREE, E, m, ctx) {
    const T = THREE.TSL;
    const { float, dot, normalize, saturate, pow, mix, max, clamp: tClamp, smoothstep, texture, uv } = T;
    const U = E.u;
    const { N, Vv, ndv, alb, occ, L } = ctx;
    const INV_PI = 1 / Math.PI;
    const maps = ensureMicroMaps(THREE);

    let thickness;
    let cavity = float(1.0);
    if (m && m.userData && m.userData.thicknessMap && m.userData.thicknessMap.isTexture) {
      thickness = saturate(texture(m.userData.thicknessMap).r);
    } else {
      const oneMinusNdv = float(1.0).sub(ndv);
      const aoFactor = mix(float(0.35), float(1.0), occ);
      const edgeFactor = mix(float(0.65), float(1.15), pow(oneMinusNdv, 1.4));
      let rawThick = aoFactor.mul(edgeFactor);
      if (maps && maps.rdt && uv) {
        const rdtSample = texture(maps.rdt, uv().mul(U.sssMicroScale));
        rawThick = rawThick.mul(mix(float(0.65), float(1.0), rdtSample.b));
        cavity = mix(float(1.0).sub(U.sssDispDepth), float(1.0), rdtSample.g);
      }
      thickness = tClamp(rawThick, float(0.12), float(1.0));
    }

    const H = normalize(L.add(N.mul(U.sssDistortion)));
    const backScatter = pow(saturate(dot(Vv, H.negate())), U.sssPower).mul(U.sssScale);
    const translucency = backScatter.add(U.sssAmbient).mul(thickness).mul(U.sssAttenuation);

    const nl = dot(N, L);
    const wr = saturate(nl.add(U.sssWrap).div(float(1.0).add(U.sssWrap)));
    const wrapTerm = max(wr.sub(saturate(nl)), float(0.0)).mul(float(1.0).sub(smoothstep(0.1, 0.65, nl)));

    const Hb = normalize(normalize(U.dirB).add(N.mul(U.sssDistortion)));
    const rimBack = pow(saturate(dot(Vv, Hb.negate())), U.sssPower).mul(U.sssScale).mul(0.25).mul(thickness).mul(U.sssAttenuation);

    const keyPart = U.key.mul(translucency.mul(0.28).add(wrapTerm.mul(0.85)));
    const rimPart = U.rim.mul(rimBack.mul(0.28));
    return alb.mul(U.sssColor).mul(keyPart.add(rimPart)).mul(cavity).mul(U.kSSS.mul(INV_PI));
  }

  return {
    MICRO_URLS,
    PRESETS,
    LIMITS,
    normalizeConfig,
    pickPresetFromSearch,
    tierStrength,
    evaluateSSS,
    ensureMicroMaps,
    disposeMicroMaps,
    makeUniforms,
    writeUniforms,
    applySkinMicroDetail,
    buildSSSNode,
  };
});

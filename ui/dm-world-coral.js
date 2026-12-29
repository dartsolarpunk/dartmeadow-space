/* DART Meadow — DMWorldCoral: Unified Coral-framework world profile & live runtime bridge
 * for Ariel's Home World (Solenne, seed 475), all pre-seeded canonical worlds, and all procedurally
 * seeded planets & asteroids.
 *
 * Ported and adapted from dartsolarpunk/coral (src/core/ctx.js, src/world/weather.js,
 * src/world/underwater.js, src/world/ocean.js, src/world/reef.js, src/world/touch.js)
 * for Journey of the Skyboard (WebGPU / WebGL2, r185).
 *
 * Responsibilities:
 *   1. getWorldProfile(body, qualityTier)
 *      Unified deterministic material map resolutions (diffuse, specular/roughness, normal/bump,
 *      deformation), height-blending depth (DMTerrainLod), caustics, water/crystal reflections &
 *      refractions (SSR 0/12/24 matching Coral ctx.js), shadows, and per-atmosphere weather defaults.
 *   2. Runtime bridge: attachWorld(opts) / step(dt, frame) / detachWorld()
 *      Wires DMTouch, DMWeather, DMUnderwater (gated on JOTS_WATER.containsPoint + local floor),
 *      DMWildAI, DMSettlements (with DMFac.footprint mansion exclusion), and DMCoralLighting into
 *      the live planet loop with ZERO per-frame allocations.
 *
 * Protects: existing world seeds, saves, Solenne seed 475 lushness & mansion footprint,
 * Bird Temple GLBs, bt-irr/bt-ao atlases, ui/dm-sky.js, strand hair, and character collision bodies.
 *
 * Zero circle/turn literals. Zero per-frame allocations in step().
 * Node-tested: tools/tests/world-coral-wave4-unit.js
 */
(function (root) {
  'use strict';

  function fin(v, d) { const n = +v; return Number.isFinite(n) ? n : d; }
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }

  function hashStr(s) {
    let h = 2166136261 >>> 0;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h | 0;
  }

  /* ── Quality tiers & unified Coral material/rendering tables ── */
  const TIERS = Object.freeze(['low', 'med', 'high', 'ultra']);

  function normalizeTier(tier) {
    const t = String(tier || 'med').toLowerCase();
    if (t === 'low') return 'low';
    if (t === 'high') return 'high';
    if (t === 'ultra') return 'ultra';
    return 'med'; // 'med', 'medium', 'auto', 'custom', or unknown
  }

  const TEXTURE_TIERS = Object.freeze({
    low:   Object.freeze({ diffuseRes: 512,  specularRes: 256,  normalRes: 512,  deformRes: 256,  anisotropy: 2,  tileScale: 3.2, bumpDepth: 0.65, parallaxScale: 0.015, heightBlendDepth: 0.10,  usesHeightBlend: true }),
    med:   Object.freeze({ diffuseRes: 1024, specularRes: 512,  normalRes: 1024, deformRes: 512,  anisotropy: 4,  tileScale: 3.6, bumpDepth: 0.85, parallaxScale: 0.028, heightBlendDepth: 0.08,  usesHeightBlend: true }),
    high:  Object.freeze({ diffuseRes: 2048, specularRes: 1024, normalRes: 2048, deformRes: 1024, anisotropy: 8,  tileScale: 4.0, bumpDepth: 1.00, parallaxScale: 0.040, heightBlendDepth: 0.065, usesHeightBlend: true }),
    ultra: Object.freeze({ diffuseRes: 2048, specularRes: 2048, normalRes: 2048, deformRes: 1024, anisotropy: 16, tileScale: 4.0, bumpDepth: 1.15, parallaxScale: 0.052, heightBlendDepth: 0.055, usesHeightBlend: true }),
  });

  // SSR step budgets matching Coral src/core/ctx.js (0 on Low, 12 on Med, 24 on High/Ultra)
  const SSR_STEPS = Object.freeze({ low: 0, med: 12, high: 24, ultra: 24 });

  const SHADOW_TIERS = Object.freeze({
    low:   Object.freeze({ mapSize: 1024, range: 24, texelSnap: true }),
    med:   Object.freeze({ mapSize: 1024, range: 32, texelSnap: true }),
    high:  Object.freeze({ mapSize: 2048, range: 42, texelSnap: true }),
    ultra: Object.freeze({ mapSize: 2048, range: 52, texelSnap: true }),
  });

  /* ── Canonical world registry (never mutates body or alters seeds) ── */
  const CANONICAL_NAMES = Object.freeze({
    earth:     { ocean: true,  atmo: 'lush' },
    mars:      { ocean: false, atmo: 'arid' },
    venus:     { ocean: false, atmo: 'dense_hot' },
    mercury:   { ocean: false, atmo: 'airless' },
    moon:      { ocean: false, atmo: 'airless' },
    europa:    { ocean: true,  atmo: 'cold_airless' },
    ganymede:  { ocean: false, atmo: 'cold_airless' },
    callisto:  { ocean: false, atmo: 'cold_airless' },
    io:        { ocean: false, atmo: 'dense_hot' },
    titan:     { ocean: true,  atmo: 'cold' },
    enceladus: { ocean: true,  atmo: 'cold_airless' },
    triton:    { ocean: false, atmo: 'cold' },
    pluto:     { ocean: false, atmo: 'cold' },
    ceres:     { ocean: false, atmo: 'airless' },
    phobos:    { ocean: false, atmo: 'airless' },
    deimos:    { ocean: false, atmo: 'airless' },
    jupiter:   { ocean: false, atmo: 'dense_hot' },
    saturn:    { ocean: false, atmo: 'cold' },
    uranus:    { ocean: false, atmo: 'cold' },
    neptune:   { ocean: false, atmo: 'cold' },
  });

  const WEATHER_BY_ATMO = Object.freeze({
    lush:         Object.freeze({ initial: 'Clear',     allowed: Object.freeze(['Clear', 'Breezy', 'Cloudy', 'Rain', 'Storm', 'Mist']), auto: true,  clock: true, hasAtmo: true }),
    arid:         Object.freeze({ initial: 'Clear',     allowed: Object.freeze(['Clear', 'Breezy', 'Mist', 'Heat']),                    auto: true,  clock: true, hasAtmo: true }),
    dense_hot:    Object.freeze({ initial: 'Heat',      allowed: Object.freeze(['Heat', 'Mist', 'Cloudy', 'Storm']),                    auto: true,  clock: true, hasAtmo: true }),
    cold:         Object.freeze({ initial: 'Cold snap', allowed: Object.freeze(['Cold snap', 'Mist', 'Cloudy', 'Breezy']),              auto: true,  clock: true, hasAtmo: true }),
    cold_airless: Object.freeze({ initial: 'Clear',     allowed: Object.freeze(['Clear']),                                              auto: false, clock: true, hasAtmo: false }),
    airless:      Object.freeze({ initial: 'Clear',     allowed: Object.freeze(['Clear']),                                              auto: false, clock: true, hasAtmo: false }),
  });

  function classifyWorld(body) {
    const b = body || {};
    const rawName = String(b.name || 'World').trim();
    const key = rawName.toLowerCase();
    const isAsteroid = b.kind === 'asteroid' || b.isAsteroid === true || String(b.type || '').toLowerCase() === 'asteroid';

    if (key === 'solenne' || b.home === true || b.ariel === true || (key.indexOf('solenne') >= 0 && (b.seed == null || (b.seed | 0) === 475))) {
      return { worldKind: 'canonical_home', name: rawName || 'Solenne', key: 'solenne', isAsteroid: false, canon: { ocean: true, atmo: 'lush' } };
    }
    if (CANONICAL_NAMES[key] || b.canonical === true || b.preseeded === true) {
      return { worldKind: 'canonical', name: rawName, key, isAsteroid, canon: CANONICAL_NAMES[key] || null };
    }
    return { worldKind: 'procedural', name: rawName, key, isAsteroid, canon: null };
  }

  function resolveSeed(body, cls) {
    const b = body || {};
    if (b.seed != null && Number.isFinite(+b.seed)) return (+b.seed) | 0;
    if (cls.worldKind === 'canonical_home') return 475;
    return hashStr(cls.name) & 0x7fffffff;
  }

  function resolveAtmoClass(body, cls) {
    const b = body || {};
    if (cls.canon) return cls.canon.atmo;
    if (cls.isAsteroid) return 'airless';
    if (b.atmos === false || b.hasAtmo === false || b.airless === true) return 'airless';
    const tp = String(b.type || b.biome || '').toLowerCase();
    if (tp.indexOf('ice') >= 0 || tp.indexOf('frozen') >= 0 || tp.indexOf('cryo') >= 0 || tp.indexOf('cold') >= 0) return b.atmos === false ? 'cold_airless' : 'cold';
    if (tp.indexOf('desert') >= 0 || tp.indexOf('arid') >= 0 || tp.indexOf('dust') >= 0 || tp.indexOf('mars') >= 0) return 'arid';
    if (tp.indexOf('lava') >= 0 || tp.indexOf('volcan') >= 0 || tp.indexOf('venus') >= 0 || tp.indexOf('toxic') >= 0) return 'dense_hot';
    if (tp.indexOf('rock') >= 0 || tp.indexOf('barren') >= 0 || tp.indexOf('moon') >= 0 || tp.indexOf('airless') >= 0) return b.atmos === true ? 'arid' : 'airless';
    if (b.habitable || b.water || b.hasOcean) return 'lush';
    return b.atmos === true ? 'arid' : 'lush';
  }

  function resolveOcean(body, cls, atmoClass) {
    const b = body || {};
    if (cls.worldKind === 'canonical_home') return true;
    if (b.water === true || b.hasOcean === true || (b.pal && b.pal.water)) return true;
    if (b.water === false || b.hasOcean === false) return false;
    if (cls.canon) return !!cls.canon.ocean;
    if (cls.isAsteroid || atmoClass === 'airless') return false;
    return !!(b.habitable || atmoClass === 'lush');
  }

  /**
   * Unified Coral material, water/crystal, shadow, and weather profile for ANY world:
   * Ariel's Home World (Solenne, seed 475), canonical pre-seeded worlds, and procedural worlds/asteroids.
   * Deterministic and side-effect free (never mutates body).
   */
  function getWorldProfile(body, qualityTier) {
    const cls = classifyWorld(body);
    const tier = normalizeTier(qualityTier);
    const seed = resolveSeed(body, cls);
    const atmoClass = resolveAtmoClass(body, cls);
    const hasOcean = resolveOcean(body, cls, atmoClass);
    const tex = TEXTURE_TIERS[tier];
    const ssr = SSR_STEPS[tier];
    const sh = SHADOW_TIERS[tier];
    const wx = WEATHER_BY_ATMO[atmoClass] || WEATHER_BY_ATMO.lush;
    const worldId = cls.key + ':' + seed;

    const causticIntensity = !hasOcean ? 0 : (tier === 'low' ? 0.45 : tier === 'med' ? 0.72 : 0.95);
    const shaftIntensity = !hasOcean ? 0 : (tier === 'low' ? 0.40 : tier === 'med' ? 0.75 : 1.00);

    return {
      worldKind: cls.worldKind,
      worldId,
      name: cls.name,
      seed,
      isAsteroid: cls.isAsteroid,
      qualityTier: tier,
      atmoClass,
      textures: {
        diffuseRes: tex.diffuseRes,
        specularRes: tex.specularRes,
        normalRes: tex.normalRes,
        deformRes: tex.deformRes,
        anisotropy: tex.anisotropy,
        tileScale: tex.tileScale,
        bumpDepth: tex.bumpDepth,
        parallaxScale: tex.parallaxScale,
        heightBlendDepth: tex.heightBlendDepth,
        usesHeightBlend: tex.usesHeightBlend,
      },
      water: {
        hasOcean,
        caustics: {
          enabled: hasOcean,
          intensity: causticIntensity,
          scale: cls.worldKind === 'canonical_home' ? 1.15 : 1.0,
        },
        waterReflect: {
          enabled: hasOcean && ssr > 0,
          ssrSteps: hasOcean ? ssr : 0,
          fresnel: 0.02,
          roughness: 0.06,
        },
        waterRefract: {
          enabled: hasOcean,
          ior: 1.333,
          absorptionScale: cls.worldKind === 'canonical_home' ? 0.92 : 1.0,
        },
        underwaterShafts: {
          enabled: hasOcean,
          intensity: shaftIntensity,
        },
      },
      crystal: {
        crystalReflect: {
          enabled: ssr > 0,
          ssrSteps: ssr,
          fresnel: 0.08,
          roughness: 0.04,
        },
        crystalRefract: {
          enabled: true,
          ior: 1.54,
          dispersion: (tier === 'high' || tier === 'ultra') ? 0.035 : 0.015,
        },
      },
      shadows: {
        mapSize: sh.mapSize,
        range: sh.range,
        texelSnap: sh.texelSnap,
      },
      weather: {
        initial: wx.initial,
        allowed: wx.allowed,
        auto: wx.auto,
        clock: wx.clock,
        hasAtmo: wx.hasAtmo,
      },
      protections: {
        preserveSeed: true,
        preserveSaves: true,
        preserveBirdTemple: true,
        preserveBtAtlases: true,
        protectSolenneMansion: cls.worldKind === 'canonical_home',
      },
    };
  }

  /* ── Exclusion footprint helper (protects Solenne seed 475 mansion via DMFac.footprint()) ── */
  function footprintCircle(fp) {
    if (!fp) return null;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    let count = 0;
    const eat = (pts) => {
      if (!Array.isArray(pts)) return;
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        if (!pt || pt.length < 2) continue;
        const x = +pt[0], z = +pt[1];
        if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        count++;
      }
    };
    eat(fp.box);
    eat(fp.apron);
    if (count === 0) return null;
    const cx = 0.5 * (minX + maxX);
    const cz = 0.5 * (minZ + maxZ);
    const hx = 0.5 * (maxX - minX);
    const hz = 0.5 * (maxZ - minZ);
    const feather = fin(fp.feather, 0);
    const r = Math.sqrt(hx * hx + hz * hz) + Math.max(0, feather);
    return { cx, cz, radius: r, minX: minX - feather, maxX: maxX + feather, minZ: minZ - feather, maxZ: maxZ + feather };
  }

  function circlesOverlap(ax, az, ar, bx, bz, br, pad) {
    const dx = ax - bx, dz = az - bz;
    const lim = ar + br + (pad || 0);
    return dx * dx + dz * dz < lim * lim;
  }

  /* ── Live Runtime Bridge (attachWorld / step / detachWorld) ── */
  function createBridge(deps) {
    const D = deps || {};
    function getTouch() { return D.touch !== undefined ? D.touch : (root && root.DMTouch) || null; }
    function getWeatherMod() { return D.weather !== undefined ? D.weather : (root && root.DMWeather) || null; }
    function getUnderwaterMod() { return D.underwater !== undefined ? D.underwater : (root && root.DMUnderwater) || null; }
    function getWildMod() { return D.wildAI !== undefined ? D.wildAI : (root && root.DMWildAI) || null; }
    function getSettleMod() { return D.settlements !== undefined ? D.settlements : (root && root.DMSettlements) || null; }
    function getLightingMod() { return D.lighting !== undefined ? D.lighting : (root && root.DMCoralLighting) || null; }
    function getFacMod() { return D.fac !== undefined ? D.fac : (root && root.DMFac) || null; }
    function getJotsWater() { return D.jotsWater !== undefined ? D.jotsWater : (root && root.JOTS_WATER) || null; }

    // Pre-allocated scratch buffers (ZERO per-frame allocations inside step)
    const _pos3 = { x: 0, y: 0, z: 0 };
    const _pt3 = { x: 0, y: 0, z: 0 };
    const _sunDir = { x: 0.4, y: 0.75, z: 0.5 };
    const _swimOut = {
      mode: 'dry', depth: 0, submerge: 0, buoyancy: 0, drag: 0,
      waterlineDistort: 0, shafts: 0, tint: { r: 1, g: 1, b: 1 }, column: 0, headDepth: 0,
    };
    const _evalOpts = {
      profile: 'planet', sunDir: _sunDir, atmos: true, mie: 1, over: 0, storm: 0,
      flash: 0, sunVis: 1, fog: 0.0013, underwaterDepth: 0, isPond: false,
    };
    const _liveWeather = {
      name: 'Clear', hour: 10, day: 1, wet: 0, snowCover: 0, rain: 0, storm: 0,
      lightning: 0, sunVis: 1, sunElev: 0.5, fogK: 0, windX: 0, windZ: 0, windSpeed: 0,
    };
    const _liveState = {
      active: false,
      worldId: null,
      worldKind: null,
      profile: null,
      weather: _liveWeather,
      swim: _swimOut,
      lighting: null,
      bubblesAlive: 0,
      settlementCount: 0,
      creatureCount: 0,
      stepCount: 0,
    };

    let active = null;
    let breathTimer = 0;

    function resetSwimDry() {
      _swimOut.mode = 'dry'; _swimOut.depth = 0; _swimOut.submerge = 0;
      _swimOut.buoyancy = 0; _swimOut.drag = 0; _swimOut.waterlineDistort = 0;
      _swimOut.shafts = 0; _swimOut.column = 0; _swimOut.headDepth = -1;
      _swimOut.tint.r = 1; _swimOut.tint.g = 1; _swimOut.tint.b = 1;
    }

    function detachWorld() {
      if (!active) return false;
      const touch = getTouch();
      if (touch && typeof touch.clearGroup === 'function') {
        try { touch.clearGroup(active.worldGroup); } catch (e) {}
      }
      if (active.wild && typeof active.wild.reset === 'function') {
        try { active.wild.reset(); } catch (e) {}
      }
      if (active.bubbles && typeof active.bubbles.clear === 'function') {
        try { active.bubbles.clear(); } catch (e) {}
      }
      active = null;
      breathTimer = 0;
      resetSwimDry();
      _liveState.active = false;
      _liveState.worldId = null;
      _liveState.worldKind = null;
      _liveState.profile = null;
      _liveState.lighting = null;
      _liveState.bubblesAlive = 0;
      _liveState.settlementCount = 0;
      _liveState.creatureCount = 0;
      return true;
    }

    function attachWorld(opts) {
      const o = opts || {};
      if (active) detachWorld();

      const profile = getWorldProfile(o.body, o.qualityTier);
      const worldGroup = 'world:' + profile.worldId;
      const touch = getTouch();

      // 1. DMTouch: register solid world meshes / instanced / batches / SDF fields under worldGroup
      if (touch) {
        if (Array.isArray(o.meshes) && typeof touch.addMesh === 'function') {
          for (let i = 0; i < o.meshes.length; i++) {
            const m = o.meshes[i];
            if (m) touch.addMesh(m, m.userData && m.userData.touchType, worldGroup);
          }
        }
        if (Array.isArray(o.instanced) && typeof touch.addInstanced === 'function') {
          for (let i = 0; i < o.instanced.length; i++) {
            const im = o.instanced[i];
            if (im && im.mesh) touch.addInstanced(im.mesh, im.count, im.type, worldGroup);
          }
        }
        if (Array.isArray(o.batches) && typeof touch.addBatch === 'function') {
          for (let i = 0; i < o.batches.length; i++) {
            const b = o.batches[i];
            if (b && b.mesh) touch.addBatch(b.mesh, b.count, b.bend, b.type, worldGroup);
          }
        }
        if (Array.isArray(o.fields) && typeof touch.addField === 'function') {
          for (let i = 0; i < o.fields.length; i++) {
            const f = o.fields[i];
            if (f) { f.group = f.group || worldGroup; touch.addField(f); }
          }
        }
      }

      // 2. DMWeather: seeded Coral weather & 16-minute day-night clock
      const wxMod = getWeatherMod();
      let weather = null;
      if (wxMod && typeof wxMod.create === 'function') {
        weather = wxMod.create({
          preset: profile.weather.initial,
          auto: profile.weather.auto,
          clock: profile.weather.clock,
          seed: profile.seed,
          hour: o.hour != null ? fin(o.hour, 10) : 10,
        });
      }

      // 3. DMUnderwater: recycled bubble/silt pool
      const uwMod = getUnderwaterMod();
      let bubbles = null;
      if (uwMod && typeof uwMod.BubblePool === 'function') {
        bubbles = new uwMod.BubblePool(profile.qualityTier === 'low' ? 64 : 160);
      }

      // 4. Mansion / facility footprint exclusion (explicitly protects Solenne seed 475 mansion)
      const fac = getFacMod();
      const rawFp = o.excludeFootprint !== undefined
        ? o.excludeFootprint
        : (fac && typeof fac.footprint === 'function' ? fac.footprint() : null);
      const exclude = footprintCircle(rawFp);

      // 5. DMSettlements: deterministic non-overlapping settlement / base planning
      const setMod = getSettleMod();
      const settlements = [];
      if (setMod && typeof setMod.planSettlement === 'function') {
        const bodyKind = profile.isAsteroid ? 'asteroid' : (profile.weather.hasAtmo ? 'planet' : 'moon');
        const primaryKind = profile.isAsteroid
          ? 'military'
          : (profile.worldKind === 'canonical_home' ? 'town' : (profile.weather.hasAtmo ? 'research' : 'research'));
        const baseCandidates = [
          { kind: primaryKind, cx: 420, cz: -360, seedOffset: 101 },
          { kind: profile.isAsteroid ? 'research' : 'military', cx: -480, cz: 390, seedOffset: 211 },
        ];
        for (let i = 0; i < baseCandidates.length; i++) {
          const cand = baseCandidates[i];
          let cx = cand.cx, cz = cand.cz;
          let plan = setMod.planSettlement({
            seed: (profile.seed + cand.seedOffset) | 0,
            kind: cand.kind,
            bodyKind,
            cx, cz,
          });
          // Shift away if overlapping Solenne mansion / facility exclusion footprint
          if (exclude && plan) {
            let tries = 0;
            while (tries < 6 && circlesOverlap(plan.cx, plan.cz, plan.radius, exclude.cx, exclude.cz, exclude.radius, 24)) {
              const dx = plan.cx - exclude.cx, dz = plan.cz - exclude.cz;
              const d = Math.sqrt(dx * dx + dz * dz);
              const nx = d > 1e-3 ? dx / d : 1;
              const nz = d > 1e-3 ? dz / d : 0;
              const push = exclude.radius + plan.radius + 48;
              cx = exclude.cx + nx * push;
              cz = exclude.cz + nz * push;
              plan = setMod.planSettlement({
                seed: (profile.seed + cand.seedOffset + tries * 17) | 0,
                kind: cand.kind,
                bodyKind,
                cx, cz,
              });
              tries++;
            }
          }
          // Verify no overlap with previously accepted settlements or exclusion zone
          let okPlace = !!plan;
          if (okPlace && exclude && circlesOverlap(plan.cx, plan.cz, plan.radius, exclude.cx, exclude.cz, exclude.radius, 16)) {
            okPlace = false;
          }
          for (let j = 0; okPlace && j < settlements.length; j++) {
            const prev = settlements[j];
            if (circlesOverlap(plan.cx, plan.cz, plan.radius, prev.cx, prev.cz, prev.radius, 20)) okPlace = false;
          }
          if (okPlace) settlements.push(plan);
        }
      }

      // 6. DMWildAI: deterministic local creature / settler communities
      const wildMod = getWildMod();
      let wild = null;
      if (wildMod && typeof wildMod.create === 'function' && (profile.weather.hasAtmo || settlements.length > 0)) {
        wild = wildMod.create({ maxCreatures: 32, maxCommunities: 6 });
        let wx0 = 85, wz0 = -75;
        if (exclude && circlesOverlap(wx0, wz0, 28, exclude.cx, exclude.cz, exclude.radius, 12)) {
          wx0 = exclude.cx + exclude.radius + 48;
          wz0 = exclude.cz;
        }
        const arch0 = profile.weather.hasAtmo ? 'herbivore' : 'npc_settler';
        wild.spawnCommunity((profile.seed + 307) | 0, wx0, wz0, 6, arch0);
        if (settlements.length > 0) {
          wild.spawnCommunity((profile.seed + 409) | 0, settlements[0].cx, settlements[0].cz, 4, 'npc_settler');
        }
      }

      // 7. DMCoralLighting scratch state
      const lightMod = getLightingMod();
      const lightState = (lightMod && typeof lightMod.createState === 'function') ? lightMod.createState() : null;

      active = {
        profile,
        worldGroup,
        weather,
        bubbles,
        settlements,
        wild,
        lightState,
        exclude,
        seaY: fin(o.seaY, 0),
        touchReach: fin(o.touchReach, 1.9),
      };

      resetSwimDry();
      _liveState.active = true;
      _liveState.worldId = profile.worldId;
      _liveState.worldKind = profile.worldKind;
      _liveState.profile = profile;
      _liveState.lighting = lightState;
      _liveState.bubblesAlive = 0;
      _liveState.settlementCount = settlements.length;
      _liveState.creatureCount = wild ? wild.count : 0;
      _liveState.stepCount = 0;
      breathTimer = 0;
      return active;
    }

    /**
     * Per-frame unified Coral planet step. Zero allocations.
     * frame: { x, y, z, groundY, floorY, seaY, playerSpeed, jotsWater, fog, windUniform, reach }
     */
    function step(dt, frame) {
      if (!active) return _liveState;
      const d = Number.isFinite(dt) && dt > 0 ? (dt > 0.25 ? 0.25 : dt) : 0;
      const f = frame || null;
      const px = f ? fin(f.x, 0) : 0;
      const py = f ? fin(f.y, 0) : 0;
      const pz = f ? fin(f.z, 0) : 0;
      const speed = f ? fin(f.playerSpeed, 0) : 0;

      // 1. DMTouch incremental proximity update (once per frame)
      const touch = getTouch();
      if (touch && typeof touch.update === 'function') {
        _pos3.x = px; _pos3.y = py; _pos3.z = pz;
        touch.update(_pos3, f && f.reach != null ? fin(f.reach, active.touchReach) : active.touchReach);
      }

      // 2. DMWeather step + feed into DMCoralLighting / fog / wind uniforms (never touches dm-sky.js)
      if (active.weather) {
        active.weather.setReference(px, py, pz);
        const ws = active.weather.step(d);
        _liveWeather.name = ws.name;
        _liveWeather.hour = ws.hour;
        _liveWeather.day = ws.day;
        _liveWeather.wet = ws.wet;
        _liveWeather.snowCover = ws.snowCover;
        _liveWeather.rain = ws.rain;
        _liveWeather.storm = ws.storm;
        _liveWeather.lightning = ws.lightning;
        _liveWeather.sunVis = ws.sunVis;
        _liveWeather.sunElev = ws.sunElev;
        _liveWeather.fogK = ws.fogK;
        _liveWeather.windX = ws.wind.x;
        _liveWeather.windZ = ws.wind.z;
        _liveWeather.windSpeed = ws.wind.speed;
        _sunDir.x = ws.sunDirX; _sunDir.y = ws.sunDirY; _sunDir.z = ws.sunDirZ;

        if (f && f.windUniform && f.windUniform.value) {
          const wv = f.windUniform.value;
          if (typeof wv.set === 'function') wv.set(ws.wind.x, 0, ws.wind.z);
          else { wv.x = ws.wind.x; wv.z = ws.wind.z; }
        }
        if (f && f.fog && typeof f.fog.density === 'number' && active.profile.weather.hasAtmo) {
          f.fog.density = ws.fog;
        }
      }

      // 3. DMUnderwater gated on JOTS_WATER.containsPoint() + local terrain floor
      const uwMod = getUnderwaterMod();
      const jw = (f && f.jotsWater !== undefined) ? f.jotsWater : getJotsWater();
      const localFloor = f && f.floorY != null ? fin(f.floorY, py - 2) : (f && f.groundY != null ? fin(f.groundY, py - 2) : py - 2);
      let effSeaY = localFloor - 1; // dry by default
      let effFloorY = localFloor;

      if (jw && typeof jw.containsPoint === 'function') {
        _pt3.x = px; _pt3.y = py; _pt3.z = pz;
        const inW = !!jw.containsPoint(_pt3);
        const surfY = fin(jw.surfaceY, active.seaY);
        const jwFloor = jw.floorY != null ? fin(jw.floorY, localFloor) : localFloor;
        effFloorY = localFloor > jwFloor ? localFloor : jwFloor;
        if (inW) {
          effSeaY = surfY;
        } else {
          // Also check eye point if feet are slightly outside or right at the waterline
          _pt3.y = py + (uwMod ? uwMod.EYE : 1.62);
          if (jw.containsPoint(_pt3)) effSeaY = surfY;
          else effSeaY = effFloorY - 1;
        }
      } else if (active.profile.water.hasOcean) {
        effSeaY = (f && f.seaY != null) ? fin(f.seaY, active.seaY) : active.seaY;
      }

      if (uwMod && typeof uwMod.swimState === 'function') {
        uwMod.swimState(py, effSeaY, effFloorY, _swimOut);
      } else {
        resetSwimDry();
      }

      // Step BubblePool when submerged
      if (active.bubbles) {
        if (_swimOut.mode === 'dive' || _swimOut.submerge > 0.35) {
          breathTimer += d;
          if (_swimOut.mode === 'dive' && breathTimer >= 0.45) {
            breathTimer = 0;
            active.bubbles.bubble(px, py + (uwMod ? uwMod.EYE : 1.62) - 0.12, pz, 0, 0.25, 0, 0.018);
          }
          _liveState.bubblesAlive = active.bubbles.step(d, effSeaY);
        } else if (active.bubbles.alive > 0) {
          _liveState.bubblesAlive = active.bubbles.step(d, effSeaY);
        } else {
          _liveState.bubblesAlive = 0;
        }
      }

      // 4. Feed weather + underwater into DMCoralLighting (zero alloc)
      const lightMod = getLightingMod();
      if (lightMod && active.lightState && typeof lightMod.evaluate === 'function') {
        const uwDepth = _swimOut.headDepth > 0 && _swimOut.mode === 'dive' ? _swimOut.headDepth : 0;
        _evalOpts.profile = uwDepth > 0 ? 'underwater' : 'planet';
        _evalOpts.atmos = active.profile.weather.hasAtmo;
        _evalOpts.over = _liveWeather.rain > 0.1 ? clamp01(0.4 + _liveWeather.rain * 0.6) : 0;
        _evalOpts.storm = _liveWeather.storm;
        _evalOpts.flash = _liveWeather.lightning;
        _evalOpts.sunVis = _liveWeather.sunVis;
        _evalOpts.fog = active.weather ? active.weather.state.fog : 0.0013;
        _evalOpts.underwaterDepth = uwDepth;
        lightMod.evaluate(_evalOpts, active.lightState);
      }

      // 5. DMWildAI step (zero alloc)
      if (active.wild && typeof active.wild.step === 'function') {
        active.wild.step(d, px, py, pz, speed, _liveWeather.day);
      }

      _liveState.stepCount++;
      return _liveState;
    }

    function fineContact(p, r, tf) {
      const touch = getTouch();
      if (!touch || typeof touch.pushOut !== 'function' || !p) return 0;
      return touch.pushOut(p, r, tf);
    }

    function fineFeel(p, up, reach, depth, nOut, tf) {
      const touch = getTouch();
      if (!touch || typeof touch.feel !== 'function' || !p) return false;
      return touch.feel(p, up, reach, depth, nOut, tf);
    }

    return {
      attachWorld,
      step,
      detachWorld,
      fineContact,
      fineFeel,
      getActive: () => active,
      getState: () => _liveState,
      getSettlements: () => (active ? active.settlements : []),
    };
  }

  const defaultBridge = createBridge();

  const api = {
    VERSION: 'coral-wave4-1',
    CREDIT: 'Ported and adapted from dartsolarpunk/coral (src/core/ctx.js, weather.js, underwater.js, ocean.js, reef.js, touch.js)',
    TIERS,
    TEXTURE_TIERS,
    SSR_STEPS,
    SHADOW_TIERS,
    normalizeTier,
    classifyWorld,
    getWorldProfile,
    footprintCircle,
    createBridge,
    // Default singleton bridge for live index.html wiring
    attachWorld: (opts) => defaultBridge.attachWorld(opts),
    step: (dt, frame) => defaultBridge.step(dt, frame),
    detachWorld: () => defaultBridge.detachWorld(),
    fineContact: (p, r, tf) => defaultBridge.fineContact(p, r, tf),
    fineFeel: (p, up, reach, depth, nOut, tf) => defaultBridge.fineFeel(p, up, reach, depth, nOut, tf),
    getActive: () => defaultBridge.getActive(),
    getState: () => defaultBridge.getState(),
    getSettlements: () => defaultBridge.getSettlements(),
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.DMWorldCoral = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

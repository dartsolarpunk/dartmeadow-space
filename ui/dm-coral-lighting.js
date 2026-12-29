/* ============================================================================
 *  ui/dm-coral-lighting.js — Coral-Framework Global Illumination, Environment
 *  Lighting, Shadow Casting, Sky Scattering, Underwater & Day-Night Director.
 *
 *  Ported and adapted from dartsolarpunk/coral:
 *    - Analytic Chapman Rayleigh+Mie+Ozone scattering (sunTransmit, skyRadiance):
 *        dartsolarpunk/coral — src/world/sky.js
 *    - Real day-night cycle, twilight/dusk belt, ground-bounce GI, weather presets,
 *      storm lightning multi-pulse, & texel-snapped elevation-adaptive shadows:
 *        dartsolarpunk/coral — src/world/weather.js, src/core/ctx.js
 *    - Spectral Beer-Lambert underwater attenuation & directional water ambient:
 *        dartsolarpunk/coral — src/world/deepglsl.js, src/world/underwater.js
 *    - Distance + height aerial haze with sun forward-scatter glow:
 *        dartsolarpunk/coral — src/core/shaderlib.js
 *
 *  Standing invariants:
 *    - Zero per-frame allocations (all scratch vectors/colors/arrays pre-allocated)
 *    - Zero pi (uses precomputed unit-circle basis & Radical Circumference)
 *    - Full GPU texture / render-target disposal on rebuild & teardown
 *    - Compatible with both WebGPU (WebGPURenderer) and WebGL2 backends
 *    - UMD export: window.DMCoralLighting in browser, module.exports in Node tests
 * ========================================================================== */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DMCoralLighting = api;
})(typeof window !== 'undefined' ? window : globalThis, function (W) {
  'use strict';

  /* ── scalar helpers ── */
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * Math.max(dt, 0)));
  const lumRGB = (r, g, b) => r * 0.2126 + g * 0.7152 + b * 0.0722;

  /* ── Coral quality tiers (dartsolarpunk/coral src/core/ctx.js) ── */
  const TIERS = Object.freeze({
    low:    Object.freeze({ tier: 'low',    shadow: 1024, shadowRange: 26, envIntervalMs: 3500, targetFps: 30 }),
    medium: Object.freeze({ tier: 'medium', shadow: 2048, shadowRange: 34, envIntervalMs: 2500, targetFps: 30 }),
    high:   Object.freeze({ tier: 'high',   shadow: 2048, shadowRange: 42, envIntervalMs: 1800, targetFps: 30 }),
    ultra:  Object.freeze({ tier: 'ultra',  shadow: 2048, shadowRange: 52, envIntervalMs: 1200, targetFps: 30 }),
  });

  /* ── Coral weather presets (dartsolarpunk/coral src/world/weather.js) ── */
  const WEATHER_PRESETS = Object.freeze({
    Clear:       Object.freeze({ cov: 0.36, dens: 0.95, fog: 0.0013, rain: 0,    snow: 0,    storm: 0, sun: 1.00, shadow: 0.25, mie: 1.0, over: 0.00, sat: 1.12 }),
    Breezy:      Object.freeze({ cov: 0.47, dens: 1.00, fog: 0.0012, rain: 0,    snow: 0,    storm: 0, sun: 1.00, shadow: 0.50, mie: 0.9, over: 0.00, sat: 1.12 }),
    Cloudy:      Object.freeze({ cov: 0.76, dens: 1.20, fog: 0.0021, rain: 0,    snow: 0,    storm: 0, sun: 0.55, shadow: 0.80, mie: 1.3, over: 0.35, sat: 1.05 }),
    Rain:        Object.freeze({ cov: 0.94, dens: 1.50, fog: 0.0052, rain: 0.65, snow: 0,    storm: 0, sun: 0.12, shadow: 0.20, mie: 1.6, over: 0.80, sat: 1.00 }),
    Storm:       Object.freeze({ cov: 1.00, dens: 2.30, fog: 0.0072, rain: 1.00, snow: 0,    storm: 1, sun: 0.03, shadow: 0.00, mie: 1.8, over: 1.00, sat: 0.96 }),
    Mist:        Object.freeze({ cov: 0.50, dens: 0.80, fog: 0.0180, rain: 0,    snow: 0,    storm: 0, sun: 0.50, shadow: 0.00, mie: 3.0, over: 0.25, sat: 1.02 }),
    Heat:        Object.freeze({ cov: 0.22, dens: 0.70, fog: 0.0024, rain: 0,    snow: 0,    storm: 0, sun: 1.06, shadow: 0.05, mie: 2.4, over: 0.00, sat: 1.08 }),
    'Cold snap': Object.freeze({ cov: 0.88, dens: 1.00, fog: 0.0062, rain: 0,    snow: 0.85, storm: 0, sun: 0.30, shadow: 0.20, mie: 1.4, over: 0.70, sat: 0.98 }),
  });

  /* ══════════════════════════════════════════════════════════════════════════
   *  1. Analytic Chapman Rayleigh + Mie + Ozone Atmosphere Scattering
   *     (ported from dartsolarpunk/coral src/world/sky.js, km units)
   * ══════════════════════════════════════════════════════════════════════════ */
  const RE = 6360, HR = 8, HM = 1.2, TOP = 60, MS = 0.075;
  const BR0 = 5.802e-3, BR1 = 13.558e-3, BR2 = 33.1e-3;
  const OZ0 = 0.0098, OZ1 = 0.0282, OZ2 = 0.0013;
  const _tau = new Float64Array(3);

  function chap(X, h, c) {
    const s = Math.sqrt(X + h);
    if (c >= 0) return (s / (s * c + 1)) * Math.exp(-h);
    const x0 = Math.sqrt(Math.max(1 - c * c, 0)) * (X + h);
    return Math.max(2 * Math.sqrt(x0) * Math.exp(Math.min(X - x0, 12)) - (s / (1 - s * c)) * Math.exp(-h), 0);
  }

  function sunTau(h, mu, mie, out) {
    const o = out || _tau;
    const s = (Math.sqrt(Math.max(1 - mu * mu, 0)) * (RE + h)) / (RE + Math.max(h, 25));
    const am = (1 / Math.sqrt(Math.max(1 - s * s, 0.004))) * clamp((40 - h) / 25, 0, 1);
    const r = HR * chap(RE / HR, h / HR, mu);
    const m = 4.44e-3 * mie * HM * chap(RE / HM, h / HM, mu);
    o[0] = BR0 * r + m + OZ0 * am;
    o[1] = BR1 * r + m + OZ1 * am;
    o[2] = BR2 * r + m + OZ2 * am;
    return o;
  }

  /** Transmittance from altitude h (km) toward sun elevation sunY. Writes RGB into out ({r,g,b}). */
  function sunTransmit(h, sunY, mie, out) {
    sunTau(h, sunY, mie, _tau);
    const o = out || { r: 1, g: 1, b: 1 };
    o.r = Math.exp(-_tau[0]);
    o.g = Math.exp(-_tau[1]);
    o.b = Math.exp(-_tau[2]);
    return o;
  }

  /** 16-step single + multiple scattering sky radiance along (dx,dy,dz) for unit sun s. Adds w * L to out ({r,g,b}). */
  function skyRadiance(dx, dy, dz, s, mie, w, out) {
    const o = out || { r: 0, g: 0, b: 0 };
    const y = Math.max(dy, 0.0005);
    const tm = -RE * y + Math.sqrt(RE * RE * y * y + 2 * RE * TOP + TOP * TOP);
    const c = dx * s.x + dy * s.y + dz * s.z;
    const pr = 0.0597 * (1 + c * c);
    const g = 0.78;
    const g2 = g * g;
    const pm = (0.0796 * (1 - g2) * (1 + c * c) * 1.5) / ((2 + g2) * Math.pow(Math.max(1 + g2 - 2 * g * c, 1e-4), 1.5));
    let t0 = 0, t1 = 0, t2 = 0, L0 = 0, L1 = 0, L2 = 0;
    for (let i = 0; i < 16; i++) {
      const a = (i + 0.5) / 16;
      const t = tm * a * a;
      const dt = (tm * 2 * a) / 16;
      const r = Math.sqrt(RE * RE + 2 * RE * t * y + t * t);
      const h = Math.max(r - RE, 0);
      const mu = (RE * s.y + t * c) / r;
      const dr = Math.exp(-h / HR);
      const dm = Math.exp(-h / HM) * mie;
      const em = 4.44e-3 * dm;
      const sm = 3.996e-3 * dm;
      sunTau(h, mu, mie, _tau);
      const e0 = BR0 * dr + em, e1 = BR1 * dr + em, e2 = BR2 * dr + em;
      const st0 = Math.exp(-(t0 + e0 * dt * 0.5));
      const st1 = Math.exp(-(t1 + e1 * dt * 0.5));
      const st2 = Math.exp(-(t2 + e2 * dt * 0.5));
      t0 += e0 * dt; t1 += e1 * dt; t2 += e2 * dt;
      L0 += st0 * dt * ((BR0 * dr * pr + sm * pm) * Math.exp(-_tau[0]) + (BR0 * dr + sm) * MS * Math.exp(-_tau[0] * 0.45));
      L1 += st1 * dt * ((BR1 * dr * pr + sm * pm) * Math.exp(-_tau[1]) + (BR1 * dr + sm) * MS * Math.exp(-_tau[1] * 0.45));
      L2 += st2 * dt * ((BR2 * dr * pr + sm * pm) * Math.exp(-_tau[2]) + (BR2 * dr + sm) * MS * Math.exp(-_tau[2] * 0.45));
    }
    o.r += L0 * w;
    o.g += L1 * w;
    o.b += L2 * w;
    return o;
  }

  /* ══════════════════════════════════════════════════════════════════════════
   *  2. Spectral Beer-Lambert Underwater Lighting
   *     (ported from dartsolarpunk/coral src/world/deepglsl.js & underwater.js)
   * ══════════════════════════════════════════════════════════════════════════ */
  function deepK(isPond, out) {
    const o = out || { r: 0, g: 0, b: 0 };
    const p = isPond ? 1 : 0;
    o.r = lerp(0.20, 0.34, p);
    o.g = lerp(0.058, 0.16, p);
    o.b = lerp(0.046, 0.26, p);
    return o;
  }

  /** Downward daylight spectral transmittance at depth (metres). Red drops fastest, blue penetrates deepest. */
  function deepDown(depth, isPond, out) {
    const o = out || { r: 1, g: 1, b: 1 };
    const d = Math.max(depth || 0, 0);
    const p = isPond ? 1 : 0;
    o.r = Math.exp(-lerp(0.105, 0.20, p) * d);
    o.g = Math.exp(-lerp(0.026, 0.09, p) * d);
    o.b = Math.exp(-lerp(0.018, 0.16, p) * d);
    return o;
  }

  /** Refracted underwater sun direction (Snell cone compression toward zenith). */
  function sunBelow(sunDir, out) {
    const o = out || { x: 0, y: 1, z: 0 };
    const sx = (sunDir ? sunDir.x : 0.4) * 0.75;
    const sy = Math.max(sunDir ? sunDir.y : 0.6, 0.12) + 0.25;
    const sz = (sunDir ? sunDir.z : 0.3) * 0.75;
    const inv = 1 / (Math.hypot(sx, sy, sz) || 1);
    o.x = sx * inv; o.y = sy * inv; o.z = sz * inv;
    return o;
  }

  const _uwSun = { x: 0, y: 1, z: 0 };

  /** Directional endless-water color in view direction dir (unit {x,y,z}). */
  function deepCol(dir, sunDir, sunColor, sunVis, skyColor, depth, isPond, out) {
    const o = out || { r: 0, g: 0, b: 0 };
    const p = isPond ? 1 : 0;
    const d = Math.max(depth || 0, 0);
    const sy = Math.max(sunDir ? sunDir.y : 0.5, 0);
    const vis = clamp(sunVis == null ? 1 : sunVis, 0, 1);
    const Lr = (sunColor ? sunColor.r : 1) * sy * vis + (skyColor ? skyColor.r : 0.4) * 0.95;
    const Lg = (sunColor ? sunColor.g : 0.95) * sy * vis + (skyColor ? skyColor.g : 0.55) * 0.95;
    const Lb = (sunColor ? sunColor.b : 0.88) * sy * vis + (skyColor ? skyColor.b : 0.75) * 0.95;

    const horR = lerp(0.010, 0.035, p), horG = lerp(0.165, 0.110, p), horB = lerp(0.262, 0.060, p);
    const zenR = lerp(0.075, 0.160, p), zenG = lerp(0.430, 0.300, p), zenB = lerp(0.520, 0.150, p);
    const nadR = lerp(0.002, 0.012, p), nadG = lerp(0.040, 0.035, p), nadB = lerp(0.092, 0.022, p);

    const u = dir.y;
    let cr, cg, cb;
    if (u < 0) {
      const k = smoothstep(0, 0.8, -u);
      cr = lerp(horR, nadR, k); cg = lerp(horG, nadG, k); cb = lerp(horB, nadB, k);
    } else {
      const k = Math.pow(smoothstep(0, 1, u), 1.4);
      cr = lerp(horR, zenR, k); cg = lerp(horG, zenG, k); cb = lerp(horB, zenB, k);
    }

    sunBelow(sunDir, _uwSun);
    const sd = Math.max(dir.x * _uwSun.x + dir.y * _uwSun.y + dir.z * _uwSun.z, 0);
    const glow = vis * Math.pow(sd, 5) * sy;
    cr += 0.05 * glow; cg += 0.20 * glow; cb += 0.20 * glow;

    const attR = Math.exp(-0.12 * d), attG = Math.exp(-0.042 * d), attB = Math.exp(-0.030 * d);
    o.r = cr * Lr * attR;
    o.g = cg * Lg * attG;
    o.b = cb * Lb * attB;
    return o;
  }

  /* ══════════════════════════════════════════════════════════════════════════
   *  3. Real Day-Night Cycle, Storm Lightning & Multi-Scene GI Evaluator
   *     (ported from dartsolarpunk/coral src/world/weather.js)
   * ══════════════════════════════════════════════════════════════════════════ */
  // Precomputed 6-point unit-circle offsets (60-deg steps, zero pi)
  const RING_C = [1.0, 0.5, -0.5, -1.0, -0.5, 0.5];
  const RING_S = [0.0, 0.8660254037844386, 0.8660254037844386, 0.0, -0.8660254037844386, -0.8660254037844386];

  /** Multi-pulse lightning flash intensity at elapsed seconds t since bolt strike (0..1). */
  function lightningPulse(t, power) {
    if (t < 0 || t >= 0.9) return 0;
    const p1 = Math.exp(-t * 16);
    const p2 = t > 0.11 ? 0.85 * Math.exp(-(t - 0.11) * 13) : 0;
    const p3 = t > 0.30 ? 0.45 * Math.exp(-(t - 0.30) * 9) : 0;
    const v = Math.max(p1, p2, p3) * (power == null ? 1 : power);
    return v < 0.004 ? 0 : v;
  }

  /** Allocate a reusable lighting evaluation state object (call once, pass to evaluate()). */
  function createState() {
    return {
      profile: 'planet',
      night: 0,
      day: 1,
      dusk: 0,
      useSun: true,
      sunVisible: 1,
      sunDir: { x: 0.45, y: 0.72, z: 0.52 },
      sunColor: { r: 1, g: 0.95, b: 0.86 },
      sunIntensity: 3.0,
      zenith: { r: 0.28, g: 0.48, b: 0.85 },
      horizon: { r: 0.68, g: 0.78, b: 0.92 },
      ground: { r: 0.22, g: 0.20, b: 0.17 },
      hemiSky: { r: 0.55, g: 0.70, b: 0.95 },
      hemiGround: { r: 0.26, g: 0.23, b: 0.18 },
      hemiIntensity: 0.55,
      fogColor: { r: 0.62, g: 0.75, b: 0.88 },
      fogDensity: 0.0015,
      envIntensity: 0.85,
      exposure: 1.0,
      gradeTint: { r: 1, g: 1, b: 1 },
      gradeSat: 1.08,
      gradeContrast: 1.05,
      underwater: 0,
      flash: 0,
      _T: { r: 1, g: 1, b: 1 },
      _hor: { r: 0, g: 0, b: 0 },
      _zen: { r: 0, g: 0, b: 0 },
      _uwDown: { r: 1, g: 1, b: 1 },
      _uwZen: { r: 0, g: 0, b: 0 },
      _uwHor: { r: 0, g: 0, b: 0 },
      _uwNad: { r: 0, g: 0, b: 0 },
    };
  }

  const _dirZen = { x: 0, y: 1, z: 0 };
  const _dirHor = { x: 1, y: 0, z: 0 };
  const _dirNad = { x: 0, y: -1, z: 0 };

  /**
   * Evaluate cohesive Coral lighting / GI / IBL state for any JOTS scene profile.
   * Zero per-frame allocations when reusing out from createState().
   *
   * opts:
   *   profile: 'splash' | 'bay' | 'builder' | 'planet' | 'underwater' | 'space'
   *   sunDir: {x,y,z} (unit, pointing toward star)
   *   moonDir: {x,y,z} (optional)
   *   atmos: boolean (default true for planet)
   *   mie: number (default 1.0)
   *   over: number (overcast 0..1)
   *   storm: number (0..1)
   *   flash: number (lightning pulse 0..1)
   *   sunVis: number (0..1)
   *   fog: number (base fog density)
   *   underwaterDepth: number (metres below surface, >0 triggers Beer-Lambert underwater blend)
   *   isPond: boolean
   *   bounce: {r,g,b,I} (optional planet-albedo bounce in orbital space)
   *   skyGain: number (default 2.4)
   */
  function evaluate(opts, out) {
    const st = out || createState();
    const o = opts || {};
    const profile = o.profile || 'planet';
    st.profile = profile;

    /* ── Profile A: Splash Screen / Desert Rock Intro ── */
    if (profile === 'splash') {
      st.night = 0.35; st.day = 0.65; st.dusk = 0.6; st.useSun = true; st.sunVisible = 1;
      st.sunDir.x = -0.58; st.sunDir.y = 0.56; st.sunDir.z = 0.59;
      st.sunColor.r = 1.0; st.sunColor.g = 0.62; st.sunColor.b = 0.40;
      st.sunIntensity = 3.2;
      st.zenith.r = 0.08; st.zenith.g = 0.07; st.zenith.b = 0.18;
      st.horizon.r = 0.42; st.horizon.g = 0.17; st.horizon.b = 0.12;
      st.ground.r = 0.28; st.ground.g = 0.11; st.ground.b = 0.06;
      st.hemiSky.r = 0.30; st.hemiSky.g = 0.25; st.hemiSky.b = 0.48;
      st.hemiGround.r = 0.38; st.hemiGround.g = 0.14; st.hemiGround.b = 0.07;
      st.hemiIntensity = 0.52;
      st.envIntensity = 0.68;
      st.exposure = 1.05;
      st.underwater = 0; st.flash = 0;
      st.gradeTint.r = 1.03; st.gradeTint.g = 0.99; st.gradeTint.b = 0.96;
      st.gradeSat = 1.08; st.gradeContrast = 1.06;
      return st;
    }

    /* ── Profile B: Cargo Bay Interior ── */
    if (profile === 'bay') {
      st.night = 0.2; st.day = 0.8; st.dusk = 0; st.useSun = true; st.sunVisible = 0.6;
      st.sunDir.x = 0.25; st.sunDir.y = 0.90; st.sunDir.z = 0.36;
      st.sunColor.r = 0.96; st.sunColor.g = 0.94; st.sunColor.b = 0.92;
      st.sunIntensity = 2.2;
      st.zenith.r = 0.22; st.zenith.g = 0.26; st.zenith.b = 0.34;
      st.horizon.r = 0.30; st.horizon.g = 0.32; st.horizon.b = 0.38;
      st.ground.r = 0.16; st.ground.g = 0.17; st.ground.b = 0.20;
      st.hemiSky.r = 0.38; st.hemiSky.g = 0.44; st.hemiSky.b = 0.56;
      st.hemiGround.r = 0.20; st.hemiGround.g = 0.20; st.hemiGround.b = 0.24;
      st.hemiIntensity = 0.58;
      st.envIntensity = 0.62;
      st.exposure = 1.0;
      st.underwater = 0; st.flash = 0;
      st.gradeTint.r = 1.0; st.gradeTint.g = 1.0; st.gradeTint.b = 1.0;
      st.gradeSat = 1.02; st.gradeContrast = 1.04;
      return st;
    }

    /* ── Profile C: Articren & Skyboard Builder Studio ── */
    if (profile === 'builder') {
      st.night = 0; st.day = 1; st.dusk = 0; st.useSun = true; st.sunVisible = 1;
      st.sunDir.x = 0.42; st.sunDir.y = 0.68; st.sunDir.z = 0.60;
      st.sunColor.r = 1.0; st.sunColor.g = 0.88; st.sunColor.b = 0.76;
      st.sunIntensity = 2.4;
      st.zenith.r = 0.36; st.zenith.g = 0.46; st.zenith.b = 0.64;
      st.horizon.r = 0.62; st.horizon.g = 0.66; st.horizon.b = 0.74;
      st.ground.r = 0.24; st.ground.g = 0.22; st.ground.b = 0.24;
      st.hemiSky.r = 0.56; st.hemiSky.g = 0.64; st.hemiSky.b = 0.82;
      st.hemiGround.r = 0.28; st.hemiGround.g = 0.24; st.hemiGround.b = 0.24;
      st.hemiIntensity = 0.60;
      st.envIntensity = 0.72;
      st.exposure = 1.02;
      st.underwater = 0; st.flash = 0;
      st.gradeTint.r = 1.01; st.gradeTint.g = 1.0; st.gradeTint.b = 0.99;
      st.gradeSat = 1.04; st.gradeContrast = 1.03;
      return st;
    }

    /* ── Profile D: Orbital Space Lighting ── */
    if (profile === 'space') {
      const sd = o.sunDir || st.sunDir;
      const sl = Math.hypot(sd.x, sd.y, sd.z) || 1;
      st.sunDir.x = sd.x / sl; st.sunDir.y = sd.y / sl; st.sunDir.z = sd.z / sl;
      st.night = 0.85; st.day = 0.15; st.dusk = 0; st.useSun = true; st.sunVisible = 1;
      st.sunColor.r = 1.0; st.sunColor.g = 0.98; st.sunColor.b = 0.95;
      st.sunIntensity = 3.2;
      const bn = o.bounce;
      const bI = bn && bn.I > 0 ? clamp(bn.I, 0, 1.5) : 0;
      const hasRgb = bn && Array.isArray(bn.rgb) && bn.rgb.length >= 3;
      const bR = bI ? (hasRgb ? bn.rgb[0] : (bn.r != null ? bn.r : 0.25)) * bI : 0;
      const bG = bI ? (hasRgb ? bn.rgb[1] : (bn.g != null ? bn.g : 0.35)) * bI : 0;
      const bB = bI ? (hasRgb ? bn.rgb[2] : (bn.b != null ? bn.b : 0.55)) * bI : 0;
      st.zenith.r = 0.025; st.zenith.g = 0.032; st.zenith.b = 0.062;
      st.horizon.r = 0.055 + bR * 0.25; st.horizon.g = 0.068 + bG * 0.25; st.horizon.b = 0.115 + bB * 0.25;
      st.ground.r = 0.020 + bR * 0.55; st.ground.g = 0.024 + bG * 0.55; st.ground.b = 0.040 + bB * 0.55;
      st.hemiSky.r = 0.08; st.hemiSky.g = 0.10; st.hemiSky.b = 0.18;
      st.hemiGround.r = 0.05 + bR * 0.5; st.hemiGround.g = 0.06 + bG * 0.5; st.hemiGround.b = 0.10 + bB * 0.5;
      st.hemiIntensity = 0.36 + bI * 0.28;
      st.envIntensity = 0.42 + bI * 0.22;
      st.exposure = 1.05;
      st.underwater = 0; st.flash = 0;
      st.gradeTint.r = 0.98; st.gradeTint.g = 0.99; st.gradeTint.b = 1.03;
      st.gradeSat = 1.06; st.gradeContrast = 1.08;
      return st;
    }

    /* ── Profile E: Planetary Day / Night / Storm / Lightning / Underwater ── */
    const sd = o.sunDir || st.sunDir;
    const sl = Math.hypot(sd.x, sd.y, sd.z) || 1;
    const sx = sd.x / sl, sy = sd.y / sl, sz = sd.z / sl;
    st.sunDir.x = sx; st.sunDir.y = sy; st.sunDir.z = sz;

    const atmos = o.atmos !== false;
    const mie = clamp(o.mie == null ? 1.0 : o.mie, 0.4, 4.0);
    const over = clamp(o.over || 0, 0, 1);
    const storm = clamp(o.storm || 0, 0, 1);
    const flash = clamp(o.flash || 0, 0, 1);
    const vis = clamp(o.sunVis == null ? (1 - over * 0.85) : o.sunVis, 0, 1);
    const gain = o.skyGain == null ? 2.4 : o.skyGain;
    const baseFog = o.fog == null ? 0.0014 : o.fog;

    const night = smoothstep(0.03, -0.17, sy);
    const kS = smoothstep(-0.03, 0.05, sy);
    const glow = smoothstep(-0.11, -0.02, sy);
    const useSun = sy > -0.11;
    const moonY = o.moonDir ? o.moonDir.y : Math.max(0.28, -sy);
    const kM = smoothstep(-0.11, -0.20, sy) * smoothstep(0, 0.14, moonY);
    const dusk = atmos ? smoothstep(0.10, -0.03, sy) * smoothstep(-0.34, -0.09, sy) * lerp(1, 0.4, over) : 0;

    st.night = night;
    st.day = 1 - night;
    st.dusk = dusk;
    st.useSun = useSun;
    st.sunVisible = useSun ? vis * glow : vis * 0.9 * kM;
    st.flash = flash;

    const T = st._T, hor = st._hor, zen = st._zen;
    if (atmos) {
      hor.r = hor.g = hor.b = 0;
      zen.r = zen.g = zen.b = 0;
      const hLen = Math.hypot(sx, sz) || 1;
      const ca = sx / hLen, sa = sz / hLen;
      for (let i = 0; i < 6; i++) {
        const rx = (ca * RING_C[i] - sa * RING_S[i]) * 0.997;
        const rz = (sa * RING_C[i] + ca * RING_S[i]) * 0.997;
        skyRadiance(rx, 0.07, rz, st.sunDir, mie, gain / 6, hor);
      }
      skyRadiance(0, 1, 0, st.sunDir, mie, gain * 0.5, zen);
      skyRadiance(-ca * 0.7, 0.71, -sa * 0.7, st.sunDir, mie, gain * 0.5, zen);

      sunTransmit(0.01, sy, mie, T);
      const tl = smoothstep(0.24, 0.05, sy);
      T.g *= 1 - 0.18 * tl;
      T.b *= 1 - 0.25 * tl;
    } else {
      T.r = 1; T.g = 0.98; T.b = 0.95;
      hor.r = 0.04; hor.g = 0.045; hor.b = 0.06;
      zen.r = 0.015; zen.g = 0.018; zen.b = 0.03;
    }

    if (useSun) {
      const m = Math.max(T.r, T.g, T.b, 1e-5);
      st.sunColor.r = T.r / m;
      st.sunColor.g = Math.max(T.g / m, 0.50);
      st.sunColor.b = Math.max(T.b / m, 0.27);
      const tLum = clamp(lumRGB(T.r, T.g, T.b) / 0.86, 0, 1);
      st.sunIntensity = 3.6 * Math.pow(tLum, 0.42) * kS * vis;
    } else {
      st.sunColor.r = 0.56; st.sunColor.g = 0.72; st.sunColor.b = 1.0;
      st.sunIntensity = 0.62 * kM * lerp(0.25, 1, vis);
    }

    const dayL = lumRGB(hor.r, hor.g, hor.b);
    const zenL = lumRGB(zen.r, zen.g, zen.b);
    const greyS = lerp(dayL, zenL + dayL * 0.35, 0.35) * lerp(0.80, 0.46, storm);
    const gR = 0.80 * greyS, gG = 0.90 * greyS, gB = 1.00 * greyS;

    const nZScale = night * lerp(1, 0.75, over);
    const nHScale = night * lerp(1, 0.80, over);
    const nZR = 0.0036 * nZScale + 0.036 * dusk;
    const nZG = 0.0085 * nZScale + 0.046 * dusk;
    const nZB = 0.0240 * nZScale + 0.115 * dusk;
    const nHR = 0.0090 * nHScale + 0.170 * dusk;
    const nHG = 0.0205 * nHScale + 0.092 * dusk;
    const nHB = 0.0460 * nHScale + 0.115 * dusk;

    st.zenith.r = lerp(zen.r, gR, over * 0.85) + nZR;
    st.zenith.g = lerp(zen.g, gG, over * 0.85) + nZG;
    st.zenith.b = lerp(zen.b, gB, over * 0.85) + nZB;

    st.horizon.r = lerp(hor.r, gR, over * 0.92) + nHR;
    st.horizon.g = lerp(hor.g, gG, over * 0.92) + nHG;
    st.horizon.b = lerp(hor.b, gB, over * 0.92) + nHB;

    if (flash > 0.01) {
      st.zenith.r += 0.24 * flash; st.zenith.g += 0.28 * flash; st.zenith.b += 0.42 * flash;
      st.horizon.r += 0.26 * flash; st.horizon.g += 0.30 * flash; st.horizon.b += 0.42 * flash;
    }

    st.fogColor.r = st.horizon.r * lerp(1, 0.97, storm);
    st.fogColor.g = st.horizon.g * lerp(1, 0.97, storm);
    st.fogColor.b = st.horizon.b * lerp(1, 0.97, storm);
    st.fogDensity = baseFog;

    // Ground bounce GI (Coral weather.js uGround formula, normalized by 3.0 Radical Circumference half-turn)
    const fogLum = lumRGB(st.fogColor.r, st.fogColor.g, st.fogColor.b);
    const bounceGain = (st.sunIntensity * Math.max(sy, 0.05)) / 3.0 + fogLum * 0.8;
    st.ground.r = 0.10 * bounceGain + 0.004 * night;
    st.ground.g = 0.135 * bounceGain + 0.008 * night;
    st.ground.b = 0.13 * bounceGain + 0.016 * night;

    st.hemiSky.r = st.zenith.r * 0.55 + st.fogColor.r * 0.55 + 0.10 * night;
    st.hemiSky.g = st.zenith.g * 0.55 + st.fogColor.g * 0.55 + 0.17 * night;
    st.hemiSky.b = st.zenith.b * 0.55 + st.fogColor.b * 0.55 + 0.34 * night;
    const gScale = fogLum + 0.05 * night;
    st.hemiGround.r = 0.34 * gScale;
    st.hemiGround.g = 0.30 * gScale;
    st.hemiGround.b = 0.20 * gScale;
    st.hemiIntensity = lerp(0.55, 1.0, night) + over * 0.35 + storm * 0.75 + over * night * 0.5 + dusk * 0.9 + flash * 1.6;
    st.envIntensity = lerp(0.80, 1.65, night) + dusk * 0.45 + flash * 0.55;

    if (flash > 0.12) {
      st.sunColor.r = 0.68; st.sunColor.g = 0.78; st.sunColor.b = 1.0;
      st.sunIntensity = Math.max(st.sunIntensity, flash * 4.2);
    }

    const low = smoothstep(0.42, 0.06, sy) * smoothstep(-0.2, 0.0, sy);
    let exp = lerp(1.06, 0.92, low);
    exp = lerp(exp, 1.95, smoothstep(0.02, -0.2, sy));
    exp *= lerp(1, 1.35, over * (1 - night)) * lerp(1, 1.12, over * night);
    st.exposure = exp;
    st.gradeTint.r = 1 + 0.045 * low * (1 - over) - 0.05 * night;
    st.gradeTint.g = 1 - 0.005 * low;
    st.gradeTint.b = 1 - 0.05 * low * (1 - over) + 0.07 * night;
    st.gradeSat = (1.08 + 0.14 * low * (1 - over)) * lerp(1, 0.92, night);
    st.gradeContrast = lerp(1.06, 1.03, night) + 0.02 * low;

    /* ── Underwater Spectral Beer-Lambert Blend (Coral deepglsl.js) ── */
    const uwDepth = o.underwaterDepth || 0;
    if (uwDepth > 0 || profile === 'underwater') {
      const d = Math.max(uwDepth, profile === 'underwater' ? 2.5 : 0);
      const uwK = smoothstep(0.0, 0.65, d);
      const pond = !!o.isPond;
      st.underwater = uwK;

      deepDown(d, pond, st._uwDown);
      deepCol(_dirZen, st.sunDir, st.sunColor, st.sunVisible, st.zenith, d, pond, st._uwZen);
      deepCol(_dirHor, st.sunDir, st.sunColor, st.sunVisible, st.horizon, d, pond, st._uwHor);
      deepCol(_dirNad, st.sunDir, st.sunColor, st.sunVisible, st.ground, d, pond, st._uwNad);

      st.sunColor.r = lerp(st.sunColor.r, st.sunColor.r * st._uwDown.r, uwK);
      st.sunColor.g = lerp(st.sunColor.g, st.sunColor.g * st._uwDown.g, uwK);
      st.sunColor.b = lerp(st.sunColor.b, st.sunColor.b * st._uwDown.b, uwK);
      st.sunIntensity *= lerp(1, 0.65, uwK);

      st.zenith.r = lerp(st.zenith.r, st._uwZen.r * 2.2, uwK);
      st.zenith.g = lerp(st.zenith.g, st._uwZen.g * 2.2, uwK);
      st.zenith.b = lerp(st.zenith.b, st._uwZen.b * 2.2, uwK);
      st.horizon.r = lerp(st.horizon.r, st._uwHor.r * 2.2, uwK);
      st.horizon.g = lerp(st.horizon.g, st._uwHor.g * 2.2, uwK);
      st.horizon.b = lerp(st.horizon.b, st._uwHor.b * 2.2, uwK);
      st.ground.r = lerp(st.ground.r, st._uwNad.r * 2.2, uwK);
      st.ground.g = lerp(st.ground.g, st._uwNad.g * 2.2, uwK);
      st.ground.b = lerp(st.ground.b, st._uwNad.b * 2.2, uwK);

      st.hemiSky.r = lerp(st.hemiSky.r, st._uwZen.r * 2.0 + 0.04, uwK);
      st.hemiSky.g = lerp(st.hemiSky.g, st._uwZen.g * 2.0 + 0.14, uwK);
      st.hemiSky.b = lerp(st.hemiSky.b, st._uwZen.b * 2.0 + 0.18, uwK);
      st.hemiGround.r = lerp(st.hemiGround.r, st._uwNad.r * 1.8 + 0.01, uwK);
      st.hemiGround.g = lerp(st.hemiGround.g, st._uwNad.g * 1.8 + 0.04, uwK);
      st.hemiGround.b = lerp(st.hemiGround.b, st._uwNad.b * 1.8 + 0.07, uwK);
      st.fogColor.r = lerp(st.fogColor.r, st._uwHor.r * 1.8, uwK);
      st.fogColor.g = lerp(st.fogColor.g, st._uwHor.g * 1.8, uwK);
      st.fogColor.b = lerp(st.fogColor.b, st._uwHor.b * 1.8, uwK);
      st.fogDensity = lerp(st.fogDensity, pond ? 0.16 : 0.075, uwK);
      st.envIntensity = lerp(st.envIntensity, 0.75, uwK);
    } else {
      st.underwater = 0;
    }

    return st;
  }

  /* ══════════════════════════════════════════════════════════════════════════
   *  4. Dynamic Equirectangular + PMREM Environment Map Builder
   *     (ported from dartsolarpunk/coral src/world/sky.js env() / mEqui)
   *     Pre-allocates pixel buffer once; disposes old GPU resources on rebuild.
   * ══════════════════════════════════════════════════════════════════════════ */
  const ENV_W = 64, ENV_H = 32;
  const _envDirX = new Float32Array(ENV_W * ENV_H);
  const _envDirY = new Float32Array(ENV_W * ENV_H);
  const _envDirZ = new Float32Array(ENV_W * ENV_H);
  (function initEnvLUT() {
    // Build exact 64-step unit-circle rotation via repeated half-angle bisection from quarter-turn (0, 1) — zero pi constants
    let cStep = 0, sStep = 1; // 1/4 turn (90 deg)
    for (let k = 0; k < 4; k++) { // 4 bisections -> 1/64 full turn (1/32 half turn)
      const cNext = Math.sqrt((1 + cStep) * 0.5);
      sStep = Math.sqrt((1 - cStep) * 0.5);
      cStep = cNext;
    }
    // Half-step (1/128 full turn) for pixel-center sampling
    const cHalf = Math.sqrt((1 + cStep) * 0.5);
    const sHalf = Math.sqrt((1 - cStep) * 0.5);
    let cosP = cHalf, sinP = sHalf;
    for (let y = 0; y < ENV_H; y++) {
      // Start at -half-turn + half-step: (-cHalf, -sHalf)
      let cosT = -cHalf, sinT = -sHalf;
      for (let x = 0; x < ENV_W; x++) {
        const idx = y * ENV_W + x;
        _envDirX[idx] = cosT * sinP;
        _envDirY[idx] = cosP;
        _envDirZ[idx] = sinT * sinP;
        const nct = cosT * cStep - sinT * sStep;
        sinT = sinT * cStep + cosT * sStep;
        cosT = nct;
      }
      const ncp = cosP * cStep - sinP * sStep;
      sinP = sinP * cStep + cosP * sStep;
      cosP = ncp;
    }
  })();

  function tonemapByte(v) {
    const x = Math.max(v, 0);
    const tm = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    const srgb = Math.pow(clamp(tm, 0, 1), 1 / 2.2);
    return Math.round(srgb * 255);
  }

  /** Write a 64x32 RGBA equirectangular sky+sun+ground-bounce environment into data (Uint8Array). */
  function fillEnvPixels(state, data) {
    const z = state.zenith, h = state.horizon, g = state.ground;
    const sd = state.sunDir, sc = state.sunColor;
    const sunBoost = clamp(state.sunIntensity * 0.45 * state.sunVisible, 0, 2.5);
    const n = ENV_W * ENV_H;
    for (let i = 0; i < n; i++) {
      const dx = _envDirX[i], dy = _envDirY[i], dz = _envDirZ[i];
      let r, gr, b;
      if (dy >= 0) {
        const k = Math.pow(dy, 0.55);
        r = lerp(h.r, z.r, k);
        gr = lerp(h.g, z.g, k);
        b = lerp(h.b, z.b, k);
      } else {
        const k = Math.pow(-dy, 0.45);
        r = lerp(h.r * 0.72, g.r, k);
        gr = lerp(h.g * 0.72, g.g, k);
        b = lerp(h.b * 0.72, g.b, k);
      }
      if (sunBoost > 0.01) {
        const d = Math.max(dx * sd.x + dy * sd.y + dz * sd.z, 0);
        const halo = Math.pow(d, 14) * sunBoost * 0.55 + Math.pow(d, 96) * sunBoost * 1.4;
        r += sc.r * halo;
        gr += sc.g * halo;
        b += sc.b * halo;
      }
      const o = i * 4;
      data[o] = tonemapByte(r);
      data[o + 1] = tonemapByte(gr);
      data[o + 2] = tonemapByte(b);
      data[o + 3] = 255;
    }
    return data;
  }

  /**
   * Create a disposable dynamic environment-map controller for a scene+renderer.
   * Reuses its pixel buffer & DataTexture, throttles PMREM rebuilds, and disposes
   * all GPU resources cleanly via .dispose().
   */
  function createEnvController(THREE, renderer) {
    const pixels = new Uint8Array(ENV_W * ENV_H * 4);
    let dataTex = null;
    let pmrem = null;
    let pmremRT = null;
    let kind = null;
    // r185 WebGPURenderer PMREMGenerator hits texture-swizzle bug; skip directly to equirect DataTexture
    let pmremFailed = !!(renderer && renderer.backend && renderer.backend.isWebGPUBackend);
    let lastProfile = '';
    let lastSunX = 9, lastSunY = 9, lastSunZ = 9, lastNight = -1, lastUw = -1, lastFlash = -1;
    let lastUpdateMs = -1e9;

    function ensureDataTex() {
      if (dataTex) return dataTex;
      dataTex = new THREE.DataTexture(pixels, ENV_W, ENV_H, THREE.RGBAFormat);
      dataTex.mapping = THREE.EquirectangularReflectionMapping;
      dataTex.colorSpace = THREE.SRGBColorSpace;
      dataTex.magFilter = THREE.LinearFilter;
      dataTex.minFilter = THREE.LinearFilter;
      dataTex.needsUpdate = true;
      return dataTex;
    }

    function shouldUpdate(state, nowMs, minIntervalMs, force) {
      if (force || !kind) return true;
      if (state.profile !== lastProfile) return true;
      if (nowMs - lastUpdateMs < (minIntervalMs != null ? minIntervalMs : 2000)) return false;
      const dSun = Math.abs(state.sunDir.x - lastSunX) + Math.abs(state.sunDir.y - lastSunY) + Math.abs(state.sunDir.z - lastSunZ);
      const dState = Math.abs(state.night - lastNight) + Math.abs(state.underwater - lastUw) + Math.abs(state.flash - lastFlash);
      return dSun > 0.04 || dState > 0.05;
    }

    function update(state, opts) {
      const o = opts || {};
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!shouldUpdate(state, now, o.minIntervalMs, o.force)) {
        return pmremRT ? pmremRT.texture : dataTex;
      }
      if (renderer && renderer.backend && renderer.backend.initialized === false) return null;

      fillEnvPixels(state, pixels);
      const dt = ensureDataTex();
      dt.needsUpdate = true;

      lastProfile = state.profile;
      lastSunX = state.sunDir.x; lastSunY = state.sunDir.y; lastSunZ = state.sunDir.z;
      lastNight = state.night; lastUw = state.underwater; lastFlash = state.flash;
      lastUpdateMs = now;

      if (!pmremFailed && renderer && THREE.PMREMGenerator) {
        try {
          if (!pmrem) pmrem = new THREE.PMREMGenerator(renderer);
          const nextRT = pmrem.fromEquirectangular(dt);
          if (pmremRT && pmremRT !== nextRT) pmremRT.dispose();
          pmremRT = nextRT;
          kind = 'pmrem-coral';
          return pmremRT.texture;
        } catch (e) {
          pmremFailed = true;
          if (pmrem) { try { pmrem.dispose(); } catch (_) {} pmrem = null; }
          if (pmremRT) { try { pmremRT.dispose(); } catch (_) {} pmremRT = null; }
        }
      }
      kind = 'equirect-coral';
      return dt;
    }

    function dispose() {
      if (pmremRT) { try { pmremRT.dispose(); } catch (_) {} pmremRT = null; }
      if (pmrem) { try { pmrem.dispose(); } catch (_) {} pmrem = null; }
      if (dataTex) { try { dataTex.dispose(); } catch (_) {} dataTex = null; }
      kind = null;
      lastProfile = '';
    }

    return {
      update,
      dispose,
      get kind() { return kind; },
      get texture() { return pmremRT ? pmremRT.texture : dataTex; },
    };
  }

  /* ══════════════════════════════════════════════════════════════════════════
   *  5. Light-Space Texel-Snapped & Elevation-Adaptive Directional Shadow Fit
   *     (ported from dartsolarpunk/coral src/world/weather.js shadow())
   *     Eliminates shadow edge swimming & grazing dawn/dusk acne. Zero allocs.
   * ══════════════════════════════════════════════════════════════════════════ */
  const _sd = { x: 0, y: 1, z: 0 };
  const _lx = { x: 1, y: 0, z: 0 };
  const _ly = { x: 0, y: 1, z: 0 };
  const _c0 = { x: 0, y: 0, z: 0 };

  function fitDirectionalShadow(light, focusPos, lightDir, opts) {
    if (!light || !focusPos || !lightDir) return false;
    const o = opts || {};
    const sh = light.shadow;
    const half = o.half != null ? o.half : 34;
    const dist = o.distance != null ? o.distance : 120;
    const mapSize = (sh && sh.mapSize && sh.mapSize.x) || o.mapSize || 1024;
    const tx = (2 * half) / Math.max(64, mapSize);
    const minElev = o.minElevation != null ? o.minElevation : 0.06;

    let dx = lightDir.x, dy = lightDir.y, dz = lightDir.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-5)) { dx = 0.4; dy = 0.75; dz = 0.5; }
    else { dx /= len; dy /= len; dz /= len; }
    if (minElev > 0 && dy < minElev) {
      const hl = Math.hypot(dx, dz) || 1;
      const k = Math.sqrt(Math.max(1 - minElev * minElev, 0)) / hl;
      dx *= k; dy = minElev; dz *= k;
    }

    const ud = light.userData || (light.userData = {});
    if (o.quantize !== false && ud._coralShDir) {
      const prev = ud._coralShDir;
      const dot = prev.x * dx + prev.y * dy + prev.z * dz;
      if (dot >= 0.999997 && !o.force) {
        dx = prev.x; dy = prev.y; dz = prev.z;
      } else {
        prev.x = dx; prev.y = dy; prev.z = dz;
      }
    } else if (o.quantize !== false) {
      ud._coralShDir = { x: dx, y: dy, z: dz };
    }
    _sd.x = dx; _sd.y = dy; _sd.z = dz;

    _c0.x = focusPos.x; _c0.y = focusPos.y; _c0.z = focusPos.z;
    if (o.viewDir && o.viewPush) {
      const vx = o.viewDir.x, vz = o.viewDir.z;
      const vl = Math.hypot(vx, vz);
      if (vl > 1e-4) {
        const p = half * o.viewPush;
        _c0.x += (vx / vl) * p;
        _c0.z += (vz / vl) * p;
      }
    }

    // Light-space orthonormal basis: lx = normalize(up x lightD), ly = lightD x lx
    // Using up = (0, 1, 0.001) to avoid gimbal degeneracy at exact zenith (Coral weather.js)
    const ux = 0, uy = 1, uz = 0.001;
    let lxx = uy * dz - uz * dy;
    let lxy = uz * dx - ux * dz;
    let lxz = ux * dy - uy * dx;
    const lxLen = Math.hypot(lxx, lxy, lxz) || 1;
    _lx.x = lxx / lxLen; _lx.y = lxy / lxLen; _lx.z = lxz / lxLen;

    _ly.x = dy * _lx.z - dz * _lx.y;
    _ly.y = dz * _lx.x - dx * _lx.z;
    _ly.z = dx * _lx.y - dy * _lx.x;

    // Snap frustum center to exact shadow-map texels in light space
    if (o.snap !== false) {
      const a = _c0.x * _lx.x + _c0.y * _lx.y + _c0.z * _lx.z;
      const b = _c0.x * _ly.x + _c0.y * _ly.y + _c0.z * _ly.z;
      const da = Math.round(a / tx) * tx - a;
      const db = Math.round(b / tx) * tx - b;
      _c0.x += _lx.x * da + _ly.x * db;
      _c0.y += _lx.y * da + _ly.y * db;
      _c0.z += _lx.z * da + _ly.z * db;
    }

    if (light.target && light.target.position) {
      light.target.position.set(_c0.x, _c0.y, _c0.z);
      if (light.target.updateMatrixWorld) light.target.updateMatrixWorld();
    }
    light.position.set(_c0.x + dx * dist, _c0.y + dy * dist, _c0.z + dz * dist);
    if (light.updateMatrixWorld) light.updateMatrixWorld();

    if (sh && light.isDirectionalLight) {
      if (o.adaptiveBias !== false) {
        const elev = clamp(Math.abs(dy), 0, 1);
        sh.normalBias = tx * (0.4 + 1.6 * Math.pow(1 - elev, 4));
        if (o.bias != null) sh.bias = o.bias;
        else if (!(sh.bias < 0 && sh.bias > -0.001)) sh.bias = -0.00006;
      }
      const cam = sh.camera;
      if (cam && Math.abs(cam.right - half) > 1e-4) {
        cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
        if (o.near != null) cam.near = o.near;
        if (o.far != null) cam.far = o.far;
        if (cam.updateProjectionMatrix) cam.updateProjectionMatrix();
      }
    }
    return true;
  }

  return {
    VERSION: 'coral-1',
    CREDIT: 'Ported and adapted from dartsolarpunk/coral (src/world/sky.js, weather.js, deepglsl.js, underwater.js, src/core/ctx.js, shaderlib.js)',
    TIERS,
    WEATHER_PRESETS,
    damp,
    chap,
    sunTau,
    sunTransmit,
    skyRadiance,
    deepK,
    deepDown,
    sunBelow,
    deepCol,
    lightningPulse,
    createState,
    evaluate,
    ENV_W,
    ENV_H,
    fillEnvPixels,
    createEnvController,
    fitDirectionalShadow,
  };
});

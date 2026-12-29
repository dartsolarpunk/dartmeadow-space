/* DART Meadow — DMWeather: Coral-grade weather director + real 16-minute day-night clock.
 * Ported and adapted from dartsolarpunk/coral (src/world/weather.js weather director &
 * src/world/particles.js precipitation amounts) for Journey of the Skyboard (WebGPU / WebGL2, r185).
 *
 * Pure JS core (no THREE import, no DOM): it only computes the local weather / time-of-day state.
 * It layers UNDER Cosmos's DMStars / DMSky / DMSpaceHandoff: it never writes sky uniforms itself,
 * it exposes a read-only state object that a later wiring slice can feed into the local weather,
 * precipitation and terrain-wetness paths.
 *
 *   presets   Clear, Breezy, Cloudy, Rain, Storm, Mist, Heat, Cold snap (Coral PRESETS table, verbatim values)
 *   auto      drift mode: picks the next preset from Coral's transition table, holds 60..120 s, blends 14..24 s
 *   set()     smooth timed blend (default 8 s); seconds === 0 snaps, wetness / snow cover included
 *   clock     one day = 16 min (12.2 min of day, 3.8 min of night), setHour(h, seconds) time-lapse sweep
 *   ground    wetness, snow cover, temperature (hour, preset offset, altitude, wetness)
 *   storm     multi-pulse lightning flash, strike direction + boost, scheduled bolts while storm > 0.6
 *
 * Zero per-frame allocations (state, wind, strike and output objects are pre-allocated).
 * Angles are kept as normalized 0..1 turns; sine / cosine use the turn form of Bhaskara's approximation,
 * so no circle constant is needed. Node-tested: tools/tests/weather-underwater-unit.js
 */
(function (root) {
  'use strict';

  // cov/dens/cir: clouds. fog: haze per metre. sun: direct sun that gets through. shadow: drifting cloud shadows.
  // mie: hazy glow in the air. t: temperature offset (deg C). Values from dartsolarpunk/coral src/world/weather.js.
  const PRESETS = {
    Clear:       { wind: 2.8, gust: 0.25, cov: 0.36, dens: 0.95, cir: 0.38, towers: 0.2, fog: 0.0013, rain: 0, snow: 0, storm: 0, sun: 1, shadow: 0.25, mie: 1, t: 0, over: 0, sat: 1.12 },
    Breezy:      { wind: 8.5, gust: 0.8, cov: 0.47, dens: 1, cir: 0.8, towers: 0.3, fog: 0.0012, rain: 0, snow: 0, storm: 0, sun: 1, shadow: 0.5, mie: 0.9, t: -1, over: 0, sat: 1.12 },
    Cloudy:      { wind: 5, gust: 0.4, cov: 0.76, dens: 1.2, cir: 0.5, towers: 0.6, fog: 0.0021, rain: 0, snow: 0, storm: 0, sun: 0.55, shadow: 0.8, mie: 1.3, t: -3, over: 0.35, sat: 1.05 },
    Rain:        { wind: 6.5, gust: 0.55, cov: 0.94, dens: 1.5, cir: 0.2, towers: 0.7, fog: 0.0052, rain: 0.65, snow: 0, storm: 0, sun: 0.12, shadow: 0.2, mie: 1.6, t: -5, over: 0.8, sat: 1.0 },
    Storm:       { wind: 13.5, gust: 1, cov: 1, dens: 2.3, cir: 0, towers: 1, fog: 0.0072, rain: 1, snow: 0, storm: 1, sun: 0.03, shadow: 0, mie: 1.8, t: -7, over: 1, sat: 0.96 },
    Mist:        { wind: 0.9, gust: 0.05, cov: 0.5, dens: 0.8, cir: 0.6, towers: 0, fog: 0.018, rain: 0, snow: 0, storm: 0, sun: 0.5, shadow: 0, mie: 3, t: -5, over: 0.25, sat: 1.02 },
    Heat:        { wind: 0.7, gust: 0.05, cov: 0.22, dens: 0.7, cir: 0.3, towers: 0.1, fog: 0.0024, rain: 0, snow: 0, storm: 0, sun: 1.06, shadow: 0.05, mie: 2.4, t: 10, over: 0, sat: 1.08 },
    'Cold snap': { wind: 3.2, gust: 0.35, cov: 0.88, dens: 1.0, cir: 0.4, towers: 0.2, fog: 0.0062, rain: 0, snow: 0.85, storm: 0, sun: 0.3, shadow: 0.2, mie: 1.4, t: -31, over: 0.7, sat: 0.98 },
  };
  for (const k in PRESETS) Object.freeze(PRESETS[k]);
  Object.freeze(PRESETS);
  const NAMES = ['Clear', 'Breezy', 'Cloudy', 'Rain', 'Storm', 'Mist', 'Heat', 'Cold snap'];
  const NEXT = {
    Clear: ['Breezy', 'Cloudy', 'Cloudy', 'Heat', 'Mist'], Breezy: ['Clear', 'Cloudy', 'Cloudy', 'Cloudy'],
    Cloudy: ['Rain', 'Rain', 'Rain', 'Breezy', 'Clear', 'Cold snap'], Rain: ['Storm', 'Storm', 'Cloudy', 'Clear'],
    Storm: ['Rain', 'Cloudy', 'Clear'], Mist: ['Clear', 'Cloudy'], Heat: ['Clear', 'Cloudy', 'Storm'],
    'Cold snap': ['Cloudy', 'Clear', 'Mist'],
  };
  const KEYS = ['wind', 'gust', 'cov', 'dens', 'cir', 'towers', 'fog', 'rain', 'snow', 'storm', 'sun', 'shadow', 'mie', 't', 'over', 'sat'];
  const NK = KEYS.length;

  // 16-minute day: 13.3 h of "day" (05:36..18:54) at 0.0181 h/s = 12.25 min, 10.7 h of night at 0.0475 h/s = 3.75 min.
  const DAY_RATE = 0.0181, NIGHT_RATE = 0.0475, DAY_START = 5.6, DAY_END = 18.9;
  const DAY_SECONDS = ((DAY_END - DAY_START) / DAY_RATE) + ((24 - (DAY_END - DAY_START)) / NIGHT_RATE);

  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
  function fin(v, d) { const n = +v; return Number.isFinite(n) ? n : d; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(e0, e1, x) { let t = (x - e0) / (e1 - e0); t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); }
  function damp(a, b, lambda, dt) { return lerp(a, b, 1 - Math.exp(-lambda * dt)); }
  function wrap24(h) { h = h % 24; return h < 0 ? h + 24 : h; }

  /** Sine of a normalized turn (0..1 = one full revolution), Bhaskara I approximation in turn form. Max error ~0.0016. */
  function sinTurn(t) {
    t = t - Math.floor(t);
    let u, s = 1;
    if (t < 0.5) u = t * 2; else { u = (t - 0.5) * 2; s = -1; }
    const k = u * (1 - u);
    return s * (16 * k) / (5 - 4 * k);
  }
  function cosTurn(t) { return sinTurn(t + 0.25); }
  /** sin(halfTurn * a): a = 0..1 spans half a revolution (rise to set). */
  function sinHalf(a) { return sinTurn(a * 0.5); }

  function makeRng(seed) {
    let s = (seed >>> 0) || 77;
    const r = function () { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return r;
  }

  function create(opts) {
    opts = opts || {};
    const R = makeRng(opts.seed == null ? 77 : opts.seed);
    const startName = PRESETS[opts.preset] ? opts.preset : 'Clear';
    const P0 = PRESETS[startName];

    const wind = { x: 0, z: 0, speed: 0, gust: 0, base: 0, dir: 0 };      // dir: turns 0..1
    const strike = { x: 0, y: 1, z: 0, boost: 0, dist: 0, px: 0, pz: 0, count: 0 };
    const S = {
      name: startName, target: startName,
      wind: wind, gust: P0.gust, cov: P0.cov, dens: P0.dens, cir: P0.cir, towers: P0.towers,
      fog: P0.fog, fogK: 0, rain: P0.rain, snow: P0.snow, storm: P0.storm, sun: P0.sun, shadow: P0.shadow,
      mie: P0.mie, t: P0.t, over: P0.over, sat: P0.sat, cloud: P0.cov,
      wet: 0, snowCover: 0, temperature: 25.5,
      bow: 0, rainbow: 0, heat: 0, rainMem: 0,
      flash: 0, strike: strike, lightning: 0,
      hour: opts.hour == null ? 9.5 : wrap24(opts.hour), day: 1, night: 0, sunVis: 1, sunElev: 0, moonElev: 0,
      sunDirX: 0, sunDirY: 1, sunDirZ: 0,
      blend: 1, sweeping: false, auto: !!opts.auto, clock: opts.clock !== false,
      altitude: 0,
    };

    const cur = new Float64Array(NK), from = new Float64Array(NK), to = new Float64Array(NK);
    for (let i = 0; i < NK; i++) cur[i] = from[i] = to[i] = P0[KEYS[i]];

    let k = 1, dur = 8, hold = 85, before = '';
    let hourFrom = 0, hourTo = 0, hk = 1, hdur = 1, force = true;
    let ang = 0.066845; // 0.42 rad as a fraction of a turn
    let angT = ang, ou = 0, speed = 1;
    let nextBolt = 3, flashT = 9, boltPower = 1;
    let px = 0, py = 0, pz = 0; // player / reference position for strike placement

    function gauss() { return (R() + R() + R() + R() - 2) * 1.73; }

    function writeKeys() {
      S.gust = cur[1]; S.cov = cur[2]; S.dens = cur[3]; S.cir = cur[4]; S.towers = cur[5]; S.fog = cur[6];
      S.rain = cur[7]; S.snow = cur[8]; S.storm = cur[9]; S.sun = cur[10]; S.shadow = cur[11]; S.mie = cur[12];
      S.t = cur[13]; S.over = cur[14]; S.sat = cur[15]; S.cloud = S.cov;
    }

    // sun elevation without trig constants: day arc from 05:45 to 18:36 (Coral: 5.75 h rise, 12.85 h span)
    function sunElevAt(h) {
      const a = (h - 5.75) / 12.85;
      return sinHalf(a) * 0.8473; // cos(0.56 rad tilt) = 0.8473
    }
    function moonElevAt(h) {
      const hn = h < 12 ? h + 24 : h;
      const a = (hn - 17.4) / 12.6;
      return sinHalf(a) * 0.5817; // cos(0.95 rad tilt)
    }
    function tempTarget() {
      // diurnal swing: warmest mid-afternoon, coldest before dawn (peak near 14.8 h)
      const diurnal = 4.2 * sinTurn((S.hour - 8.8) / 24);
      return 25.5 + diurnal + S.t - Math.max(S.altitude, 0) * 0.04 - S.wet * 1.5;
    }

    const api = {
      state: S,
      names: NAMES,
      presets: PRESETS,
      daySeconds: DAY_SECONDS,
      get auto() { return S.auto; },
      set auto(v) { S.auto = !!v; if (S.auto) hold = Math.min(hold, 8); },
      get clock() { return S.clock; },
      set clock(v) { S.clock = !!v; },

      /** Reference position (player) used for temperature lapse and lightning placement. No allocation. */
      setReference(x, y, z) { px = fin(x, 0); py = fin(y, 0); pz = fin(z, 0); S.altitude = py; },

      /**
       * Blend to a preset in 'seconds' (default 8). seconds === 0 snaps now, wetness and snow included.
       * 'auto' / 'Auto' turns drift mode on (clock keeps running). A named preset leaves auto as it is.
       */
      set(name, seconds) {
        if (name === 'auto' || name === 'Auto') { S.auto = true; hold = 8; return api; }
        const P = PRESETS[name];
        if (!P) return api;
        seconds = seconds == null ? 8 : Math.max(0, fin(seconds, 8));
        for (let i = 0; i < NK; i++) { from[i] = cur[i]; to[i] = P[KEYS[i]]; }
        S.name = S.target = name;
        hold = 60 + R() * 60;
        k = 0; dur = Math.max(seconds, 1e-3);
        if (seconds === 0) {
          for (let i = 0; i < NK; i++) cur[i] = P[KEYS[i]];
          writeKeys();
          k = 1; force = true; speed = 1;
          wind.gust = S.gust; wind.base = cur[0];
          S.wet = clamp01(P.rain * 1.6);
          S.snowCover = P.snow ? 0.8 : 0;
          S.temperature = tempTarget();
        }
        S.blend = k >= 1 ? 1 : k;
        return api;
      },

      /** Move the clock. seconds > 0 sweeps there like a time lapse (shortest way round). */
      setHour(h, seconds) {
        h = wrap24(fin(h, S.hour));
        const sec = fin(seconds, 0);
        if (!(sec > 0)) { S.hour = h; hk = 1; force = true; S.temperature = tempTarget(); updateSky(); return api; }
        hourFrom = S.hour; hourTo = h;
        if (h - S.hour > 12) hourTo -= 24; else if (S.hour - h > 12) hourTo += 24;
        hk = 0; hdur = sec;
        return api;
      },

      /** Fire a lightning bolt now (optionally at x,z). Sets flash, strike direction and boost. */
      bolt(x, z) {
        let bx, bz;
        if (x != null && z != null) { bx = x; bz = z; }
        else {
          const turn = R() * 0.999;
          const d = 130 + R() * 260;
          bx = px + cosTurn(turn) * d; bz = pz + sinTurn(turn) * d;
        }
        const dx = bx - px, dz = bz - pz;
        const dist = Math.sqrt(dx * dx + dz * dz);
        strike.px = bx; strike.pz = bz; strike.dist = dist;
        const sy = 190;
        const l = Math.sqrt(dx * dx + sy * sy + dz * dz) || 1;
        strike.x = dx / l; strike.y = sy / l; strike.z = dz / l;
        boltPower = clamp(1.25 - dist / 480, 0.35, 1);
        strike.boost = boltPower;
        strike.count++;
        flashT = 0;
        S.flash = boltPower;
        S.lightning = S.flash;
        return strike;
      },

      step,
      update: step,
    };

    function updateSky() {
      const h = S.hour;
      const y = sunElevAt(h), my = moonElevAt(h);
      S.sunElev = y; S.moonElev = my;
      const night = smoothstep(0.03, -0.17, y);
      const glow = smoothstep(-0.11, -0.02, y), useSun = y > -0.11;
      const kM = smoothstep(-0.11, -0.2, y) * smoothstep(0, 0.14, my);
      S.night = night; S.day = 1 - night;
      const vis = clamp01(S.sun);
      S.sunVis = useSun ? vis * glow : vis * 0.9 * kM;
      // sun direction on the arc (unit length), azimuth from the day fraction
      const a = (h - 5.75) / 12.85;
      const horiz = cosTurn(a * 0.5) ; // cos of the arc angle
      const ct = 0.8473, st = 0.5312;  // cos / sin of the 0.56 rad tilt
      let sx = horiz, syy = sinHalf(a) * ct, sz = sinHalf(a) * st;
      const ln = Math.sqrt(sx * sx + syy * syy + sz * sz) || 1;
      S.sunDirX = sx / ln; S.sunDirY = syy / ln; S.sunDirZ = sz / ln;
      const morning = smoothstep(4.6, 6, h) * smoothstep(8.6, 6.6, h);
      S.fogK = clamp01(S.fog * (1 + 0.5 * morning * (S.name === 'Mist' ? 0.4 : 1)) / 0.018);
    }

    function windStep(dt) {
      const s = Math.sqrt(dt);
      angT += 0.035 * s * gauss() * 0.159155;          // direction wander in turns
      ang += (angT - ang) * 0.4 * dt + 0.05 * (0.3 + S.gust) * s * gauss() * 0.5 * 0.159155;
      ou += -0.35 * ou * dt + 0.42 * s * gauss();
      speed = damp(speed, clamp(1 + ou * (0.18 + 0.4 * S.gust), 0.35, 1.8), 1.8, dt);
      const w = cur[0] * speed;
      ang = ang - Math.floor(ang);
      wind.x = cosTurn(ang) * w; wind.z = sinTurn(ang) * w;
      wind.speed = w; wind.base = cur[0]; wind.gust = S.gust; wind.dir = ang;
    }

    function lightningStep(dt) {
      flashT += dt;
      const t = flashT;
      let f = 0;
      if (t < 0.9) {
        f = Math.exp(-t * 16);
        if (t > 0.11) f = Math.max(f, 0.85 * Math.exp(-(t - 0.11) * 13));
        if (t > 0.3) f = Math.max(f, 0.45 * Math.exp(-(t - 0.3) * 9));
        f *= boltPower;
      }
      if (f < 0.004) f = 0;
      S.flash = f; S.lightning = f;
      if (f === 0) strike.boost = 0; else strike.boost = boltPower;
      if (S.storm > 0.6 && (nextBolt -= dt) < 0) { nextBolt = 3.5 + R() * 9; api.bolt(); }
    }

    function step(dt) {
      if (!Number.isFinite(dt) || dt <= 0) dt = 0;
      else if (dt > 1) dt = 1;
      // director blend
      if (k < 1) {
        k = Math.min(1, k + dt / dur);
        if (k > 1 - 1e-9) k = 1;
        const e = k * k * (3 - 2 * k);
        for (let i = 0; i < NK; i++) {
          const key = KEYS[i];
          let w = e;
          if (key === 'rain' || key === 'snow' || key === 'storm') w = to[i] > from[i] ? smoothstep(0.45, 1, k) : smoothstep(0, 0.6, k);
          else if (key === 'over' || key === 'sun') w = to[7] + to[8] > 0 ? smoothstep(0, 0.75, k) : e;
          cur[i] = lerp(from[i], to[i], w);
        }
        if (k >= 1) for (let i = 0; i < NK; i++) cur[i] = to[i];
        writeKeys();
      } else if (S.auto && (hold -= dt) < 0) {
        const o = NEXT[S.name], h = S.hour;
        let n = o[Math.floor(R() * o.length) % o.length];
        for (let i = 0; i < 3 && n === before; i++) n = o[Math.floor(R() * o.length) % o.length];
        if (n === 'Heat' && (h < 10 || h > 16)) n = 'Breezy';
        if (n === 'Mist' && h > 9 && h < 17.5) n = 'Breezy';
        if (n === S.name) n = 'Cloudy';
        before = S.name;
        const keepAuto = S.auto;
        api.set(n, 14 + R() * 10);
        S.auto = keepAuto;
      }
      S.blend = k >= 1 ? 1 : k;

      // clock
      S.sweeping = false;
      if (hk < 1) {
        hk = Math.min(1, hk + dt / hdur);
        const e = hk * hk * (3 - 2 * hk);
        S.hour = wrap24(lerp(hourFrom, hourTo, e));
        S.sweeping = true;
      } else if (S.clock) {
        S.hour = wrap24(S.hour + dt * (S.hour > DAY_START && S.hour < DAY_END ? DAY_RATE : NIGHT_RATE));
      }

      windStep(dt);
      lightningStep(dt);
      updateSky();

      // slow ground state
      S.altitude = py;
      S.temperature = force ? tempTarget() : damp(S.temperature, tempTarget(), 0.35, dt);
      const Tm = S.temperature;
      const wlen = Math.sqrt(wind.x * wind.x + wind.z * wind.z);
      const dry = 0.006 + 0.02 * S.sunVis * S.day + 0.0006 * wlen + 0.0008 * Math.max(Tm - 24, 0);
      const melt = Math.max(Tm - 0.5, 0) * 0.0035 * (S.snowCover > 0 ? 1 : 0);
      S.snowCover = clamp01(S.snowCover + ((Tm < 1.5 ? S.snow / 40 : 0) - melt) * dt);
      S.wet = clamp01(S.wet + (S.rain > 0.02 ? S.rain * dt * 0.09 : -dry * dt) + (S.snowCover > 0.01 ? melt * dt * 1.2 : 0));
      S.rainMem = S.rain > 0.15 ? Math.min(1, S.rainMem + dt * 0.08) : Math.max(0, S.rainMem - dt / 75);
      const el = S.sunElev;
      S.bow = S.rainMem * smoothstep(0.3, 0.75, S.sunVis) * smoothstep(0.62, 0.45, el) * smoothstep(-0.02, 0.08, el);
      S.rainbow = S.bow;
      S.heat = clamp01((Tm - 31) / 6) * S.day * (1 - S.rain) * clamp01(1 - wlen / 6);
      force = false;
      return S;
    }

    // settle initial derived values
    writeKeys();
    updateSky();
    S.temperature = tempTarget();
    wind.base = cur[0]; wind.gust = S.gust;
    force = true;
    return api;
  }

  const api = {
    PRESETS, NAMES, KEYS: KEYS.slice(), DAY_SECONDS,
    create,
    sinTurn, cosTurn,
    version: 1,
  };
  // default instance for convenience (window.DMWeather.default)
  let dflt = null;
  Object.defineProperty(api, 'default', { get() { return dflt || (dflt = create()); }, enumerable: true });

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.DMWeather = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));

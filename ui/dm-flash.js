/* dm-flash.js — Ariel's AR-glasses flashlight (t1472).
   GEOMETRY  a very narrow LED bar on the TOP RIM of her glasses (black casing, white LED strip), a runtime THREE mesh parented to the glasses' bone
             (the glasses frame 'Mesh 1' of characterassests/Meshy_AI_Autumn_biped_Character_output.glb is skinned 100 % to 'Head'). No GLB edit.
             Proportions are read from the frame's own bind-pose vertices once at attach (front face, top of the rim over the bridge, frame width, rim
             band height); the bar is ~1/3 of the frame width (the marked white line in the reference), ~1/8 of the rim band tall. Fallback: the
             measured r-values below (GLB metres: frame 0.153 wide, top rim y 1.6689, front z -0.0133, rim band 0.027).
             Never a collider: not registered with DMCollide, raycast disabled, userData.noCollide.
   AIM       (t1516) from the centre of the bar's FRONT face along the CAMERA's view direction (the look stick / mouse / first-person eyes; F.hooks.cam), on every
             map and mode; the glasses' +Z only as the fallback (no camera, ?flashaim=head).  A near cutoff (NEAR, x her scale) keeps her own head unlit and starts the
             visible shaft ~0.2-1.4 m out, so there is no spill over her head and no glow ball / 360 bloom round her face.
   LIGHT     one SHADOW-CASTING SpotLight per scene she can be in (flightScene, each world scene), from the bar's front face, its target ahead along the aim.
             Created by adoptScene BEFORE the first compile of that scene and kept with intensity 0 while off (adding / removing a light changes every lit
             material's light hash and recompiles them: never on a tap). Real lighting: every lit material (terrain, mansion, props, character, board, foliage)
             receives it through three's own light loop; materials that carry a private light list (the mansion atlas, the Bird Temple hull / interior) get it
             through one small hook each (DMFlash.sceneLight(scene)). Real-time SHADOWS: ONE modest shadow map (tier: 512 / 1024 / 2048), PCF soft, the map is
             only rendered while the light is ON (shadow.autoUpdate = false, needsUpdate set by tick() on its cadence) and the shader samples it only inside a
             uniform branch (zero ALU/texture cost while off). Cadence + size + reach follow the tier (phones: half rate, 100 m of casters), DMBudget and the
             measured frame time (auto-degrades to a cone without shadows if the frame stays > ~70 ms). ?flashshadow=0 never creates a shadow at all.
             The sun-visibility wrapper of DMLight (receivedShadowNode) is NOT applied to this light's shadow (tagged dmFlashShadow).
   PROFILE   (v324) the spot is NOT three's plain cone any more: ONE extra analytic term inside the same SpotLightNode path (no 2nd light, no 2nd shadow map): a hot
             Gaussian core (sigma ~9 deg) + a short soft halo (t1516: sigma ~24 deg, 35 % weight, window to 40 deg; was 11 / 34 / 54) with NO visible perimeter, and a long distance law
             1/(1+(d/10)^2)^0.9 (flat near, ~d^-1.8 beyond: walls / columns 30-60 m away still read).  Calibrated so the default step is bright but not clipped
             (ACES, exposure 1).  Uniform-only: DMFlash.U.{kh,kw,wh,id0,dp,cal,sp}; `sp` = 0 in space (legacy cone + decay).  F.spotFactor() is the pure mirror (tested).
   BEAM      the visible light shaft: ONE additive back-face cone mesh per scene (made on first switch-on, hidden while off) whose shader marches 6-14 samples
             through the cone analytically (position / axis / angle / penumbra / length uniforms), clamped by the scene depth, weighted by an air-density
             term (fog-aware, near zero in vacuum) with a forward-scatter phase and dust noise on the desktop tier. Not shadowed by objects inside the cone
             (approximation). It YIELDS to DMVLight (ui/dm-vlight.js, which scatters the flashlight in scene.fogNode) while that is installed on a fogged
             scene on foot / in the air, so the shaft is never counted twice; it is the beam in open space and in fog-less scenes. ?flashbeam=0 off,
             ?flashbeam=<n> forces it on at gain n (on top of DMVLight), ?flashbeam=auto default.
   CONE      long-press the button (or the small cone key in the brightness bar) cycles wide 40 deg / medium 26 deg / spot 16 deg window (t1516; uniform changes only).
   FLAGS     ?flashlight=0 (feature off) ?flashshadow=0|512|1024|2048 ?flashbeam=auto|0|k ?flashtier=low|phone|desktop ?flashbias=-0.0004 ?flashhalo=<w, 0 = hot core only> ?flashgain=<k> ?flashtilt=<deg, default 4> ?flashdebug=1.  Session only: no save keys.
   INTERFACE DMFlash.cone() -> {on, pos, dir, angle, cosOuter, cosInner, range, intensity, lumens, shadow{on,map,matrix,near,far,bias,size,every}, mode} (preallocated, valid
             after tick), DMFlash.U (TSL uniform nodes of the beam, null until built), DMFlash.medium {mul, add} (density hooks for the fog / mist / atmosphere passes),
             DMFlash.sceneLight(scene), DMFlash.hooks {gfx, depthOK, logDepth}.
   UI        a custom flashlight icon button (SVG, no text) docked to the RIGHT of the LEFT thumbstick of the current HUD (space #jL, sky
             #atmo-steer-zone, ground #surf-move-zone), bottom-aligned with it, never over it (the stick keeps every touch it had). Tap toggles; while on,
             a vertical stepped lumen bar (5 segments, 4000 top) opens beside the button; tap a segment to pick it. Flat DOM, placed only when the HUD
             changes or the window resizes (no per-frame layout).
   API       DMFlash.attach(CHAR) · DMFlash.tick(mode) (per frame, no allocation) · toggle(on?) · setStep(i) · setCone(i) · lumens() · status() · STEPS */
(function (root) {
  'use strict';
  if (root.DMFlash) return;
  const STEPS = [750, 1250, 2000, 3000, 4000];
  const LM_K = 0.35, COLOR = 0xfff4e6;
  // beam profiles (set on the light only when the mode's profile / cone changes: angle / distance / decay / intensity are uniforms, never a recompile).
  // ground = on foot + board in the sky (metre scale): a wide 35 deg half-angle cone with a soft penumbra that carries 260 m (surface light; the visible shaft and
  // the shadow map are shorter, see TIERS).  space = open space / near a world (1 unit ~ 4 m, planets tens of units away, she is tiny): a far longer reach
  // and a flatter fall-off so a passing planet or ship is lit.  shNear / shFar = the shadow camera's depth range for that mode (shFar is capped by the tier).
  // (v324) ground: outer angle 54 deg (the halo's window), penumbra 0.45 (window starts at ~30 deg), decay 0 (the shaped distance law lives in the attenuation term, sp = 1); space keeps the legacy cone (sp = 0).
  // (t1516) a directional LED, not a lantern: ground outer window 40 deg (was 54), penumbra 0.4, halo sigma 24 deg at 35 % (was 34 deg at 55 %); space 26 deg / 0.4 (was 29 / 0.7).
  //   nc = the NEAR CUTOFF (GLB metres, x her world scale): nothing closer than nc[0] to the bar's front face is lit, full light from nc[1] on - her own hair, brow and
  //   nose sit inside ~0.25 m of the bar, the ground and walls never do, so the beam no longer spills back over her head whatever the camera does.
  // Radical-circumference angle helpers (uses radicalCircumference when present, Math.asin(1) fallback)
  const QUARTER_TURN = (typeof root.radicalCircumference === 'function') ? root.radicalCircumference(0.5) : Math.asin(1);
  const HALF_TURN = QUARTER_TURN * 2;
  const DEG2RAD = HALF_TURN / 180;
  const RAD2DEG = 180 / HALF_TURN;
  const PROF = { ground: { angle: 0.70, penumbra: 0.62, distance: 260, decay: 0, gain: 1, shNear: 0.25, shFar: 1e9, sp: 1 }, space: { angle: 0.45, penumbra: 0.5, distance: 1500, decay: 1.15, gain: 0.6, shNear: 0.6, shFar: 140, sp: 0 } };
  // (Wave 3) Explicit per-environment beam/shadow/attenuation scaling:
  //   facility   — interiors & facilities (mansion, undercliff, mars facility, Bird Temple interior/deck): crisp close throw, no wall clipping
  //   night      — night terrain: boosted throw & subtle atmospheric shaft
  //   terrain    — day terrain (baseline)
  //   storm      — rain / storm / heavy fog: rich volumetric scatter, tighter reach
  //   underwater — submerged: strong Beer-Lambert attenuation, short throw, dense scatter, relaxed shadow cadence
  //   atmosphere — atmospheric flight (fly): extended reach, relaxed shadow cadence, shadows suppressed high above ATMO_DEFAULT_AGL (46 m)
  //   space      — interstellar vacuum: legacy cone, minimal scatter, shadows skipped in open vacuum (enabled only near a ship/facility caster)
  const ENV_PROF = {
    facility:   { name: 'facility',   gain: 0.92, distMul: 0.55, shFarMul: 0.55, shCadenceMul: 1, densMul: 0.55, shadow: true,  attExp: 0.90 },
    night:      { name: 'night',      gain: 1.15, distMul: 1.00, shFarMul: 1.00, shCadenceMul: 1, densMul: 1.25, shadow: true,  attExp: 0.85 },
    terrain:    { name: 'terrain',    gain: 1.00, distMul: 1.00, shFarMul: 1.00, shCadenceMul: 1, densMul: 1.00, shadow: true,  attExp: 0.85 },
    storm:      { name: 'storm',      gain: 1.05, distMul: 0.72, shFarMul: 0.75, shCadenceMul: 1, densMul: 2.20, shadow: true,  attExp: 1.02 },
    underwater: { name: 'underwater', gain: 0.85, distMul: 0.35, shFarMul: 0.40, shCadenceMul: 2, densMul: 3.40, shadow: true,  attExp: 1.25 },
    atmosphere: { name: 'atmosphere', gain: 1.00, distMul: 1.25, shFarMul: 0.85, shCadenceMul: 2, densMul: 1.15, shadow: true,  attExp: 0.82 },
    space:      { name: 'space',      gain: 1.00, distMul: 1.00, shFarMul: 1.00, shCadenceMul: 2, densMul: 1.00, shadow: false, attExp: 0.85 }
  };
  const NEAR = { lit: [0.14, 0.5], shaft: [0.2, 1.4] };   // GLB metres from the bar's front face: surface light ramps in over lit[], the visible shaft over shaft[] (no glow ball at her face)
  const BEAM = { hotSig: 9, haloSig: 24, haloW: 0.35, d0: 12, dp: 0.85, cal: 0.013, minHot: 3.2, minHalo: 6 };   // degrees / metres; see F.beamParams
  // cone presets: factor on the profile's half-angle (wide 35 deg / medium 23 deg / spot 12 deg) and the intensity compensation (a narrower cone concentrates the same lumens)
  const CONES = [{ name: 'wide', k: 1, gain: 1 }, { name: 'medium', k: 0.66, gain: 1.35 }, { name: 'spot', k: 0.4, gain: 2.1 }];
  // quality tiers.  map = shadow map side, every = shadow refresh cadence (frames), far = shadow reach (m; casters beyond are never drawn into the map), steps = beam samples,
  // noise = dust texture in the beam (phones never pay for it).  low = the Low graphics preset / weak GPU, phone = handhelds, desktop = the rest.
  // (v324) tablets / phones: 512 map at every 2nd frame (the 1024 / 100 m map was ~4x the caster fill for a soft shadow that 512 shows just as well on a 54 deg halo), 80 m reach, 6 beam samples.
  const TIERS = { low: { map: 512, every: 3, far: 45, steps: 5, noise: false }, phone: { map: 512, every: 2, far: 80, steps: 6, noise: false }, desktop: { map: 2048, every: 1, far: 180, steps: 14, noise: true } };
  const R = { width: 0.153, top: 1.6689, front: -0.0133, band: 0.027 };   // GLB-measured fallback (metres, bind / mesh space — only with inverseBind)
  const R_HEAD = { width: 0.153, top: 0.18, front: 0.044, band: 0.027 };   // Head-local fallback (Ariel rim in Head space; NOT bind-space y=1.67)
  const S = { on: false, step: 3, cone: 0, built: false, led: null, casing: null, strip: null, light: null, target: null, dims: null, mode: '', rc: 0, tries: 0, placed: false, prof: 'ground', pairs: [], ui: null, dirty: true, wait: 0, err: null,
    flags: null, tier: null, tierName: '', mapSize: 2048, shadowOn: false, shFrame: 0, shEvery: 1, shNear: 0.25, shFar: 180, bias: -0.0004, normalBias: 0.06, biasK: 0.012, biasM: 0.03, tilt: 0.07, halo: 1, gain: 1, fl: 0, vlCone: { angle: 0.6, penumbra: 0.7 }, shadowFloor: 0.9, fresh: 0, shUpdates: 0,
    t: 0, dtEma: 16, slow: 0, fast: 0, autoOff: 0, retry: 0, beamOn: false, dens: 0.01, beamK: 1, wasOn: false, shadowUser: true, pair: null, U: null, beam: undefined,
    envName: 'terrain', envGain: 1, envDist: 1, envShFar: 1, envDens: 1, envDp: 0.85, envShadow: true, envCadMul: 1, envInit: false, _ang: -1, _pen: -1, _cosO: 1, _cosI: 1 };
  const F = { STEPS, S, R, LM_K, PROF, ENV_PROF, CONES, TIERS, BEAM, NEAR };
  root.DMFlash = F;
  let T = null; const _p = { x: 0, y: 0, z: 0 }; let _v = null, _d = null, _q = null, _z = null, _f = null;
  const _bpOut = { kh: 60, kw: 7, wh: 0.35, id0: 0.1, dp: 0.85, cal: 0.013 };
  const _envOut = { name: 'terrain', gain: 1, distMul: 1, shFarMul: 1, shCadenceMul: 1, densMul: 1, shadow: true, attExp: 0.85 };
  F.hooks = { gfx: null, depthOK: null, logDepth: null, cam: null, env: null };   // (t1516) cam() -> the camera that draws this frame (index.html: PW.camera in a world, flightCamera in space / on the Bird Temple)   // set by index.html: gfx() -> GFX, depthOK() -> may a shader read the scene depth, logDepth() -> logarithmic depth buffer
  F.medium = { mul: 1, add: 0 };                              // density hooks for the fog / mist / atmosphere passes: dens = base * mul + add (per metre)
  F.lumens = () => STEPS[S.step];
  F.intensityFor = lm => lm * LM_K;

  // ── flags + tiers (pure)
  F.readFlags = function (search) {
    const q = k => { const m = String(search || '').match(new RegExp('[?&]' + k + '=([^&#]*)')); return m ? decodeURIComponent(m[1]) : null; };
    const num = (v, d) => { const x = parseFloat(v); return isFinite(x) ? x : d; };
    const fs = q('flashshadow'), size = fs !== null && /^\d+$/.test(fs) && +fs > 1 ? Math.max(256, Math.min(4096, +fs | 0)) : 0;
    const fb = q('flashbeam');
    return { light: q('flashlight') !== '0', shadow: fs !== '0' && fs !== 'off', size, beam: fb === '0' || fb === 'off' ? 0 : (fb === null || fb === 'auto' ? 1 : Math.max(0, Math.min(8, num(fb, 1)))), beamForce: fb !== null && fb !== 'auto' && fb !== '0' && fb !== 'off',
      tier: /^(low|phone|desktop)$/.test(q('flashtier') || '') ? q('flashtier') : '', bias: q('flashbias') !== null ? num(q('flashbias'), -0.0004) : -0.0004,
      biasK: q('flashbiask') !== null ? Math.max(0, Math.min(0.2, num(q('flashbiask'), 0.012))) : 0.012, tilt: q('flashtilt') !== null ? Math.max(0, Math.min(0.6, num(q('flashtilt'), 4) * DEG2RAD)) : 0.07,
      halo: q('flashhalo') !== null ? Math.max(0, Math.min(2, num(q('flashhalo'), 1))) : 1, gain: q('flashgain') !== null ? Math.max(0.05, Math.min(8, num(q('flashgain'), 1))) : 1, debug: /^(1|on|true|yes)$/i.test(q('flashdebug') || ''),
      aim: q('flashaim') === 'head' ? 'head' : 'camera' };   // (t1516) ?flashaim=head = the old glasses-forward aim (A/B)
  };
  F.pickTier = function (gfx, ua, over) {   // gfx = the game's GFX (may be null), ua = navigator.userAgent, over = ?flashtier
    if (over && TIERS[over]) return over;
    if (gfx && (gfx.preset === 'low' || (gfx.shadowSize && gfx.shadowSize <= 512))) return 'low';
    if (gfx && gfx.isMobile) return 'phone';
    if (gfx && gfx.isMobile === false) return 'desktop';
    return /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(ua || '') ? 'phone' : 'desktop';
  };
  F.refreshTier = function () {   // flags + tier from the page and the game's GFX; cheap, called at adopt / attach (not per frame)
    let gfx = null; try { gfx = F.hooks.gfx ? F.hooks.gfx() : null; } catch (e) { gfx = null; }
    S.flags = F.readFlags(root.location && root.location.search || '');
    S.tierName = F.pickTier(gfx, root.navigator && root.navigator.userAgent || '', S.flags.tier); S.tier = TIERS[S.tierName];
    let sz = S.flags.size || S.tier.map; if (!S.flags.size && gfx && gfx.shadowSize) sz = Math.min(sz, Math.max(512, gfx.shadowSize));
    S.mapSize = sz; S.shFar = S.tier.far; S.bias = S.flags.bias; S.biasK = S.flags.biasK; S.tilt = S.flags.tilt; S.halo = S.flags.halo; S.gain = S.flags.gain; S.shEvery = S.tier.every;
    return S.tierName;
  };
  F.refreshTier();

  // ── cone / beam maths (pure; the TSL beam shader mirrors coneInterval one to one)
  // The ray ro + t rd (|rd| = 1) against the solid single-nappe cone: apex A, unit axis a, cos(half-angle) cosO, length L. Returns [lo, hi] (t range inside, clamped to
  // [0, tMax]) or null.  Same branch structure as the shader: two planes (s = 0, s = L) and the quadratic of the cone surface; the nappe is picked by the sign of rd.a.
  F.coneInterval = function (ro, rd, A, a, cosO, L, tMax, out) {
    const ox = ro[0] - A[0], oy = ro[1] - A[1], oz = ro[2] - A[2];
    const sd = rd[0] * a[0] + rd[1] * a[1] + rd[2] * a[2], so = ox * a[0] + oy * a[1] + oz * a[2], k2 = cosO * cosO;
    const rdoc = rd[0] * ox + rd[1] * oy + rd[2] * oz, oc2 = ox * ox + oy * oy + oz * oz;
    const A2 = sd * sd - k2, B2 = sd * so - k2 * rdoc, C2 = so * so - k2 * oc2;
    const sds = Math.abs(sd) < 1e-6 ? (sd < 0 ? -1e-6 : 1e-6) : sd, tA = -so / sds, tB = (L - so) / sds;
    let lo = Math.max(0, Math.min(tA, tB)), hi = Math.min(tMax, Math.max(tA, tB));
    const disc = B2 * B2 - A2 * C2, sq = Math.sqrt(Math.max(disc, 0));
    const A2s = A2 >= 0 ? Math.max(A2, 1e-6) : Math.min(A2, -1e-6), sg = B2 >= 0 ? 1 : -1;
    let q = -(B2 + sg * sq); if (Math.abs(q) < 1e-9) q = 1e-9;
    const rA = q / A2s, rB = C2 / q, r1 = Math.min(rA, rB), r2 = Math.max(rA, rB);
    if (A2 < 0) { if (!(disc > 0)) return null; lo = Math.max(lo, r1); hi = Math.min(hi, r2); }
    else if (disc >= 0) { if (sd > 0) lo = Math.max(lo, r2); else hi = Math.min(hi, r1); }
    if (!(hi > lo)) return null;
    out = out || [0, 0]; out[0] = lo; out[1] = hi; return out;
  };
  // ── (v324) beam profile (pure; the TSL term in patchSpotNode mirrors it one to one).  coneK = the cone preset's angle factor (wide 1).
  F.beamParams = function (coneK, halo, gain, out) {
    const hs = Math.max(BEAM.minHot, BEAM.hotSig * coneK) * DEG2RAD, ws = Math.max(BEAM.minHalo, BEAM.haloSig * coneK) * DEG2RAD;
    const o = out || {};
    o.kh = 1 / (1 - Math.cos(hs)); o.kw = 1 / (1 - Math.cos(ws)); o.wh = BEAM.haloW * (halo == null ? 1 : halo);
    o.id0 = 1 / BEAM.d0; o.dp = BEAM.dp; o.cal = BEAM.cal * (gain == null ? 1 : gain);
    return o;
  };
  // Pure zero-alloc environment resolver: maps gameplay mode + environment snapshot -> scaling profile
  F.resolveEnv = function (mode, env, out) {
    const o = out || _envOut;
    let base = ENV_PROF.terrain;
    let shAllow = true;
    const e = env || null;
    const isSpace = mode === 'space';
    const isFly = mode === 'fly';
    if (e && (e.indoor || e.facility)) {
      base = ENV_PROF.facility;
      shAllow = true;
    } else if (isSpace) {
      base = ENV_PROF.space;
      shAllow = e ? !!e.nearCaster : true;
    } else if (e && e.underwaterDepth > 0.05) {
      base = ENV_PROF.underwater;
      shAllow = e.underwaterDepth < 35;
    } else if (isFly) {
      base = ENV_PROF.atmosphere;
      const agl = e && isFinite(e.agl) ? e.agl : 0;
      shAllow = agl < 110;   // high atmospheric flight: ground beyond shadow reach, skip wasted shadow renders
    } else if (e && ((e.storm || 0) > 0.35 || (e.rain || 0) > 0.45)) {
      base = ENV_PROF.storm;
      shAllow = true;
    } else if (e && isFinite(e.day) && e.day < 0.35) {
      base = ENV_PROF.night;
      shAllow = true;
    }
    o.name = base.name;
    o.gain = base.gain;
    o.distMul = base.distMul;
    o.shFarMul = base.shFarMul;
    o.shCadenceMul = base.shCadenceMul;
    o.densMul = base.densMul;
    o.shadow = shAllow;
    o.attExp = base.attExp;
    return o;
  };
  const sm01 = (a, b, v) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  // factor applied to the light colour (candela) for a fragment at angle cosine cosA (to the axis) and distance d: window(three's smoothstep cone) x (hot + wh x halo) x distance law x cal
  F.spotFactor = function (cosA, d, p, cosO, cosI, nc) {   // nc = [near0, near1] (world units) or omitted (no cutoff)
    const omc = Math.max(0, 1 - cosA), q = d * p.id0;
    return sm01(cosO, cosI, cosA) * (Math.exp(-omc * p.kh) + p.wh * Math.exp(-omc * p.kw)) * Math.pow(1 + q * q, -p.dp) * p.cal * (nc ? sm01(nc[0], nc[1], d) : 1);
  };
  F.nearK = (d, nc) => sm01(nc[0], nc[1], d);
  // (t1516) the aim: the camera's view direction (-Z of its world matrix) - the LOOK stick / mouse / first-person eyes - on every map and mode.  Before, the beam ran
  // along the glasses' +Z (the Head bone), and on the Bird Temple deck her body turns to the MOVEMENT heading (updateShipWalk: faceYaw = atan2(worldDir)) while the
  // look stick turns only the camera, so the light followed the move stick there.  Pure on plain matrices (tested): out = unit vector, false if degenerate.
  F.aimFrom = function (camE, ledE, mode, out) {
    if (mode !== 'head' && camE) { const x = -camE[8], y = -camE[9], z = -camE[10], l = Math.hypot(x, y, z); if (l > 1e-8) { out.x = x / l; out.y = y / l; out.z = z / l; return 'camera'; } }
    const x = ledE[8], y = ledE[9], z = ledE[10], l = Math.hypot(x, y, z); if (!(l > 1e-8)) return false; out.x = x / l; out.y = y / l; out.z = z / l; return 'head';
  };
  // the light's origin: the centre of the FRONT face of the LED bar (bar-local z = +dep/2), in world space (the bar's matrix carries her scale)
  F.originFrom = function (ledE, dims, out) { const fz = dims ? dims.dep * 0.5 + 0.0002 : 0; out.x = ledE[12] + ledE[8] * fz; out.y = ledE[13] + ledE[9] * fz; out.z = ledE[14] + ledE[10] * fz; return out; };
  // ?flashdebug=1: one line of what the profile delivers (lux on a surface facing her) at the current step / cone, and which cost levers are active
  F.profileReport = function () {
    const q = PROF[S.prof] || PROF.ground, cn = CONES[S.cone], p = F.beamParams(cn.k, S.halo, S.gain), I = F.intensityFor(STEPS[S.step]) * q.gain * cn.gain, cO = Math.cos(q.angle * cn.k), cI = Math.cos(q.angle * cn.k * (1 - q.penumbra));
    const lux = (d, a) => q.sp ? I * F.spotFactor(Math.cos(a * DEG2RAD), d, p, cO, cI) : I / Math.pow(Math.max(d, 0.1), q.decay);
    return 'profile=' + (q.sp ? 'hot+halo' : 'legacy cone') + ' cone=' + cn.name + ' step=' + STEPS[S.step] + 'lm lux(core 3/10/40/60 m)=' + [3, 10, 40, 60].map(d => lux(d, 0).toFixed(1)).join('/') + ' lux(halo 30deg 10 m)=' + lux(10, 30).toFixed(2) +
      ' | patched=' + !!S.patched + ' halo=' + S.halo + ' gain=' + S.gain + ' tilt=' + (S.tilt * RAD2DEG).toFixed(1) + 'deg env=' + S.envName + ' | cost: tier=' + S.tierName + ' map=' + S.mapSize + ' every=' + S.shEvery + ' shadowReach=' + S.shFar + 'm shadowOn=' + S.shadowOn + ' beam=' + S.beamOn + ' fast=' + S.fl + ' frame=' + S.dtEma.toFixed(0) + 'ms autoOff=' + S.autoOff;
  };
  F.debugProfile = function () { try { console.info('[flashdebug] ' + F.profileReport()); } catch (e) { } };
  F.phase = function (c, g) { g = g == null ? 0.35 : g; return (1 - g * g) / Math.pow(Math.max(1e-4, 1 + g * g - 2 * g * c), 1.5); };   // Henyey-Greenstein, isotropic = 1 (x4 pi)
  F.coneGain = (i) => CONES[Math.max(0, Math.min(CONES.length - 1, i | 0))].gain;
  F.densityFor = function (mode, fogFar, mul, add) {   // air density (scatter per metre): thin dust in clear air, thicker with haze, ~nothing in vacuum
    let d = mode === 'space' ? 0.0006 : 0.010;
    if (mode !== 'space' && fogFar > 0) d *= Math.max(0.5, Math.min(3, 520 / Math.max(60, fogFar)));
    return Math.max(0, d * (mul == null ? 1 : mul) + (add || 0));
  };

  function initPre() { if (!_v && T) { _v = new T.Vector3(); _d = new T.Vector3(); _q = new T.Vector3(0, 0, 1); _z = new T.Vector3(); _f = new T.Vector3(); } }
  // ── the LED bar on the glasses
  function glassesMesh(rootObj) {
    let best = null, named = null;
    rootObj.traverse(o => { if (!o.isSkinnedMesh || !o.skeleton) return; const n = o.name || '';
      if (n === 'Mesh_1' || n === 'Mesh 1' || /Glasses_Frame|Glasses Frame/i.test(n)) { if (!best) best = o; }
      else if (!named && o.material && /Material_1\.001/.test(o.material.name || '') && o.skeleton.bones.some(b => b.name === 'Head')) named = o;
    });
    return best || named;
  }
  // authored LED already on the character (Emma: Emma_LED_Light / Cover / Housing) — do not add a second bar
  function glbLedMesh(rootObj) {
    let light = null;
    if (rootObj) rootObj.traverse(o => { if (o.isMesh && /LED_Light|LED Light/i.test(o.name || '')) light = o; });
    return light;
  }
  function headBone(CHAR, skel) {
    if (skel && skel.bones) { for (let i = 0; i < skel.bones.length; i++) if (skel.bones[i].name === 'Head') return { head: skel.bones[i], hi: i, skel }; }
    if (CHAR && CHAR.bones && CHAR.bones.Head) return { head: CHAR.bones.Head, hi: -1, skel: null };
    let head = null; if (CHAR && CHAR.root) CHAR.root.traverse(o => { if (!head && o.isBone && o.name === 'Head') head = o; });
    return head ? { head, hi: -1, skel: null } : null;
  }
  // frame proportions from its own bind-pose vertices (mesh space): front face, top of the rim over the bridge, width, rim band
  function measure(m) {
    const P = m.geometry && m.geometry.attributes && m.geometry.attributes.position; if (!P || P.count < 50) return null;
    let zf = -1e9; for (let i = 0; i < P.count; i++) { const z = P.getZ(i); if (z > zf) zf = z; }
    let x0 = 1e9, x1 = -1e9, top = -1e9, lo = 1e9;
    for (let i = 0; i < P.count; i++) {
      const x = P.getX(i), y = P.getY(i), z = P.getZ(i); if (z < zf - 0.027) continue;   // the front of the frame (temples run back to the ears)
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (Math.abs(x) < 0.02) { if (y > top) top = y; if (y < lo) lo = y; }
    }
    if (!(x1 > x0) || !(top > lo)) return null;
    return { width: x1 - x0, top, front: zf, band: top - lo };
  }
  F.dimsFrom = function (d) {   // pure: LED bar proportions from the frame
    d = d || R_HEAD;
    const len = d.width / 3, h = Math.max(0.0022, Math.min(0.004, d.band / 8)), dep = 0.006;
    return { len, h, dep, stripLen: len * 0.88, stripH: h * 0.38, x: 0, y: d.top + h * 0.5, z: d.front - dep * 0.5 + 0.0006, frame: d };
  };
  F.attach = function (CHAR) {
    T = root.THREE; if (S.built || !T || !CHAR || !CHAR.root) return false;
    F.refreshTier();
    const ledM = glbLedMesh(CHAR.root);
    const m = ledM || glassesMesh(CHAR.root);
    const hb = headBone(CHAR, m && m.skeleton); if (!hb) return false;
    const head = hb.head;
    const g = new T.Group(); g.name = 'jots_glasses_led';
    let D, cas = null, str = null, glb = false;
    if (ledM && ledM.geometry && ledM.geometry.attributes && ledM.geometry.attributes.position && hb.hi >= 0 && ledM.skeleton) {
      // use the authored LED (Emma_LED_Light): locator on Head at its Head-local centroid, no second bar
      const P = ledM.geometry.attributes.position, Mb = new T.Matrix4().copy(ledM.skeleton.boneInverses[hb.hi]).multiply(ledM.bindMatrix), v = new T.Vector3();
      let cx = 0, cy = 0, cz = 0, x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
      for (let i = 0; i < P.count; i++) {
        v.fromBufferAttribute(P, i).applyMatrix4(Mb);
        cx += v.x; cy += v.y; cz += v.z;
        if (v.x < x0) x0 = v.x; if (v.x > x1) x1 = v.x;
        if (v.y < y0) y0 = v.y; if (v.y > y1) y1 = v.y;
        if (v.z < z0) z0 = v.z; if (v.z > z1) z1 = v.z;
      }
      const n = P.count || 1; cx /= n; cy /= n; cz /= n;
      const len = Math.max(0.01, x1 - x0), h = Math.max(0.0022, y1 - y0), dep = Math.max(0.003, z1 - z0);
      D = { len, h, dep, stripLen: len * 0.88, stripH: h * 0.38, x: cx, y: cy, z: cz, frame: { width: x1 - x0, top: y1, front: z1, band: y1 - y0 } };
      new T.Matrix4().makeTranslation(cx, cy, cz).decompose(g.position, g.quaternion, g.scale);
      g.userData.noCollide = true; g.userData.dmFlash = true; g.raycast = () => { };
      head.add(g);
      str = ledM; glb = true;
    } else {
      const measured = m && measure(m);
      D = F.dimsFrom(measured || (m ? R : R_HEAD));
      // mesh (bind) space -> head-bone local: inverseBind(Head) x bindMatrix; no glasses mesh: Head-local R_HEAD (not bind y=1.67)
      const M = (m && hb.hi >= 0) ? new T.Matrix4().copy(m.skeleton.boneInverses[hb.hi]).multiply(m.bindMatrix).multiply(new T.Matrix4().makeTranslation(D.x, D.y, D.z)) : new T.Matrix4().makeTranslation(D.x, D.y, D.z);
      M.decompose(g.position, g.quaternion, g.scale);
      cas = new T.Mesh(new T.BoxGeometry(D.len, D.h, D.dep), new T.MeshStandardMaterial({ color: 0x060607, roughness: 0.55, metalness: 0.2 }));
      cas.name = 'jots_glasses_led_casing';
      str = new T.Mesh(new T.BoxGeometry(D.stripLen, D.stripH, 0.0008), new T.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
      str.name = 'jots_glasses_led_strip'; str.position.z = D.dep * 0.5 + 0.0002;
      for (const o of [g, cas, str]) { o.userData.noCollide = true; o.userData.dmFlash = true; o.raycast = () => { }; }
      cas.castShadow = false; cas.receiveShadow = false; str.castShadow = false;
      g.add(cas); g.add(str); head.add(g);
    }
    S.led = g; S.casing = cas; S.strip = str; S.dims = D; S.glbLed = glb; S.built = true;
    initPre();
    sync();
    return true;
  };
  // (bugfix-1119) the Articren changed after a preload: take the LED bar off the old head and free its two boxes, so attach() can build on the next Articren
  // (the beam's lights / shadow pairs belong to the scenes, not to her, and stay).
  F.detach = function () {
    if (!S.built) return false;
    try {
      if (!S.glbLed) { for (const o of [S.casing, S.strip]) { if (o) { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); } } }
      if (S.led && S.led.parent) S.led.parent.remove(S.led);
    } catch (e) { }
    S.led = S.casing = S.strip = null; S.dims = null; S.glbLed = false; S.built = false; S.on = false; S.wasOn = false;
    try { if (S.light) S.light.intensity = 0; } catch (e) { }
    try { ui(); } catch (e) { }
    return true;
  };
  // ── the beam's shared uniforms (TSL nodes; null until TSL is there). Other passes (fog, mist, atmosphere, DMLight) may read these: cone axis / apex / angles / length / density.
  function ensureU() {
    if (S.U) return S.U;
    const TS = T && T.TSL; if (!TS || typeof TS.uniform !== 'function') return null;
    S.U = F.U = { A: TS.uniform(new T.Vector3()), a: TS.uniform(new T.Vector3(0, 0, 1)), cosO: TS.uniform(0.8), cosI: TS.uniform(0.9), len: TS.uniform(60), k: TS.uniform(0), dens: TS.uniform(0.01), col: TS.uniform(new T.Color(COLOR)), shOn: TS.uniform(0),
      kh: TS.uniform(60), kw: TS.uniform(7), wh: TS.uniform(0.35), id0: TS.uniform(0.1), dp: TS.uniform(0.9), cal: TS.uniform(0.0145), sp: TS.uniform(1),
      nc: TS.uniform(new T.Vector2(NEAR.lit[0], NEAR.lit[1])), nb: TS.uniform(new T.Vector2(NEAR.shaft[0], NEAR.shaft[1])) };   // (t1516) near cutoffs (world units), written by tick()
    return S.U;
  }
  // ── (v324) the beam profile, inside three's own SpotLightNode (every lit material's light loop already calls getSpotAttenuation once for this light): hot core + wide halo + long
  // distance law, selected per light by userData.dmFlash and blended by U.sp (0 = three's plain cone + decay, used in space).  Installed once, before the first compile (adoptScene / attach).
  function patchSpotNode() {
    const TS = T && T.TSL, SN = T && T.SpotLightNode;
    if (!TS || !SN || !SN.prototype || SN.prototype.__dmFlashPatched || typeof SN.prototype.getSpotAttenuation !== 'function' || typeof TS.exp !== 'function' || typeof TS.pow !== 'function' || typeof TS.mix !== 'function' || typeof TS.max !== 'function' || typeof TS.float !== 'function') return !!(SN && SN.prototype && SN.prototype.__dmFlashPatched);
    const U = ensureU(); if (!U) return false;
    const orig = SN.prototype.getSpotAttenuation;
    SN.prototype.getSpotAttenuation = function (builder, angleCosine) {
      const base = orig.call(this, builder, angleCosine), L = this.light;
      if (!L || !L.userData || !L.userData.dmFlash) return base;
      const dl = this.getLightVector(builder).length(), omc = TS.max(TS.float(1).sub(angleCosine), 0), q = dl.mul(U.id0);
      const ang = TS.exp(omc.mul(U.kh).negate()).add(U.wh.mul(TS.exp(omc.mul(U.kw).negate()))), fd = TS.pow(q.mul(q).add(1), U.dp.negate());
      const nearK = TS.smoothstep(U.nc.x, U.nc.y, dl);   // (t1516) near cutoff: her own head (inside ~0.25 m of the bar) is never lit by her flashlight
      return TS.mix(base, base.mul(ang).mul(fd).mul(U.cal), U.sp).mul(nearK);
    };
    SN.prototype.__dmFlashPatched = true; S.patched = true; return true;
  }
  F.patch = patchSpotNode;
  // the spot's own shadow node: (1) the shadow filter (the PCF taps) sits in a uniform branch — while the flashlight is off, or its shadows are throttled off, the pixel
  // shader neither samples the map nor pays for the filter; (2) the node it produces is tagged dmFlashShadow so DMLight's receivedShadowNode wrapper (sun height-field
  // visibility, sun-box fade) leaves it alone: the flashlight is not the sun.
  function shadowNodeFor(L) {
    const TS = T && T.TSL; if (!TS || !T.ShadowNode || typeof TS.If !== 'function' || typeof TS.float !== 'function') return null;
    const U = ensureU(); if (!U) return null;
    const logOK = typeof TS.viewZToLogarithmicDepth === 'function' && typeof TS.reference === 'function' && !!TS.renderGroup && typeof TS.max === 'function' && typeof TS.pow === 'function' && typeof TS.smoothstep === 'function' && typeof TS.mix === 'function';
    class FlashShadowNode extends T.ShadowNode {
      setupShadow(builder) { const o = super.setupShadow(builder); try { o.dmFlashShadow = true; } catch (e) { } return o; }
      // (flashlight v322) a DISTANCE-PROPORTIONAL depth bias.  three's bias is a constant in log-depth units and normalBias a constant in metres, but the spot sits at head height and
      // lights the ground at grazing angles: a shadow texel covers ~0.14 % of the distance across and ~10x that along the ground, so a fixed bias leaves the whole ground in
      // self-shadow (acne = dark) beyond ~10-15 m while only the unshadowed band behind the shadow far plane stays lit.  Here the receiver is pulled toward the light by
      // S.biasK x distance + S.biasM metres before the log-depth conversion (same maths as three's log branch otherwise: xy / w, z from the view depth, + bias).
      setupShadowCoord(builder, shadowPosition) {
        const R = builder.renderer;
        if (!logOK || R.logarithmicDepthBuffer !== true || this.shadow.camera.isOrthographicCamera) return super.setupShadowCoord(builder, shadowPosition);
        const sh = this.shadow, bias = TS.reference('bias', 'float', sh).setGroup(TS.renderGroup), nr = TS.reference('near', 'float', sh.camera).setGroup(TS.renderGroup), fr = TS.reference('far', 'float', sh.camera).setGroup(TS.renderGroup);
        const w = shadowPosition.w, xy = shadowPosition.xy.div(w), wb = TS.max(w.mul(1 - S.biasK).sub(S.biasM), nr.mul(1.001));
        const z = TS.viewZToLogarithmicDepth(wb.negate(), nr, fr);
        return TS.vec3(xy.x, xy.y.oneMinus(), R.reversedDepthBuffer ? z.sub(bias) : z.add(bias));
      }
      // The branch MUST be an expression (an Fn call node), not statements: this node's output is built ONCE (ShadowNode caches `_node`) and then reused by every material's builder.
      // `If` / `toVar` written straight into setupShadowFilter record their statements on the stack of the FIRST material that compiled; every later material then got `out = 1`
      // and no shadow lookup at all (found with the real WGSL: only the first lit mesh carried the filter).
      setupShadowFilter(builder, inputs) {
        return TS.Fn(() => {
          const out = TS.float(1).toVar();
          TS.If(U.shOn.greaterThan(0.5), () => {
            const f = super.setupShadowFilter(builder, inputs);
            // the map ends at the shadow far plane: ease the shadow out over the last 45 % of its reach (log-depth z -> linear distance) instead of a hard lit / shadowed ARC
            if (logOK && builder.renderer.logarithmicDepthBuffer === true) {
              const fr = TS.reference('far', 'float', this.shadow.camera).setGroup(TS.renderGroup), d = TS.pow(fr.add(1.0), TS.max(inputs.shadowCoord.z, 0.0)).sub(1.0);
              out.assign(TS.mix(f, TS.float(1), TS.smoothstep(fr.mul(0.55), fr, d)));
            } else out.assign(f);
          });
          return out;
        })();
      }
    }
    return new FlashShadowNode(L, L.shadow);
  }
  function configShadow(L) {   // tier-sized map, tight depth range, PCF soft, only updated when asked
    const sh = L.shadow; if (!sh) return;
    sh.mapSize.set(S.mapSize, S.mapSize); sh.focus = 1.0; sh.autoUpdate = false; sh.needsUpdate = false; sh.bias = S.bias; sh.normalBias = S.normalBias; sh.intensity = S.shadowFloor;   // intensity < 1: a shadowed pixel keeps (1 - intensity) of the light, so a shadow failure can never black a surface out
    sh.camera.near = PROF.ground.shNear; sh.camera.far = Math.min(S.shFar, PROF.ground.distance);
    sh.camera.updateProjectionMatrix();
    const spotUM = Object.getPrototypeOf(sh).updateMatrices;
    if (typeof spotUM === 'function') {   // SpotLightShadow takes its far plane from light.distance: the shadow reach is shorter than the light's (tier + mode)
      sh.updateMatrices = function (light) { const d = light.distance; light.distance = S.shFar; spotUM.call(this, light); light.distance = d; };
    }
    try { const n = shadowNodeFor(L); if (n) sh.shadowNode = n; } catch (e) { S.err = 'shadownode: ' + (e && e.message || e); }
  }
  function makeSpot() {
    const L = new T.SpotLight(COLOR, 0, PROF.ground.distance, PROF.ground.angle, PROF.ground.penumbra, PROF.ground.decay); L.name = 'jots_glasses_flashlight'; L.userData.noCollide = true; L.userData.dmFlash = true;
    L.castShadow = !!(S.flags && S.flags.shadow);
    if (L.castShadow) { try { configShadow(L); } catch (e) { L.castShadow = false; S.err = 'shadow: ' + (e && e.message || e); } }
    const t = new T.Object3D(); t.name = 'jots_glasses_flashlight_target'; L.target = t; t.userData.noCollide = true;
    return { L, t };
  }
  // one beam per scene she can be in (flightScene in open space, the world scene on a planet): made BEFORE the first compile of that scene
  // (F.adoptScene from the scene builders) so switching on never changes a light set / recompiles; intensity 0 while off. Only one is ever lit.
  function dropPair(P) {
    try {
      if (P.beam) { P.beam.removeFromParent(); P.beam = null; }   // the beam geometry / material are shared by all pairs: not disposed here
      const sh = P.L.shadow; if (sh) { if (sh.shadowNode && sh.shadowNode.dispose) sh.shadowNode.dispose(); sh.shadowNode = undefined; if (sh.map && sh.map.dispose) sh.map.dispose(); sh.map = null; if (sh.dispose) sh.dispose(); }
      P.L.removeFromParent(); P.t.removeFromParent(); if (P.L.dispose) P.L.dispose();
    } catch (e) { }
    if (S.pair === P || S.light === P.L) { S.pair = null; S.light = null; S.target = null; }
    P.scene = null;
  }
  // a closed world scene: release its spot, shadow map and beam mesh now (index.html _pwClose); flightScene is never released
  F.releaseScene = function (scene) {
    for (let i = 0; i < S.pairs.length; i++) if (S.pairs[i].scene === scene) { const P = S.pairs[i]; S.pairs.splice(i, 1); dropPair(P); return true; }
    return false;
  };
  function pairFor(scene) {
    for (let i = 0; i < S.pairs.length; i++) if (S.pairs[i].scene === scene) return S.pairs[i];
    if (!T || !scene || !S.flags || !S.flags.light) return null;
    try { patchSpotNode(); } catch (e) { S.err = 'patch: ' + (e && e.message || e); }   // (v324) the beam profile must exist before this scene's first compile
    const s = makeSpot(), L = s.L, t = s.t;
    scene.add(L); scene.add(t);
    const P = { scene, L, t, prof: 'ground', cone: 0, beam: null }; S.pairs.push(P); if (S.pairs.length > 3) dropPair(S.pairs.shift());   // closed world scenes fall off the back
    return P;
  }
  F.adoptScene = function (scene) { T = T || root.THREE; F.refreshTier(); initPre(); try { patchSpotNode(); } catch (e) { S.err = 'patch: ' + (e && e.message || e); } const P = pairFor(scene); if (P && S.flags && S.flags.beam > 0 && F.hooks.depthOK) { try { if (F.hooks.depthOK()) beamFor(P); } catch (e) { } } return !!P; };
  F.sceneLight = function (scene) { for (let i = 0; i < S.pairs.length; i++) if (S.pairs[i].scene === scene) return S.pairs[i].L; return null; };
  function ensureLight() {
    if (S.light || !T || !S.flags || !S.flags.light) return;
    let top = S.led || null; while (top && top.parent) top = top.parent;
    const P = pairFor(top && top.isScene ? top : (S.pairs[0] ? S.pairs[0].scene : null)) || null;
    if (P) { S.light = P.L; S.target = P.t; S.pair = P; return; }
    const s = makeSpot(); S.light = s.L; S.target = s.t;   // no scene known yet: tick() parents it
  }
  const C = { on: false, mode: '', pos: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: 1 }, angle: 0, penumbra: 0, cosOuter: 1, cosInner: 1, range: 0, intensity: 0, lumens: 0, cone: 0, coneName: 'wide',
    shadow: { on: false, light: null, map: null, matrix: null, near: 0, far: 0, bias: 0, size: 0, every: 1 } };
  F.cone = () => C;
  function applyProf(P, name) {   // uniform-only changes (profile of the mode x cone preset)
    const q = PROF[name], cn = CONES[S.cone]; P.prof = name; P.cone = S.cone; const L = P.L;
    L.angle = q.angle * cn.k; L.penumbra = q.penumbra; L.distance = q.distance; L.decay = q.decay;
    S.vlCone.angle = name === 'space' ? L.angle : Math.max(0.18, 0.45 * cn.k); S.vlCone.penumbra = name === 'space' ? Math.max(L.penumbra, 0.7) : 0.85;   // (t1516) the shaft is the hot core: 26 deg wide preset (was 34 deg / 0.7)   // the cone DMVLight scatters (the hot core, not the whole halo)
    setProfileUniforms(name);
  }
  function setProfileUniforms(name) {   // uniform writes only: the hot / halo widths of the cone preset, the distance law, space = legacy (zero alloc)
    const U = S.U; if (!U) return; const b = F.beamParams(CONES[S.cone].k, S.halo, S.gain, _bpOut);
    U.kh.value = b.kh; U.kw.value = b.kw; U.wh.value = b.wh; U.id0.value = b.id0; U.dp.value = S.envInit ? S.envDp : b.dp; U.cal.value = b.cal; U.sp.value = PROF[name].sp; S.uKey = (name === 'space' ? 100 : 0) + S.cone;
  }
  function intensityNow(pn) { return F.intensityFor(STEPS[S.step]) * PROF[pn].gain * CONES[S.cone].gain * (S.envInit ? S.envGain : 1); }
  function sync() {   // state -> LED glow / light intensity (no allocation)
    try { if (S.strip && S.strip.material && S.strip.material.color && !S.glbLed) S.strip.material.color.setScalar(S.on ? 1 : 0.18); else if (S.glbLed && S.strip && S.strip.material) { const m = S.strip.material; if (m.emissiveIntensity != null) m.emissiveIntensity = S.on ? 2 : 0.15; else if (m.color) m.color.setScalar(S.on ? 1 : 0.18); } } catch (e) { }
    if (S.on && S.built) ensureLight();
    if (S.light) S.light.intensity = S.on ? intensityNow(S.prof) : 0;
    if (!S.on) darkAll();
    ui();
  }
  function darkAll() {   // off: no lit beam, no shadow work, no volume anywhere (zero cost)
    for (let i = 0; i < S.pairs.length; i++) { const P = S.pairs[i]; P.L.intensity = 0; if (P.L.shadow) P.L.shadow.needsUpdate = false; if (P.beam && P.beam.visible) P.beam.visible = false; }
    if (S.light) S.light.intensity = 0;
    if (S.U) { S.U.shOn.value = 0; S.U.k.value = 0; }
    C.on = false; C.shadow.on = false; S.shadowOn = false; S.shFrame = 0;
  }
  F.toggle = function (on) { const was = S.on; if (on !== false && !was) { S.dbgT = 0; S.dbgN = 0; } S.on = typeof on === 'boolean' ? on : !S.on; if (S.on && !was) { S.fresh = 2; S.shFrame = 99; S.slow = 0; S.t = 0; } sync(); return S.on; };
  F.setStep = function (i) { i = Math.max(0, Math.min(STEPS.length - 1, i | 0)); S.step = i; sync(); return STEPS[i]; };
  F.setCone = function (i) { i = Math.max(0, Math.min(CONES.length - 1, i | 0)); S.cone = i; if (S.light && S.on) { for (let k = 0; k < S.pairs.length; k++) if (S.pairs[k].L === S.light) applyProf(S.pairs[k], S.prof); } sync(); return CONES[i].name; };
  F.setShadows = function (on) { S.shadowUser = !!on; if (on) { S.autoOff = 0; S.slow = 0; S.fresh = 2; } return S.shadowUser; };
  S.shadowUser = true;
  F.status = () => ({ on: S.on, lumens: STEPS[S.step], step: S.step, cone: CONES[S.cone].name, built: S.built, light: !!S.light, intensity: S.light ? S.light.intensity : 0, shadow: !!(S.light && S.light.castShadow), shadowOn: S.shadowOn,
    shadowUpdates: S.shUpdates, shadowSize: S.mapSize, shadowFar: S.shFar, shadowEvery: S.shEvery, autoOff: S.autoOff, tier: S.tierName, beam: S.beamOn, dens: S.dens, dtEma: S.dtEma, mode: S.mode, env: S.envName, envGain: S.envGain, dims: S.dims, err: S.err, flags: S.flags, fast: S.fl | 0, profile: F.beamParams(CONES[S.cone].k, S.halo, S.gain), patched: !!S.patched });

  // ── ?flashdebug=1 / DMFlash.audit(scene): WHICH MATERIAL FAMILIES RECEIVE THE SPOT.  A lit material gets the flashlight only if (a) it has no private light list and the spot is a child of the
  // scene that is drawn, or (b) its private light list (material.lightsNode) contains THIS scene's spot.  Unlit types (MeshBasic*, ShaderMaterial, Points, Line, Sprite) and materials with
  // lights === false never do.  Families = material type + material name (index suffixes dropped), counted over the scene.  Pure on the scene graph; no GPU.
  const UNLIT = ['isMeshBasicMaterial', 'isMeshBasicNodeMaterial', 'isShaderMaterial', 'isRawShaderMaterial', 'isPointsMaterial', 'isPointsNodeMaterial', 'isLineBasicMaterial', 'isLineBasicNodeMaterial', 'isLineDashedMaterial', 'isSpriteMaterial', 'isSpriteNodeMaterial', 'isMeshDepthMaterial', 'isMeshDistanceMaterial', 'isShadowMaterial'];
  function lightListOf(ln) { try { if (!ln) return null; if (typeof ln.getLights === 'function') return ln.getLights(); return ln._lights || null; } catch (e) { return null; } }
  F.receives = function (m, L, scene) {   // -> { ok, why }
    if (!m) return { ok: false, why: 'no material' };
    for (let i = 0; i < UNLIT.length; i++) if (m[UNLIT[i]]) return { ok: false, why: 'unlit type (' + m.type + ')' };
    if (m.lights === false) return { ok: false, why: 'material.lights === false' };
    if (m.isShaderMaterial || m.isRawShaderMaterial) return { ok: false, why: 'raw shader' };
    if (!L) return { ok: false, why: 'no spot light in this scene' };
    if (m.lightsNode) {
      const a = lightListOf(m.lightsNode);
      if (!a) return { ok: true, why: 'custom lightsNode (list not readable: assumed to include the spot)' };
      if (a.indexOf(L) < 0) return { ok: false, why: 'private light list (' + a.length + ' lights) WITHOUT this scene\'s flashlight' + (a.some(l => l && l.userData && l.userData.dmFlash) ? ' (it holds ANOTHER scene\'s flashlight)' : '') };
      return { ok: true, why: 'private light list includes the flashlight' };
    }
    if (L.parent !== scene) return { ok: false, why: 'the spot is not a child of the drawn scene' };
    return { ok: true, why: 'scene light list' };
  };
  F.audit = function (scene) {
    scene = scene || (S.pair && S.pair.scene) || (S.pairs[0] && S.pairs[0].scene) || null; if (!scene) return null;
    const L = F.sceneLight(scene), fam = new Map(), rep = { scene: scene.name || scene.type, spot: !!L, spotOn: !!(L && L.intensity > 0), intensity: L ? L.intensity : 0, castShadow: !!(L && L.castShadow), families: [], blind: 0, lit: 0, meshes: 0 };
    scene.traverse(o => {
      if (!(o.isMesh || o.isPoints || o.isLine || o.isSprite) || !o.material || (o.userData && o.userData.dmFlash)) return;
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        if (!m) continue; rep.meshes++;
        const key = (m.type || 'Material') + ' "' + String(m.name || o.name || '?').replace(/[._-]?\d+$/, '').slice(0, 40) + '"';
        let f = fam.get(key); if (!f) { const r = F.receives(m, L, scene); f = { family: key, n: 0, ok: r.ok, why: r.why, receiveShadow: 0, dmLight: !!(m.userData && m.userData.dmLight) }; fam.set(key, f); }
        f.n++; if (o.receiveShadow) f.receiveShadow++;
        if (!f.ok) rep.blind++; else rep.lit++;
      }
    });
    rep.families = Array.from(fam.values()).sort((a, b) => (a.ok - b.ok) || b.n - a.n);
    F.lastAudit = rep; return rep;
  };
  F.auditLog = function (scene, tag) {   // console report: BLIND families first
    const r = F.audit(scene); if (!r) return null;
    try {
      console.info('[flashdebug]' + (tag ? ' ' + tag : '') + ' scene=' + r.scene + ' spot=' + r.spot + ' on=' + r.spotOn + ' I=' + Math.round(r.intensity) + ' shadow=' + r.castShadow + ' | material slots: ' + r.lit + ' receive the flashlight, ' + r.blind + ' do NOT');
      for (const f of r.families) (f.ok ? console.info : console.warn)('[flashdebug]   ' + (f.ok ? 'LIT  ' : 'BLIND') + ' x' + f.n + ' ' + f.family + ' - ' + f.why + (f.receiveShadow ? ' (receiveShadow x' + f.receiveShadow + ')' : '') + (f.dmLight ? ' [dmLight]' : ''));
    } catch (e) { }
    return r;
  };

  // ── the visible beam (volumetric shaft): one additive back-face cone, an analytic ray/cone interval + a handful of samples per pixel (see header)
  function makeBeamAsset() {
    const TS = T && T.TSL; if (!TS || typeof TS.Fn !== 'function' || typeof TS.Loop !== 'function' || !TS.viewportDepthTexture || !T.MeshBasicNodeMaterial) return null;
    let depthOK = true; try { if (F.hooks.depthOK) depthOK = !!F.hooks.depthOK(); } catch (e) { depthOK = false; }
    if (!depthOK) return null;   // multisampled WebGPU cannot bind the depth (index.html _viewportDepthOK): a shaft without a ground to stop on would pour through the terrain, so there is none
    const lgz = TS.logarithmicDepthToViewZ, pz = TS.perspectiveDepthToViewZ; if (typeof lgz !== 'function' && typeof pz !== 'function') return null;
    let logD = true; try { if (F.hooks.logDepth) logD = !!F.hooks.logDepth(); } catch (e) { }
    const toZ = logD && typeof lgz === 'function' ? lgz : pz; if (typeof toZ !== 'function') return null;
    const U = ensureU(); if (!U) return null;
    const { Fn, float, vec2, vec3, vec4, Loop, dot, sqrt, max, min, abs, select, smoothstep, fract, cameraPosition, positionWorld, cameraNear, cameraFar, cameraViewMatrix, viewportDepthTexture, screenUV } = TS;
    const N = S.tier.steps, noise = !!(S.tier.noise && typeof TS.mx_noise_float === 'function' && TS.time), G = 0.35;
    const sgn = x => select(x.greaterThanEqual(0.0), float(1.0), float(-1.0));
    const mat = new T.MeshBasicNodeMaterial({ side: T.BackSide, transparent: true, depthWrite: false, depthTest: false, blending: T.AdditiveBlending });
    mat.fog = false; mat.name = 'jots_flash_beam';
    mat.colorNode = Fn(() => {
      const ro = cameraPosition, rv = positionWorld.sub(ro), tFar = rv.length(), rd = rv.div(max(tFar, 1e-4)), A = U.A, a = U.a;
      // the scene depth along this ray (the shaft stops on terrain / walls / props), as in the atmosphere shell
      const vzs = toZ(viewportDepthTexture(screenUV).r, cameraNear, cameraFar), vd = cameraViewMatrix.mul(vec4(rd, 0.0)).xyz;
      const ts = select(vzs.negate().lessThan(cameraFar.mul(0.98)), vzs.div(min(vd.z, -1e-4)), float(1e9));
      const tMax = min(tFar.add(0.01), ts);
      // ray / solid cone (mirrors F.coneInterval)
      const oc = ro.sub(A), sd = dot(rd, a), so = dot(oc, a), k2 = U.cosO.mul(U.cosO);
      const A2 = sd.mul(sd).sub(k2), B2 = sd.mul(so).sub(k2.mul(dot(rd, oc))), C2 = so.mul(so).sub(k2.mul(dot(oc, oc)));
      const sds = select(abs(sd).lessThan(1e-6), float(1e-6), sd), tA = so.negate().div(sds), tB = U.len.sub(so).div(sds);
      const lo0 = max(min(tA, tB), 0.0), hi0 = min(max(tA, tB), tMax);
      const disc = B2.mul(B2).sub(A2.mul(C2)), sq = sqrt(max(disc, 0.0));
      const A2s = select(A2.greaterThanEqual(0.0), max(A2, 1e-6), min(A2, -1e-6)), q0 = B2.add(sgn(B2).mul(sq)).negate(), q = select(abs(q0).lessThan(1e-9), float(1e-9), q0);
      const rA = q.div(A2s), rB = C2.div(q), r1 = min(rA, rB), r2 = max(rA, rB);
      const neg = A2.lessThan(0.0), has = disc.greaterThanEqual(0.0), fwd = sd.greaterThan(0.0);
      const lo = select(neg, max(lo0, r1), select(has.and(fwd), max(lo0, r2), lo0)), hi = select(neg, min(hi0, r2), select(has.and(fwd.not()), min(hi0, r1), hi0));
      const len = select(neg.and(disc.greaterThan(0.0).not()), float(0.0), max(hi.sub(lo), 0.0)), dt = len.div(float(N));
      const sc = TS.screenCoordinate || screenUV.mul(vec2(1024.0, 768.0));
      const jit = fract(float(52.9829189).mul(fract(dot(sc, vec2(0.06711056, 0.00583715)))));   // interleaved gradient noise: no banding with 6-14 samples
      const acc = float(0).toVar();
      Loop(N, ({ i }) => {
        const t = lo.add(dt.mul(float(i).add(jit))), p = ro.add(rd.mul(t)), d = p.sub(A), s = dot(d, a), r = max(d.length(), 0.05);
        const cone = smoothstep(U.cosO, U.cosI, s.div(r)).mul(smoothstep(U.nb.x, U.nb.y, s)), lf = float(1.0).sub(smoothstep(U.len.mul(0.55), U.len, s));   // (t1516) no glow ball at the apex
        const nr = float(1.0).add(r.mul(0.08)), near = float(1.0).div(nr.mul(sqrt(nr)));
        let rho = U.dens;
        if (noise) rho = rho.mul(float(0.55).add(TS.mx_noise_float(p.mul(0.11).add(vec3(0.0, TS.time.mul(0.04), 0.0))).mul(0.5).add(0.5).mul(0.9)));
        acc.addAssign(cone.mul(lf).mul(near).mul(rho).mul(dt));
      });
      const den = float(1.0 + G * G).add(sd.mul(2.0 * G)), ph = float(1.0 - G * G).div(den.mul(sqrt(den)));   // forward scatter: the camera in front of the lamp sees more (c = -rd.a)
      return U.col.mul(acc.mul(ph).mul(U.k));
    })();
    const geo = new T.ConeGeometry(1, 1, 20, 1, false); geo.translate(0, -0.5, 0); geo.rotateX(-QUARTER_TURN);   // apex at the origin, opening along +Z, unit length / radius
    return { mat, geo, steps: N, noise };
  }
  function beamFor(P) {   // the cone mesh of this scene (pre-warmed on adoptScene, hidden when off)
    if (S.beam === undefined || (S.beam && S.beam.steps !== S.tier.steps)) {
      if (P.beam) { try { P.beam.removeFromParent(); } catch (e) { } P.beam = null; }
      try { S.beam = makeBeamAsset(); } catch (e) { S.beam = null; S.err = 'beam: ' + (e && e.message || e); }
    }
    if (!S.beam) { if (P.beam) { try { P.beam.removeFromParent(); } catch (e) { } P.beam = null; } return null; }
    if (!P.beam) {
      const m = new T.Mesh(S.beam.geo, S.beam.mat); m.name = 'jots_flash_beam'; m.frustumCulled = false; m.renderOrder = 52; m.visible = false; m.castShadow = false; m.receiveShadow = false;
      m.userData.noBend = true; m.userData.noCollide = true; m.userData.dmFlash = true; m.raycast = () => { };
      P.scene.add(m); P.beam = m;
    }
    return P.beam;
  }
  function governor() {   // frame-time EMA -> shadow cadence / auto-off (a flashlight must never be what drops the game under ~15 fps)
    const now = root.performance && root.performance.now ? root.performance.now() : Date.now(), dt = S.t ? now - S.t : 0; S.t = now;
    if (dt > 0 && dt < 250) S.dtEma += (dt - S.dtEma) * 0.06;
    if (S.autoOff === 0) { if (S.dtEma > 72) S.slow++; else S.slow = 0; if (S.slow > 90) { S.autoOff = 1; S.fast = 0; } }
    else if (S.autoOff === 1) { if (S.dtEma < 42) S.fast++; else S.fast = 0; if (S.fast > 600) { if (S.retry < 2) { S.retry++; S.autoOff = 0; S.slow = 0; S.fresh = 2; } else S.autoOff = 2; } }   // 2 = off for the rest of the session
  }
  function fastLvl() { const B = root.DMBudget; let l = 0; try { if (B && B.on && B.fast) l = B.fast() | 0; } catch (e) { } S.fl = l; return l; }
  function shadowStep(P, L, pn) {
    const sh = L.shadow, U = S.U, q = PROF[pn];
    const fl = fastLvl();   // (v324) DMBudget.fast(): < 20 fps for 2 s -> L1 map 512 + every 3rd frame, L2 shadows off, L3 shaft cone off as well
    if (sh && q.shNear !== S.shNear) { S.shNear = q.shNear; sh.camera.near = q.shNear; sh.camera.updateProjectionMatrix(); }
    if (!L.castShadow || !sh || !S.flags.shadow || !S.shadowUser || S.autoOff !== 0 || fl >= 2 || (S.envInit && !S.envShadow)) { if (U) U.shOn.value = 0; sh && (sh.needsUpdate = false); S.shadowOn = false; C.shadow.on = false; return; }
    let size = S.mapSize, every = Math.max(1, S.shEvery * (S.envInit ? S.envCadMul : 1));
    const B = root.DMBudget;
    if (B && B.on) { try { if (B.shadowHalf && B.shadowHalf()) size = Math.max(512, size >> 1); if (B.shadowEvery) { const be = B.shadowEvery(); if (be > every) every = be; } } catch (e) { } }
    if (fl >= 1) { if (size > 512) size = 512; if (every < 3) every = 3; }
    if (S.dtEma > 55) { if (every < 3) every = 3; } else if (S.dtEma > 38) { if (every < 2) every = 2; }
    // Avoid mid-frame shadow-map render-target reallocation once sh.map is allocated (zero-hitch)
    if (!sh.map && sh.mapSize.x !== size) sh.mapSize.set(size, size);
    const far = Math.max(8, Math.min(S.tier.far * (S.envInit ? S.envShFar : 1), q.shFar, L.distance || q.distance));
    if (Math.abs(far - S.shFar) > 0.5 || q.shNear !== S.shNear) { S.shFar = far; S.shNear = q.shNear; sh.camera.near = q.shNear; sh.camera.updateProjectionMatrix(); S.fresh = 1; }
    if (++S.shFrame >= every || S.fresh > 0) { sh.needsUpdate = true; S.shFrame = 0; S.shUpdates++; if (S.fresh > 0) S.fresh--; }
    S.shadowOn = true; if (U) U.shOn.value = 1;
    const c = C.shadow; c.on = true; c.light = L; c.map = sh.map || null; c.matrix = sh.matrix; c.near = S.shNear; c.far = S.shFar; c.bias = sh.bias; c.size = sh.map ? sh.mapSize.x : size; c.every = every;
  }
  function beamStep(P, L, top, mode, pn) {
    const U = S.U || ensureU(); const B = S.flags.beam;
    const VL = root.DMVLight;   // DMVLight (ui/dm-vlight.js) already scatters the flashlight in the scene's fog (scene.fogNode): this cone then yields (no double beam) unless ?flashbeam=<k> forces it; it still covers vacuum / fog-less scenes
    const yielded = !S.flags.beamForce && mode !== 'space' && VL && VL.on && top.fogNode;
    let m = null; if (B > 0 && U && !yielded && S.fl < 3) m = beamFor(P);
    if ((yielded || S.fl >= 3) && P.beam && P.beam.visible) P.beam.visible = false;
    if (!m) { S.beamOn = false; return; }
    const fog = top.fog; S.dens = F.densityFor(mode, fog && fog.far ? fog.far : 0, F.medium.mul * (S.envInit ? S.envDens : 1), F.medium.add);
    const k = B * Math.pow(STEPS[S.step] / 2000, 0.7) * Math.sqrt(CONES[S.cone].gain) * (pn === 'space' ? 0.6 : 1);
    const on = S.dens * k > 2e-5; if (m.visible !== on) m.visible = on; S.beamOn = on; U.k.value = on ? k : 0;
    if (!on) return;
    const ang = L.angle, baseLen = pn === 'space' ? 400 : (S.tierName === 'desktop' ? 120 : 70);
    const len = Math.max(12, baseLen * (S.envInit ? S.envDist : 1)), rad = len * Math.tan(ang) * 1.04;
    U.dens.value = S.dens; U.len.value = len; U.cosO.value = C.cosOuter; U.cosI.value = C.cosInner;
    U.A.value.set(C.pos.x, C.pos.y, C.pos.z); U.a.value.set(C.dir.x, C.dir.y, C.dir.z);
    m.position.set(C.pos.x, C.pos.y, C.pos.z); _z.set(C.dir.x, C.dir.y, C.dir.z); m.quaternion.setFromUnitVectors(_q, _z); m.scale.set(rad, rad, len);
    if (m.parent !== top) top.add(m);
    if (m.updateWorldMatrix) m.updateWorldMatrix(false, false); else m.updateMatrixWorld();
  }

  function envStep(mode, L, pn, profChanged) {
    let env = null;
    if (F.hooks.env) { try { env = F.hooks.env(); } catch (x) { env = null; } }
    const ep = F.resolveEnv(mode, env, _envOut);
    S.envName = ep.name;
    if (!env) {
      // No environment hook supplied: keep baseline PROF[pn] values (preserves legacy callers & tests)
      S.envShadow = true; S.envCadMul = 1; S.envGain = 1; S.envDist = 1; S.envShFar = 1; S.envDens = 1; S.envDp = BEAM.dp; S.envInit = true;
      return;
    }
    const snap = !S.envInit || !!profChanged;
    const k = snap ? 1 : Math.min(1, Math.max(0.05, (S.dtEma || 16) / 180));
    S.envShadow = ep.shadow;
    S.envCadMul = ep.shCadenceMul;
    S.envGain = snap ? ep.gain : S.envGain + (ep.gain - S.envGain) * k;
    S.envDist = snap ? ep.distMul : S.envDist + (ep.distMul - S.envDist) * k;
    S.envShFar = snap ? ep.shFarMul : S.envShFar + (ep.shFarMul - S.envShFar) * k;
    S.envDens = snap ? ep.densMul : S.envDens + (ep.densMul - S.envDens) * k;
    S.envDp = snap ? ep.attExp : S.envDp + (ep.attExp - S.envDp) * k;
    S.envInit = true;
    const wantDist = PROF[pn].distance * S.envDist;
    if (Math.abs(L.distance - wantDist) > 0.5) L.distance = wantDist;
    if (S.U && Math.abs(S.U.dp.value - S.envDp) > 1e-3) S.U.dp.value = S.envDp;
  }

  // per frame: HUD mode change -> re-dock the button; while on, carry the beam with her glasses. No allocation.
  F.tick = function (mode) {
    mode = mode || '';
    if (mode !== S.mode) { S.mode = mode; S.dirty = true; S.wait = 0; S.tries = 0; }
    else if (!S.docked && mode && !S.dirty) { S.dirty = true; S.wait = 0; }   // (bugfix-1119) un-docked by hide() (left the game) and the mode did not change on coming back: dock again on this tick
    // Only re-dock on mode change, viewport resize (event-driven), or initial settle retries — never force periodic getBoundingClientRect() reflows during gameplay
    if (S.dirty) { if (S.wait > 0) S.wait--; else dock(); }
    if (!S.on || !S.led) { if (!S.on && S.wasOn) { S.wasOn = false; darkAll(); } if (!S.on && S.light && S.light.intensity !== 0) S.light.intensity = 0; return; }   // off: never leaves a lit beam behind, whatever the mode
    let top = S.led; while (top.parent) top = top.parent;
    if (!top.isScene) return;   // not in any scene (between worlds): nothing to light
    let P = null; for (let i = 0; i < S.pairs.length; i++) if (S.pairs[i].scene === top) { P = S.pairs[i]; break; }
    if (!P) P = pairFor(top);   // a scene nobody adopted: one-off lazy beam (recompiles that scene once)
    if (!P) return;
    const L = P.L; S.wasOn = true;
    if (S.light !== L) { for (let i = 0; i < S.pairs.length; i++) { const O = S.pairs[i]; if (O !== P) { O.L.intensity = 0; if (O.L.shadow) O.L.shadow.needsUpdate = false; if (O.beam && O.beam.visible) O.beam.visible = false; } } if (S.light) S.light.intensity = 0; S.light = L; S.target = P.t; S.pair = P; S.fresh = 2; S.envInit = false; }   // she moved scenes: the other beam goes dark cleanly
    const pn = mode === 'space' ? 'space' : 'ground';
    const profChanged = pn !== S.prof || P.prof !== pn || P.cone !== S.cone;
    if (profChanged) { S.prof = pn; applyProf(P, pn); S.fresh = 1; }
    envStep(mode, L, pn, profChanged);
    const I = intensityNow(pn); if (L.intensity !== I) L.intensity = I;
    if (L.parent !== top) { top.add(L); top.add(P.t); }
    S.led.updateWorldMatrix(true, false);   // this frame's head pose (the mixer / ship carry ran after the last render); parents only, no allocation
    const e = S.led.matrixWorld.elements;
    let cam = null; if (S.flags.aim !== 'head' && F.hooks.cam) { try { cam = F.hooks.cam(); } catch (x) { cam = null; } }
    if (cam && cam.isCamera) cam.updateWorldMatrix(true, false); else cam = null;
    F.originFrom(e, S.dims, _p); _v.set(_p.x, _p.y, _p.z);   // origin: the front face of the white LED bar
    const how = F.aimFrom(cam ? cam.matrixWorld.elements : null, e, S.flags.aim, _p); if (!how) return; _d.set(_p.x, _p.y, _p.z); S.aimHow = how;
    { const sc = Math.hypot(e[0], e[1], e[2]) || 1, U = S.U; if (U && U.nc && S.ncS !== sc) { S.ncS = sc; U.nc.value.set(NEAR.lit[0] * sc, NEAR.lit[1] * sc); U.nb.value.set(NEAR.shaft[0] * sc, NEAR.shaft[1] * sc); } }   // near cutoffs follow her scale (metres on a world, ~0.27 on the Bird Temple)
    if (how === 'head' && pn === 'ground' && S.tilt > 0) {   // (the camera aim needs no tilt: the look stick / view pitch IS the aim)   // (v322) a hand-held torch is aimed a little DOWN: a horizontal axis at head height (1.6 m) lights the ground only beyond ~2.3 m, at a grazing angle, as a thin wedge
      const hz = Math.sqrt(_d.x * _d.x + _d.z * _d.z);
      if (hz > 0.05) { const ph = Math.max(-1.35, Math.atan2(_d.y, hz) - S.tilt), ch = Math.cos(ph), k = ch / hz; _d.set(_d.x * k, Math.sin(ph), _d.z * k); }
    }
    L.position.copy(_v); P.t.position.set(_v.x + _d.x * 20, _v.y + _d.y * 20, _v.z + _d.z * 20);
    if (L.updateWorldMatrix) L.updateWorldMatrix(false, false); else L.updateMatrixWorld();
    if (P.t.updateWorldMatrix) P.t.updateWorldMatrix(false, false); else P.t.updateMatrixWorld();
    if (S._ang !== L.angle || S._pen !== L.penumbra) { S._ang = L.angle; S._pen = L.penumbra; S._cosO = Math.cos(L.angle); S._cosI = Math.cos(L.angle * (1 - L.penumbra)); }
    C.on = true; C.mode = mode; C.pos.x = _v.x; C.pos.y = _v.y; C.pos.z = _v.z; C.dir.x = _d.x; C.dir.y = _d.y; C.dir.z = _d.z;
    C.angle = L.angle; C.penumbra = L.penumbra; C.cosOuter = S._cosO; C.cosInner = S._cosI; C.range = L.distance; C.intensity = I; C.lumens = STEPS[S.step]; C.cone = S.cone; C.coneName = CONES[S.cone].name;
    if (S.flags.debug) { const nw = root.performance && root.performance.now ? root.performance.now() : Date.now(); if (!S.dbgT || nw - S.dbgT > (S.dbgN < 2 ? 2500 : 15000)) { S.dbgT = nw; S.dbgN = (S.dbgN || 0) + 1; F.auditLog(top, 'on foot/in flight, mode=' + mode + ' tier=' + S.tierName + ' map=' + S.mapSize + ' shadowOn=' + S.shadowOn + ' biasK=' + S.biasK); F.debugProfile(); } }   // ?flashdebug=1: which material families receive the spot (console)
    if (S.uKey !== (pn === 'space' ? 100 : 0) + S.cone) setProfileUniforms(pn);
    governor();
    shadowStep(P, L, pn);
    beamStep(P, L, top, mode, pn);
  };

  // ── UI
  const ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M8.2 3.5h7.6l-1.3 4.2H9.5z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M9.5 7.7h5v11.6a1.2 1.2 0 0 1-1.2 1.2h-2.6a1.2 1.2 0 0 1-1.2-1.2z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<rect x="11.2" y="11" width="1.6" height="3.4" rx=".8" fill="currentColor"/><path class="fl-ray" d="M5.2 2.6l1.6 1.4M18.8 2.6l-1.6 1.4M12 .6v1.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  // the SHIELD icon: an inline vector DIAMOND (outline + inner facet), cheap; filled blue when the shield is on
  const SH_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.6l7.6 9.4-7.6 9.4-7.6-9.4z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>' +
    '<path class="sh-in" d="M12 7.2l3.8 4.8-3.8 4.8-3.8-4.8z" fill="currentColor"/></svg>';
  const CSS = '#dm-flash{position:fixed;left:0;bottom:0;z-index:3555;display:none;pointer-events:none;}' +
    '#dm-flash[data-m]:not([data-m=""]){display:block;}' +   // (t1480) shown by data-m alone: the old `body:has(#screen-flight.active)` gate made the whole rule INVALID on a WebView without :has
    'body:has(#screen-menu.active) #dm-flash,body:has(#screen-builder.active) #dm-flash{display:none !important;}' +
    'body:has(#screen-character.active) #dm-flash{display:none !important;}' +
    'body[data-dm-screen]:not([data-dm-screen="flight"]) #dm-flash{display:none !important;}' +   // (bugfix-1119) positive rule (goScreen stamps the attribute): menu / character select / studio / builder never show it, whatever data-m last was; no :has needed
    '#dm-flash .fl-btn{position:absolute;left:0;bottom:0;width:34px;height:34px;border-radius:50%;padding:0;margin:0;display:flex;align-items:center;justify-content:center;' +
    'background:rgba(6,14,28,.55);border:1px solid rgba(160,210,255,.45);color:#9fc8ee;pointer-events:auto;touch-action:manipulation;-webkit-tap-highlight-color:transparent;cursor:pointer;}' +
    '#dm-flash .fl-btn .fl-ray{opacity:0;}' +
    '#dm-flash.on .fl-btn{background:rgba(255,248,230,.16);border-color:#fff6e0;color:#fffaf0;box-shadow:0 0 10px rgba(255,244,214,.45);}#dm-flash.on .fl-btn .fl-ray{opacity:1;}' +
    '#dm-flash .sh-btn{position:absolute;left:0;bottom:40px;width:34px;height:34px;border-radius:50%;padding:0;margin:0;display:flex;align-items:center;justify-content:center;' +   // the SHIELD sub-button: stacked on the flashlight button (same slot logic, same look)
    'background:rgba(6,14,28,.55);border:1px solid rgba(160,210,255,.45);color:#9fc8ee;pointer-events:auto;touch-action:manipulation;-webkit-tap-highlight-color:transparent;cursor:pointer;}' +
    '#dm-flash .sh-btn svg{width:20px;height:20px;display:block;}#dm-flash .sh-btn .sh-in{opacity:.35;}' +
    '#dm-flash .sh-btn.on{background:rgba(60,110,255,.22);border-color:#7fb0ff;color:#cfe0ff;box-shadow:0 0 10px rgba(90,150,255,.6);}#dm-flash .sh-btn.on .sh-in{opacity:1;}' +
    '#dm-flash[data-m="space"] .sh-btn{display:none;}' +   // protection only matters in a world (walk / fly)
    '#dm-flash .fl-bar{position:absolute;left:37px;bottom:0;width:20px;display:none;flex-direction:column-reverse;gap:3px;padding:3px;box-sizing:border-box;border-radius:7px;' +
    'background:rgba(6,14,28,.6);border:1px solid rgba(160,210,255,.35);pointer-events:auto;touch-action:manipulation;}' +
    '#dm-flash.on .fl-bar{display:flex;}' +
    '#dm-flash .fl-cone{flex:0 0 16px;width:100%;height:16px;border-radius:4px;border:0;padding:0;margin:0 0 1px;display:flex;align-items:center;justify-content:center;background:rgba(160,200,240,.2);color:#cfe4ff;cursor:pointer;}' +
    '#dm-flash .fl-cone svg{width:14px;height:12px;display:block;}#dm-flash .fl-cone .c1,#dm-flash .fl-cone .c2{opacity:.25;}#dm-flash[data-k="0"] .fl-cone .c1,#dm-flash[data-k="0"] .fl-cone .c2,#dm-flash[data-k="1"] .fl-cone .c1{opacity:1;}' +
    '#dm-flash .fl-seg{flex:1 1 0;min-height:10px;border-radius:3px;background:rgba(160,200,240,.16);border:0;padding:0;margin:0;cursor:pointer;}' +
    '#dm-flash .fl-seg.lit{background:linear-gradient(to top,#d8e8ff,#fffaf0);box-shadow:0 0 6px rgba(255,246,224,.5);}';
  function build() {
    if (S.ui || !root.document || !document.body) return S.ui;
    if (!document.getElementById('dm-flash-css')) { const st = document.createElement('style'); st.id = 'dm-flash-css'; st.textContent = CSS; document.head.appendChild(st); }
    const w = document.createElement('div'); w.id = 'dm-flash'; w.setAttribute('data-m', '');
    const b = document.createElement('button'); b.className = 'fl-btn'; b.type = 'button'; b.setAttribute('aria-label', 'Glasses flashlight'); b.title = 'Glasses flashlight'; b.innerHTML = ICON;
    const bar = document.createElement('div'); bar.className = 'fl-bar'; bar.setAttribute('role', 'radiogroup'); bar.setAttribute('aria-label', 'Flashlight brightness');
    const ck = document.createElement('button'); ck.type = 'button'; ck.className = 'fl-cone'; ck.setAttribute('aria-label', 'Beam width'); ck.title = 'Beam width (long-press the light button too)';
    ck.innerHTML = '<svg viewBox="0 0 14 12" aria-hidden="true"><path class="c0" d="M7 1L5.4 11M7 1L8.6 11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/><path class="c1" d="M7 1L2.6 11M7 1L11.4 11" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/><path class="c2" d="M7 1L0.6 10M7 1L13.4 10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" fill="none"/></svg>';
    STEPS.forEach((lm, i) => { const s = document.createElement('button'); s.type = 'button'; s.className = 'fl-seg'; s.setAttribute('data-i', i); s.setAttribute('aria-label', lm + ' lumens'); s.title = lm + ' lm'; bar.appendChild(s); });
    bar.appendChild(ck);   // column-reverse: the last child is the TOP of the bar
    const stop = e => { e.stopPropagation(); };
    // SHIELD sub-button (DM_HAZ.toggleShield, ui/dm-hazard.js): toggles the protection flag at any time, hazard or not; persists for the session
    const sb = document.createElement('button'); sb.className = 'sh-btn'; sb.type = 'button'; sb.setAttribute('aria-label', 'Shield'); sb.title = 'Shield (protection on / off)'; sb.innerHTML = SH_ICON;
    sb.addEventListener('click', e => { stop(e); try { if (root.DM_HAZ && root.DM_HAZ.toggleShield) root.DM_HAZ.toggleShield(); } catch (x) { } shSync(); });
    let lp = 0, lpDone = false;   // long-press the light button: beam width wide -> medium -> spot (the cone key in the bar does the same)
    b.addEventListener('click', e => { stop(e); if (lpDone) { lpDone = false; return; } F.toggle(); });
    b.addEventListener('pointerdown', () => { lpDone = false; clearTimeout(lp); lp = setTimeout(() => { lpDone = true; F.setCone((S.cone + 1) % CONES.length); }, 520); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => clearTimeout(lp));
    ck.addEventListener('click', e => { stop(e); F.setCone((S.cone + 1) % CONES.length); });
    bar.addEventListener('click', e => { stop(e); const t = e.target && e.target.closest && e.target.closest('.fl-seg'); if (t) F.setStep(+t.getAttribute('data-i')); });
    for (const el of [b, bar, sb]) { el.addEventListener('touchstart', stop, { passive: true }); el.addEventListener('mousedown', stop); el.addEventListener('pointerdown', stop); }
    w.appendChild(b); w.appendChild(sb); w.appendChild(bar); document.body.appendChild(w);
    S.ui = { w, b, sb, bar, ck, segs: bar.getElementsByClassName('fl-seg') };
    root.addEventListener('dmshieldtoggle', () => shSync());
    root.addEventListener('resize', () => { S.dirty = true; S.wait = 0; }); root.addEventListener('orientationchange', () => { S.dirty = true; S.wait = 0; });
    return S.ui;
  }
  function shSync() { const u = S.ui; if (!u || !u.sb) return; let on = false; try { on = !!(root.DM_HAZ && root.DM_HAZ.shieldIsOn && root.DM_HAZ.shieldIsOn()); } catch (e) { } u.sb.classList.toggle('on', on); u.sb.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function ui() {
    const u = build(); if (!u) return; shSync();
    u.w.classList.toggle('on', S.on); u.b.setAttribute('aria-pressed', S.on ? 'true' : 'false'); u.w.setAttribute('data-k', S.cone); u.ck.title = 'Beam width: ' + CONES[S.cone].name;
    for (let i = 0; i < u.segs.length; i++) { u.segs[i].classList.toggle('lit', i <= S.step); u.segs[i].setAttribute('aria-checked', i === S.step ? 'true' : 'false'); }
  }
  const STICK = { space: 'jL', fly: 'atmo-steer-zone', walk: 'surf-move-zone' }, NEXT = ['level-stack'];
  const STICK2 = { space: 'jR', fly: 'atmo-climb-zone', walk: 'surf-look-zone' };   // the right-hand stick of each HUD (second-choice side)
  F.STICK = STICK; F.STICK2 = STICK2;
  // (t1480) ALWAYS available: the button is shown in EVERY game mode (on foot, mansion / interior, sky, space), day or night. It prefers the slot right of
  // the left stick; if a HUD control sits there it tries the next free slot; if no stick can be found / laid out it still shows in a fixed bottom-left
  // slot (never hidden because a measurement failed). Re-checked every ~2 s so a control that opens later (globe, pads) cannot bury it.
  const OBST = '#surface-overlay button,#atmo-overlay button,#screen-flight button,#surf-move-zone,#surf-look-zone,#atmo-steer-zone,#atmo-climb-zone,#jL,#jR,#level-stack,' +
    '#atmo-overlay .side-pad,#dm-globe .dg-globe,#dm-globe .dg-b,.kite-board.kb-float,.kb-float';
  const SZ = 34, GAP = 6;
  function vis(e) { if (!e || (e.closest && e.closest('#dm-flash'))) return null; const q = e.getBoundingClientRect(); if (q.width < 2 || q.height < 2) return null; const c = root.getComputedStyle(e); if (c.visibility === 'hidden' || c.display === 'none' || +c.opacity < 0.05) return null; return q; }
  function free(x, b, obs, W, H, th) {   // a SZ wide, th tall (default SZ: the flashlight alone; the cluster with the shield button is 2 SZ + GAP) box at left x / bottom-offset b: on screen and clear of every obstacle
    th = th > SZ ? th : SZ; const l = x, t = H - b - th; if (l < 2 || l + SZ > W - 2 || t < 2 || t + th > H - 2) return false;
    for (let i = 0; i < obs.length; i++) { const q = obs[i]; if (q.left < l + SZ && q.right > l && q.top < t + th && q.bottom > t) return false; }
    return true;
  }
  F._free = free;
  function dock() {
    const u = build(); if (!u) return; S.dirty = false; S.rc = 0;
    const d = root.document, sf = d.getElementById('screen-flight');
    if (!S.mode || (sf && !sf.classList.contains('active'))) { u.w.setAttribute('data-m', ''); S.docked = false; return; }   // not in a game screen (menu / builder / between worlds)
    const W = root.innerWidth, H = root.innerHeight;
    const z = d.getElementById(STICK[S.mode]), z2 = d.getElementById(STICK2[S.mode]);
    const r = z && z.getBoundingClientRect(), r2 = z2 && z2.getBoundingClientRect();
    const okR = r && r.width >= 2, okR2 = r2 && r2.width >= 2;
    if (!okR && S.tries < 3) { S.tries++; S.dirty = true; S.wait = 15; if (!S.placed) return; }   // (after 3 tries it settles on the fallback slot; the ~2 s recheck resets the count)   // its HUD is not laid out yet: retry in ~15 frames (a few times), then fall back
    if (okR) S.tries = 0;
    const obs = []; const nl = d.querySelectorAll(OBST); for (let i = 0; i < nl.length; i++) { const q = vis(nl[i]); if (q) obs.push(q); }
    const sb = (function () { try { return parseFloat(root.getComputedStyle(d.documentElement).getPropertyValue('--safe-bot')) || 0; } catch (e) { return 0; } })();
    const cand = [];   // [x, bottom-offset]
    if (okR) {
      let x = r.right + GAP;   // the side pads that share the stick row (space: #level-stack right of the stick in landscape) push it one slot further right
      for (let i = 0; i < NEXT.length; i++) {
        const e = d.getElementById(NEXT[i]); if (!e || !e.offsetParent) continue; const q = e.getBoundingClientRect();
        if (q.width > 1 && q.left < x + 60 && q.right > x - 2 && q.top < r.bottom && q.bottom > r.top) x = q.right + GAP;
      }
      cand.push([x, H - r.bottom]);                                  // right of the left stick, bottom aligned (preferred)
      cand.push([r.right + GAP, H - r.bottom + SZ + GAP]);           // ... one slot up
      cand.push([r.left, H - r.top + GAP]);                          // above the stick
    }
    if (okR2) { cand.push([r2.left - GAP - SZ, H - r2.bottom]); cand.push([r2.left - GAP - SZ, H - r2.bottom + SZ + GAP]); }   // left of the right stick
    cand.push([Math.round(W / 2 - SZ - 40), Math.max(12, sb + 12)]);  // bottom centre-left, clear of the stick row on a phone
    const TH = S.mode === 'space' ? SZ : SZ * 2 + GAP;   // the cluster: flashlight + the shield sub-button above it (not in space)
    let pick = null; for (let i = 0; i < cand.length && !pick; i++) if (free(cand[i][0], cand[i][1], obs, W, H, TH)) pick = cand[i];
    if (!pick) pick = cand.length > 1 && okR ? cand[0] : [12, Math.max(150, sb + 150)];   // nothing free (or no sticks at all): the stick slot / a fixed bottom-left slot — still visible, on top
    S.placed = true;
    u.w.setAttribute('data-m', S.mode); S.docked = true;
    u.w.style.left = Math.round(Math.max(2, Math.min(W - SZ - 2, pick[0]))) + 'px'; u.w.style.bottom = Math.round(Math.max(2, pick[1])) + 'px';
    u.bar.style.height = Math.round(Math.max(104, Math.min(124, okR ? r.height : 108))) + 'px';
  }
  F._dock = dock;
  // (bugfix-1119) leaving the game: F.tick() stops with the flight loop, so data-m kept its last game mode and the button hung over the menu / Articren screens. Un-dock it; the next tick() in a game re-docks.
  F.hide = function () { S.mode = ''; S.dirty = true; S.wait = 0; S.docked = false; if (S.ui && S.ui.w) S.ui.w.setAttribute('data-m', ''); };
  if (root.document) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => ui()); else ui(); }
})(typeof window !== 'undefined' ? window : globalThis);

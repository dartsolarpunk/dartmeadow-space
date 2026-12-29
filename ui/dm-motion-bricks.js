// Adapted from NVIDIA MotionBricks (dartsolarpunk/DART--MEADOW-motionbricks, Apache-2.0)
/* DART Meadow — MotionBricks Pure-JS Runtime (ui/dm-motion-bricks.js)
 * Pure JS, zero per-frame allocations, zero external model or sample data dependencies.
 * Exposes window.DMMotionBricks (and module.exports in Node for unit tests).
 *
 * Modules:
 *  1. PoseRecorder        — fixed pre-allocated ring buffer (16 frames) of displayed local bone poses
 *  2. extractClipContacts — load-time L/R foot contact & normalized contact-phase extraction
 *  3. matchPhaseTime      — phase-aligned loop-to-loop entry (THREE.AnimationAction or direct clip)
 *  4. ResidualDecay       — endpoint-gap inertialization decay (position lerp + quaternion slerp to identity)
 *  5. BoardSequence       — Smart-Primitive Skyboard mount/dismount (pivot yaw cone, velocity matching, early-exit)
 *  6. BoardSpring         — zero-alloc board footfall heave/pitch/roll spring-damper (in-game + splash)
 */
(function(root){
'use strict';

function clamp(v, lo, hi){ return v < lo ? lo : (v > hi ? hi : v); }
function wrap01(v){ const r = v % 1; return r < 0 ? r + 1 : r; }
function isRootBoneName(name){
  if(!name) return false;
  const s = name.toLowerCase();
  return s.indexOf('hips') >= 0 || s === 'root' || s.indexOf('pelvis') >= 0;
}

// Normalize a bone collection (Array or { name: bone } map) into a stable ordered array + name->index map
function normalizeBones(bones){
  const list = [];
  const index = Object.create(null);
  if(!bones) return { list, index };
  if(Array.isArray(bones)){
    for(let i = 0; i < bones.length; i++){
      const b = bones[i];
      if(!b || !b.quaternion) continue;
      const k = b.name || ('bone_' + i);
      index[k] = list.length;
      list.push(b);
    }
  } else {
    const keys = Object.keys(bones);
    for(let i = 0; i < keys.length; i++){
      const k = keys[i], b = bones[k];
      if(!b || !b.quaternion) continue;
      index[k] = list.length;
      if(b.name && index[b.name] === undefined) index[b.name] = list.length;
      list.push(b);
    }
  }
  return { list, index };
}

// ── 1. DISPLAYED-POSE RECORDER (FIXED RING BUFFER, ZERO ALLOC PER FRAME) ──
function createPoseRecorder(bones, opts){
  opts = opts || {};
  const cap = Math.max(2, (opts.capacity | 0) || 16);
  const norm = normalizeBones(bones);
  const list = norm.list;
  const n = list.length;
  const trackAllPos = !!opts.trackAllPositions;
  const posMask = new Uint8Array(n);
  for(let i = 0; i < n; i++){
    posMask[i] = (trackAllPos || isRootBoneName(list[i].name)) ? 1 : 0;
  }
  const pos = new Float32Array(cap * n * 3);
  const quat = new Float32Array(cap * n * 4);
  const times = new Float64Array(cap);

  const rec = {
    capacity: cap,
    boneCount: n,
    bones: list,
    boneIndex: norm.index,
    posMask: posMask,
    pos: pos,
    quat: quat,
    times: times,
    head: 0,
    count: 0,

    reset: function(){
      this.head = 0;
      this.count = 0;
    },

    // Capture current displayed local transforms into the next ring slot (zero allocations)
    record: function(timeSec){
      if(n === 0) return -1;
      const slot = this.head;
      const pBase = slot * n * 3;
      const qBase = slot * n * 4;
      for(let i = 0; i < n; i++){
        const b = list[i];
        const bp = b.position;
        if(bp){
          const pi = pBase + i * 3;
          pos[pi]     = bp.x;
          pos[pi + 1] = bp.y;
          pos[pi + 2] = bp.z;
        }
        const bq = b.quaternion;
        const qi = qBase + i * 4;
        quat[qi]     = bq.x;
        quat[qi + 1] = bq.y;
        quat[qi + 2] = bq.z;
        quat[qi + 3] = bq.w;
      }
      times[slot] = (timeSec !== undefined) ? timeSec : 0;
      this.head = (slot + 1) % cap;
      if(this.count < cap) this.count++;
      return slot;
    },

    // age = 0 is the most recent frame, 1 is the frame before that, etc.
    slotForAge: function(age){
      const a = age | 0;
      if(a < 0 || a >= this.count) return -1;
      let s = (this.head - 1 - a) % cap;
      if(s < 0) s += cap;
      return s;
    },

    getTime: function(age){
      const s = this.slotForAge(age || 0);
      return s < 0 ? 0 : times[s];
    },

    // Zero-alloc read of one bone's recorded pose into caller-provided {x,y,z} / {x,y,z,w}
    readBonePose: function(age, boneIdx, outPos, outQuat){
      const s = this.slotForAge(age || 0);
      if(s < 0 || boneIdx < 0 || boneIdx >= n) return false;
      if(outPos){
        const pi = (s * n + boneIdx) * 3;
        outPos.x = pos[pi]; outPos.y = pos[pi + 1]; outPos.z = pos[pi + 2];
      }
      if(outQuat){
        const qi = (s * n + boneIdx) * 4;
        outQuat.x = quat[qi]; outQuat.y = quat[qi + 1]; outQuat.z = quat[qi + 2]; outQuat.w = quat[qi + 3];
      }
      return true;
    },

    // Copy a recorded frame back onto the bound bones (zero allocations)
    applyFrame: function(age, targetBones){
      const s = this.slotForAge(age || 0);
      if(s < 0) return false;
      const dst = targetBones || list;
      const pBase = s * n * 3;
      const qBase = s * n * 4;
      for(let i = 0; i < n; i++){
        const b = dst[i];
        if(!b) continue;
        if(posMask[i] && b.position){
          const pi = pBase + i * 3;
          b.position.x = pos[pi];
          b.position.y = pos[pi + 1];
          b.position.z = pos[pi + 2];
        }
        if(b.quaternion){
          const qi = qBase + i * 4;
          b.quaternion.x = quat[qi];
          b.quaternion.y = quat[qi + 1];
          b.quaternion.z = quat[qi + 2];
          b.quaternion.w = quat[qi + 3];
        }
      }
      return true;
    }
  };

  return rec;
}

// ── 2. LOAD-TIME FOOT-CONTACT PHASE EXTRACTION ─────────────────────────────
const _clipRegistry = new Map();

function evalTrackLinear(track, t, out, stride){
  if(typeof track.createInterpolant === 'function'){
    if(!track._dmInterp) track._dmInterp = track.createInterpolant();
    const v = track._dmInterp.evaluate(t);
    for(let k = 0; k < stride; k++) out[k] = v[k];
    return;
  }
  const times = track.times;
  const vals = track.values;
  const len = times ? times.length : 0;
  if(len === 0) return;
  if(t <= times[0] || len === 1){
    for(let k = 0; k < stride; k++) out[k] = vals[k];
    return;
  }
  if(t >= times[len - 1]){
    const base = (len - 1) * stride;
    for(let k = 0; k < stride; k++) out[k] = vals[base + k];
    return;
  }
  let lo = 0, hi = len - 1;
  while(hi - lo > 1){
    const mid = (lo + hi) >> 1;
    if(times[mid] <= t) lo = mid; else hi = mid;
  }
  const dt = times[hi] - times[lo];
  const f = dt > 1e-8 ? (t - times[lo]) / dt : 0;
  const b0 = lo * stride, b1 = hi * stride;
  for(let k = 0; k < stride; k++){
    out[k] = vals[b0 + k] + (vals[b1 + k] - vals[b0 + k]) * f;
  }
}

function matchFootSide(trackName){
  const lower = trackName.toLowerCase();
  const isFoot = lower.indexOf('foot') >= 0 || lower.indexOf('ankle') >= 0 || lower.indexOf('toebase') >= 0;
  if(!isFoot) return 0;
  const isLeft = lower.indexOf('left') >= 0 || /(?:^|[_.-s])l(?:[_.-s]|$)/.test(lower);
  const isRight = lower.indexOf('right') >= 0 || /(?:^|[_.-s])r(?:[_.-s]|$)/.test(lower);
  if(isLeft && !isRight) return -1;
  if(isRight && !isLeft) return 1;
  return 0;
}

function matchLegSide(trackName){
  const lower = trackName.toLowerCase();
  const isLeg = lower.indexOf('upleg') >= 0 || lower.indexOf('thigh') >= 0 || lower.indexOf('leg') >= 0 || lower.indexOf('foot') >= 0;
  if(!isLeg) return 0;
  const isLeft = lower.indexOf('left') >= 0 || /(?:^|[_.-s])l(?:[_.-s]|$)/.test(lower);
  const isRight = lower.indexOf('right') >= 0 || /(?:^|[_.-s])r(?:[_.-s]|$)/.test(lower);
  if(isLeft && !isRight) return -1;
  if(isRight && !isLeft) return 1;
  return 0;
}

function findContactPhaseFromPosTrack(track, dur, N){
  const xs = new Float32Array(N);
  const ys = new Float32Array(N);
  const zs = new Float32Array(N);
  const tmp = new Float32Array(3);
  let yMin = Infinity, yMax = -Infinity;
  for(let i = 0; i < N; i++){
    evalTrackLinear(track, (i / N) * dur, tmp, 3);
    xs[i] = tmp[0]; ys[i] = tmp[1]; zs[i] = tmp[2];
    if(tmp[1] < yMin) yMin = tmp[1];
    if(tmp[1] > yMax) yMax = tmp[1];
  }
  const ySpan = yMax - yMin;
  const contacts = new Float32Array(N);
  if(ySpan < 1e-4){
    return { contacts, phase: 0, valid: false };
  }
  const hSpd = new Float32Array(N);
  let spdMin = Infinity, spdMax = -Infinity;
  const stepDt = dur / N;
  for(let i = 0; i < N; i++){
    const prev = (i - 1 + N) % N;
    const next = (i + 1) % N;
    const dx = (xs[next] - xs[prev]) / (2 * stepDt);
    const dz = (zs[next] - zs[prev]) / (2 * stepDt);
    const s = Math.sqrt(dx * dx + dz * dz);
    hSpd[i] = s;
    if(s < spdMin) spdMin = s;
    if(s > spdMax) spdMax = s;
  }
  const yThresh = yMin + ySpan * 0.15;
  const spdThresh = spdMin + (spdMax - spdMin) * 0.45;
  let bestIdx = 0, bestScore = Infinity;
  for(let i = 0; i < N; i++){
    const yNorm = (ys[i] - yMin) / ySpan;
    const sNorm = (spdMax - spdMin) > 1e-4 ? (hSpd[i] - spdMin) / (spdMax - spdMin) : 0;
    const score = yNorm * 0.7 + sNorm * 0.3;
    if(score < bestScore){ bestScore = score; bestIdx = i; }
    if(ys[i] <= yThresh && (spdMax - spdMin <= 1e-4 || hSpd[i] <= spdThresh)){
      contacts[i] = 1;
    }
  }
  let onset = -1;
  for(let i = 0; i < N; i++){
    const prev = (i - 1 + N) % N;
    if(contacts[i] > 0.5 && contacts[prev] <= 0.5){ onset = i; break; }
  }
  const anchorIdx = onset >= 0 ? onset : bestIdx;
  return { contacts, phase: anchorIdx / N, valid: true };
}

function findContactPhaseFromQuatTrack(track, dur, N){
  const qx = new Float32Array(N), qy = new Float32Array(N), qz = new Float32Array(N), qw = new Float32Array(N);
  const tmp = new Float32Array(4);
  for(let i = 0; i < N; i++){
    evalTrackLinear(track, (i / N) * dur, tmp, 4);
    qx[i] = tmp[0]; qy[i] = tmp[1]; qz[i] = tmp[2]; qw[i] = tmp[3];
  }
  const angSpd = new Float32Array(N);
  let sMin = Infinity, sMax = -Infinity, minIdx = 0;
  for(let i = 0; i < N; i++){
    const prev = (i - 1 + N) % N;
    const next = (i + 1) % N;
    const d = Math.abs(qx[prev]*qx[next] + qy[prev]*qy[next] + qz[prev]*qz[next] + qw[prev]*qw[next]);
    const spd = Math.max(0, 1 - Math.min(1, d));
    angSpd[i] = spd;
    if(spd < sMin){ sMin = spd; minIdx = i; }
    if(spd > sMax) sMax = spd;
  }
  const contacts = new Float32Array(N);
  if(sMax - sMin < 1e-6) return { contacts, phase: 0, valid: false };
  const thr = sMin + (sMax - sMin) * 0.35;
  for(let i = 0; i < N; i++) contacts[i] = angSpd[i] <= thr ? 1 : 0;
  return { contacts, phase: minIdx / N, valid: true };
}

function extractClipContacts(clip, opts){
  opts = opts || {};
  const N = Math.max(8, (opts.samples | 0) || 32);
  const dur = (clip && typeof clip.duration === 'number' && clip.duration > 0) ? clip.duration : 0;
  const name = (opts.key || (clip && clip.name) || 'clip');
  const empty = {
    name: name,
    duration: dur,
    samples: N,
    leftPhase: 0,
    rightPhase: 0.5,
    leftContacts: new Float32Array(N),
    rightContacts: new Float32Array(N),
    hasContacts: false,
    method: 'fallback'
  };
  if(!clip || dur <= 0 || !Array.isArray(clip.tracks) || clip.tracks.length === 0){
    if(opts.register !== false && clip) _clipRegistry.set(clip, empty);
    if(opts.register !== false && name) _clipRegistry.set(name, empty);
    return empty;
  }

  let lPos = null, rPos = null, lQuat = null, rQuat = null, hipsPos = null;
  for(let i = 0; i < clip.tracks.length; i++){
    const tr = clip.tracks[i];
    if(!tr || !tr.name) continue;
    const dot = tr.name.lastIndexOf('.');
    const bone = dot >= 0 ? tr.name.slice(0, dot) : tr.name;
    const prop = dot >= 0 ? tr.name.slice(dot + 1) : '';
    if(prop === 'position'){
      const side = matchFootSide(bone);
      if(side === -1 && !lPos) lPos = tr;
      else if(side === 1 && !rPos) rPos = tr;
      else if(isRootBoneName(bone) && !hipsPos) hipsPos = tr;
    } else if(prop === 'quaternion'){
      const side = matchLegSide(bone);
      if(side === -1 && !lQuat) lQuat = tr;
      else if(side === 1 && !rQuat) rQuat = tr;
    }
  }

  let res = empty;
  if(lPos || rPos){
    const L = lPos ? findContactPhaseFromPosTrack(lPos, dur, N) : null;
    const R = rPos ? findContactPhaseFromPosTrack(rPos, dur, N) : null;
    if((L && L.valid) || (R && R.valid)){
      const lp = (L && L.valid) ? L.phase : wrap01(R.phase + 0.5);
      const rp = (R && R.valid) ? R.phase : wrap01(L.phase + 0.5);
      res = {
        name: name,
        duration: dur,
        samples: N,
        leftPhase: lp,
        rightPhase: rp,
        leftContacts: (L && L.valid) ? L.contacts : new Float32Array(N),
        rightContacts: (R && R.valid) ? R.contacts : new Float32Array(N),
        hasContacts: true,
        method: 'foot-pos'
      };
    }
  }
  if(!res.hasContacts && (lQuat || rQuat)){
    const L = lQuat ? findContactPhaseFromQuatTrack(lQuat, dur, N) : null;
    const R = rQuat ? findContactPhaseFromQuatTrack(rQuat, dur, N) : null;
    if((L && L.valid) || (R && R.valid)){
      const lp = (L && L.valid) ? L.phase : wrap01(R.phase + 0.5);
      const rp = (R && R.valid) ? R.phase : wrap01(L.phase + 0.5);
      res = {
        name: name,
        duration: dur,
        samples: N,
        leftPhase: lp,
        rightPhase: rp,
        leftContacts: (L && L.valid) ? L.contacts : new Float32Array(N),
        rightContacts: (R && R.valid) ? R.contacts : new Float32Array(N),
        hasContacts: true,
        method: 'leg-quat'
      };
    }
  }
  if(!res.hasContacts && hipsPos){
    const H = findContactPhaseFromPosTrack(hipsPos, dur, N);
    if(H.valid){
      res = {
        name: name,
        duration: dur,
        samples: N,
        leftPhase: H.phase,
        rightPhase: wrap01(H.phase + 0.5),
        leftContacts: H.contacts,
        rightContacts: new Float32Array(N),
        hasContacts: true,
        method: 'hips-pos'
      };
    }
  }

  if(opts.register !== false){
    _clipRegistry.set(clip, res);
    if(name) _clipRegistry.set(name, res);
  }
  return res;
}

function registerClip(key, clip, opts){
  const o = Object.assign({}, opts, { key: key || (clip && clip.name) || 'clip', register: true });
  return extractClipContacts(clip, o);
}

function getClipContacts(keyOrClip){
  if(!keyOrClip) return null;
  if(typeof keyOrClip.getClip === 'function') keyOrClip = keyOrClip.getClip();
  const hit = _clipRegistry.get(keyOrClip);
  if(hit) return hit;
  if(typeof keyOrClip === 'object' && keyOrClip.name && _clipRegistry.has(keyOrClip.name)){
    return _clipRegistry.get(keyOrClip.name);
  }
  if(typeof keyOrClip === 'object' && typeof keyOrClip.duration === 'number'){
    return extractClipContacts(keyOrClip, { register: true });
  }
  return null;
}

// ── 3. PHASE-ALIGNED LOOP ENTRY (ZERO ALLOCATIONS) ─────────────────────────
function resolveClipInfo(clipOrActionOrKey){
  if(!clipOrActionOrKey) return null;
  if(typeof clipOrActionOrKey === 'string') return _clipRegistry.get(clipOrActionOrKey) || null;
  if(typeof clipOrActionOrKey.getClip === 'function'){
    const clip = clipOrActionOrKey.getClip();
    return getClipContacts(clip);
  }
  return getClipContacts(clipOrActionOrKey);
}

function matchPhaseTime(fromRef, fromTime, toRef, opts){
  if(!fromRef || !toRef) return 0;
  let tFrom = fromTime;
  if((tFrom === undefined || tFrom === null) && typeof fromRef.time === 'number'){
    tFrom = fromRef.time;
  }
  const fInfo = resolveClipInfo(fromRef);
  const tInfo = resolveClipInfo(toRef);
  const fDur = fInfo ? fInfo.duration : (fromRef.duration || (fromRef.getClip ? fromRef.getClip().duration : 0));
  const tDur = tInfo ? tInfo.duration : (toRef.duration || (toRef.getClip ? toRef.getClip().duration : 0));
  if(!(fDur > 0) || !(tDur > 0)) return 0;

  const uFrom = wrap01((tFrom || 0) / fDur);
  const fAnchor = fInfo ? fInfo.leftPhase : 0;
  const tAnchor = tInfo ? tInfo.leftPhase : 0;
  let relPhase = wrap01(uFrom - fAnchor);
  if(opts && opts.reverse) relPhase = wrap01(1 - relPhase);
  const uTo = wrap01(tAnchor + relPhase);
  return uTo * tDur;
}

// ── 4. ENDPOINT-GAP RESIDUAL DECAY (INERTIALIZATION, ZERO ALLOC PER FRAME) ─
function createResidualDecay(bones, opts){
  opts = opts || {};
  const norm = normalizeBones(bones);
  const list = norm.list;
  const n = list.length;
  const trackAllPos = !!opts.trackAllPositions;
  const posMask = new Uint8Array(n);
  for(let i = 0; i < n; i++){
    posMask[i] = (trackAllPos || isRootBoneName(list[i].name)) ? 1 : 0;
  }

  const posOff = new Float32Array(n * 3);
  const quatOff = new Float32Array(n * 4);
  const snapPos = new Float32Array(n * 3);
  const snapQuat = new Float32Array(n * 4);
  for(let i = 0; i < n; i++){
    quatOff[i * 4 + 3] = 1;
    snapQuat[i * 4 + 3] = 1;
  }

  function computeOffsetsFromSnap(){
    for(let i = 0; i < n; i++){
      const b = list[i];
      const pi = i * 3;
      if(posMask[i] && b.position){
        posOff[pi]     = snapPos[pi]     - b.position.x;
        posOff[pi + 1] = snapPos[pi + 1] - b.position.y;
        posOff[pi + 2] = snapPos[pi + 2] - b.position.z;
      } else {
        posOff[pi] = 0; posOff[pi + 1] = 0; posOff[pi + 2] = 0;
      }
      const qi = i * 4;
      const dx = snapQuat[qi], dy = snapQuat[qi + 1], dz = snapQuat[qi + 2], dw = snapQuat[qi + 3];
      const bq = b.quaternion;
      const ix = -bq.x, iy = -bq.y, iz = -bq.z, iw = bq.w;
      let ox = dw * ix + dx * iw + dy * iz - dz * iy;
      let oy = dw * iy - dx * iz + dy * iw + dz * ix;
      let oz = dw * iz + dx * iy - dy * ix + dz * iw;
      let ow = dw * iw - dx * ix - dy * iy - dz * iz;
      const invLen = 1 / (Math.sqrt(ox*ox + oy*oy + oz*oz + ow*ow) || 1);
      ox *= invLen; oy *= invLen; oz *= invLen; ow *= invLen;
      if(ow < 0){ ox = -ox; oy = -oy; oz = -oz; ow = -ow; }
      quatOff[qi] = ox; quatOff[qi + 1] = oy; quatOff[qi + 2] = oz; quatOff[qi + 3] = ow;
    }
  }

  const rd = {
    boneCount: n,
    bones: list,
    posOff: posOff,
    quatOff: quatOff,
    active: false,
    armed: false,
    elapsed: 0,
    duration: 0.18,

    reset: function(){
      this.active = false;
      this.armed = false;
      this.elapsed = 0;
      for(let i = 0; i < n; i++){
        const pi = i * 3, qi = i * 4;
        posOff[pi] = 0; posOff[pi + 1] = 0; posOff[pi + 2] = 0;
        quatOff[qi] = 0; quatOff[qi + 1] = 0; quatOff[qi + 2] = 0; quatOff[qi + 3] = 1;
      }
    },

    armFromRecorder: function(recorder, duration){
      if(!recorder || recorder.count <= 0 || n === 0) return false;
      const slot = recorder.slotForAge(0);
      if(slot < 0) return false;
      const rn = recorder.boneCount;
      const count = rn < n ? rn : n;
      const pBase = slot * rn * 3;
      const qBase = slot * rn * 4;
      for(let i = 0; i < count; i++){
        const pi = i * 3, qi = i * 4;
        const rpi = pBase + pi, rqi = qBase + qi;
        snapPos[pi]     = recorder.pos[rpi];
        snapPos[pi + 1] = recorder.pos[rpi + 1];
        snapPos[pi + 2] = recorder.pos[rpi + 2];
        snapQuat[qi]     = recorder.quat[rqi];
        snapQuat[qi + 1] = recorder.quat[rqi + 1];
        snapQuat[qi + 2] = recorder.quat[rqi + 2];
        snapQuat[qi + 3] = recorder.quat[rqi + 3];
      }
      this.duration = clamp((duration > 0 ? duration : 0.18), 0.04, 0.6);
      this.elapsed = 0;
      this.armed = true;
      this.active = false;
      return true;
    },

    armFromCurrent: function(duration){
      if(n === 0) return false;
      for(let i = 0; i < n; i++){
        const b = list[i], pi = i * 3, qi = i * 4;
        if(b.position){
          snapPos[pi] = b.position.x; snapPos[pi + 1] = b.position.y; snapPos[pi + 2] = b.position.z;
        }
        snapQuat[qi] = b.quaternion.x; snapQuat[qi + 1] = b.quaternion.y;
        snapQuat[qi + 2] = b.quaternion.z; snapQuat[qi + 3] = b.quaternion.w;
      }
      this.duration = clamp((duration > 0 ? duration : 0.18), 0.04, 0.6);
      this.elapsed = 0;
      this.armed = true;
      this.active = false;
      return true;
    },

    capture: function(displayedSource, duration){
      if(n === 0) return false;
      if(displayedSource && typeof displayedSource.slotForAge === 'function'){
        if(!this.armFromRecorder(displayedSource, duration)) return false;
      } else if(displayedSource){
        const srcNorm = Array.isArray(displayedSource) ? displayedSource : normalizeBones(displayedSource).list;
        const count = srcNorm.length < n ? srcNorm.length : n;
        for(let i = 0; i < count; i++){
          const sb = srcNorm[i], pi = i * 3, qi = i * 4;
          if(sb.position){
            snapPos[pi] = sb.position.x; snapPos[pi + 1] = sb.position.y; snapPos[pi + 2] = sb.position.z;
          }
          snapQuat[qi] = sb.quaternion.x; snapQuat[qi + 1] = sb.quaternion.y;
          snapQuat[qi + 2] = sb.quaternion.z; snapQuat[qi + 3] = sb.quaternion.w;
        }
        this.duration = clamp((duration > 0 ? duration : 0.18), 0.04, 0.6);
        this.elapsed = 0;
      } else {
        return false;
      }
      computeOffsetsFromSnap();
      this.armed = false;
      this.active = true;
      return true;
    },

    step: function(dt){
      if(n === 0) return false;
      if(this.armed){
        computeOffsetsFromSnap();
        this.armed = false;
        this.active = true;
        this.elapsed = 0;
      }
      if(!this.active) return false;
      const stepDt = (dt > 0) ? dt : 0;
      this.elapsed += stepDt;
      const u = this.duration > 1e-5 ? clamp(this.elapsed / this.duration, 0, 1) : 1;
      const remain = 1 - u;
      if(remain <= 1e-5){
        this.active = false;
        return false;
      }
      for(let i = 0; i < n; i++){
        const b = list[i];
        if(posMask[i] && b.position){
          const pi = i * 3;
          b.position.x += posOff[pi]     * remain;
          b.position.y += posOff[pi + 1] * remain;
          b.position.z += posOff[pi + 2] * remain;
        }
        const qi = i * 4;
        const ox = quatOff[qi], oy = quatOff[qi + 1], oz = quatOff[qi + 2], ow = quatOff[qi + 3];
        const cw = clamp(ow, -1, 1);
        const halfAng = Math.acos(cw);
        const sinHalf = Math.sin(halfAng);
        let rx, ry, rz, rw;
        if(sinHalf < 1e-5){
          rx = ox * remain;
          ry = oy * remain;
          rz = oz * remain;
          rw = 1 + (ow - 1) * remain;
          const invL = 1 / (Math.sqrt(rx*rx + ry*ry + rz*rz + rw*rw) || 1);
          rx *= invL; ry *= invL; rz *= invL; rw *= invL;
        } else {
          const newHalf = halfAng * remain;
          const sc = Math.sin(newHalf) / sinHalf;
          rx = ox * sc;
          ry = oy * sc;
          rz = oz * sc;
          rw = Math.cos(newHalf);
        }
        const bq = b.quaternion;
        const bx = bq.x, by = bq.y, bz = bq.z, bw = bq.w;
        bq.x = rw * bx + rx * bw + ry * bz - rz * by;
        bq.y = rw * by - rx * bz + ry * bw + rz * bx;
        bq.z = rw * bz + rx * by - ry * bx + rz * bw;
        bq.w = rw * bw - rx * bx - ry * by - rz * bz;
      }
      return true;
    }
  };

  return rd;
}

// ── 5. SMART-PRIMITIVE SKYBOARD MOUNT / DISMOUNT ───────────────────────────
// Pivot-style approach yaw alignment clamped to a cone (dot/atan2 cone math)
function alignApproachYaw(approachX, approachZ, refX, refZ, opts, out){
  opts = opts || {};
  const res = out || { yaw: 0, clamped: false, dirX: 0, dirZ: 1, dot: 1 };
  const aLen = Math.sqrt(approachX * approachX + approachZ * approachZ);
  const rLen = Math.sqrt(refX * refX + refZ * refZ);
  let rx = rLen > 1e-6 ? refX / rLen : 0;
  let rz = rLen > 1e-6 ? refZ / rLen : 1;
  if(aLen <= 1e-6){
    res.dirX = rx; res.dirZ = rz; res.dot = 1; res.clamped = false;
    res.yaw = Math.atan2(rx, rz);
    return res;
  }
  const ax = approachX / aLen;
  const az = approachZ / aLen;

  const mode = opts.mode || 'forward';
  if(mode === 'mirrored'){
    rx = -rx; rz = -rz;
  } else if(mode === 'both'){
    if(rx * ax + rz * az < 0){ rx = -rx; rz = -rz; }
  }

  const maxConeRad = (typeof opts.maxConeRad === 'number' && opts.maxConeRad >= 0) ? opts.maxConeRad : 0.65;
  const cosLim = (typeof opts.maxCos === 'number') ? opts.maxCos : Math.cos(maxConeRad);
  const dot = rx * ax + rz * az;

  if(dot >= cosLim){
    res.dirX = ax;
    res.dirZ = az;
    res.dot = dot;
    res.clamped = false;
    res.yaw = Math.atan2(ax, az);
    return res;
  }

  const cross = rz * ax - rx * az;
  const sign = cross >= 0 ? 1 : -1;
  const c = cosLim;
  const s = Math.sqrt(Math.max(0, 1 - c * c)) * sign;
  const ox = rx * c + rz * s;
  const oz = -rx * s + rz * c;
  res.dirX = ox;
  res.dirZ = oz;
  res.dot = c;
  res.clamped = true;
  res.yaw = Math.atan2(ox, oz);
  return res;
}

const DEFAULT_MOUNT_STEP = { style: 'step', clip: 'step', dur: 1.0, fade: 0.22, startSpeed: 0.9, earlyExit: 0.78 };
const DEFAULT_MOUNT_JUMP = { style: 'jump', clip: 'jump', dur: 0.62, fade: 0.16, startSpeed: 3.4, earlyExit: 0.72 };

function selectMountVariant(approachSpeed, opts){
  opts = opts || {};
  const spd = (typeof approachSpeed === 'number' && isFinite(approachSpeed)) ? Math.abs(approachSpeed) : 0;
  if(Array.isArray(opts.variants) && opts.variants.length > 0){
    let best = opts.variants[0];
    let bestDiff = Math.abs(spd - (best.startSpeed || 0));
    for(let i = 1; i < opts.variants.length; i++){
      const cand = opts.variants[i];
      const diff = Math.abs(spd - (cand.startSpeed || 0));
      if(diff < bestDiff){ best = cand; bestDiff = diff; }
    }
    return best;
  }
  const threshold = (typeof opts.threshold === 'number' && opts.threshold > 0) ? opts.threshold : 2.2;
  return spd >= threshold ? DEFAULT_MOUNT_JUMP : DEFAULT_MOUNT_STEP;
}

function createBoardSequence(steps, opts){
  opts = opts || {};
  const list = Array.isArray(steps) && steps.length ? steps : [
    { name: 'approach', clip: 'walk', dur: 0.5, fade: 0.15, earlyExit: 0.8 },
    { name: 'mount',    clip: 'step', dur: 1.0, fade: 0.22, earlyExit: 0.82 },
    { name: 'stance',   clip: 'skyboard', dur: 0.25, fade: 0.2, earlyExit: 1.0 }
  ];
  const onEnter = typeof opts.onEnter === 'function' ? opts.onEnter : null;
  const seq = {
    steps: list,
    index: 0,
    elapsed: 0,
    totalElapsed: 0,
    done: false,
    earlyExited: false,

    reset: function(){
      this.index = 0;
      this.elapsed = 0;
      this.totalElapsed = 0;
      this.done = false;
      this.earlyExited = false;
      if(onEnter && list.length) onEnter(list[0], 0, false);
      return this;
    },

    getCurrent: function(){
      return this.done ? null : list[this.index];
    },

    canEarlyExit: function(){
      if(this.done) return false;
      const cur = list[this.index];
      const dur = cur.dur > 0 ? cur.dur : 0;
      if(dur <= 0) return true;
      if(typeof cur.earlyExitSec === 'number' && cur.earlyExitSec > 0){
        return (dur - this.elapsed) <= cur.earlyExitSec;
      }
      const frac = (typeof cur.earlyExit === 'number') ? clamp(cur.earlyExit, 0, 1) : 1;
      return (this.elapsed / dur) >= frac;
    },

    advance: function(viaEarlyExit){
      if(this.done) return false;
      this.index++;
      this.elapsed = 0;
      if(viaEarlyExit) this.earlyExited = true;
      if(this.index >= list.length){
        this.done = true;
        return false;
      }
      if(onEnter) onEnter(list[this.index], this.index, !!viaEarlyExit);
      return true;
    },

    step: function(dt, chainRequested){
      if(this.done) return null;
      const d = dt > 0 ? dt : 0;
      this.elapsed += d;
      this.totalElapsed += d;
      const cur = list[this.index];
      const dur = cur.dur > 0 ? cur.dur : 0;
      if(chainRequested && this.index < list.length - 1 && this.canEarlyExit()){
        this.advance(true);
      } else if(this.elapsed >= dur){
        this.advance(false);
      }
      return this.done ? null : list[this.index];
    },

    isDone: function(){ return this.done; }
  };
  return seq;
}

// ── 6. BOARD STEP SPRING-DAMPER (t2007u, ZERO ALLOCATIONS) ─────────────────
function createBoardSpring(opts){
  opts = opts || {};
  return {
    heave: 0, heaveV: 0,
    pitch: 0, pitchV: 0,
    roll:  0, rollV:  0,
    kHeave: opts.kHeave > 0 ? opts.kHeave : 68,
    dHeave: opts.dHeave > 0 ? opts.dHeave : 11.5,
    kPitch: opts.kPitch > 0 ? opts.kPitch : 56,
    dPitch: opts.dPitch > 0 ? opts.dPitch : 10.5,
    kRoll:  opts.kRoll  > 0 ? opts.kRoll  : 62,
    dRoll:  opts.dRoll  > 0 ? opts.dRoll  : 11.0
  };
}

function stepBoardSpring(st, dt, heaveImp, pitchImp, rollImp){
  if(!st) return st;
  if(heaveImp) st.heaveV += heaveImp;
  if(pitchImp) st.pitchV += pitchImp;
  if(rollImp)  st.rollV  += rollImp;
  const h = dt > 0 ? (dt > 0.05 ? 0.05 : dt) : 0;
  if(h <= 0) return st;

  st.heaveV += (-st.kHeave * st.heave - st.dHeave * st.heaveV) * h;
  st.heave  += st.heaveV * h;
  st.pitchV += (-st.kPitch * st.pitch - st.dPitch * st.pitchV) * h;
  st.pitch  += st.pitchV * h;
  st.rollV  += (-st.kRoll  * st.roll  - st.dRoll  * st.rollV)  * h;
  st.roll   += st.rollV * h;

  if(Math.abs(st.heave) < 1e-5 && Math.abs(st.heaveV) < 1e-5){ st.heave = 0; st.heaveV = 0; }
  if(Math.abs(st.pitch) < 1e-5 && Math.abs(st.pitchV) < 1e-5){ st.pitch = 0; st.pitchV = 0; }
  if(Math.abs(st.roll)  < 1e-5 && Math.abs(st.rollV)  < 1e-5){ st.roll  = 0; st.rollV  = 0; }
  return st;
}

const API = {
  version: '1.0.0',
  createPoseRecorder: createPoseRecorder,
  extractClipContacts: extractClipContacts,
  registerClip: registerClip,
  getClipContacts: getClipContacts,
  matchPhaseTime: matchPhaseTime,
  createResidualDecay: createResidualDecay,
  alignApproachYaw: alignApproachYaw,
  selectMountVariant: selectMountVariant,
  createBoardSequence: createBoardSequence,
  createBoardSpring: createBoardSpring,
  stepBoardSpring: stepBoardSpring,
  _registry: _clipRegistry
};

if(root) root.DMMotionBricks = API;
if(typeof module === 'object' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));

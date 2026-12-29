'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const mbPath = path.join(root, 'ui', 'dm-motion-bricks.js');
const mbSrc = fs.readFileSync(mbPath, 'utf8');
const MB = require(mbPath);

let checks = 0;
function ok(cond, msg){ checks++; assert(cond, msg); }
function approx(a, b, eps, msg){ ok(Math.abs(a - b) <= eps, (msg || 'approx') + ': got ' + a + ', expected ' + b); }

function makeBone(name, x, y, z, qx, qy, qz, qw){
  return {
    name: name,
    position: { x: x || 0, y: y || 0, z: z || 0 },
    quaternion: { x: qx || 0, y: qy || 0, z: qz || 0, w: qw !== undefined ? qw : 1 }
  };
}

function quatAxisY(rad){
  return { x: 0, y: Math.sin(rad * 0.5), z: 0, w: Math.cos(rad * 0.5) };
}

// 1. Zero pi / tau literals & required attribution check
ok(mbSrc.includes('Adapted from NVIDIA MotionBricks (dartsolarpunk/DART--MEADOW-motionbricks, Apache-2.0)'), 'Apache-2.0 MotionBricks attribution present');
ok(!new RegExp('Math\\.PI|\\bTAU\\b|3\\.1415|6\\.283', 'i').test(mbSrc), 'zero Math.PI / TAU / 3.1415 / 6.283 literals in ui/dm-motion-bricks.js');

// 2. PoseRecorder ring buffer wraparound & snapshot accuracy (bone map + zero-alloc read)
{
  const bones = {
    Hips: makeBone('Hips', 0, 1, 0, 0, 0, 0, 1),
    Spine: makeBone('Spine', 0, 0.5, 0, 0, 0, 0, 1)
  };
  const rec = MB.createPoseRecorder(bones, { capacity: 16 });
  ok(rec.capacity === 16 && rec.boneCount === 2, 'recorder capacity=16, boneCount=2');
  for(let f = 0; f < 25; f++){
    bones.Hips.position.x = f * 0.1;
    bones.Hips.position.y = 1.0 + f * 0.01;
    const q = quatAxisY(f * 0.05);
    bones.Spine.quaternion.x = q.x; bones.Spine.quaternion.y = q.y;
    bones.Spine.quaternion.z = q.z; bones.Spine.quaternion.w = q.w;
    rec.record(f * 0.033);
  }
  ok(rec.count === 16, 'ring buffer capped at 16 after 25 writes');
  ok(rec.slotForAge(16) === -1, 'age >= capacity returns -1');
  const outP = { x: 0, y: 0, z: 0 }, outQ = { x: 0, y: 0, z: 0, w: 1 };
  ok(rec.readBonePose(0, 0, outP, outQ), 'read latest Hips frame');
  approx(outP.x, 2.4, 1e-5, 'latest Hips x matches frame 24');
  ok(rec.readBonePose(15, 0, outP, outQ), 'read oldest retained frame (frame 9)');
  approx(outP.x, 0.9, 1e-5, 'oldest retained Hips x matches frame 9');
  ok(rec.readBonePose(0, 1, null, outQ), 'read latest Spine quat');
  const q24 = quatAxisY(24 * 0.05);
  approx(outQ.y, q24.y, 1e-5, 'latest Spine quat.y matches frame 24');
  approx(outQ.w, q24.w, 1e-5, 'latest Spine quat.w matches frame 24');
}

// 3. Load-time foot-contact phase extraction (synthetic L/R foot height tracks + fallback)
function makeSyntheticWalkClip(name, dur, lContactPhase, rContactPhase){
  const N = 33;
  const times = new Float32Array(N);
  const lVals = new Float32Array(N * 3);
  const rVals = new Float32Array(N * 3);
  for(let i = 0; i < N; i++){
    const u = i / (N - 1);
    times[i] = u * dur;
    // Foot height dips cleanly to 0 around contactPhase (flat stance window), lifts to 0.35 in swing
    let dl = Math.abs(u - lContactPhase); if(dl > 0.5) dl = 1 - dl;
    let dr = Math.abs(u - rContactPhase); if(dr > 0.5) dr = 1 - dr;
    const ly = dl < 0.12 ? 0.0 : Math.min(0.35, (dl - 0.12) * 1.4);
    const ry = dr < 0.12 ? 0.0 : Math.min(0.35, (dr - 0.12) * 1.4);
    lVals[i*3] = 0; lVals[i*3+1] = ly; lVals[i*3+2] = (dl < 0.12 ? 0 : u * 0.5);
    rVals[i*3] = 0; rVals[i*3+1] = ry; rVals[i*3+2] = (dr < 0.12 ? 0 : u * 0.5);
  }
  return {
    name: name,
    duration: dur,
    tracks: [
      { name: 'mixamorigLeftFoot.position', times: times, values: lVals },
      { name: 'mixamorigRightFoot.position', times: times, values: rVals }
    ]
  };
}

{
  const walkClip = makeSyntheticWalkClip('Walking', 1.03, 0.25, 0.75);
  const runClip  = makeSyntheticWalkClip('Running', 0.63, 0.60, 0.10);
  const wc = MB.registerClip('walk_test', walkClip, { samples: 64 });
  const rc = MB.registerClip('run_test',  runClip,  { samples: 64 });
  ok(wc.hasContacts && wc.method === 'foot-pos', 'walk contacts extracted via foot-pos');
  ok(rc.hasContacts && rc.method === 'foot-pos', 'run contacts extracted via foot-pos');
  // Onset of 0.12-halfwidth stance window around 0.25 is ~0.13..0.25
  ok(wc.leftPhase >= 0.08 && wc.leftPhase <= 0.28, 'walk leftPhase near L stance onset: ' + wc.leftPhase);
  ok(rc.leftPhase >= 0.42 && rc.leftPhase <= 0.62, 'run leftPhase near L stance onset: ' + rc.leftPhase);
  ok(Math.abs(((wc.rightPhase - wc.leftPhase + 1) % 1) - 0.5) < 0.08, 'walk L/R contacts ~0.5 cycle apart');

  // 4. Phase-aligned loop entry (walk 1.03s <-> run 0.63s preserves contact phase)
  const tWalkAtL = wc.leftPhase * walkClip.duration;
  const tRunMatched = MB.matchPhaseTime(walkClip, tWalkAtL, runClip);
  approx(tRunMatched / runClip.duration, rc.leftPhase, 1e-4, 'walk L-contact maps to run L-contact');

  // Action-style wrapper (THREE.AnimationAction compatibility)
  const walkAct = { getClip: () => walkClip, time: ((wc.leftPhase + 0.3) % 1) * walkClip.duration };
  const runAct  = { getClip: () => runClip,  time: 0 };
  const tRunFromAct = MB.matchPhaseTime(walkAct, walkAct.time, runAct);
  approx(tRunFromAct / runClip.duration, (rc.leftPhase + 0.3) % 1, 1e-4, 'action walk->run preserves +0.3 contact phase');

  // Minimal/synthetic clip fallback (no foot tracks)
  const minClip = { name: 'MinimalLoop', duration: 0.8, tracks: [] };
  const mc = MB.extractClipContacts(minClip);
  ok(!mc.hasContacts && mc.method === 'fallback' && mc.leftPhase === 0, 'minimal clip falls back cleanly');
  const tMin = MB.matchPhaseTime(minClip, 0.4, { name: 'Min2', duration: 1.2, tracks: [] });
  approx(tMin, 0.6, 1e-4, 'fallback phase matching preserves normalized time/duration');
}

// 5. Endpoint-gap ResidualDecay (direct bone map + two-phase recorder arm)
{
  const qDisp = quatAxisY(0.8);
  const qIn   = quatAxisY(-0.2);
  const displayedBones = { Hips: makeBone('Hips', 1.0, 2.0, 3.0, qDisp.x, qDisp.y, qDisp.z, qDisp.w) };
  const liveBones      = { Hips: makeBone('Hips', 0.0, 1.0, 0.0, qIn.x, qIn.y, qIn.z, qIn.w) };

  const rd = MB.createResidualDecay(liveBones);
  ok(rd.capture(displayedBones, 0.2), 'residual capture succeeds');

  // At t=0: residual matches displayed pose
  rd.step(0);
  approx(liveBones.Hips.position.x, 1.0, 1e-5, 't=0 pos.x matches displayed');
  approx(liveBones.Hips.position.y, 2.0, 1e-5, 't=0 pos.y matches displayed');
  approx(liveBones.Hips.quaternion.y, qDisp.y, 1e-5, 't=0 quat.y matches displayed');
  approx(liveBones.Hips.quaternion.w, qDisp.w, 1e-5, 't=0 quat.w matches displayed');

  // Reset liveBones to incoming pose (as mixer.update / mkSampler.apply does each frame) and step to midpoint
  liveBones.Hips.position.x = 0; liveBones.Hips.position.y = 1; liveBones.Hips.position.z = 0;
  liveBones.Hips.quaternion.x = qIn.x; liveBones.Hips.quaternion.y = qIn.y;
  liveBones.Hips.quaternion.z = qIn.z; liveBones.Hips.quaternion.w = qIn.w;
  rd.step(0.1);
  approx(liveBones.Hips.position.x, 0.5, 1e-5, 't=dur/2 pos.x halfway');
  const qMid = quatAxisY(0.3); // halfway between -0.2 and +0.8
  approx(liveBones.Hips.quaternion.y, qMid.y, 1e-4, 't=dur/2 quat.y halfway via slerp');

  // Step to t=dur: decays cleanly to incoming pose and deactivates
  liveBones.Hips.position.x = 0; liveBones.Hips.position.y = 1; liveBones.Hips.position.z = 0;
  liveBones.Hips.quaternion.x = qIn.x; liveBones.Hips.quaternion.y = qIn.y;
  liveBones.Hips.quaternion.z = qIn.z; liveBones.Hips.quaternion.w = qIn.w;
  const stillActive = rd.step(0.1);
  ok(!stillActive && !rd.active, 'residual deactivates cleanly at t=dur');
  approx(liveBones.Hips.position.x, 0.0, 1e-5, 't=dur pos.x equals incoming');
  approx(liveBones.Hips.quaternion.y, qIn.y, 1e-5, 't=dur quat.y equals incoming');

  // Two-phase armFromRecorder workflow
  const rec = MB.createPoseRecorder(liveBones, { capacity: 4 });
  liveBones.Hips.position.x = 2.0;
  liveBones.Hips.quaternion.y = qDisp.y; liveBones.Hips.quaternion.w = qDisp.w;
  rec.record(1.0);
  ok(rd.armFromRecorder(rec, 0.2), 'armFromRecorder succeeds');
  // Simulate mixer writing incoming pose
  liveBones.Hips.position.x = 0.0;
  liveBones.Hips.quaternion.y = qIn.y; liveBones.Hips.quaternion.w = qIn.w;
  rd.step(0);
  approx(liveBones.Hips.position.x, 2.0, 1e-5, 'two-phase armFromRecorder restores displayed pose at t=0');
  approx(liveBones.Hips.quaternion.y, qDisp.y, 1e-5, 'two-phase armFromRecorder restores displayed quat at t=0');
}

// 6. Smart-Primitive approach yaw clamping, velocity matching, and early-exit chaining
{
  const out = { yaw: 0, clamped: false, dirX: 0, dirZ: 1, dot: 1 };
  // Inside 0.6 rad cone
  MB.alignApproachYaw(0.2, 0.98, 0, 1, { maxConeRad: 0.6, mode: 'forward' }, out);
  ok(!out.clamped, 'small approach angle not clamped');
  // Outside 0.6 rad cone (approach from 90 deg right: (1, 0) vs ref (0, 1))
  MB.alignApproachYaw(1, 0, 0, 1, { maxConeRad: 0.6, mode: 'forward' }, out);
  ok(out.clamped, 'wide approach angle clamped to cone');
  approx(out.dot, Math.cos(0.6), 1e-5, 'clamped vector sits on cone boundary');
  approx(Math.hypot(out.dirX, out.dirZ), 1.0, 1e-5, 'clamped direction is unit length');
  // 'both' mode accepts mirrored rear approach without clamping
  MB.alignApproachYaw(0, -1, 0, 1, { maxConeRad: 0.6, mode: 'both' }, out);
  ok(!out.clamped && out.dirZ < -0.99, 'both mode allows mirrored approach');

  // Velocity-matched variant selection
  ok(MB.selectMountVariant(0.8).style === 'step', 'slow approach picks step');
  ok(MB.selectMountVariant(3.5).style === 'jump', 'fast approach picks jump');

  // Early-exit chaining in BoardSequence
  const entered = [];
  const seq = MB.createBoardSequence([
    { name: 'approach', clip: 'walk', dur: 1.0, earlyExit: 0.75 },
    { name: 'mount',    clip: 'step', dur: 0.8, earlyExit: 0.80 },
    { name: 'stance',   clip: 'skyboard', dur: 0.2, earlyExit: 1.0 }
  ], { onEnter: (s) => entered.push(s.name) });
  seq.reset();
  seq.step(0.5, true); // 0.5 < 0.75 -> should NOT early-exit yet
  ok(seq.index === 0 && !seq.earlyExited, 'does not early-exit before window');
  seq.step(0.3, true); // 0.8 >= 0.75 -> SHOULD early-exit into mount!
  ok(seq.index === 1 && seq.earlyExited, 'early-exits into mount once inside window');
  seq.step(0.85, false);
  ok(seq.index === 2, 'advances to stance on duration');
  seq.step(0.25, false);
  ok(seq.isDone(), 'sequence completes cleanly');
  ok(entered.join(',') === 'approach,mount,stance', 'entered all bricks in order');
}

// 7. Addendum (t2007u): Board step spring-damper (zero-alloc)
{
  const spr = MB.createBoardSpring();
  MB.stepBoardSpring(spr, 0.016, -2.5, 1.2, -0.8);
  ok(spr.heave < 0 && spr.pitch > 0 && spr.roll < 0, 'footfall impulses dip heave and tilt pitch/roll');
  // Large dt spike must stay stable (clamped internally to <= 0.05)
  MB.stepBoardSpring(spr, 0.5, 0, 0, 0);
  ok(isFinite(spr.heave) && Math.abs(spr.heave) < 1.0, 'spring stays stable on dt spike');
  for(let i = 0; i < 180; i++) MB.stepBoardSpring(spr, 0.016, 0, 0, 0);
  ok(spr.heave === 0 && spr.pitch === 0 && spr.roll === 0, 'spring settles cleanly to zero');
}

console.log('motion-bricks-unit OK (' + checks + ' checks)');

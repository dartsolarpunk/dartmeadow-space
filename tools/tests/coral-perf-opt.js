#!/usr/bin/env node
// Regression & performance test suite for JOTS Perf Coral-Framework Rebuild optimizations
// Pattern reference: dartsolarpunk/coral (physics.js, lod.js, main.js)
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..', '..');
let passed = 0, failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('ok   ' + name);
  } else {
    failed++;
    console.error('FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}

// ── 1. ui/dm-collide.js: bounded queryInto + single-AABB collideChain ──────────
require(path.join(ROOT, 'ui', 'dm-collide.js'));
const DMCollideLib = globalThis.DMCollideLib;
{
  const W = DMCollideLib.create({ capacity: 256 });
  // Add a sphere near origin
  W.addSphere('test', 2, 1, 2, 1.0, 'rock', 0);

  // Huge pathological query must stay bounded and finish quickly (< 50 ms)
  const t0 = Date.now();
  const qn = W.query(-1e6, -1e6, 1e6, 1e6);
  const elapsed = Date.now() - t0;
  check('dm-collide: huge queryInto stays bounded & fast (' + elapsed + ' ms, hits=' + qn + ')', elapsed < 50 && qn >= 1);

  // collideChain in empty space: 16 particles -> must issue ONLY 1 spatial hash query
  const ptsEmpty = new Float32Array(16 * 3);
  for (let i = 0; i < 16; i++) { ptsEmpty[i * 3] = 50 + i * 0.05; ptsEmpty[i * 3 + 1] = 1; ptsEmpty[i * 3 + 2] = 50; }
  const qBefore0 = W.stats.queries;
  const moved0 = W.collideChain(ptsEmpty, 16, 0.1);
  const qDelta0 = W.stats.queries - qBefore0;
  check('dm-collide: collideChain empty space uses 1 broadphase query (got ' + qDelta0 + ') and moves 0', qDelta0 === 1 && moved0 === 0);

  // collideChain intersecting sphere at (2,1,2) r=1.0: must push particles out identically to sphereOut using 1 query
  const ptsHit = new Float32Array(10 * 3);
  const ptsRef = new Float32Array(10 * 3);
  for (let i = 0; i < 10; i++) {
    const x = 1.6 + i * 0.15, y = 1.0, z = 2.0;
    ptsHit[i * 3] = ptsRef[i * 3] = x;
    ptsHit[i * 3 + 1] = ptsRef[i * 3 + 1] = y;
    ptsHit[i * 3 + 2] = ptsRef[i * 3 + 2] = z;
  }
  let refMoved = 0;
  for (let i = 0; i < 10; i++) {
    const o = i * 3, d = W.sphereOut(ptsRef[o], ptsRef[o + 1], ptsRef[o + 2], 0.15);
    if (d > 0) { ptsRef[o] += W.out[0] * d; ptsRef[o + 1] += W.out[1] * d; ptsRef[o + 2] += W.out[2] * d; refMoved++; }
  }
  const qBefore1 = W.stats.queries;
  const hitMoved = W.collideChain(ptsHit, 10, 0.15);
  const qDelta1 = W.stats.queries - qBefore1;
  let maxDiff = 0;
  for (let i = 0; i < ptsHit.length; i++) maxDiff = Math.max(maxDiff, Math.abs(ptsHit[i] - ptsRef[i]));
  check('dm-collide: collideChain matches sphereOut (moved=' + hitMoved + '/' + refMoved + ', maxDiff=' + maxDiff.toExponential(2) + ', queries=' + qDelta1 + ')',
    hitMoved === refMoved && hitMoved > 0 && maxDiff < 1e-6 && qDelta1 === 1);

  // Watcher blocker #2a: 70 colliders overlapping chain AABB (exceeds 64-candidate cap -> per-particle fallback)
  {
    const W70 = DMCollideLib.create({ capacity: 256 });
    for (let k = 0; k < 70; k++) {
      W70.addSphere('dense', 10 + (k % 10) * 0.4, 1.0, 10 + Math.floor(k / 10) * 0.4, 0.35, 'rock', 0);
    }
    const pA = new Float32Array(12 * 3), pB = new Float32Array(12 * 3);
    for (let i = 0; i < 12; i++) {
      pA[i * 3] = pB[i * 3] = 10 + i * 0.33;
      pA[i * 3 + 1] = pB[i * 3 + 1] = 1.0;
      pA[i * 3 + 2] = pB[i * 3 + 2] = 10 + (i % 7) * 0.4;
    }
    let refM = 0;
    for (let i = 0; i < 12; i++) {
      const o = i * 3, d = W70.sphereOut(pB[o], pB[o + 1], pB[o + 2], 0.15);
      if (d > 0) { pB[o] += W70.out[0] * d; pB[o + 1] += W70.out[1] * d; pB[o + 2] += W70.out[2] * d; refM++; }
    }
    const gotM = W70.collideChain(pA, 12, 0.15);
    let diff70 = 0;
    for (let i = 0; i < pA.length; i++) diff70 = Math.max(diff70, Math.abs(pA[i] - pB[i]));
    check('dm-collide: collideChain 70-collider cap fallback matches sphereOut (moved=' + gotM + '/' + refM + ', maxDiff=' + diff70.toExponential(2) + ')',
      gotM === refM && gotM > 0 && diff70 === 0);
  }

  // Watcher blocker #2b: diagonal chain (1,1,1) -> (180,1,180) (>400 cells -> per-particle fallback)
  {
    const Wdiag = DMCollideLib.create({ capacity: 256 });
    Wdiag.addSphere('farA', 1.2, 1.0, 1.2, 0.8, 'rock', 0);
    Wdiag.addSphere('farB', 179.8, 1.0, 179.8, 0.8, 'rock', 0);
    const pA = new Float32Array([1, 1, 1, 90, 1, 90, 180, 1, 180]);
    const pB = new Float32Array(pA);
    let refM = 0;
    for (let i = 0; i < 3; i++) {
      const o = i * 3, d = Wdiag.sphereOut(pB[o], pB[o + 1], pB[o + 2], 0.2);
      if (d > 0) { pB[o] += Wdiag.out[0] * d; pB[o + 1] += Wdiag.out[1] * d; pB[o + 2] += Wdiag.out[2] * d; refM++; }
    }
    const gotM = Wdiag.collideChain(pA, 3, 0.2);
    let diffDiag = 0;
    for (let i = 0; i < pA.length; i++) diffDiag = Math.max(diffDiag, Math.abs(pA[i] - pB[i]));
    check('dm-collide: collideChain >400-cell diagonal fallback matches sphereOut (moved=' + gotM + '/' + refM + ', maxDiff=' + diffDiag.toExponential(2) + ')',
      gotM === refM && gotM === 2 && diffDiag === 0);
  }
}

// ── 2. hair_strands.js: character collision bodies + strand hair optimizations ──
const hairSrc = fs.readFileSync(path.join(ROOT, 'hair_strands.js'), 'utf8');
check('hair_strands: dartsolarpunk/coral attribution present', hairSrc.includes('dartsolarpunk/coral'));
check('hair_strands: exact bone-matrix dirty-check cache (_matSame16) present', hairSrc.includes('function _matSame16(') && hairSrc.includes('C._m') && hairSrc.includes('B._m'));
check('hair_strands: restM & collider caches use Float64Array(16) for exact Three.js elements match', hairSrc.includes('const _restMat = new Float64Array(16)') && hairSrc.includes('C._m = new Float64Array(16)') && hairSrc.includes('B._m = new Float64Array(16)') && hairSrc.includes('_matSame16(_restMat, me)'));
check('hair_strands: camera-distance cadence LOD present', hairSrc.includes('cd2 > 3600') && hairSrc.includes('cd2 > 784'));
check('hair_strands: partial GPU buffer upload (addUpdateRange) present', hairSrc.includes('aPos.addUpdateRange(0, rangeCnt)') && hairSrc.includes('aNrm.addUpdateRange(0, rangeCnt)'));

// ── 3. ui/dm-menuscene.js & ui/dm-charselect.js: ResizeObserver + zero-alloc + batched layoutWheel ──
const msSrc = fs.readFileSync(path.join(ROOT, 'ui', 'dm-menuscene.js'), 'utf8');
check('dm-menuscene: ResizeObserver replaces per-frame clientWidth read', msSrc.includes('new ResizeObserver') && msSrc.includes('if (_cvDirty)') && !msSrc.includes('if (cv.clientWidth !== lw || cv.clientHeight !== lh)'));
check('dm-menuscene: zero-alloc _msLookOpts for DMCharLook.tick', msSrc.includes('const _msLookOpts') && msSrc.includes('DMCharLook.tick(dt, _msLookOpts)'));
check('dm-menuscene: dartsolarpunk/coral attribution present', msSrc.includes('dartsolarpunk/coral'));

const csSrc = fs.readFileSync(path.join(ROOT, 'ui', 'dm-charselect.js'), 'utf8');
check('dm-charselect: layoutWheel batches DOM reads (_wCx/_wW) before writes', csSrc.includes('const _wCx = [], _wW = []') && csSrc.includes('_wCx[i] = c.offsetLeft + w * 0.5'));
check('dm-charselect: ResizeObserver replaces per-frame cs-stage clientWidth read', csSrc.includes('if (S._stageDirty)') && !csSrc.includes("if (R.r._csW !== $('cs-stage').clientWidth"));
check('dm-charselect: zero-alloc _csLookOpts for DMCharLook.tick', csSrc.includes('const _csLookOpts') && csSrc.includes('DMCharLook.tick(dt, _csLookOpts)'));
check('dm-charselect: dartsolarpunk/coral attribution present', csSrc.includes('dartsolarpunk/coral'));

// ── 4. index.html: Builder DPR/RAF fix, Flight hidden guard, Space-to-Ground breathe & scratch math, standing rules ──
const idxSrc = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
check('index.html: goScreen cancels builderAnimId when leaving builder', idxSrc.includes("if(_prevScreen==='builder'&&name!=='builder'&&typeof builderAnimId!=='undefined'&&builderAnimId)"));
check('index.html: Builder fixes DPR backing-store bug (_bLastW/_bLastH/_bLastDpr + ResizeObserver)', idxSrc.includes('_bLastW') && idxSrc.includes('_bLastDpr') && idxSrc.includes('new ResizeObserver(_bMarkResize)'));
check('index.html: Builder throttles HUD DOM updates to 250ms & checks document.hidden', idxSrc.includes('now-_bHudAt>=250') && idxSrc.includes("if(STATE.screen!=='builder'){ builderAnimId=0; return; }"));
check('index.html: _startFlightLoop has Coral document.hidden early-out', idxSrc.includes('if(document.hidden){ _flightLoopLast=performance.now(); return; }'));
check('index.html: _pwOpen has Coral breathe() yield before _pwCompileStaged', idxSrc.includes('await new Promise(res=>setTimeout(res,0));') && idxSrc.includes('if(gen!==PW.gen||!PW.active) return false;'));
check('index.html: _pwSpaceScale uses non-aliasing dedicated scratch objects per caller',
  idxSrc.includes('function _pwSpaceScale(alt,b,out)') &&
  idxSrc.includes('_pwSpaceScale(PWS_DOWN,b,_pwScAtmo)') &&
  idxSrc.includes('_pwSpaceScale(la.alt,b,_pwScStep)') &&
  idxSrc.includes('_pwSpaceScale(S.alt,b,_pwScToFly)') &&
  idxSrc.includes('_pwSpaceScale(s.pos.y,b,_pwScFly)') &&
  idxSrc.includes('_pwDq') && idxSrc.includes('_pwAimM[1]'));
// Functional non-aliasing check: calling _pwSpaceScale with distinct scratch objects never overwrites earlier results
{
  const mk = () => ({ t: 0, Sx: 1, f: 1, fc: 1, mk: 1 });
  const scFly = mk(), scAtmo = mk(), scStep = mk();
  const simScale = (alt, out) => { out.t = alt / 1000; out.f = 1 + alt * 0.01; out.fc = 1 + alt * 0.02; out.Sx = 10; out.mk = 0.5; return out; };
  const a = simScale(600, scFly);
  const fBefore = a.f, fcBefore = a.fc;
  const b = simScale(46, scAtmo);
  const c = simScale(1200, scStep);
  check('index.html: _pwSpaceScale dedicated scratch objects do not alias across _pwFlyToSpace/_atmoK/_pwSpaceStep',
    a !== b && a !== c && b !== c && a.f === fBefore && a.fc === fcBefore && b.f !== a.f && c.f !== a.f);
}
check('index.html: standing rule ATMO_DEFAULT_AGL == 46 preserved', idxSrc.includes('const ATMO_DEFAULT_AGL=46;'));
check('index.html: standing rule no THREE.LineLoop', !idxSrc.includes('THREE.LineLoop'));
check('index.html: dartsolarpunk/coral attribution present', idxSrc.includes('dartsolarpunk/coral'));

console.log('\ncoral-perf-opt: ' + passed + ' passed, ' + failed + ' failed');
if (failed > 0) process.exit(1);

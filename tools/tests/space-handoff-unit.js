#!/usr/bin/env node
'use strict';

const assert = require('assert');
const H = require('../../ui/dm-pw-handoff.js');
const S = require('../../ui/dm-space-handoff.js');

let checks = 0;
function ok(cond, msg) { checks++; assert.strictEqual(!!cond, true, msg); }
function near(a, b, eps, msg) { checks++; assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b} (eps ${eps})`); }

// 1. Energy conservation & continuity across full vacuum -> surface -> vacuum sweep
const worlds = [
  { name: 'Solenne/Earth', shell: 1.18, R: 12000, atmos: true },
  { name: 'Mars',          shell: 1.06, R: 12000, atmos: true },
  { name: 'SmallThinAir',  shell: 1.04, R: 6000,  atmos: true },
  { name: 'Titan',         shell: 1.22, R: 12000, atmos: true },
  { name: 'Moon (airless)',shell: 1.00, R: 12000, atmos: false },
];

const st = H.make();
const bl = { dome: 0, innerShell: 0, outerShell: 0, fogLift: 0 };

for (const w of worlds) {
  H.reset(st);
  let prevOuter = -1;
  // Sweep from deep space (dr = 2.0) down to ground (dr = 1.0)
  for (let i = 0; i <= 200; i++) {
    const dr = 2.0 - (i / 200) * 1.0;
    H.step(st, dr, w.shell, w.R);
    const alt = (dr - 1) * w.R;
    S.computeBlend(alt, st.reveal, st, w.atmos, bl);

    ok(Number.isFinite(bl.dome) && Number.isFinite(bl.innerShell) && Number.isFinite(bl.outerShell) && Number.isFinite(bl.fogLift),
      `${w.name} finite at dr=${dr}`);
    ok(bl.dome >= 0 && bl.dome <= 1, `${w.name} dome in [0,1]`);
    ok(bl.innerShell >= 0 && bl.innerShell <= 1, `${w.name} innerShell in [0,1]`);
    ok(bl.outerShell >= 0 && bl.outerShell <= 1, `${w.name} outerShell in [0,1]`);

    if (w.atmos) {
      // Exact partition of unity: dome + innerShell + outerShell === 1 (no double-bright atmosphere!)
      near(bl.dome + bl.innerShell + bl.outerShell, 1.0, 1e-6, `${w.name} energy conservation at dr=${dr}`);
      if (prevOuter >= 0) ok(bl.outerShell <= prevOuter + 1e-9, `${w.name} outerShell monotonic on descent`);
      prevOuter = bl.outerShell;
    } else {
      near(bl.dome, 0, 1e-9, `${w.name} airless dome=0`);
      near(bl.innerShell, 0, 1e-9, `${w.name} airless innerShell=0`);
      near(bl.outerShell, 0, 1e-9, `${w.name} airless outerShell=0`);
      near(bl.fogLift, 1, 1e-9, `${w.name} airless fogLift=1`);
    }
  }

  // At ATMO_DEFAULT_AGL = 46 on atmospheric worlds, dome is 1, outerShell is 0, innerShell is 0
  if (w.atmos) {
    H.step(st, 1 + 46 / w.R, w.shell, w.R);
    S.computeBlend(46, st.reveal, st, true, bl);
    near(bl.dome, 1.0, 1e-6, `${w.name} full dome at AGL 46`);
    near(bl.outerShell, 0.0, 1e-6, `${w.name} outerShell=0 at AGL 46`);
    near(bl.innerShell, 0.0, 1e-6, `${w.name} innerShell=0 at AGL 46`);

    // At downAlt (space <-> sky switch), dome must already be 0 so there is zero dome pop
    S.computeBlend(st.downAlt, 1.0, st, true, bl);
    near(bl.dome, 0.0, 1e-6, `${w.name} dome=0 at downAlt (${st.downAlt})`);
    near(bl.innerShell, 1.0, 1e-6, `${w.name} innerShell=1 at downAlt`);
  }
}

// 2. applyOuterFade & resetBody (WebGPU uniform + WebGL2 opacity)
const gpuMesh = { isMesh: true, visible: true, userData: { jotsAtmo: true, outerFadeU: { value: 1 } }, material: {} };
const glMesh  = { isMesh: true, visible: true, userData: { jotsAtmo: true }, material: { opacity: 0.25 } };
const body = { mesh: { traverse(fn) { fn(gpuMesh); fn(glMesh); } } };

S.applyOuterFade(body, 0.4);
near(gpuMesh.userData.outerFadeU.value, 0.4, 1e-9, 'WebGPU outerFadeU scaled');
near(glMesh.material.opacity, 0.1, 1e-9, 'WebGL2 material.opacity scaled');
ok(gpuMesh.visible && glMesh.visible, 'visible at 0.4');

S.applyOuterFade(body, 0.001);
ok(!gpuMesh.visible && !glMesh.visible, 'hidden below cutoff');

S.resetBody(body);
near(gpuMesh.userData.outerFadeU.value, 1.0, 1e-9, 'WebGPU restored on reset');
near(glMesh.material.opacity, 0.25, 1e-9, 'WebGL2 restored on reset');
ok(gpuMesh.visible && glMesh.visible, 'visible restored on reset');

// 3. nearClip continuity across space <-> sky boundary (fc -> 0)
const nSky = S.nearClip(false, 0.02, 2000, 1);
const nSpaceAtSwitch = S.nearClip(true, 0.02, 2000, 1);
near(nSpaceAtSwitch, nSky, 1e-6, 'nearClip continuous at space<->sky switch');
ok(S.nearClip(true, 1.0, 20000, 1) >= 19.9, 'nearClip opens in deep space');

console.log(`space-handoff-unit: ${checks} checks OK`);

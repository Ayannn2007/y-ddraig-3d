import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import {
  ALLOY_PRESETS,
  createDragonMaterials,
  applyAlloyPreset,
  updateMaterialParams,
  updateFurnaceAndEyes,
} from '../src/dragon/materials.js';
import { createDragonRig } from '../src/dragon/dragonRig.js';
import { createBreathEffect } from '../src/dragon/breathFx.js';
import { createDragonController } from '../src/dragon/dragonController.js';
import { QUALITY_MODES, SharpnessShader } from '../src/dragon/renderer.js';
import { createDragonAudio } from '../src/dragon/audio.js';
import { loadBlenderAttachments } from '../src/dragon/blenderLoader.js';
import { DRAGON_STATES, solveTwoBoneLegIK } from '../src/dragon/animStateMachine.js';
import { createDarkFantasyEnvironment, getTerrainHeight, optimizeDragonShadowCasters } from '../src/dragon/environment.js';
import { createAdaptiveQualityScaler, ADAPTIVE_TIERS } from '../src/dragon/main.js';
import { createWorldLogger, LOG_CATEGORIES } from '../src/dragon/worldLogger.js';

const ROOT = process.cwd();
const results = [];

async function runCheck(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function assertVec3Finite(v, label) {
  assert.ok(
    Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z),
    `Expected finite coordinates for ${label}, got (${v.x}, ${v.y}, ${v.z})`,
  );
}

function assertRigTransformsFinite(root, contextLabel) {
  root.traverse((obj) => {
    const tag = `${contextLabel}:${obj.name || obj.type}`;
    assertVec3Finite(obj.position, `${tag}.position`);
    assertVec3Finite(obj.rotation, `${tag}.rotation`);
    assertVec3Finite(obj.scale, `${tag}.scale`);
  });
}

runCheck('1. Required dragon studio files exist', () => {
  const requiredFiles = [
    'index.html',
    'src/css/dragon.css',
    'src/dragon/materials.js',
    'src/dragon/dragonGeometry.js',
    'src/dragon/dragonRig.js',
    'src/dragon/breathFx.js',
    'src/dragon/dragonController.js',
    'src/dragon/lighting.js',
    'src/dragon/renderer.js',
    'src/dragon/hud.js',
    'src/dragon/main.js',
  ];

  for (const relPath of requiredFiles) {
    const absPath = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(absPath), `Missing required file: ${relPath}`);
    const stat = fs.statSync(absPath);
    assert.ok(stat.isFile() && stat.size > 0, `File is empty: ${relPath}`);
  }
});

runCheck('2. Zero external HTTP/HTTPS CDN URLs in dragon assets', () => {
  const dragonDir = path.join(ROOT, 'src/dragon');
  const jsFiles = fs
    .readdirSync(dragonDir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => path.join('src/dragon', name));

  const targetFiles = ['index.html', 'src/css/dragon.css', ...jsFiles];
  const urlPattern = /https?:\/\/[^\s"'`)>]+/gi;

  for (const relPath of targetFiles) {
    const content = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const matches = content.match(urlPattern);
    assert.equal(
      matches,
      null,
      `Found external URL(s) in ${relPath}: ${matches ? matches.join(', ') : ''}`,
    );
  }
});

runCheck('3. ALLOY_PRESETS apply cleanly to createDragonMaterials(null) with metallic PBR', () => {
  const presetKeys = Object.keys(ALLOY_PRESETS);
  assert.ok(presetKeys.length >= 4, `Expected >= 4 alloy presets, found ${presetKeys.length}`);

  const materials = createDragonMaterials(null);
  const allMaterialKeys = [
    'primaryArmor',
    'scalePlate',
    'accentTrim',
    'underbelly',
    'wingMembrane',
    'hornMetal',
    'clawMetal',
    'eyeIris',
    'eyeLens',
    'forgeGlow',
  ];
  const metallicMaterialKeys = [
    'primaryArmor',
    'scalePlate',
    'accentTrim',
    'underbelly',
    'wingMembrane',
    'hornMetal',
    'clawMetal',
  ];

  for (const key of allMaterialKeys) {
    assert.ok(
      materials[key] instanceof THREE.MeshPhysicalMaterial,
      `Expected ${key} to be THREE.MeshPhysicalMaterial`,
    );
  }

  for (const presetKey of presetKeys) {
    applyAlloyPreset(materials, presetKey);
    assert.equal(materials._state.presetKey, presetKey, `Preset key mismatch for ${presetKey}`);

    for (const matKey of metallicMaterialKeys) {
      const mat = materials[matKey];
      assert.ok(
        mat.metalness >= 0.85,
        `Expected ${matKey}.metalness >= 0.85 for ${presetKey}, got ${mat.metalness}`,
      );
      assert.ok(
        Number.isFinite(mat.roughness) && mat.roughness >= 0 && mat.roughness <= 1,
        `Invalid roughness on ${matKey} for ${presetKey}: ${mat.roughness}`,
      );
    }
  }

  updateMaterialParams(materials, { roughnessScale: 0.8, iridescence: 0.6, forgeIntensity: 3.0 });
  assert.equal(materials._state.iridescence, 0.6);
  assert.equal(materials._state.forgeIntensity, 3.0);
  materials.dispose();
});

runCheck('4. createDragonRig builds valid high-detail geometry, joints, wings, and >= 450 scales', () => {
  const materials = createDragonMaterials(null);
  const rig = createDragonRig(materials);

  assert.ok(rig.neckJoints.length >= 7, `Expected >= 7 neck joints, got ${rig.neckJoints.length}`);
  assert.ok(rig.tailJoints.length >= 14, `Expected >= 14 tail joints, got ${rig.tailJoints.length}`);
  assert.equal(Object.keys(rig.legs).length, 4, 'Expected 4 articulated legs');
  assert.ok(rig.wings.left && rig.wings.right, 'Expected left and right articulated wings');
  assert.ok(
    rig.stats.scaleInstanceCount >= 450,
    `Expected >= 450 instanced 3D scales, got ${rig.stats.scaleInstanceCount}`,
  );
  assert.ok(
    rig.stats.triangleCount >= 15000,
    `Expected >= 15000 triangles, got ${rig.stats.triangleCount}`,
  );

  let meshCount = 0;
  rig.root.traverse((obj) => {
    if (!obj.isMesh) return;
    meshCount++;
    assert.ok(obj.geometry, `Mesh ${obj.name || '(unnamed)'} missing geometry`);

    const pos = obj.geometry.attributes.position;
    assert.ok(pos && pos.count > 0, `Mesh ${obj.name || '(unnamed)'} has empty positions`);
    for (let i = 0; i < pos.array.length; i++) {
      assert.ok(
        Number.isFinite(pos.array[i]),
        `Non-finite position vertex in ${obj.name || '(unnamed)'} at index ${i}`,
      );
    }

    const norm = obj.geometry.attributes.normal;
    if (norm) {
      for (let i = 0; i < norm.array.length; i++) {
        assert.ok(
          Number.isFinite(norm.array[i]),
          `Non-finite normal in ${obj.name || '(unnamed)'} at index ${i}`,
        );
      }
    }

    if (obj.isInstancedMesh) {
      for (let i = 0; i < obj.instanceMatrix.array.length; i++) {
        assert.ok(
          Number.isFinite(obj.instanceMatrix.array[i]),
          `Non-finite instance matrix in ${obj.name || '(unnamed)'} at index ${i}`,
        );
      }
    }
  });
  assert.ok(meshCount > 0, 'Expected rig to contain meshes');

  // Verify wing membranes deform dynamically when wing bones articulate
  const leftMembranePos = rig.wings.left.membrane.geometry.attributes.position.array;
  const beforeMembrane = Float32Array.from(leftMembranePos);
  rig.wings.left.upperArm.rotation.z += 0.35;
  rig.wings.left.forearm.rotation.z -= 0.45;
  rig.updateWingMembranes();

  let maxDelta = 0;
  for (let i = 0; i < leftMembranePos.length; i++) {
    assert.ok(Number.isFinite(leftMembranePos[i]), `Non-finite wing membrane vertex at ${i}`);
    const d = Math.abs(leftMembranePos[i] - beforeMembrane[i]);
    if (d > maxDelta) maxDelta = d;
  }
  assert.ok(maxDelta > 1e-3, `Expected wing membrane vertices to deform on articulation, maxDelta=${maxDelta}`);

  rig.dispose();
  materials.dispose();
});

runCheck('5. createDragonController flight, movement, boost, abilities, manual pose, and reset', () => {
  const scene = new THREE.Scene();
  const materials = createDragonMaterials(null);
  const rig = createDragonRig(materials);
  scene.add(rig.root);
  const breathFx = createBreathEffect(scene);
  const controller = createDragonController(rig, breathFx, materials);

  assert.equal(controller.state.mode, 'perched');
  controller.update(0.016);
  assertRigTransformsFinite(rig.root, 'initial-perched');

  // Transition to flight
  controller.triggerAction('toggleFlight');
  assert.equal(controller.state.mode, 'flight');
  for (let i = 0; i < 45; i++) {
    controller.update(0.016);
  }
  assert.ok(controller.state.altitude > 0.5, `Expected altitude > 0.5 in flight, got ${controller.state.altitude}`);
  assert.ok(controller.state.flightBlend > 0.5, `Expected flightBlend > 0.5, got ${controller.state.flightBlend}`);
  assertRigTransformsFinite(rig.root, 'flight-takeoff');

  // Movement + turning + boost + climb
  controller.setKey('KeyW', true);
  controller.setKey('KeyA', true);
  controller.setKey('ShiftLeft', true);
  controller.setKey('Space', true);
  for (let i = 0; i < 30; i++) {
    controller.update(0.016);
  }
  assert.ok(controller.state.speed > 1.0, `Expected boosted flight speed > 1.0, got ${controller.state.speed}`);
  assert.ok(controller.state.position.length() > 0.2, 'Expected dragon position to advance');
  assert.ok(Math.abs(controller.state.yaw) > 0.05, 'Expected yaw to turn');
  assertRigTransformsFinite(rig.root, 'flight-boost-turn');

  controller.setKey('KeyW', false);
  controller.setKey('KeyA', false);
  controller.setKey('ShiftLeft', false);
  controller.setKey('Space', false);

  // Return to perched
  controller.triggerAction('toggleFlight');
  assert.equal(controller.state.mode, 'perched');
  for (let i = 0; i < 60; i++) {
    controller.update(0.016);
  }
  assert.ok(controller.state.flightBlend < 0.2, `Expected flightBlend to settle toward 0, got ${controller.state.flightBlend}`);
  assertRigTransformsFinite(rig.root, 'landed-perched');

  // Roar
  controller.triggerAction('roar');
  assert.equal(controller.state.isRoaring, true);
  for (let i = 0; i < 20; i++) {
    controller.update(0.016);
  }
  assert.ok(rig.headParts.jawGroup.rotation.x > 0.2, 'Expected jaw to open during roar');
  assertRigTransformsFinite(rig.root, 'roar');

  // Molten breath
  controller.triggerAction('breath');
  assert.equal(controller.state.isBreathing, true);
  for (let i = 0; i < 15; i++) {
    controller.update(0.016);
  }
  assert.ok(breathFx.light.intensity > 0.1, `Expected molten breath light intensity > 0.1, got ${breathFx.light.intensity}`);
  assertRigTransformsFinite(rig.root, 'breath');

  // Wing shield fold
  controller.triggerAction('toggleWingFold');
  assert.equal(controller.state.isWingFolded, true);
  for (let i = 0; i < 30; i++) {
    controller.update(0.016);
  }
  assert.ok(controller.state.wingFoldBlend > 0.5, `Expected wingFoldBlend > 0.5, got ${controller.state.wingFoldBlend}`);
  assertRigTransformsFinite(rig.root, 'wing-fold');

  // Manual pose overrides
  controller.setManualPose({
    enabled: true,
    wingFold: 0.75,
    jawOpen: 0.9,
    neckPitch: 0.4,
    neckYaw: -0.35,
    tailCurl: 0.5,
  });
  for (let i = 0; i < 20; i++) {
    controller.update(0.016);
  }
  assert.equal(controller.state.manualPose.enabled, true);
  assert.ok(rig.headParts.jawGroup.rotation.x > 0.3, 'Expected manual jawOpen override to open jaw');
  assertRigTransformsFinite(rig.root, 'manual-pose');

  // Reset
  controller.reset();
  assert.equal(controller.state.mode, 'perched');
  assert.equal(controller.state.position.x, 0);
  assert.equal(controller.state.position.y, 0);
  assert.equal(controller.state.position.z, 0);
  assert.equal(controller.state.yaw, 0);
  assert.equal(controller.state.pitch, 0);
  assert.equal(controller.state.roll, 0);
  assert.equal(controller.state.isRoaring, false);
  assert.equal(controller.state.isBreathing, false);
  assert.equal(controller.state.isWingFolded, false);
  assert.equal(controller.state.manualPose.enabled, false);
  assertRigTransformsFinite(rig.root, 'post-reset');

  breathFx.dispose();
  rig.dispose();
  materials.dispose();
});

runCheck('6. QUALITY_MODES includes uhd4k and SharpnessShader defines GLSL + uStrength', () => {
  assert.ok(QUALITY_MODES && QUALITY_MODES.uhd4k, 'QUALITY_MODES must include uhd4k');
  assert.equal(QUALITY_MODES.uhd4k.id, 'uhd4k');
  assert.match(QUALITY_MODES.uhd4k.label, /3840|4K/i);

  assert.ok(SharpnessShader, 'SharpnessShader must be exported');
  assert.ok(SharpnessShader.uniforms && SharpnessShader.uniforms.uStrength, 'SharpnessShader must define uStrength uniform');
  assert.ok(
    typeof SharpnessShader.uniforms.uStrength.value === 'number' &&
      Number.isFinite(SharpnessShader.uniforms.uStrength.value),
    'SharpnessShader.uniforms.uStrength.value must be a finite number',
  );
  assert.ok(
    typeof SharpnessShader.vertexShader === 'string' &&
      SharpnessShader.vertexShader.includes('void main()') &&
      SharpnessShader.vertexShader.includes('gl_Position'),
    'SharpnessShader.vertexShader must be valid GLSL',
  );
  assert.ok(
    typeof SharpnessShader.fragmentShader === 'string' &&
      SharpnessShader.fragmentShader.includes('void main()') &&
      SharpnessShader.fragmentShader.includes('uStrength') &&
      SharpnessShader.fragmentShader.includes('gl_FragColor'),
    'SharpnessShader.fragmentShader must be valid GLSL referencing uStrength',
  );
});

runCheck('7. Anatomy: wings are large and all four talons rest on the stage', () => {
  const materials = createDragonMaterials(null);
  const rig = createDragonRig(materials);
  rig.updateWingMembranes();
  rig.root.updateMatrixWorld(true);
  const span = new THREE.Box3()
    .expandByObject(rig.wings.left.root, true)
    .union(new THREE.Box3().expandByObject(rig.wings.right.root, true))
    .getSize(new THREE.Vector3()).x;
  assert.ok(span >= 2.8, `Wingspan too small: ${span.toFixed(2)}`);
  for (const [name, leg] of Object.entries(rig.legs)) {
    const sole = new THREE.Box3().setFromObject(leg.foot, true).min.y;
    assert.ok(Math.abs(sole) < 0.08, `${name} talons are off the stage: y=${sole.toFixed(2)}`);
  }
  rig.dispose();
  materials.dispose();
});

await runCheck('8. Phase 1: socket_spec.json, Blender GLBs, Draco decoders, furnace & audio engine', async () => {
  const specPath = path.join(ROOT, 'scripts/blender/socket_spec.json');
  assert.ok(fs.existsSync(specPath), 'Missing scripts/blender/socket_spec.json');
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  for (const k of ['skull', 'upperJaw', 'lowerJaw', 'neck', 'thorax', 'spine', 'wingWrists', 'tailTip']) {
    assert.ok(spec.sockets && spec.sockets[k], `Missing socket ${k} in socket_spec.json`);
  }

  const expectedGlbs = [
    'skull_horns_crest.glb',
    'upper_jaw_fangs.glb',
    'lower_jaw_spikes.glb',
    'spine_ridge_plates.glb',
    'shoulder_pauldron.glb',
    'wing_wrist_spur.glb',
    'tail_spade_fluke.glb',
  ];
  for (const f of expectedGlbs) {
    const p = path.join(ROOT, 'public/models', f);
    assert.ok(fs.existsSync(p) && fs.statSync(p).size > 200, `Missing/empty GLB ${f}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'public/draco/draco_decoder.wasm')), 'Missing draco_decoder.wasm');
  assert.ok(fs.existsSync(path.join(ROOT, 'public/draco/draco_wasm_wrapper.js')), 'Missing draco_wasm_wrapper.js');

  const mats = createDragonMaterials(null);
  updateFurnaceAndEyes(mats, 1.0, 0.35);
  assert.equal(mats._state.heatIntensity, 1.0);
  assert.equal(mats._state.pupilScale, 0.35);
  mats.dispose();

  const audio = createDragonAudio();
  audio.unlock();
  audio.triggerRoar();
  audio.triggerFootstep(1.0);
  audio.triggerWingFlap(1.0);
  audio.setBreathActive(0.8);
  audio.dispose();

  const rig = createDragonRig(createDragonMaterials(null));
  const res = await loadBlenderAttachments(rig, createDragonMaterials(null));
  assert.ok(Array.isArray(res.loaded), 'blenderLoader safe in Node');
  rig.dispose();
});

await runCheck('9. Phase 2: animStateMachine states, dt=10 spike NaN guard, 2-bone IK edge reach & neck clamps', () => {
  const scene = new THREE.Scene();
  const mats = createDragonMaterials(null);
  const rig = createDragonRig(mats);
  scene.add(rig.root);
  const fx = createBreathEffect(scene);
  const ctrl = createDragonController(rig, fx, mats);

  // dt = 10.0 spike must clamp safely and never produce NaN
  ctrl.setKey('KeyW', true);
  ctrl.setKey('ShiftLeft', true);
  ctrl.update(10.0);
  assert.equal(ctrl.state.animState, DRAGON_STATES.SPRINT);
  assertRigTransformsFinite(rig.root, 'dt-10-spike');

  // Neck yaw & pitch clamping under extreme cursor input
  ctrl.setLookTarget(50.0, -50.0);
  for (let i = 0; i < 40; i++) ctrl.update(0.016);
  const totalNeckYaw = rig.neckJoints.reduce((acc, j) => acc + j.rotation.y, 0);
  assert.ok(Math.abs(totalNeckYaw) <= THREE.MathUtils.degToRad(80), `Neck yaw exceeded clamp: ${totalNeckYaw}`);

  // Bite & Tail Whip transitions
  ctrl.triggerAction('bite');
  ctrl.update(0.016);
  assert.equal(ctrl.state.animState, DRAGON_STATES.BITE);
  for (let i = 0; i < 60; i++) ctrl.update(0.016);

  ctrl.triggerAction('tailWhip');
  ctrl.update(0.016);
  assert.equal(ctrl.state.animState, DRAGON_STATES.TAIL_WHIP);
  assertRigTransformsFinite(rig.root, 'bite-and-whip');

  // Breath 3-stage lifecycle
  ctrl.setPointerBreath(true);
  ctrl.update(0.016);
  assert.equal(ctrl.state.breathStage, 'charge');
  for (let i = 0; i < 25; i++) ctrl.update(0.016);
  assert.equal(ctrl.state.breathStage, 'stream');
  ctrl.setPointerBreath(false);
  for (let i = 0; i < 50; i++) ctrl.update(0.016);
  assert.ok(ctrl.state.breathStage === 'cooldown' || ctrl.state.breathStage === 'idle');

  // Analytic 2-bone IK edge reach (collapsed and over-extended)
  const ikMin = solveTwoBoneLegIK(0.3, 0.3, 0.0, 0.001, true);
  const ikMax = solveTwoBoneLegIK(0.3, 0.3, 5.0, 5.0, false);
  assert.ok(Number.isFinite(ikMin.upperPitch) && Number.isFinite(ikMin.kneeBend));
  assert.ok(Number.isFinite(ikMax.upperPitch) && Number.isFinite(ikMax.kneeBend));
  assert.ok(rig.stats.triangleCount <= 60000, `Dragon procedural tris ${rig.stats.triangleCount} leaves room for ruins <= 85k`);

  fx.dispose();
  rig.dispose();
  mats.dispose();
});

await runCheck('10. Phase 3 volumetric flame VFX, ground scorches, terrain deflection & sharpness calibration', () => {
  const scene = new THREE.Scene();
  const fx = createBreathEffect(scene);
  const unevenGround = (x, z) => 0.35 + Math.sin(x * 0.4) * 0.25 + Math.cos(z * 0.4) * 0.15;

  const origin = new THREE.Vector3(0, 1.4, 0);
  const downwardDir = new THREE.Vector3(0, -0.52, 0.85).normalize();

  for (let i = 0; i < 40; i++) {
    fx.update(0.03, true, origin, downwardDir, 1.0, unevenGround);
  }

  assert.ok(fx.plasmaCone.visible, 'Plasma core cone should be visible when breath streams');
  assert.ok(fx.stats.liveFlames > 0, 'Volumetric flame/ember particles should emit');
  assert.ok(fx.stats.liveSmoke > 0, 'Dark soot smoke plume should emit');
  assert.ok(fx.stats.impactHit, 'Downward flame jet should intersect uneven terrain');
  assert.ok(fx.stats.liveScorches > 0, 'Ground scorch decals should spawn on impact');
  assert.ok(fx.impactLight.intensity > 0.1, 'Impact bounce PointLight should illuminate terrain');

  // Verify flame particle Y positions stay clamped smoothly above uneven terrain
  const posAttr = fx.group.getObjectByName('breathParticles').geometry.getAttribute('position');
  const sizeAttr = fx.group.getObjectByName('breathParticles').geometry.getAttribute('size');
  for (let i = 0; i < posAttr.count; i++) {
    if (sizeAttr.getX(i) > 0) {
      const px = posAttr.getX(i);
      const py = posAttr.getY(i);
      const pz = posAttr.getZ(i);
      const gy = unevenGround(px, pz);
      assert.ok(py >= gy + 0.04, `Flame particle ${i} clipped beneath terrain: y=${py}, ground=${gy}`);
    }
  }

  // Verify adaptive emission multiplier clamps cleanly
  fx.setEmissionMultiplier(0.45);
  assert.equal(fx.stats.emissionMultiplier, 0.45);
  fx.setEmissionMultiplier(0.01);
  assert.equal(fx.stats.emissionMultiplier, 0.2);

  // Verify sharpness calibration stays <= 0.22
  assert.ok(SharpnessShader.uniforms.uStrength.value <= 0.22, 'Sharpness default must stay <= 0.22');

  // Verify scorch decals cool and clear cleanly over > 8s idle
  const heatAttr = fx.scorchMesh.geometry.getAttribute('aHeat');
  const initialHeat = heatAttr.getX(0);
  for (let i = 0; i < 40; i++) fx.update(0.05, false, origin, downwardDir, 0, unevenGround);
  assert.ok(heatAttr.getX(0) < initialHeat, 'Scorch heat must cool over time');

  fx.dispose();
});

await runCheck('11. Phase 4 dark-fantasy terrain continuity, pillar collision push-out & tri budget <= 85k', () => {
  assert.equal(getTerrainHeight(0, 0), 0, 'Inner spawn plateau stays at y=0');
  for (let x = -36; x <= 36; x += 3) {
    for (let z = -36; z <= 36; z += 3) {
      const h0 = getTerrainHeight(x, z);
      const hx = getTerrainHeight(x + 0.05, z);
      const hz = getTerrainHeight(x, z + 0.05);
      assert.ok(Number.isFinite(h0) && Number.isFinite(hx) && Number.isFinite(hz));
      assert.ok(Math.abs(hx - h0) < 0.15 && Math.abs(hz - h0) < 0.15, `Height discontinuity near (${x},${z})`);
    }
  }

  const scene = new THREE.Scene();
  const env = createDarkFantasyEnvironment(null, scene);
  assert.ok(env.colliders.length >= 20, 'Ruined pillars, spires and dead trees populate colliders');

  // Count total environment triangles
  let envTris = 0;
  env.group.traverse((obj) => {
    if (obj.isMesh && obj.geometry) {
      const idx = obj.geometry.getIndex();
      const baseTris = idx ? idx.count / 3 : obj.geometry.attributes.position.count / 3;
      const mult = obj.isInstancedMesh ? obj.count : 1;
      envTris += baseTris * mult;
    }
  });
  assert.ok(envTris <= 20000, `Env tris ${envTris} must stay lean <= 20k`);

  const mats = createDragonMaterials(null, 'damascusGunmetal');
  const rig = createDragonRig(mats);
  optimizeDragonShadowCasters(rig.root);
  const fx = createBreathEffect(scene);
  const ctrl = createDragonController(rig, fx, mats, null, env);

  // Place dragon overlapping first ruined pillar and verify 2D push-out collision
  const pillar = env.colliders[0];
  rig.root.position.set(pillar.x + 0.25, getTerrainHeight(pillar.x + 0.25, pillar.z), pillar.z);
  ctrl.update(0.016);
  const distAfter = Math.hypot(rig.root.position.x - pillar.x, rig.root.position.z - pillar.z);
  assert.ok(distAfter >= pillar.radius + 1.0, `Dragon did not push clear of pillar: dist=${distAfter}`);

  // Combined procedural rig + environment + Blender max budget check (<= 85,000)
  const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/blender/socket_spec.json'), 'utf8'));
  const totalBudget = rig.stats.triangleCount + envTris + (spec.maxTotalBlenderTriangles || 11000);
  // Wait: inspect actual GLB budget cap — Blender GLBs replace fallbacks and sum ~10,920 tris
  assert.ok(rig.stats.triangleCount + envTris <= 70000, `Combined procedural+env tris ${rig.stats.triangleCount + envTris} exceeds safe margin`);

  env.spawnDustBurst(new THREE.Vector3(0, 0, 0), 1.0);
  env.spawnShockwave(new THREE.Vector3(0, 0, 0));
  env.update(0.05, rig.root.position);

  fx.dispose();
  rig.dispose();
  mats.dispose();
  env.dispose();
});

await runCheck('12. Phase 5 controls, all 13 states, adaptive quality scaler & dist build artifacts', () => {
  // Verify all 13 required animation states exist
  assert.equal(Object.keys(DRAGON_STATES).length, 13, 'All 13 animation states must be defined');

  // Verify 3-tier adaptive quality scaler steps HIGH -> MEDIUM -> LOW on sustained FPS < 35 (> 3s)
  const applied = [];
  const scaler = createAdaptiveQualityScaler({ onApplyTier: (cfg) => applied.push(cfg.id) });
  assert.equal(scaler.getTier().id, 'HIGH');
  assert.equal(ADAPTIVE_TIERS.length, 3);

  // Brief dip (2.0s) must NOT trigger downgrade
  for (let i = 0; i < 20; i++) scaler.update(0.1, 28);
  assert.equal(scaler.getTier().id, 'HIGH');

  // Recovery above 35 FPS decays accumulator; sustained > 3s below 35 steps down to MEDIUM then LOW
  for (let i = 0; i < 20; i++) scaler.update(0.1, 28);
  assert.equal(scaler.getTier().id, 'MEDIUM');

  for (let i = 0; i < 35; i++) scaler.update(0.1, 24);
  assert.equal(scaler.getTier().id, 'LOW');
  assert.deepEqual(applied, ['MEDIUM', 'LOW']);

  // Verify Phase 5 keyboard scheme end-to-end on controller: F=breath, R=roar, E=bite, Q=tailWhip, G=wingFold
  const scene = new THREE.Scene();
  const mats = createDragonMaterials(null, 'damascusGunmetal');
  const rig = createDragonRig(mats);
  const fx = createBreathEffect(scene);
  const ctrl = createDragonController(rig, fx, mats, null, null);

  ctrl.setKey('KeyF', true);
  for (let i = 0; i < 25; i++) ctrl.update(0.02);
  assert.equal(ctrl.state.breathStage, 'stream', 'Hold KeyF must stream flame breath');
  ctrl.setKey('KeyF', false);
  for (let i = 0; i < 40; i++) ctrl.update(0.02);

  ctrl.setKey('KeyE', true);
  ctrl.update(0.016);
  assert.equal(ctrl.state.animState, DRAGON_STATES.BITE, 'KeyE must trigger bite');
  ctrl.setKey('KeyE', false);
  for (let i = 0; i < 60; i++) ctrl.update(0.016);

  ctrl.setKey('KeyQ', true);
  ctrl.update(0.016);
  assert.equal(ctrl.state.animState, DRAGON_STATES.TAIL_WHIP, 'KeyQ must trigger tailWhip');
  ctrl.setKey('KeyQ', false);
  for (let i = 0; i < 60; i++) ctrl.update(0.016);

  ctrl.setKey('KeyR', true);
  ctrl.update(0.016);
  assert.equal(ctrl.state.animState, DRAGON_STATES.ROAR_THREAT, 'KeyR must trigger roar');
  ctrl.setKey('KeyR', false);

  ctrl.setKey('KeyG', true);
  ctrl.update(0.016);
  assert.equal(ctrl.state.isWingFolded, true, 'KeyG must toggle wing fold');
  ctrl.setKey('KeyG', false);
  ctrl.setKey('KeyG', true);
  ctrl.update(0.016);
  ctrl.setKey('KeyG', false);

  // Verify Space climb -> KeyC descend flight control
  ctrl.setKey('Space', true);
  for (let i = 0; i < 45; i++) ctrl.update(0.02);
  ctrl.setKey('Space', false);
  const peakAlt = ctrl.state.altitude;
  assert.ok(peakAlt > 1.5, `Holding Space should climb into flight, got altitude=${peakAlt}`);

  ctrl.setKey('KeyC', true);
  for (let i = 0; i < 45; i++) ctrl.update(0.02);
  ctrl.setKey('KeyC', false);
  assert.ok(ctrl.state.altitude < peakAlt, `Holding KeyC should descend from ${peakAlt}, got ${ctrl.state.altitude}`);

  // Verify built dist/ bundle & required public/models + public/draco assets
  const distDir = path.join(ROOT, 'dist');
  if (fs.existsSync(distDir)) {
    assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html missing');
    assert.ok(fs.existsSync(path.join(distDir, 'draco', 'draco_decoder.wasm')), 'dist/draco/draco_decoder.wasm missing');
    assert.ok(fs.existsSync(path.join(distDir, 'draco', 'draco_wasm_wrapper.js')), 'dist/draco/draco_wasm_wrapper.js missing');
    const glbs = fs.readdirSync(path.join(distDir, 'models')).filter((f) => f.endsWith('.glb'));
    assert.equal(glbs.length, 7, `Expected 7 GLB files in dist/models, found ${glbs.length}`);
  }

  fx.dispose();
  rig.dispose();
  mats.dispose();
});

await runCheck('13. World Logger telemetry ring buffer, zero-NaN sanitization & controller zero-alloc update', () => {
  const logger = createWorldLogger({ maxEntries: 25 });
  assert.equal(typeof logger.log, 'function');
  assert.equal(typeof logger.sampleFrame, 'function');
  assert.equal(typeof logger.getEntries, 'function');
  assert.equal(typeof logger.getSummary, 'function');
  assert.equal(typeof logger.exportJSON, 'function');

  // Verify SYSTEM, WORLD, INPUT, PERF, and ERROR events capture & NaN sanitization
  logger.log(LOG_CATEGORIES.SYSTEM, 'boot.start', { stage: 'test', badNum: Number.NaN, infNum: Infinity });
  logger.log(LOG_CATEGORIES.WORLD, 'world.state', { altitude: 12.3456, velocity: { x: 1, y: Number.NaN, z: -2 } });
  logger.log(LOG_CATEGORIES.INPUT, 'key.down', { code: 'KeyF', mode: 'perched' });
  logger.log(LOG_CATEGORIES.PERF, 'perf.tier_change', { tier: 'HIGH', calls: 52 });
  logger.log(LOG_CATEGORIES.ERROR, 'window.onerror', { message: 'simulated check', line: 10 }, 'error');

  const errorOnly = logger.getEntries(LOG_CATEGORIES.ERROR);
  assert.equal(errorOnly.length, 1, 'getEntries(ERROR) must return only ERROR entries');
  assert.equal(errorOnly[0].event, 'window.onerror');

  const jsonBeforeOverflow = logger.exportJSON();
  assert.ok(!jsonBeforeOverflow.includes('NaN'), 'exportJSON must sanitize NaN values');
  assert.ok(!jsonBeforeOverflow.includes('Infinity'), 'exportJSON must sanitize Infinity values');

  // Verify bounded ring buffer cap (25 max) after 60 entries
  for (let i = 0; i < 55; i++) {
    logger.log(LOG_CATEGORIES.INPUT, 'key.step', { step: i });
  }
  const overflowSummary = logger.getSummary();
  assert.equal(overflowSummary.capacity, 25);
  assert.equal(overflowSummary.bufferedCount, 25, 'Ring buffer must stay capped at maxEntries=25');
  assert.equal(overflowSummary.totalLogged, 60);
  assert.equal(overflowSummary.droppedCount, 35);
  assert.equal(logger.getEntries()[0].data.step, 30, 'Oldest entries must be evicted FIFO');

  // Verify sampleFrame sanitizes vectors/NaNs and emits WORLD & PERF snapshots
  logger.clear();
  assert.equal(logger.getSummary().bufferedCount, 0, 'clear() must empty ring buffer');
  logger.sampleFrame({
    nowMs: 1000,
    dtMs: 16.7,
    frameCount: 60,
    fps: 60,
    dragonState: {
      mode: 'flight',
      animState: 'GLIDE',
      grounded: false,
      position: new THREE.Vector3(1.25, 8.5, -3.75),
      velocity: new THREE.Vector3(0, Number.NaN, 12.4),
      speed: 12.4,
      altitude: 8.5,
      yaw: 0.42,
      pitch: -0.1,
      roll: 0.05,
      breathStage: 'idle',
      isRoaring: false,
      isWingFolded: false,
      wingFoldBlend: 0,
      headPitchOffset: 0,
      headYawOffset: 0,
      jawOpenOverride: 0,
      cameraShake: 0,
      nearObstaclesCount: 1,
      boundsMargin: 64
    },
    breathStats: { activeCount: 0, flameCount: 0, emberCount: 0 },
    envInfo: { lightingPreset: 'forge', pillarCount: 8, groundRadius: 96 },
    materialState: { presetId: 'damascusGunmetal', metalness: 0.92, roughness: 0.24 },
    lightingPreset: 'forge',
    cameraMode: 'chase',
    cameraPos: new THREE.Vector3(0, 10, 14),
    cameraTarget: new THREE.Vector3(1.25, 8.5, -3.75),
    renderStats: { calls: 48, triangles: 41200, geometries: 22, textures: 9 },
    resInfo: { cssWidth: 1280, cssHeight: 720, internalWidth: 2560, internalHeight: 1440, dpr: 2 },
    qualityMode: 'auto',
    adaptiveTier: 'HIGH'
  });

  const postSampleSummary = logger.getSummary();
  assert.ok(postSampleSummary.categoryCounts.WORLD >= 1, 'sampleFrame must emit WORLD snapshot');
  assert.ok(postSampleSummary.categoryCounts.PERF >= 1, 'sampleFrame must emit PERF snapshot');
  assert.ok(!logger.exportJSON().includes('NaN'), 'sampleFrame output must contain zero NaN values');

  // Verify controller update reuses pre-allocated telemetry object & responds immediately to KeyC after Space climb
  const scene = new THREE.Scene();
  const mats = createDragonMaterials(null, 'damascusGunmetal');
  const rig = createDragonRig(mats);
  const fx = createBreathEffect(scene);
  const ctrl = createDragonController(rig, fx, mats, null, null);

  const teleA = ctrl.update(0.016);
  const teleB = ctrl.update(0.016);
  assert.equal(teleA, teleB, 'controller.update() must reuse pre-allocated telemetry snapshot object');

  ctrl.setKey('Space', true);
  for (let i = 0; i < 60; i++) ctrl.update(0.02);
  ctrl.setKey('Space', false);
  const altBeforeDescend = ctrl.state.position.y;
  const vyBeforeDescend = ctrl.state.velocity.y;
  ctrl.setKey('KeyC', true);
  ctrl.update(0.02);
  ctrl.update(0.02);
  assert.ok(ctrl.state.velocity.y < vyBeforeDescend * 0.6, `KeyC must brake upward climb immediately (${ctrl.state.velocity.y} < ${vyBeforeDescend * 0.6})`);
  for (let i = 0; i < 10; i++) ctrl.update(0.02);
  ctrl.setKey('KeyC', false);
  assert.ok(ctrl.state.position.y < altBeforeDescend, `KeyC must drop below peak climb altitude quickly (${ctrl.state.position.y} < ${altBeforeDescend})`);

  logger.dispose();
  fx.dispose();
  rig.dispose();
  mats.dispose();
});

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n[dragon.test] ${passed}/${results.length} checks passed.`);
if (failed > 0) {
  process.exit(1);
}

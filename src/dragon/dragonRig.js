import * as THREE from 'three';
import {
  createScaleGeometry,
  createSpikeGeometry,
  createRivetGeometry,
  createBeveledPlateGeometry,
  createArmoredLimbShellGeometry,
  createSculptedHeadParts,
  createTorsoGeometryParts,
  createWingMembraneGeometry,
  updateWingMembraneGeometry,
  createTalonFootParts,
  createTailBladeTip,
} from './dragonGeometry.js';

const TAU = Math.PI * 2;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function addMesh(parent, geom, mat, cast, receive) {
  const m = new THREE.Mesh(geom, mat);
  m.castShadow = cast !== false;
  m.receiveShadow = receive !== false;
  parent.add(m);
  return m;
}

function makeScaleRing(materials, scaleGeom, count, radius, length, zCenter) {
  const inst = new THREE.InstancedMesh(scaleGeom, materials.scalePlate, count);
  inst.name = 'scaleRing';
  inst.castShadow = true;
  inst.receiveShadow = true;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    const rr = radius * (0.91 + 0.09 * Math.sin(i * 1.7));
    _p.set(Math.cos(a) * rr, Math.sin(a) * rr, zCenter + ((i % 3) - 1) * length * 0.16);
    _e.set(Math.PI * 0.5, -a, 0);
    _q.setFromEuler(_e);
    const sc = 0.85 + 0.25 * (((i * 7) % 5) / 5);
    _s.set(sc, sc, sc);
    _m.compose(_p, _q, _s);
    inst.setMatrixAt(i, _m);
    const shade = 0.8 + ((i * 13) % 7) * 0.024;
    _c.setRGB(shade, shade, shade * 1.03);
    inst.setColorAt(i, _c);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  return inst;
}

function buildNeck(materials, scaleGeom) {
  const joints = [];
  const segLen = 0.105;
  let prev = null;
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const rBase = 0.09 - t * 0.032;
    const g = new THREE.Group();
    g.name = 'neckJoint' + i;

    const shell = createArmoredLimbShellGeometry(segLen, rBase, rBase * 0.88, 0.008, 'z', 1);
    addMesh(g, shell, materials.primaryArmor);

    const collar = new THREE.CylinderGeometry(rBase * 1.07, rBase * 1.04, 0.018, 12);
    collar.rotateX(Math.PI * 0.5);
    collar.translate(0, 0, segLen * 0.5);
    addMesh(g, collar, materials.accentTrim);

    const spike = addMesh(g, createSpikeGeometry(0.088 - t * 0.028, 0.02, 0.05), materials.hornMetal);
    spike.position.set(0, rBase * 0.94, segLen * 0.5);

    const scute = addMesh(
      g,
      createBeveledPlateGeometry(rBase * 1.18, 0.018, segLen * 0.82, 0.004, -0.004, 0.86),
      materials.underbelly,
    );
    scute.position.set(0, -rBase * 0.92, segLen * 0.5);

    for (const sx of [-1, 1]) {
      const rv = addMesh(g, createRivetGeometry(0.0095), materials.accentTrim);
      rv.position.set(sx * rBase * 0.98, 0, segLen * 0.5);
    }

    g.add(makeScaleRing(materials, scaleGeom, 28, rBase * 1.03, segLen, segLen * 0.5));
    g.rotation.x = -0.2 + t * 0.32;
    if (prev) {
      g.position.set(0, 0, segLen);
      prev.add(g);
    }
    joints.push(g);
    prev = g;
  }
  return { joints, segLen };
}

function buildTail(materials, scaleGeom) {
  const joints = [];
  const segLen = 0.1;
  let prev = null;
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const rBase = 0.074 * (1 - t * 0.72) + 0.012;
    const g = new THREE.Group();
    g.name = 'tailJoint' + i;

    const shell = createArmoredLimbShellGeometry(segLen, rBase, rBase * 0.85, 0.006, 'z', -1);
    shell.rotateY(Math.PI);
    addMesh(g, shell, materials.primaryArmor);

    const ring = new THREE.CylinderGeometry(rBase * 1.09, rBase * 1.06, 0.014, 12);
    ring.rotateX(Math.PI * 0.5);
    ring.translate(0, 0, -segLen * 0.5);
    addMesh(g, ring, materials.accentTrim);

    if (i < 11) {
      const spike = addMesh(g, createSpikeGeometry(0.072 * (1 - t * 0.6), 0.016, 0.04), materials.hornMetal);
      spike.position.set(0, rBase * 0.92, -segLen * 0.5);
    }

    g.add(makeScaleRing(materials, scaleGeom, 18, rBase * 1.04, segLen, -segLen * 0.5));
    g.rotation.x = 0.04 + t * 0.05;
    g.rotation.y = Math.sin(i * 0.6) * 0.04;
    if (prev) {
      g.position.set(0, 0, -segLen);
      prev.add(g);
    }
    joints.push(g);
    prev = g;
  }
  return { joints, segLen };
}

function boneSegment(parent, length, r0, r1, mat, side, ridgeHeight = 0.006) {
  const pivot = new THREE.Group();
  parent.add(pivot);
  const geom = createArmoredLimbShellGeometry(length, r0, r1, ridgeHeight, 'x', side);
  addMesh(pivot, geom, mat);
  const end = new THREE.Group();
  end.position.set(side * length, 0, 0);
  pivot.add(end);
  return { pivot, end };
}

function buildWing(materials, side, scaleGeom) {
  const root = new THREE.Group();
  root.name = side > 0 ? 'wingLeft' : 'wingRight';
  const shoulder = new THREE.Group();
  root.add(shoulder);

  // Spherical shoulder joint cap
  addMesh(shoulder, new THREE.SphereGeometry(0.054, 14, 10), materials.hornMetal);

  const upper = boneSegment(shoulder, 0.24, 0.052, 0.042, materials.primaryArmor, side, 0.009);
  const fore = boneSegment(upper.end, 0.27, 0.043, 0.034, materials.primaryArmor, side, 0.008);

  // Overlapping leading-edge metallic covert plates along upperArm and forearm
  const covertGeom = createBeveledPlateGeometry(0.048, 0.014, 0.042, 0.003, 0.004, 0.72);
  for (let i = 0; i < 4; i++) {
    const c = addMesh(upper.pivot, covertGeom, materials.scalePlate);
    c.position.set(side * (0.04 + i * 0.052), 0.032, 0.02);
    c.rotation.set(0.15, side * 0.2, -side * 0.12);
  }
  for (let i = 0; i < 5; i++) {
    const c = addMesh(fore.pivot, covertGeom, materials.scalePlate);
    c.position.set(side * (0.035 + i * 0.05), 0.028, 0.018);
    c.rotation.set(0.15, side * 0.2, -side * 0.12);
    c.scale.setScalar(0.86);
  }

  addMesh(upper.end, new THREE.SphereGeometry(0.045, 12, 10), materials.hornMetal);
  const elbowRing = addMesh(upper.end, new THREE.TorusGeometry(0.048, 0.009, 8, 16), materials.accentTrim);
  elbowRing.rotation.y = Math.PI * 0.5;

  const wrist = new THREE.Group();
  fore.end.add(wrist);
  addMesh(wrist, new THREE.SphereGeometry(0.038, 12, 10), materials.hornMetal);
  const wristRing = addMesh(wrist, new THREE.TorusGeometry(0.042, 0.0085, 8, 16), materials.accentTrim);
  wristRing.rotation.y = Math.PI * 0.5;

  const alula = addMesh(wrist, createSpikeGeometry(0.075, 0.014, 0.032), materials.clawMetal);
  alula.name = 'fallbackWristSpur';
  alula.position.set(side * 0.02, 0.02, 0.022);
  alula.rotation.z = -side * 0.5;

  const fingers = [];
  // Yaw per finger, rear-most first: updateWingMembraneGeometry stitches flank -> finger 0 -> ... -> finger 3.
  const fan = [-1.4, -1.0, -0.6, -0.15];
  const lift = [0.04, 0.1, 0.14, 0.16];
  const segLens = [0.48, 0.6, 0.7, 0.76];
  const knuckleGeom = new THREE.SphereGeometry(0.018, 8, 8);

  for (let i = 0; i < 4; i++) {
    const base = new THREE.Group();
    base.rotation.y = -side * fan[i];
    base.rotation.z = lift[i];
    wrist.add(base);
    const b1 = boneSegment(base, segLens[i] * 0.5, 0.03, 0.024, materials.primaryArmor, side, 0.004);
    addMesh(b1.end, knuckleGeom, materials.accentTrim);
    const b2 = boneSegment(b1.end, segLens[i] * 0.32, 0.024, 0.016, materials.primaryArmor, side, 0.003);
    const b3 = boneSegment(b2.end, segLens[i] * 0.22, 0.016, 0.005, materials.clawMetal, side, 0.002);
    fingers.push({ base, mid: b1.end, tip: b2.end, clawEnd: b3.end });
  }

  const membrane = new THREE.Mesh(createWingMembraneGeometry(14), materials.wingMembrane);
  membrane.name = 'wingMembrane';
  membrane.castShadow = true;
  membrane.receiveShadow = true;
  root.add(membrane);

  const flank = [
    new THREE.Vector3(side * 0.04, -0.02, 0.06),
    new THREE.Vector3(side * 0.02, -0.07, -0.24),
    new THREE.Vector3(side * 0.0, -0.11, -0.5),
  ];

  const limbScale = makeScaleRing(materials, scaleGeom, 12, 0.052, 0.14, 0);
  limbScale.rotation.y = Math.PI * 0.5;
  limbScale.position.set(side * 0.12, 0, 0);
  upper.pivot.add(limbScale);

  // Pre-allocated anchor chain buffers so updateWingMembranes creates zero per-frame garbage
  const fingerChains = fingers.map(() => [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ]);
  const allChains = [flank, ...fingerChains];

  return { side, root, shoulder, upperArm: upper.pivot, forearm: fore.pivot, wrist, fingers, membrane, flank, fingerChains, allChains };
}

function buildLeg(materials, side, front, scaleGeom) {
  const hip = new THREE.Group();
  hip.name = (front ? 'front' : 'back') + (side > 0 ? 'Left' : 'Right') + 'Leg';
  const upperLen = front ? 0.3 : 0.32;
  const lowerLen = 0.3;

  addMesh(hip, new THREE.SphereGeometry(0.064, 14, 10), materials.hornMetal);
  const upper = boneSegment(hip, upperLen, 0.062, 0.05, materials.primaryArmor, side, 0.009);
  // Mirrored by side: bones run along side*x, so an unsigned angle swings one side's legs upward.
  upper.pivot.rotation.z = side * (-Math.PI * 0.5 + 0.25);

  const knee = new THREE.Group();
  upper.end.add(knee);
  addMesh(knee, new THREE.SphereGeometry(0.052, 12, 10), materials.hornMetal);
  const kneeRing = addMesh(knee, new THREE.TorusGeometry(0.052, 0.01, 8, 16), materials.accentTrim);
  kneeRing.rotation.y = Math.PI * 0.5;

  const lower = boneSegment(knee, lowerLen, 0.05, 0.04, materials.primaryArmor, side, 0.007);
  lower.pivot.rotation.z = side * 0.5;

  const hock = new THREE.Group();
  lower.end.add(hock);
  const spur = addMesh(hock, createSpikeGeometry(0.064, 0.014, 0.032), materials.hornMetal);
  spur.position.set(-side * 0.03, 0.02, -0.02);
  spur.rotation.z = side * 0.6;

  const foot = createTalonFootParts(materials, side);
  hock.add(foot);
  foot.rotation.z = -(upper.pivot.rotation.z + lower.pivot.rotation.z); // keep the sole flat

  const limbScale = makeScaleRing(materials, scaleGeom, 16, 0.056, upperLen * 0.72, 0);
  limbScale.rotation.y = Math.PI * 0.5;
  limbScale.position.set(side * upperLen * 0.4, 0, 0);
  upper.pivot.add(limbScale);

  const shinScale = makeScaleRing(materials, scaleGeom, 12, 0.045, lowerLen * 0.68, 0);
  shinScale.rotation.y = Math.PI * 0.5;
  shinScale.position.set(side * lowerLen * 0.45, 0, 0);
  lower.pivot.add(shinScale);

  return { side, front, hip, upper: upper.pivot, lower: lower.pivot, foot, knee, hock };
}

export function createDragonRig(materials) {
  const root = new THREE.Group();
  root.name = 'dragonRoot';
  const bodyPivot = new THREE.Group();
  bodyPivot.name = 'bodyPivot';
  bodyPivot.position.set(0, 0.54, 0); // height at which the talons touch the stage
  root.add(bodyPivot);

  const scaleGeom = createScaleGeometry();
  const torsoGroup = createTorsoGeometryParts(materials);
  bodyPivot.add(torsoGroup);

  const neck = buildNeck(materials, scaleGeom);
  neck.joints[0].position.set(0, 0.16, 0.4);
  bodyPivot.add(neck.joints[0]);
  const headParts = createSculptedHeadParts(materials);
  neck.joints[6].add(headParts.headGroup);
  headParts.headGroup.position.set(0, 0.02, 0.1);

  const tail = buildTail(materials, scaleGeom);
  tail.joints[0].position.set(0, -0.02, -0.46);
  bodyPivot.add(tail.joints[0]);
  const tailTip = createTailBladeTip(materials);
  tailTip.name = 'fallbackTailTip';
  tail.joints[13].add(tailTip);
  tailTip.position.set(0, 0, -tail.segLen);

  const wings = { left: buildWing(materials, 1, scaleGeom), right: buildWing(materials, -1, scaleGeom) };
  wings.left.root.position.set(0.16, 0.34, 0.12);
  wings.right.root.position.set(-0.16, 0.34, 0.12);
  // Without this each wing spans ~1.2 against a ~3-long body and reads as a stub.
  for (const w of [wings.left, wings.right]) {
    w.root.scale.setScalar(1.7);
    w.shoulder.rotation.z = w.side * 0.42; // raised rest pose; flat wings vanish edge-on at eye level
  }
  bodyPivot.add(wings.left.root);
  bodyPivot.add(wings.right.root);

  const legs = {
    frontLeft: buildLeg(materials, 1, true, scaleGeom),
    frontRight: buildLeg(materials, -1, true, scaleGeom),
    backLeft: buildLeg(materials, 1, false, scaleGeom),
    backRight: buildLeg(materials, -1, false, scaleGeom),
  };
  legs.frontLeft.hip.position.set(0.14, 0.0, 0.34);
  legs.frontRight.hip.position.set(-0.14, 0.0, 0.34);
  legs.backLeft.hip.position.set(0.15, -0.02, -0.34);
  legs.backRight.hip.position.set(-0.15, -0.02, -0.34);
  bodyPivot.add(legs.frontLeft.hip, legs.frontRight.hip, legs.backLeft.hip, legs.backRight.hip);

  function updateWingMembranes() {
    root.updateMatrixWorld(true);
    for (const w of [wings.left, wings.right]) {
      for (let i = 0; i < 4; i++) {
        const f = w.fingers[i];
        const chain = w.fingerChains[i];
        chain[0].setFromMatrixPosition(w.wrist.matrixWorld);
        w.root.worldToLocal(chain[0]);
        chain[1].setFromMatrixPosition(f.base.matrixWorld);
        w.root.worldToLocal(chain[1]);
        chain[2].setFromMatrixPosition(f.mid.matrixWorld);
        w.root.worldToLocal(chain[2]);
        chain[3].setFromMatrixPosition(f.tip.matrixWorld);
        w.root.worldToLocal(chain[3]);
      }
      updateWingMembraneGeometry(w.membrane.geometry, w.allChains);
    }
  }

  const stats = { triangleCount: 0, meshCount: 0, scaleInstanceCount: 0, jointCount: 0 };
  stats.jointCount = neck.joints.length + tail.joints.length + 8 + 16;
  root.traverse((o) => {
    if (o.isMesh && o.geometry) {
      stats.meshCount++;
      const g = o.geometry;
      const tris = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
      if (o.isInstancedMesh) {
        stats.scaleInstanceCount += o.count;
        stats.triangleCount += tris * o.count;
      } else {
        stats.triangleCount += tris;
      }
    }
  });

  updateWingMembranes();

  function dispose() {
    const seen = new Set();
    root.traverse((o) => {
      if (o.isMesh && o.geometry && !seen.has(o.geometry)) {
        seen.add(o.geometry);
        o.geometry.dispose();
      }
    });
  }

  return {
    root,
    bodyPivot,
    torsoGroup,
    neckJoints: neck.joints,
    tailJoints: tail.joints,
    headParts,
    wings,
    legs,
    stats,
    updateWingMembranes,
    dispose,
  };
}

import * as THREE from 'three';
import {
  mergeGeometries,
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
const _m2 = new THREE.Matrix4();
const _invRoot = new THREE.Matrix4();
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

/**
 * Registers instanced scale ring descriptors attached to an articulated joint bone,
 * rendered in a single shared InstancedMesh on `rig.root`.
 */
function collectScaleRingEntries(entries, joint, count, radius, length, zCenter, axis = 'z') {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    const rr = radius * (0.91 + 0.09 * Math.sin(i * 1.7));
    if (axis === 'z') {
      _p.set(Math.cos(a) * rr, Math.sin(a) * rr, zCenter + ((i % 3) - 1) * length * 0.16);
      _e.set(Math.PI * 0.5, -a, 0);
    } else {
      _p.set(zCenter + ((i % 3) - 1) * length * 0.16, Math.sin(a) * rr, Math.cos(a) * rr);
      _e.set(Math.PI * 0.5, -a + Math.PI * 0.5, 0);
    }
    _q.setFromEuler(_e);
    const sc = 0.85 + 0.25 * (((i * 7) % 5) / 5);
    _s.set(sc, sc, sc);
    const localMat = new THREE.Matrix4().compose(_p, _q, _s);
    const shade = 0.8 + ((i * 13) % 7) * 0.024;
    entries.push({ parent: joint, localMat, shade });
  }
}

function buildNeck(entries) {
  const joints = [];
  const segLen = 0.105;
  let prev = null;
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const rBase = 0.09 - t * 0.032;
    const g = new THREE.Group();
    g.name = 'neckJoint' + i;

    const sScale = rBase / 0.09;
    entries.shells.push({
      parent: g,
      localMat: new THREE.Matrix4().makeScale(sScale, sScale, 1),
    });
    entries.rings.push({
      parent: g,
      localMat: new THREE.Matrix4().compose(
        new THREE.Vector3(0, 0, segLen * 0.5),
        new THREE.Quaternion(),
        new THREE.Vector3(sScale, sScale, 1),
      ),
    });
    entries.spikes.push({
      parent: g,
      localMat: new THREE.Matrix4().compose(
        new THREE.Vector3(0, rBase * 0.94, segLen * 0.5),
        new THREE.Quaternion(),
        new THREE.Vector3(1 - t * 0.3, 1 - t * 0.3, 1 - t * 0.3),
      ),
    });
    entries.scutes.push({
      parent: g,
      localMat: new THREE.Matrix4().compose(
        new THREE.Vector3(0, -rBase * 0.92, segLen * 0.5),
        new THREE.Quaternion(),
        new THREE.Vector3(sScale, 1, 1),
      ),
    });

    collectScaleRingEntries(entries.scales, g, 16, rBase * 1.03, segLen, segLen * 0.5, 'z');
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

function buildTail(entries) {
  const joints = [];
  const segLen = 0.1;
  let prev = null;
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const rBase = 0.074 * (1 - t * 0.72) + 0.012;
    const g = new THREE.Group();
    g.name = 'tailJoint' + i;

    const sScale = rBase / 0.074;
    entries.tailShells.push({
      parent: g,
      localMat: new THREE.Matrix4().makeScale(sScale, sScale, 1),
    });
    entries.rings.push({
      parent: g,
      localMat: new THREE.Matrix4().compose(
        new THREE.Vector3(0, 0, -segLen * 0.5),
        new THREE.Quaternion(),
        new THREE.Vector3(sScale * 0.88, sScale * 0.88, 0.85),
      ),
    });
    if (i < 11) {
      const spScale = 0.82 * (1 - t * 0.55);
      entries.spikes.push({
        parent: g,
        localMat: new THREE.Matrix4().compose(
          new THREE.Vector3(0, rBase * 0.92, -segLen * 0.5),
          new THREE.Quaternion(),
          new THREE.Vector3(spScale, spScale, spScale),
        ),
      });
    }

    collectScaleRingEntries(entries.scales, g, 10, rBase * 1.04, segLen, -segLen * 0.5, 'z');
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

function buildWing(materials, side, entries) {
  const root = new THREE.Group();
  root.name = side > 0 ? 'wingLeft' : 'wingRight';
  const shoulder = new THREE.Group();
  root.add(shoulder);

  // Merge upper arm + covert plates? Keep distinct armor & scalePlate cleanly
  const upper = boneSegment(shoulder, 0.24, 0.052, 0.042, materials.primaryArmor, side, 0.009);
  const fore = boneSegment(upper.end, 0.27, 0.043, 0.034, materials.primaryArmor, side, 0.008);

  const covertGeom = createBeveledPlateGeometry(0.048, 0.014, 0.042, 0.003, 0.004, 0.72);
  const upperCoverts = [];
  const foreCoverts = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, side * 0.2, -side * 0.12));
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  for (let i = 0; i < 4; i++) {
    const cg = covertGeom.clone();
    p.set(side * (0.04 + i * 0.052), 0.032, 0.02);
    s.set(1, 1, 1);
    m.compose(p, q, s);
    cg.applyMatrix4(m);
    upperCoverts.push(cg);
  }
  for (let i = 0; i < 5; i++) {
    const cg = covertGeom.clone();
    p.set(side * (0.035 + i * 0.05), 0.028, 0.018);
    s.setScalar(0.86);
    m.compose(p, q, s);
    cg.applyMatrix4(m);
    foreCoverts.push(cg);
  }
  covertGeom.dispose();
  addMesh(upper.pivot, mergeGeometries(upperCoverts), materials.scalePlate);
  addMesh(fore.pivot, mergeGeometries(foreCoverts), materials.scalePlate);
  upperCoverts.forEach((g) => g.dispose());
  foreCoverts.forEach((g) => g.dispose());

  const elbowRing = new THREE.Object3D();
  upper.end.add(elbowRing);
  entries.rings.push({
    parent: upper.end,
    localMat: new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, 0),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI * 0.5, 0)),
      new THREE.Vector3(0.5, 0.5, 0.8),
    ),
  });

  const wrist = new THREE.Group();
  fore.end.add(wrist);
  entries.rings.push({
    parent: wrist,
    localMat: new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, 0),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI * 0.5, 0)),
      new THREE.Vector3(0.44, 0.44, 0.75),
    ),
  });

  const alula = addMesh(wrist, createSpikeGeometry(0.075, 0.014, 0.032), materials.clawMetal);
  alula.name = 'fallbackWristSpur';
  alula.position.set(side * 0.02, 0.02, 0.022);
  alula.rotation.z = -side * 0.5;

  const fingers = [];
  const fan = [-1.4, -1.0, -0.6, -0.15];
  const lift = [0.04, 0.1, 0.14, 0.16];
  const segLens = [0.48, 0.6, 0.7, 0.76];

  for (let i = 0; i < 4; i++) {
    const base = new THREE.Group();
    base.rotation.y = -side * fan[i];
    base.rotation.z = lift[i];
    wrist.add(base);
    const len1 = segLens[i] * 0.5;
    const len2 = segLens[i] * 0.54;
    const mid = new THREE.Group();
    mid.position.set(side * len1, 0, 0);
    base.add(mid);
    const tip = new THREE.Group();
    tip.position.set(side * segLens[i] * 0.32, 0, 0);
    mid.add(tip);
    const clawEnd = new THREE.Group();
    clawEnd.position.set(side * len2, 0, 0);
    mid.add(clawEnd);
    entries.fingerBones.push({
      parent: base,
      localMat: new THREE.Matrix4().makeScale(side * (len1 / 0.25), 1, 1),
    });
    entries.fingerClaws.push({
      parent: mid,
      localMat: new THREE.Matrix4().makeScale(side * (len2 / 0.3), 1, 1),
    });
    fingers.push({ base, mid, tip, clawEnd });
  }

  const membrane = new THREE.Mesh(createWingMembraneGeometry(10), materials.wingMembrane);
  membrane.name = 'wingMembrane';
  membrane.castShadow = true;
  membrane.receiveShadow = true;
  root.add(membrane);

  const flank = [
    new THREE.Vector3(side * 0.04, -0.02, 0.06),
    new THREE.Vector3(side * 0.02, -0.07, -0.24),
    new THREE.Vector3(side * 0.0, -0.11, -0.5),
  ];

  collectScaleRingEntries(entries.scales, upper.pivot, 10, 0.052, 0.14, side * 0.12, 'x');

  const fingerChains = fingers.map(() => [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ]);
  const allChains = [flank, ...fingerChains];

  return {
    side,
    root,
    shoulder,
    upperArm: upper.pivot,
    elbow: upper.end,
    forearm: fore.pivot,
    wrist,
    fingers,
    membrane,
    flank,
    fingerChains,
    allChains,
  };
}

function buildLeg(materials, side, front, entries) {
  const scapula = new THREE.Group();
  scapula.name = (front ? 'front' : 'back') + (side > 0 ? 'Left' : 'Right') + 'Scapula';
  const hip = new THREE.Group();
  hip.name = (front ? 'front' : 'back') + (side > 0 ? 'Left' : 'Right') + 'Leg';
  scapula.add(hip);

  const upperLen = front ? 0.3 : 0.32;
  const lowerLen = 0.3;

  const upper = boneSegment(hip, upperLen, 0.062, 0.05, materials.primaryArmor, side, 0.009);
  upper.pivot.rotation.z = side * (-Math.PI * 0.5 + 0.25);

  const knee = new THREE.Group();
  upper.end.add(knee);
  entries.rings.push({
    parent: knee,
    localMat: new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, 0),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI * 0.5, 0)),
      new THREE.Vector3(0.55, 0.55, 0.9),
    ),
  });

  const lower = boneSegment(knee, lowerLen, 0.05, 0.04, materials.primaryArmor, side, 0.007);
  lower.pivot.rotation.z = side * 0.5;

  const hock = new THREE.Group();
  lower.end.add(hock);

  const foot = createTalonFootParts(materials, side);
  hock.add(foot);
  foot.rotation.z = -(upper.pivot.rotation.z + lower.pivot.rotation.z);

  collectScaleRingEntries(entries.scales, upper.pivot, 12, 0.056, upperLen * 0.72, side * upperLen * 0.4, 'x');
  collectScaleRingEntries(entries.scales, lower.pivot, 10, 0.045, lowerLen * 0.68, side * lowerLen * 0.45, 'x');

  return {
    side,
    front,
    upperLen,
    lowerLen,
    scapula,
    hip,
    upper: upper.pivot,
    lower: lower.pivot,
    ankle: hock,
    foot,
    toes: foot.userData.toes || [],
    knee,
    hock,
  };
}

export function createDragonRig(materials) {
  const root = new THREE.Group();
  root.name = 'dragonRoot';
  const bodyPivot = new THREE.Group();
  bodyPivot.name = 'bodyPivot';
  bodyPivot.position.set(0, 0.54, 0);
  root.add(bodyPivot);

  const scaleGeom = createScaleGeometry();
  const torsoGroup = createTorsoGeometryParts(materials);
  bodyPivot.add(torsoGroup);
  const { pelvisGroup, midThoraxGroup, chestGroup } = torsoGroup.userData.segments;

  const entries = {
    shells: [],
    tailShells: [],
    rings: [],
    spikes: [],
    scutes: [],
    scales: [],
    fingerBones: [],
    fingerClaws: [],
  };

  const neck = buildNeck(entries);
  neck.joints[0].position.set(0, 0.16, 0.2);
  chestGroup.add(neck.joints[0]);

  const headParts = createSculptedHeadParts(materials);
  neck.joints[6].add(headParts.headGroup);
  headParts.headGroup.position.set(0, 0.02, 0.1);

  const tail = buildTail(entries);
  tail.joints[0].position.set(0, -0.02, -0.2);
  pelvisGroup.add(tail.joints[0]);

  const tailTip = createTailBladeTip(materials);
  tailTip.name = 'fallbackTailTip';
  tail.joints[13].add(tailTip);
  tailTip.position.set(0, 0, -tail.segLen);

  const wings = {
    left: buildWing(materials, 1, entries),
    right: buildWing(materials, -1, entries),
  };
  wings.left.root.position.set(0.16, 0.34, -0.08);
  wings.right.root.position.set(-0.16, 0.34, -0.08);
  for (const w of [wings.left, wings.right]) {
    w.root.scale.setScalar(1.7);
    w.shoulder.rotation.z = w.side * 0.42;
  }
  chestGroup.add(wings.left.root);
  chestGroup.add(wings.right.root);

  const legs = {
    frontLeft: buildLeg(materials, 1, true, entries),
    frontRight: buildLeg(materials, -1, true, entries),
    backLeft: buildLeg(materials, 1, false, entries),
    backRight: buildLeg(materials, -1, false, entries),
  };
  legs.frontLeft.scapula.position.set(0.14, 0.0, 0.14);
  legs.frontRight.scapula.position.set(-0.14, 0.0, 0.14);
  legs.backLeft.scapula.position.set(0.15, -0.02, -0.08);
  legs.backRight.scapula.position.set(-0.15, -0.02, -0.08);
  chestGroup.add(legs.frontLeft.scapula, legs.frontRight.scapula);
  pelvisGroup.add(legs.backLeft.scapula, legs.backRight.scapula);

  // Build dynamic InstancedMesh batches on `root` (slashes ~100 draw calls down to 6!)
  const neckShellGeom = createArmoredLimbShellGeometry(0.105, 0.09, 0.079, 0.008, 'z', 1);

  function makeInstanced(geom, mat, count, name) {
    const inst = new THREE.InstancedMesh(geom, mat, count);
    inst.name = name;
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    root.add(inst);
    return inst;
  }

  const neckShellBatch = makeInstanced(neckShellGeom, materials.primaryArmor, entries.shells.length, 'neckVertebrae');

  const tailShellGeom = createArmoredLimbShellGeometry(0.1, 0.074, 0.063, 0.006, 'z', -1);
  tailShellGeom.rotateY(Math.PI);
  const tailShellBatch = makeInstanced(tailShellGeom, materials.primaryArmor, entries.tailShells.length, 'tailVertebrae');

  const collarBase = new THREE.CylinderGeometry(0.096, 0.094, 0.018, 10);
  collarBase.rotateX(Math.PI * 0.5);
  const rvL = createRivetGeometry(0.0095);
  rvL.translate(0.088, 0, 0);
  const rvR = createRivetGeometry(0.0095);
  rvR.translate(-0.088, 0, 0);
  const collarGeom = mergeGeometries([collarBase, rvL, rvR]);
  collarBase.dispose();
  rvL.dispose();
  rvR.dispose();
  const ringBatch = makeInstanced(collarGeom, materials.accentTrim, entries.rings.length, 'jointCollars');

  const spikeGeom = createSpikeGeometry(0.088, 0.02, 0.05);
  const spikeBatch = makeInstanced(spikeGeom, materials.hornMetal, entries.spikes.length, 'jointSpikes');

  const scuteGeom = createBeveledPlateGeometry(0.106, 0.018, 0.086, 0.004, -0.004, 0.86);
  const scuteBatch = makeInstanced(scuteGeom, materials.underbelly, entries.scutes.length, 'neckScutes');

  const fingerBoneGeom = createArmoredLimbShellGeometry(0.25, 0.03, 0.024, 0.004, 'x', 1);
  const fingerBoneBatch = makeInstanced(fingerBoneGeom, materials.primaryArmor, entries.fingerBones.length, 'wingFingerBones');

  const fingerClawGeom = createArmoredLimbShellGeometry(0.3, 0.024, 0.005, 0.003, 'x', 1);
  const fingerClawBatch = makeInstanced(fingerClawGeom, materials.clawMetal, entries.fingerClaws.length, 'wingFingerClaws');

  const fallbackSpineInst = torsoGroup.getObjectByName('fallbackSpineBlade');
  const torsoSpineEntries = fallbackSpineInst?.userData?.spineEntries || [];

  const scaleBatch = makeInstanced(scaleGeom, materials.scalePlate, entries.scales.length, 'dynamicJointScales');
  for (let i = 0; i < entries.scales.length; i++) {
    const sh = entries.scales[i].shade;
    _c.setRGB(sh, sh, sh * 1.03);
    scaleBatch.setColorAt(i, _c);
  }
  if (scaleBatch.instanceColor) scaleBatch.instanceColor.needsUpdate = true;

  function syncBatch(inst, list) {
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      _m2.multiplyMatrices(_invRoot, item.parent.matrixWorld);
      _m.multiplyMatrices(_m2, item.localMat);
      inst.setMatrixAt(i, _m);
    }
    inst.instanceMatrix.needsUpdate = true;
  }

  function updateWingMembranes() {
    root.updateMatrixWorld(true);
    _invRoot.copy(root.matrixWorld).invert();

    syncBatch(neckShellBatch, entries.shells);
    syncBatch(tailShellBatch, entries.tailShells);
    syncBatch(ringBatch, entries.rings);
    syncBatch(spikeBatch, entries.spikes);
    syncBatch(scuteBatch, entries.scutes);
    syncBatch(fingerBoneBatch, entries.fingerBones);
    syncBatch(fingerClawBatch, entries.fingerClaws);
    syncBatch(scaleBatch, entries.scales);

    if (torsoSpineEntries.length > 0) {
      const activeSpine = torsoGroup.getObjectByName('blenderTorsoSpines') || fallbackSpineInst;
      if (activeSpine && activeSpine.isInstancedMesh) {
        for (let i = 0; i < torsoSpineEntries.length; i++) {
          _m.multiplyMatrices(_invRoot, torsoSpineEntries[i].anchor.matrixWorld);
          activeSpine.setMatrixAt(i, _m);
        }
        activeSpine.instanceMatrix.needsUpdate = true;
      }
    }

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
  stats.jointCount = neck.joints.length + tail.joints.length + 3 + 8 + 20 + 7;
  root.traverse((o) => {
    if (o.isMesh && o.geometry) {
      stats.meshCount++;
      const g = o.geometry;
      const tris = g.index ? g.index.count / 3 : (g.attributes.position ? g.attributes.position.count / 3 : 0);
      if (o.isInstancedMesh) {
        if (o === scaleBatch || o.name.endsWith('Scales')) stats.scaleInstanceCount += o.count;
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
    torsoSegments: { pelvisGroup, midThoraxGroup, chestGroup },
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

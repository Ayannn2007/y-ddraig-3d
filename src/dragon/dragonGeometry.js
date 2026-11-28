import * as THREE from 'three';

const TWO_PI = Math.PI * 2;

const _scratchA = new THREE.Vector3();
const _scratchB = new THREE.Vector3();
const _scratchP = new THREE.Vector3();
const _scratchLead = new THREE.Vector3();
const _scratchTrail = new THREE.Vector3();
const _scratchSpan = new THREE.Vector3();
const _scratchChord = new THREE.Vector3();
const _scratchNorm = new THREE.Vector3();
const _scratchFallback = new THREE.Vector3(0, 1, 0);

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function setShadowFlags(obj, cast = true, receive = true) {
  obj.castShadow = cast;
  obj.receiveShadow = receive;
  return obj;
}

export function mergeGeometries(geometries) {
  const nonIndexed = geometries.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (let i = 0; i < nonIndexed.length; i++) {
    const g = nonIndexed[i];
    const pos = g.attributes.position;
    if (!g.attributes.normal) g.computeVertexNormals();
    const norm = g.attributes.normal;
    const uv = g.attributes.uv;
    const count = pos.count;

    positions.set(pos.array, offset * 3);
    normals.set(norm.array, offset * 3);
    if (uv) {
      uvs.set(uv.array, offset * 2);
    }
    offset += count;

    if (g !== geometries[i]) {
      g.dispose();
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}

function buildLoftedGeometry(rings, {
  closedStart = false,
  closedEnd = false,
  startApex = null,
  endApex = null,
  sharpFacets = false,
} = {}) {
  const ringCount = rings.length;
  const segCount = rings[0].length;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let r = 0; r < ringCount; r++) {
    const v = ringCount > 1 ? r / (ringCount - 1) : 0;
    for (let s = 0; s <= segCount; s++) {
      const pt = rings[r][s % segCount];
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(s / segCount, v);
    }
  }

  const stride = segCount + 1;
  for (let r = 0; r < ringCount - 1; r++) {
    for (let s = 0; s < segCount; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  if (closedStart) {
    let centerIdx;
    if (startApex) {
      centerIdx = positions.length / 3;
      positions.push(startApex.x, startApex.y, startApex.z);
      uvs.push(0.5, 0);
    } else {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let s = 0; s < segCount; s++) {
        cx += rings[0][s].x;
        cy += rings[0][s].y;
        cz += rings[0][s].z;
      }
      centerIdx = positions.length / 3;
      positions.push(cx / segCount, cy / segCount, cz / segCount);
      uvs.push(0.5, 0);
    }
    for (let s = 0; s < segCount; s++) {
      indices.push(centerIdx, s, s + 1);
    }
  }

  if (closedEnd) {
    const lastOffset = (ringCount - 1) * stride;
    let centerIdx;
    if (endApex) {
      centerIdx = positions.length / 3;
      positions.push(endApex.x, endApex.y, endApex.z);
      uvs.push(0.5, 1);
    } else {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      const lastRing = rings[ringCount - 1];
      for (let s = 0; s < segCount; s++) {
        cx += lastRing[s].x;
        cy += lastRing[s].y;
        cz += lastRing[s].z;
      }
      centerIdx = positions.length / 3;
      positions.push(cx / segCount, cy / segCount, cz / segCount);
      uvs.push(0.5, 1);
    }
    for (let s = 0; s < segCount; s++) {
      indices.push(centerIdx, lastOffset + s + 1, lastOffset + s);
    }
  }

  let geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  if (sharpFacets) {
    const flat = geom.toNonIndexed();
    geom.dispose();
    geom = flat;
  }

  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  geom.computeBoundingBox();
  return geom;
}

function computeParallelFrames(curve, segments) {
  const tangents = [];
  const normals = [];
  const binormals = [];

  for (let i = 0; i <= segments; i++) {
    tangents.push(curve.getTangentAt(i / segments).normalize());
  }

  const t0 = tangents[0];
  const ref = Math.abs(t0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const n0 = new THREE.Vector3().crossVectors(ref, t0).normalize();
  const b0 = new THREE.Vector3().crossVectors(t0, n0).normalize();
  normals.push(n0);
  binormals.push(b0);

  const q = new THREE.Quaternion();
  for (let i = 1; i <= segments; i++) {
    const prevT = tangents[i - 1];
    const currT = tangents[i];
    const prevN = normals[i - 1].clone();

    const dot = clamp(prevT.dot(currT), -1, 1);
    if (dot < 0.99999) {
      const axis = new THREE.Vector3().crossVectors(prevT, currT);
      if (axis.lengthSq() > 1e-10) {
        axis.normalize();
        q.setFromAxisAngle(axis, Math.acos(dot));
        prevN.applyQuaternion(q);
      }
    }
    prevN.addScaledVector(currT, -prevN.dot(currT)).normalize();
    const currB = new THREE.Vector3().crossVectors(currT, prevN).normalize();
    normals.push(prevN);
    binormals.push(currB);
  }

  return { tangents, normals, binormals };
}

export function createBeveledPlateGeometry(width, height, length, bevel = 0.005, camber = 0.004, taperFront = 0.86) {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const hl = length * 0.5;
  const b = Math.min(bevel, hw * 0.35, hh * 0.45, hl * 0.25);

  const stations = [
    { z: -hl, s: 1 - (b / Math.max(hl, 1e-4)) * 0.5, scaleX: 1.0, arch: 0 },
    { z: -hl + b, s: 1.0, scaleX: 1.0, arch: camber * 0.45 },
    { z: hl - b, s: 1.0, scaleX: taperFront, arch: camber * 0.45 },
    { z: hl, s: 1 - (b / Math.max(hl, 1e-4)) * 0.5, scaleX: taperFront, arch: 0 },
  ];

  const rings = stations.map(({ z, s, scaleX, arch }) => {
    const wOut = hw * scaleX * s;
    const wIn = Math.max(0.001, (hw * scaleX - b) * s);
    const hOut = hh * s;
    const hIn = Math.max(0.0005, (hh - b * 0.65) * s);
    return [
      new THREE.Vector3(-wIn, -hOut + arch * 0.2, z),
      new THREE.Vector3(wIn, -hOut + arch * 0.2, z),
      new THREE.Vector3(wOut, -hIn + arch * 0.4, z),
      new THREE.Vector3(wOut, hIn + arch * 0.6, z),
      new THREE.Vector3(0, hOut + arch * 1.35, z),
      new THREE.Vector3(-wOut, hIn + arch * 0.6, z),
      new THREE.Vector3(-wOut, -hIn + arch * 0.4, z),
    ];
  });

  return buildLoftedGeometry(rings, { closedStart: true, closedEnd: true, sharpFacets: true });
}

export function createArmoredLimbShellGeometry(length, r0, r1, ridgeHeight = 0.008, axis = 'x', side = 1) {
  const segs = 10;
  const rings = [];
  const steps = 5;

  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    const pos = axis === 'x' ? side * length * t : length * t;
    const swell = Math.sin(t * Math.PI) * 0.14;
    const r = (r0 + (r1 - r0) * t) * (1 + swell);
    const ring = [];

    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TWO_PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      let u = cosT * r * 0.94;
      let v = sinT * r * 1.04;
      if (sinT > 0.72) v += ridgeHeight * (1 - t * 0.35) * ((sinT - 0.72) / 0.28);
      if (Math.abs(cosT) > 0.85) u *= 0.92;

      if (axis === 'x') ring.push(new THREE.Vector3(pos, v, u));
      else ring.push(new THREE.Vector3(u, v, pos));
    }
    rings.push(ring);
  }

  return buildLoftedGeometry(rings, { closedStart: true, closedEnd: true, sharpFacets: true });
}

/**
 * Crisp 16-triangle faceted diamond/lancet 3D metallic scale (~0.052 units)
 * with raised central dorsal keel for high-contrast instancing under strict poly budgets.
 */
export function createScaleGeometry() {
  const specs = [
    { z: 0.015, w: 0.012, h: 0.0055, drop: 0.0014 },
    { z: 0.002, w: 0.0175, h: 0.012, drop: 0.0005 },
    { z: -0.014, w: 0.011, h: 0.0082, drop: -0.0012 },
  ];

  const rings = specs.map(({ z, w, h, drop }) => [
    new THREE.Vector3(-w, -drop, z),
    new THREE.Vector3(w, -drop, z),
    new THREE.Vector3(0, h, z),
  ]);

  const tip = new THREE.Vector3(0, -0.005, -0.034);
  return buildLoftedGeometry(rings, { closedStart: true, closedEnd: true, endApex: tip, sharpFacets: true });
}

export function createSpikeGeometry(height = 0.12, baseRadius = 0.028, sweepBack = 0.06) {
  const radialSegs = 8;
  const heightSegs = 5;
  const rings = [];

  for (let r = 0; r < heightSegs; r++) {
    const t = r / heightSegs;
    const y = height * t;
    const zCenter = -sweepBack * Math.pow(t, 1.45);
    const scale = Math.pow(1 - t, 0.72);
    const ring = [];

    for (let s = 0; s < radialSegs; s++) {
      const theta = (s / radialSegs) * TWO_PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const flute = 1 - 0.2 * Math.pow(Math.abs(sinT), 1.4);
      const x = sinT * baseRadius * 0.44 * scale * flute;
      const z = zCenter + cosT * baseRadius * 1.18 * scale;
      ring.push(new THREE.Vector3(x, y, z));
    }
    rings.push(ring);
  }

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, height, -sweepBack),
    sharpFacets: true,
  });
}

export function createRivetGeometry(radius = 0.009) {
  const segs = 6;
  const profile = [
    { y: 0, r: radius },
    { y: radius * 0.32, r: radius },
    { y: radius * 0.6, r: radius * 0.6 },
  ];

  const rings = profile.map(({ y, r }) => {
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TWO_PI;
      ring.push(new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r));
    }
    return ring;
  });

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, radius * 0.76, 0),
    sharpFacets: true,
  });
}

export function createTwistedHornGeometry(
  length = 0.44,
  baseRadius = 0.042,
  curvePoints = null,
  twistTurns = 2.5,
) {
  const pts =
    Array.isArray(curvePoints) && curvePoints.length >= 2
      ? curvePoints.map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2])))
      : [
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, length * 0.32, -length * 0.14),
          new THREE.Vector3(0, length * 0.64, -length * 0.42),
          new THREE.Vector3(0, length * 0.88, -length * 0.76),
        ];

  const curve = new THREE.CatmullRomCurve3(pts);
  const tubularSegs = 20;
  const radialSegs = 12;
  const { tangents, normals, binormals } = computeParallelFrames(curve, tubularSegs);

  const hornRings = [];
  for (let i = 0; i < tubularSegs; i++) {
    const t = i / tubularSegs;
    const center = curve.getPointAt(t);
    const N = normals[i];
    const B = binormals[i];
    const ring = [];

    for (let j = 0; j < radialSegs; j++) {
      const theta = (j / radialSegs) * TWO_PI;
      const flute = 1 + 0.15 * (1 - t * 0.45) * Math.sin(theta * 5 + t * twistTurns * TWO_PI);
      const r = Math.max(0.0005, baseRadius * Math.pow(1 - t, 0.72) * flute);
      ring.push(center.clone().addScaledVector(N, Math.cos(theta) * r).addScaledVector(B, Math.sin(theta) * r));
    }
    hornRings.push(ring);
  }

  const hornGeom = buildLoftedGeometry(hornRings, {
    closedStart: true,
    closedEnd: true,
    endApex: curve.getPointAt(1),
    sharpFacets: false,
  });

  const c0 = curve.getPointAt(0);
  const t0 = tangents[0];
  const n0 = normals[0];
  const b0 = binormals[0];
  const collarSteps = [
    { offset: -baseRadius * 0.12, r: baseRadius * 1.15 },
    { offset: baseRadius * 0.15, r: baseRadius * 1.35 },
    { offset: baseRadius * 0.46, r: baseRadius * 1.14 },
  ];

  const collarRings = collarSteps.map(({ offset, r }) => {
    const center = c0.clone().addScaledVector(t0, offset);
    const ring = [];
    for (let j = 0; j < radialSegs; j++) {
      const theta = (j / radialSegs) * TWO_PI;
      ring.push(center.clone().addScaledVector(n0, Math.cos(theta) * r).addScaledVector(b0, Math.sin(theta) * r));
    }
    return ring;
  });

  const collarGeom = buildLoftedGeometry(collarRings, { closedStart: true, closedEnd: true, sharpFacets: true });
  const combined = mergeGeometries([hornGeom, collarGeom]);
  hornGeom.dispose();
  collarGeom.dispose();
  return combined;
}

function createFangGeometry(length = 0.042, baseRadius = 0.008, curveBack = 0.011) {
  const segs = 6;
  const heightSegs = 4;
  const rings = [];

  for (let r = 0; r < heightSegs; r++) {
    const t = r / heightSegs;
    const y = length * t;
    const zCurve = -curveBack * t * t;
    const rad = baseRadius * (1 - t * 0.85);
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TWO_PI;
      ring.push(new THREE.Vector3(Math.cos(theta) * rad * 0.78, y, zCurve + Math.sin(theta) * rad * 1.08));
    }
    rings.push(ring);
  }

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, length, -curveBack),
    sharpFacets: true,
  });
}

function createFrillBladeGeometry(length = 0.24, width = 0.046, thickness = 0.008) {
  const stations = [
    { z: 0, w: width * 0.45, t: thickness * 0.9, y: 0 },
    { z: -length * 0.35, w: width, t: thickness, y: 0.012 },
    { z: -length * 0.72, w: width * 0.78, t: thickness * 0.75, y: 0.018 },
  ];

  const rings = stations.map(({ z, w, t, y }) => [
    new THREE.Vector3(-t, y - w * 0.45, z),
    new THREE.Vector3(t, y - w * 0.45, z),
    new THREE.Vector3(t * 0.55, y + w * 0.55, z),
    new THREE.Vector3(-t * 0.55, y + w * 0.55, z),
  ]);

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, 0.012, -length),
    sharpFacets: true,
  });
}

function createCraniumHullGeometry() {
  const stations = [
    { z: -0.145, rx: 0.116, ryTop: 0.106, ryBot: 0.048, yOff: 0.028, brow: 0.015 },
    { z: -0.075, rx: 0.128, ryTop: 0.118, ryBot: 0.052, yOff: 0.032, brow: 0.03 },
    { z: 0.01, rx: 0.12, ryTop: 0.108, ryBot: 0.048, yOff: 0.028, brow: 0.045 },
    { z: 0.085, rx: 0.092, ryTop: 0.086, ryBot: 0.038, yOff: 0.02, brow: 0.034 },
    { z: 0.165, rx: 0.072, ryTop: 0.068, ryBot: 0.03, yOff: 0.013, brow: 0.018 },
    { z: 0.245, rx: 0.056, ryTop: 0.055, ryBot: 0.025, yOff: 0.008, brow: 0.014 },
    { z: 0.315, rx: 0.042, ryTop: 0.042, ryBot: 0.019, yOff: 0.004, brow: 0.012 },
    { z: 0.372, rx: 0.024, ryTop: 0.025, ryBot: 0.011, yOff: 0.001, brow: 0.004 },
  ];

  const segs = 14;
  const rings = stations.map(({ z, rx, ryTop, ryBot, yOff, brow }) => {
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TWO_PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      let x = cosT * rx;
      let y = sinT >= 0 ? sinT * ryTop : sinT * ryBot;

      if (sinT > 0.22 && Math.abs(cosT) > 0.42) {
        x += Math.sign(cosT) * brow * 0.68;
        y += brow * 0.46;
      }
      if (sinT > 0.82 && Math.abs(cosT) < 0.32) {
        y += 0.016;
      }
      if (z > -0.06 && z < 0.08 && sinT < 0.05 && sinT > -0.55 && Math.abs(cosT) > 0.7) {
        x += Math.sign(cosT) * 0.016;
      }

      ring.push(new THREE.Vector3(x, y + yOff, z));
    }
    return ring;
  });

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, 0.002, 0.402),
    sharpFacets: true,
  });
}

function createMandibleGeometry() {
  const stations = [
    { z: -0.018, rx: 0.09, ryTop: 0.018, ryBot: 0.044, yOff: 0.0 },
    { z: 0.06, rx: 0.082, ryTop: 0.016, ryBot: 0.046, yOff: -0.004 },
    { z: 0.145, rx: 0.064, ryTop: 0.014, ryBot: 0.04, yOff: -0.006 },
    { z: 0.235, rx: 0.048, ryTop: 0.012, ryBot: 0.032, yOff: -0.004 },
    { z: 0.32, rx: 0.032, ryTop: 0.01, ryBot: 0.022, yOff: 0.0 },
  ];

  const segs = 10;
  const rings = stations.map(({ z, rx, ryTop, ryBot, yOff }) => {
    const ring = [];
    for (let s = 0; s < segs; s++) {
      const theta = (s / segs) * TWO_PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const x = cosT * rx;
      let y = sinT >= 0 ? sinT * ryTop : sinT * ryBot;
      if (sinT < -0.72) y -= 0.009;
      ring.push(new THREE.Vector3(x, y + yOff, z));
    }
    return ring;
  });

  return buildLoftedGeometry(rings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, 0.004, 0.384),
    sharpFacets: true,
  });
}

function createEyeAssembly(materials, side) {
  const eyeGroup = new THREE.Group();
  eyeGroup.name = side > 0 ? 'leftEye' : 'rightEye';

  const bezel = setShadowFlags(new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.0075, 8, 16), materials.hornMetal));
  eyeGroup.add(bezel);

  const innerRing = setShadowFlags(new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0024, 6, 16), materials.accentTrim), false, false);
  innerRing.position.z = 0.005;
  eyeGroup.add(innerRing);

  const upperLid = new THREE.Group();
  upperLid.position.set(0, 0.003, 0.004);
  const lidMesh = setShadowFlags(new THREE.Mesh(new THREE.TorusGeometry(0.029, 0.006, 6, 12, Math.PI * 0.92), materials.primaryArmor));
  lidMesh.rotation.z = 0.14;
  upperLid.add(lidMesh);
  eyeGroup.add(upperLid);
  eyeGroup.userData.upperLid = upperLid;

  const irisGeom = new THREE.SphereGeometry(0.021, 14, 10);
  irisGeom.scale(0.85, 1.0, 0.55);
  const iris = setShadowFlags(new THREE.Mesh(irisGeom, materials.eyeIris), false, false);
  iris.position.z = 0.003;
  eyeGroup.add(iris);

  const pupilGeom = createBeveledPlateGeometry(0.0055, 0.032, 0.006, 0.0015, 0, 1.0);
  const pupil = setShadowFlags(new THREE.Mesh(pupilGeom, materials.hornMetal), false, false);
  pupil.position.z = 0.013;
  eyeGroup.add(pupil);
  eyeGroup.userData.pupil = pupil;

  const lensGeom = new THREE.SphereGeometry(0.0245, 14, 10, 0, TWO_PI, 0, Math.PI * 0.55);
  lensGeom.rotateX(Math.PI * 0.5);
  const lens = setShadowFlags(new THREE.Mesh(lensGeom, materials.eyeLens), false, false);
  lens.position.z = 0.004;
  eyeGroup.add(lens);

  return eyeGroup;
}

export function createSculptedHeadParts(materials) {
  const headGroup = new THREE.Group();
  headGroup.name = 'dragonHead';

  // Merged primary armor cranium + cheek frill blades -> 1 draw call
  const armorGeoms = [createCraniumHullGeometry()];
  const frillBladeGeom = createFrillBladeGeometry(0.23, 0.042, 0.007);
  const frillAngles = [
    { rx: 0.3, ry: 0.38, rz: -0.32, y: 0.068, s: 1.08 },
    { rx: 0.12, ry: 0.48, rz: -0.12, y: 0.035, s: 1.0 },
    { rx: -0.08, ry: 0.5, rz: 0.08, y: 0.002, s: 0.9 },
    { rx: -0.26, ry: 0.42, rz: 0.26, y: -0.028, s: 0.78 },
  ];
  const tmpMat = new THREE.Matrix4();
  const tmpEuler = new THREE.Euler();
  const tmpQuat = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();

  for (const side of [-1, 1]) {
    for (const f of frillAngles) {
      const g = frillBladeGeom.clone();
      tmpPos.set(side * 0.108, f.y, -0.085);
      tmpEuler.set(f.rx, side * f.ry, side * f.rz);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(f.s);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      g.applyMatrix4(tmpMat);
      armorGeoms.push(g);
    }
  }
  frillBladeGeom.dispose();
  headGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(armorGeoms), materials.primaryArmor)));
  armorGeoms.forEach((g) => g.dispose());

  // Merged nasal crest plates + cheek plates -> 1 draw call
  const plateGeoms = [];
  const plateGeom = createBeveledPlateGeometry(0.048, 0.017, 0.068, 0.005, 0.005, 0.82);
  for (let i = 0; i < 4; i++) {
    const g = plateGeom.clone();
    const scaleX = 1 - i * 0.14;
    tmpPos.set(0, 0.089 - i * 0.012, 0.072 + i * 0.067);
    tmpEuler.set(0.16, 0, 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(scaleX, 1, 1);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    g.applyMatrix4(tmpMat);
    plateGeoms.push(g);
  }
  plateGeom.dispose();

  const cheekGeom = createBeveledPlateGeometry(0.022, 0.036, 0.115, 0.005, 0.004, 0.8);
  for (const side of [-1, 1]) {
    const g = cheekGeom.clone();
    tmpPos.set(side * 0.098, 0.008, 0.02);
    tmpEuler.set(-0.08, side * 0.28, side * 0.22);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(1, 1, 1);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    g.applyMatrix4(tmpMat);
    plateGeoms.push(g);
  }
  cheekGeom.dispose();
  headGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(plateGeoms), materials.scalePlate)));
  plateGeoms.forEach((g) => g.dispose());

  // Articulated brow ridges (left/right pivots for predatory brow furrow!)
  const browGeom = createBeveledPlateGeometry(0.042, 0.022, 0.118, 0.006, 0.005, 0.78);
  const leftBrow = new THREE.Group();
  leftBrow.position.set(0.088, 0.074, 0.052);
  leftBrow.rotation.set(0.18, 0.24, -0.32);
  leftBrow.add(setShadowFlags(new THREE.Mesh(browGeom, materials.accentTrim)));
  headGroup.add(leftBrow);

  const rightBrow = new THREE.Group();
  rightBrow.position.set(-0.088, 0.074, 0.052);
  rightBrow.rotation.set(0.18, -0.24, 0.32);
  rightBrow.add(setShadowFlags(new THREE.Mesh(browGeom, materials.accentTrim)));
  headGroup.add(rightBrow);

  // Articulated nostril cowlings (for nostril exhale flare)
  const nostrilCowlingGeom = new THREE.CylinderGeometry(0.007, 0.011, 0.024, 8);
  const nostrilCoreGeom = new THREE.CylinderGeometry(0.004, 0.004, 0.018, 8);
  const nostrils = [];
  for (const side of [-1, 1]) {
    const ng = new THREE.Group();
    ng.position.set(side * 0.024, 0.028, 0.344);
    ng.rotation.set(Math.PI * 0.42, 0, -side * 0.32);
    ng.add(setShadowFlags(new THREE.Mesh(nostrilCowlingGeom, materials.accentTrim)));
    const core = setShadowFlags(new THREE.Mesh(nostrilCoreGeom, materials.hornMetal));
    core.position.set(0, 0.002, 0.004);
    ng.add(core);
    headGroup.add(ng);
    nostrils.push(ng);
  }

  // Merged rivets on snout & frills -> 1 draw call
  const rivetGeoms = [];
  const rivetGeom = createRivetGeometry(0.0075);
  for (let i = 0; i < 4; i++) {
    const scaleX = 1 - i * 0.14;
    for (const side of [-1, 1]) {
      const g = rivetGeom.clone();
      g.translate(side * 0.017 * scaleX, 0.099 - i * 0.012, 0.072 + i * 0.067);
      rivetGeoms.push(g);
    }
  }
  for (const side of [-1, 1]) {
    for (let r = 0; r < 3; r++) {
      const g = rivetGeom.clone();
      g.rotateZ(-side * 0.7);
      g.translate(side * 0.099, 0.08 - r * 0.004, 0.01 + r * 0.036);
      rivetGeoms.push(g);
    }
    for (const f of frillAngles) {
      const g = rivetGeom.clone();
      g.rotateZ(-side * Math.PI * 0.5);
      g.translate(side * 0.114, f.y + 0.004, -0.092);
      rivetGeoms.push(g);
    }
  }
  rivetGeom.dispose();
  headGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(rivetGeoms), materials.accentTrim)));
  rivetGeoms.forEach((g) => g.dispose());

  // Fallback horns (tagged for Blender GLB swap)
  const fallbackHornGeoms = [];
  const nasalG = createSpikeGeometry(0.058, 0.014, 0.028);
  nasalG.rotateX(-0.35);
  nasalG.translate(0, 0.045, 0.328);
  fallbackHornGeoms.push(nasalG);

  const primaryHornGeom = createTwistedHornGeometry(
    0.47,
    0.039,
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.03, 0.08, -0.09),
      new THREE.Vector3(0.06, 0.145, -0.22),
      new THREE.Vector3(0.04, 0.175, -0.38),
    ],
    2.5,
  );
  const secondaryHornGeom = createTwistedHornGeometry(
    0.2,
    0.019,
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.02, 0.04, -0.05),
      new THREE.Vector3(0.03, 0.058, -0.145),
    ],
    1.5,
  );
  for (const side of [-1, 1]) {
    const pHorn = setShadowFlags(new THREE.Mesh(primaryHornGeom, materials.hornMetal));
    pHorn.name = 'fallbackSkullHorns';
    pHorn.position.set(side * 0.068, 0.112, -0.055);
    pHorn.scale.x = side;
    headGroup.add(pHorn);

    const sHorn = setShadowFlags(new THREE.Mesh(secondaryHornGeom, materials.hornMetal));
    sHorn.name = 'fallbackSkullHorns';
    sHorn.position.set(side * 0.095, 0.068, -0.015);
    sHorn.scale.x = side;
    sHorn.rotation.z = -side * 0.28;
    headGroup.add(sHorn);
  }
  const nasalMesh = setShadowFlags(new THREE.Mesh(nasalG, materials.hornMetal));
  nasalMesh.name = 'fallbackSkullHorns';
  headGroup.add(nasalMesh);

  // Cheek micro-scales
  const headScaleGeom = createScaleGeometry();
  const headScaleTransforms = [];
  for (const side of [-1, 1]) {
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 6; c++) {
        const z = -0.08 + c * 0.044;
        const y = 0.015 + r * 0.022 - c * 0.004;
        const x = side * (0.112 - c * 0.011 - r * 0.006);
        const m = new THREE.Matrix4();
        const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, side * 0.22, -side * (Math.PI * 0.42 - r * 0.12)));
        m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(0.65, 0.65, 0.75));
        headScaleTransforms.push(m);
      }
    }
  }
  const headScales = setShadowFlags(new THREE.InstancedMesh(headScaleGeom, materials.scalePlate, headScaleTransforms.length));
  headScales.name = 'headMicroScales';
  headScaleTransforms.forEach((m, idx) => headScales.setMatrixAt(idx, m));
  headScales.instanceMatrix.needsUpdate = true;
  headGroup.add(headScales);

  // Eyes
  const leftEye = createEyeAssembly(materials, 1);
  leftEye.position.set(0.087, 0.042, 0.072);
  leftEye.rotation.y = 0.55;
  headGroup.add(leftEye);

  const rightEye = createEyeAssembly(materials, -1);
  rightEye.position.set(-0.087, 0.042, 0.072);
  rightEye.rotation.y = -0.55;
  headGroup.add(rightEye);

  // Fallback upper jaw fangs merged into 1 draw call
  const upperFangGeom = createFangGeometry(0.035, 0.0068, 0.0085);
  const upperToothCoords = [
    { z: 0.345, x: 0.018, s: 1.38 },
    { z: 0.305, x: 0.031, s: 1.48 },
    { z: 0.258, x: 0.042, s: 1.05 },
    { z: 0.21, x: 0.05, s: 0.96 },
    { z: 0.162, x: 0.058, s: 0.88 },
    { z: 0.115, x: 0.066, s: 0.78 },
  ];
  const upFangGeoms = [];
  for (const side of [-1, 1]) {
    for (const t of upperToothCoords) {
      const g = upperFangGeom.clone();
      tmpPos.set(side * t.x, -0.006, t.z);
      tmpEuler.set(Math.PI, 0, 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(t.s);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      g.applyMatrix4(tmpMat);
      upFangGeoms.push(g);
    }
  }
  upperFangGeom.dispose();
  const upFangMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(upFangGeoms), materials.clawMetal));
  upFangMesh.name = 'fallbackUpperFangs';
  headGroup.add(upFangMesh);
  upFangGeoms.forEach((g) => g.dispose());

  // Articulated lower jaw group
  const jawGroup = new THREE.Group();
  jawGroup.name = 'dragonJaw';
  jawGroup.position.set(0, -0.035, -0.02);
  headGroup.add(jawGroup);

  jawGroup.add(setShadowFlags(new THREE.Mesh(createMandibleGeometry(), materials.primaryArmor)));

  // Gular throat pouch (expands during inhale, roar, and flame breath!)
  const gularGeom = new THREE.SphereGeometry(0.052, 10, 8);
  gularGeom.scale(1.15, 0.65, 2.2);
  const gularPouch = setShadowFlags(new THREE.Mesh(gularGeom, materials.underbelly));
  gularPouch.position.set(0, -0.032, 0.09);
  jawGroup.add(gularPouch);

  // Chin plate + forked tongue merged into 1 accentTrim draw call on jaw
  const jawTrimGeoms = [];
  const chinPlateGeom = createBeveledPlateGeometry(0.048, 0.013, 0.092, 0.004, -0.004, 0.75);
  chinPlateGeom.rotateX(-0.14);
  chinPlateGeom.translate(0, -0.03, 0.26);
  jawTrimGeoms.push(chinPlateGeom);
  const tongueStem = createBeveledPlateGeometry(0.022, 0.006, 0.18, 0.002, 0.002, 0.75);
  tongueStem.translate(0, 0.01, 0.15);
  jawTrimGeoms.push(tongueStem);
  const forkGeom = new THREE.ConeGeometry(0.0065, 0.058, 5);
  forkGeom.rotateX(Math.PI * 0.5);
  for (const side of [-1, 1]) {
    const fg = forkGeom.clone();
    fg.rotateY(side * 0.24);
    fg.translate(side * 0.01, 0.01, 0.256);
    jawTrimGeoms.push(fg);
  }
  forkGeom.dispose();
  jawGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(jawTrimGeoms), materials.accentTrim)));
  jawTrimGeoms.forEach((g) => g.dispose());

  // Fallback lower spikes + fangs
  const chinSpikeGeom = createSpikeGeometry(0.055, 0.012, 0.028);
  const loSpikeGeoms = [];
  for (const side of [-1, 1]) {
    const g = chinSpikeGeom.clone();
    tmpPos.set(side * 0.024, -0.032, 0.25);
    tmpEuler.set(Math.PI - 0.38, 0, side * 0.14);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(1, 1, 1);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    g.applyMatrix4(tmpMat);
    loSpikeGeoms.push(g);
  }
  chinSpikeGeom.dispose();
  const loSpikeMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(loSpikeGeoms), materials.hornMetal));
  loSpikeMesh.name = 'fallbackLowerSpikes';
  jawGroup.add(loSpikeMesh);
  loSpikeGeoms.forEach((g) => g.dispose());

  const lowerFangGeom = createFangGeometry(0.031, 0.006, 0.0075);
  const lowerToothCoords = [
    { z: 0.34, x: 0.016, s: 1.28 },
    { z: 0.3, x: 0.029, s: 1.34 },
    { z: 0.252, x: 0.039, s: 0.96 },
    { z: 0.205, x: 0.047, s: 0.88 },
    { z: 0.158, x: 0.055, s: 0.8 },
    { z: 0.112, x: 0.062, s: 0.72 },
  ];
  const loFangGeoms = [];
  for (const side of [-1, 1]) {
    for (const t of lowerToothCoords) {
      const g = lowerFangGeom.clone();
      g.scale(t.s, t.s, t.s);
      g.translate(side * t.x, 0.008, t.z);
      loFangGeoms.push(g);
    }
  }
  lowerFangGeom.dispose();
  const loFangMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(loFangGeoms), materials.clawMetal));
  loFangMesh.name = 'fallbackLowerSpikes';
  jawGroup.add(loFangMesh);
  loFangGeoms.forEach((g) => g.dispose());

  // Glowing inner furnace throat mesh + slats
  const throatGlowGeom = new THREE.SphereGeometry(0.052, 12, 10);
  throatGlowGeom.scale(0.95, 0.72, 1.45);
  const throatGlowMesh = setShadowFlags(new THREE.Mesh(throatGlowGeom, materials.forgeGlow), false, false);
  throatGlowMesh.position.set(0, -0.008, 0.04);
  headGroup.add(throatGlowMesh);

  const slatGeoms = [];
  const slatGeom = createBeveledPlateGeometry(0.072, 0.004, 0.01, 0.001, 0.002, 1.0);
  for (let s = 0; s < 3; s++) {
    const g = slatGeom.clone();
    g.rotateX(0.28);
    g.translate(0, -0.018 + s * 0.013, 0.095);
    slatGeoms.push(g);
  }
  slatGeom.dispose();
  headGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(slatGeoms), materials.hornMetal)));
  slatGeoms.forEach((g) => g.dispose());

  const breathOrigin = new THREE.Object3D();
  breathOrigin.name = 'breathOrigin';
  breathOrigin.position.set(0, -0.018, 0.22);
  headGroup.add(breathOrigin);

  return {
    headGroup,
    jawGroup,
    leftEye,
    rightEye,
    leftBrow,
    rightBrow,
    leftNostril: nostrils[0],
    rightNostril: nostrils[1],
    gularPouch,
    throatGlowMesh,
    breathOrigin,
  };
}

function sampleTorsoCrossSection(z, theta) {
  const t = clamp((z + 0.48) / 0.94, 0, 1);
  const chestProfile = Math.exp(-Math.pow((t - 0.72) / 0.26, 2));
  const hipProfile = Math.exp(-Math.pow((t - 0.14) / 0.18, 2));
  const rx = 0.105 + chestProfile * 0.135 + hipProfile * 0.055;
  const ryTop = 0.095 + chestProfile * 0.125 + hipProfile * 0.045;
  const ryBot = 0.085 + chestProfile * 0.105 + hipProfile * 0.032;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const x = cosT * rx;
  let y = sinT >= 0 ? sinT * ryTop : sinT * ryBot;

  if (sinT < -0.65 && t > 0.4) {
    const keelStrength = Math.sin(clamp((t - 0.4) / 0.55, 0, 1) * Math.PI);
    y -= 0.036 * keelStrength * (-sinT - 0.65) * 2.5;
  }
  if (sinT > 0.82) y += 0.016;
  return new THREE.Vector3(x, y, z);
}

function buildTorsoLoftSlice(zStart, zEnd, zSteps, radialSegs, originZ) {
  const rings = [];
  for (let i = 0; i < zSteps; i++) {
    const t = i / (zSteps - 1);
    const z = zStart + t * (zEnd - zStart);
    const ring = [];
    for (let s = 0; s < radialSegs; s++) {
      const pt = sampleTorsoCrossSection(z, (s / radialSegs) * TWO_PI);
      pt.z -= originZ;
      ring.push(pt);
    }
    rings.push(ring);
  }
  return buildLoftedGeometry(rings, { closedStart: true, closedEnd: true, sharpFacets: false });
}

/**
 * Builds a 3-segment articulated torso hierarchy (Pelvis -> Mid-Thorax -> Chest)
 * with merged static armor/trim/vents and instanced 3D lancet scales for low draw calls.
 */
export function createTorsoGeometryParts(materials) {
  const torsoGroup = new THREE.Group();
  torsoGroup.name = 'dragonTorso';

  const pelvisGroup = new THREE.Group();
  pelvisGroup.name = 'pelvisSegment';
  pelvisGroup.position.set(0, 0, -0.26);
  torsoGroup.add(pelvisGroup);

  const midThoraxGroup = new THREE.Group();
  midThoraxGroup.name = 'midThoraxSegment';
  midThoraxGroup.position.set(0, 0, 0.22); // world z = -0.04
  pelvisGroup.add(midThoraxGroup);

  const chestGroup = new THREE.Group();
  chestGroup.name = 'chestSegment';
  chestGroup.position.set(0, 0, 0.24); // world z = +0.20
  midThoraxGroup.add(chestGroup);

  // 3-segment sculpted armor hulls
  pelvisGroup.add(setShadowFlags(new THREE.Mesh(buildTorsoLoftSlice(-0.48, -0.14, 7, 18, -0.26), materials.primaryArmor)));
  midThoraxGroup.add(setShadowFlags(new THREE.Mesh(buildTorsoLoftSlice(-0.2, 0.14, 7, 18, -0.04), materials.primaryArmor)));

  // Chest hull + merged breastplates (mounted on chestGroup, local z = world z - 0.20)
  const chestArmorGeoms = [buildTorsoLoftSlice(0.06, 0.46, 9, 20, 0.2)];
  const breastPlateGeom = createBeveledPlateGeometry(0.24, 0.044, 0.145, 0.009, 0.012, 0.84);
  const trimBandGeom = createBeveledPlateGeometry(0.252, 0.013, 0.024, 0.004, 0.012, 0.86);
  const rivetGeom = createRivetGeometry(0.0085);
  const chestTrimGeoms = [];

  const tmpMat = new THREE.Matrix4();
  const tmpEuler = new THREE.Euler();
  const tmpQuat = new THREE.Quaternion();
  const tmpPos = new THREE.Vector3();
  const tmpScale = new THREE.Vector3();

  for (let i = 0; i < 4; i++) {
    const scale = 1 - i * 0.12;
    const rx = -0.48 - i * 0.08;
    const pg = breastPlateGeom.clone();
    tmpPos.set(0, -0.145 + i * 0.036, 0.16 + i * 0.072 - 0.2);
    tmpEuler.set(rx, 0, 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(scale, 1, 1);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    pg.applyMatrix4(tmpMat);
    chestArmorGeoms.push(pg);

    const tg = trimBandGeom.clone();
    tmpPos.set(0, -0.165 + i * 0.036, 0.12 + i * 0.072 - 0.2);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    tg.applyMatrix4(tmpMat);
    chestTrimGeoms.push(tg);

    for (const side of [-1, 1]) {
      const rg = rivetGeom.clone();
      rg.translate(side * 0.095 * scale, -0.145 + i * 0.036, 0.18 + i * 0.072 - 0.2);
      chestTrimGeoms.push(rg);
    }
  }
  breastPlateGeom.dispose();
  trimBandGeom.dispose();
  rivetGeom.dispose();

  for (const side of [-1, 1]) {
    const cowlG = createBeveledPlateGeometry(0.09, 0.026, 0.14, 0.006, 0.008, 0.8);
    tmpPos.set(side * 0.135, 0.26, 0.11 - 0.2);
    tmpEuler.set(0.2, side * 0.18, -side * 0.48);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(1, 1, 1);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    cowlG.applyMatrix4(tmpMat);
    chestTrimGeoms.push(cowlG);
  }

  chestGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(chestArmorGeoms), materials.primaryArmor)));
  chestArmorGeoms.forEach((g) => g.dispose());
  chestGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(chestTrimGeoms), materials.accentTrim)));
  chestTrimGeoms.forEach((g) => g.dispose());

  // Fallback shoulder pauldrons (tagged on torsoGroup / chestGroup for Blender swap)
  const pauldronGeom = new THREE.SphereGeometry(0.142, 12, 10, 0, Math.PI, 0, Math.PI * 0.65);
  pauldronGeom.scale(0.85, 0.92, 1.25);
  const pauldronTrimGeom = new THREE.TorusGeometry(0.12, 0.011, 6, 16, Math.PI * 0.85);
  const pauldronSpikeGeom = createSpikeGeometry(0.088, 0.02, 0.042);

  for (const side of [-1, 1]) {
    const pauldronGroup = new THREE.Group();
    pauldronGroup.name = 'fallbackShoulderPauldron';
    pauldronGroup.position.set(side * 0.21, 0.055, 0.06); // relative to chestGroup (world z = 0.26)
    pauldronGroup.rotation.set(0.18, side * 0.18, -side * 0.55);
    pauldronGroup.add(setShadowFlags(new THREE.Mesh(pauldronGeom, materials.primaryArmor)));
    const pTrim = setShadowFlags(new THREE.Mesh(pauldronTrimGeom, materials.accentTrim));
    pTrim.rotation.x = Math.PI * 0.5;
    pTrim.position.y = 0.015;
    pauldronGroup.add(pTrim);
    const pSpike = setShadowFlags(new THREE.Mesh(pauldronSpikeGeom, materials.hornMetal));
    pSpike.position.set(side * 0.025, 0.105, -0.02);
    pSpike.rotation.z = -side * 0.28;
    pauldronGroup.add(pSpike);
    chestGroup.add(pauldronGroup);
  }

  // Dorsal spine blades (1 InstancedMesh of 9 blades; cleanly swapped by Blender GLB)
  const dorsalBladeGeom = createSpikeGeometry(0.135, 0.028, 0.065);
  const dorsalCount = 9;
  const spineEntries = [];
  const spineInst = setShadowFlags(new THREE.InstancedMesh(dorsalBladeGeom, materials.hornMetal, dorsalCount));
  spineInst.name = 'fallbackSpineBlade';
  const spM = new THREE.Matrix4();
  const spS = new THREE.Vector3();
  const spQ = new THREE.Quaternion();
  const spP = new THREE.Vector3();
  for (let i = 0; i < dorsalCount; i++) {
    const t = i / (dorsalCount - 1);
    const z = 0.37 - t * 0.8;
    const topPt = sampleTorsoCrossSection(z, Math.PI * 0.5);
    const s = 0.74 + 0.46 * Math.sin(t * Math.PI * 0.85 + 0.2);
    const parent = z >= 0.08 ? chestGroup : z >= -0.15 ? midThoraxGroup : pelvisGroup;
    const localZ = z >= 0.08 ? z - 0.2 : z >= -0.15 ? z + 0.04 : z + 0.26;
    const anchor = new THREE.Object3D();
    anchor.position.set(0, topPt.y - 0.01, localZ);
    anchor.scale.set(s, s, s);
    parent.add(anchor);
    spP.copy(anchor.position);
    spS.set(s, s, s);
    spM.compose(spP, spQ, spS);
    spineInst.setMatrixAt(i, spM);
    spineEntries.push({ anchor, index: i });
  }
  spineInst.instanceMatrix.needsUpdate = true;
  spineInst.userData.spineEntries = spineEntries;
  torsoGroup.add(spineInst);

  // Merged ventral belly scutes on midThorax
  const scuteGeoms = [];
  const scuteGeom = new THREE.CylinderGeometry(0.145, 0.155, 0.085, 12, 1, false, -Math.PI * 0.42, Math.PI * 0.84);
  scuteGeom.rotateZ(Math.PI * 0.5);
  scuteGeom.rotateY(Math.PI * 0.5);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const z = -0.38 + t * 0.68;
    const botPt = sampleTorsoCrossSection(z, -Math.PI * 0.5);
    const widthScale = 0.68 + 0.36 * Math.sin(t * Math.PI);
    const sg = scuteGeom.clone();
    tmpPos.set(0, botPt.y + 0.085, z + 0.04);
    tmpEuler.set(0.12, 0, 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(widthScale, 0.68, 1.0);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    sg.applyMatrix4(tmpMat);
    scuteGeoms.push(sg);
  }
  scuteGeom.dispose();
  midThoraxGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(scuteGeoms), materials.underbelly)));
  scuteGeoms.forEach((g) => g.dispose());

  // Merged glowing chest heat-vent strips on chestGroup
  const ventGeoms = [];
  const ventGeom = createBeveledPlateGeometry(0.012, 0.015, 0.075, 0.002, 0, 0.9);
  for (const side of [-1, 1]) {
    for (let v = 0; v < 4; v++) {
      const z = 0.04 + v * 0.085;
      const surfacePt = sampleTorsoCrossSection(z, side > 0 ? -0.32 : Math.PI + 0.32);
      const vg = ventGeom.clone();
      tmpPos.set(surfacePt.x * 0.98, surfacePt.y - 0.01, z - 0.2);
      tmpEuler.set(-0.2, side * 0.25, -side * 0.42);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(1, 1, 1);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      vg.applyMatrix4(tmpMat);
      ventGeoms.push(vg);
    }
  }
  ventGeom.dispose();
  chestGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(ventGeoms), materials.forgeGlow), false, false));
  ventGeoms.forEach((g) => g.dispose());

  // Instanced 3D flank & dorsal scales across chest, midThorax, and pelvis
  const scaleGeom = createScaleGeometry();
  const buckets = { chest: [], mid: [], pelvis: [] };
  const zRows = 14;
  const angularCols = 14;

  for (let r = 0; r < zRows; r++) {
    const t = r / (zRows - 1);
    const z = 0.395 - t * 0.83;
    const stagger = (r & 1) ? 0.5 : 0;

    for (let c = 0; c < angularCols; c++) {
      const u = (c + stagger * 0.85) / (angularCols - 1);
      const theta = -0.22 * Math.PI + u * 1.44 * Math.PI;
      if (Math.abs(theta - Math.PI * 0.5) < 0.13) continue;

      const pt = sampleTorsoCrossSection(z, theta);
      const ptNext = sampleTorsoCrossSection(z - 0.02, theta);
      const ptAng = sampleTorsoCrossSection(z, theta + 0.05);

      const tangentZ = new THREE.Vector3().subVectors(pt, ptNext).normalize();
      const tangentA = new THREE.Vector3().subVectors(ptAng, pt).normalize();
      const outward = new THREE.Vector3().crossVectors(tangentA, tangentZ).normalize();
      if (outward.x * pt.x + outward.y * pt.y < 0) outward.negate();

      const basisX = new THREE.Vector3().crossVectors(outward, tangentZ).normalize();
      const mat = new THREE.Matrix4().makeBasis(basisX, outward, tangentZ);
      mat.multiply(new THREE.Matrix4().makeRotationX(-0.2));

      const sScale = 1.22 + (1 - Math.abs(t - 0.5)) * 0.42;
      mat.scale(new THREE.Vector3(sScale, sScale, sScale * 1.2));

      const targetBucket = z >= 0.08 ? 'chest' : z >= -0.15 ? 'mid' : 'pelvis';
      const zOff = z >= 0.08 ? -0.2 : z >= -0.15 ? 0.04 : 0.26;
      const pos = pt.clone().addScaledVector(outward, 0.005);
      pos.z += zOff;
      mat.setPosition(pos);

      buckets[targetBucket].push({ mat, shade: 0.85 + ((r * 7 + c * 13) % 11) * 0.015 });
    }
  }

  const colorTmp = new THREE.Color();
  const mountInst = (parent, items, name) => {
    if (!items.length) return;
    const inst = setShadowFlags(new THREE.InstancedMesh(scaleGeom, materials.scalePlate, items.length));
    inst.name = name;
    for (let i = 0; i < items.length; i++) {
      inst.setMatrixAt(i, items[i].mat);
      const s = items[i].shade;
      colorTmp.setRGB(s, s, s * 1.03);
      inst.setColorAt(i, colorTmp);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    parent.add(inst);
  };

  mountInst(chestGroup, buckets.chest, 'chestScales');
  mountInst(midThoraxGroup, buckets.mid, 'midThoraxScales');
  mountInst(pelvisGroup, buckets.pelvis, 'pelvisScales');

  torsoGroup.userData.segments = { pelvisGroup, midThoraxGroup, chestGroup };
  return torsoGroup;
}

function sampleChainAt(points, t, out) {
  if (!points || points.length === 0) return out.set(0, 0, 0);
  if (points.length === 1) return out.copy(points[0]);
  const clamped = clamp(t, 0, 1);
  const scaled = clamped * (points.length - 1);
  const idx = Math.min(Math.floor(scaled), points.length - 2);
  const localT = scaled - idx;
  return out.lerpVectors(points[idx], points[idx + 1], localT);
}

export function createWingMembraneGeometry(segmentsPerPanel = 10) {
  const segs = Math.max(2, Math.floor(segmentsPerPanel));
  const panelCount = 4;
  const cols = segs + 1;
  const rows = segs + 1;
  const vertsPerPanel = cols * rows;
  const totalVerts = panelCount * vertsPerPanel;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = [];

  for (let p = 0; p < panelCount; p++) {
    const baseVertex = p * vertsPerPanel;
    for (let r = 0; r < rows; r++) {
      const v = r / segs;
      for (let c = 0; c < cols; c++) {
        const u = c / segs;
        const idx = baseVertex + r * cols + c;
        uvs[idx * 2] = (p + u) / panelCount;
        uvs[idx * 2 + 1] = v;
      }
    }

    for (let r = 0; r < segs; r++) {
      for (let c = 0; c < segs; c++) {
        const a = baseVertex + r * cols + c;
        const b = a + 1;
        const d = a + cols;
        const e = d + 1;
        indices.push(a, d, b);
        indices.push(b, d, e);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.userData.segmentsPerPanel = segs;

  const defaultChains = [
    [new THREE.Vector3(0.1, 0.0, 0.0), new THREE.Vector3(0.05, -0.05, -0.22), new THREE.Vector3(0.0, -0.1, -0.46)],
    [new THREE.Vector3(0.55, 0.14, 0.1), new THREE.Vector3(0.75, 0.1, -0.16), new THREE.Vector3(0.85, 0.02, -0.45)],
    [new THREE.Vector3(0.55, 0.14, 0.1), new THREE.Vector3(0.95, 0.16, 0.04), new THREE.Vector3(1.22, 0.08, -0.18)],
    [new THREE.Vector3(0.55, 0.14, 0.1), new THREE.Vector3(1.08, 0.22, 0.18), new THREE.Vector3(1.48, 0.14, 0.02)],
    [new THREE.Vector3(0.55, 0.14, 0.1), new THREE.Vector3(1.16, 0.28, 0.3), new THREE.Vector3(1.68, 0.24, 0.22)],
  ];
  updateWingMembraneGeometry(geometry, defaultChains);
  return geometry;
}

export function updateWingMembraneGeometry(geometry, localAnchorChains) {
  if (!geometry || !Array.isArray(localAnchorChains) || localAnchorChains.length < 5) {
    return geometry;
  }

  const segs = geometry.userData.segmentsPerPanel || 10;
  const cols = segs + 1;
  const rows = segs + 1;
  const vertsPerPanel = cols * rows;
  const posAttr = geometry.attributes.position;
  const posArray = posAttr.array;

  for (let p = 0; p < 4; p++) {
    const chainA = localAnchorChains[p];
    const chainB = localAnchorChains[p + 1];
    const baseVertex = p * vertsPerPanel;

    for (let r = 0; r < rows; r++) {
      const v = r / segs;
      sampleChainAt(chainA, v, _scratchA);
      sampleChainAt(chainB, v, _scratchB);

      for (let c = 0; c < cols; c++) {
        const u = c / segs;
        _scratchP.lerpVectors(_scratchA, _scratchB, u);

        const arch = Math.sin(u * Math.PI);
        if (arch > 1e-4 && v > 0.02) {
          sampleChainAt(chainA, 0, _scratchLead);
          sampleChainAt(chainB, 0, _scratchTrail);
          _scratchLead.lerp(_scratchTrail, u);

          sampleChainAt(chainA, 1, _scratchTrail);
          sampleChainAt(chainB, 1, _scratchSpan);
          _scratchTrail.lerp(_scratchSpan, u);

          const scallop = 0.14 * arch * Math.pow(v, 1.85);
          _scratchP.addScaledVector(_scratchLead, scallop);
          _scratchP.addScaledVector(_scratchTrail, -scallop);

          _scratchSpan.subVectors(_scratchB, _scratchA);
          _scratchChord.subVectors(_scratchTrail, _scratchLead);
          _scratchNorm.crossVectors(_scratchSpan, _scratchChord);
          if (_scratchNorm.lengthSq() > 1e-8) _scratchNorm.normalize();
          else _scratchNorm.copy(_scratchFallback);
          const ribFold = arch * (0.011 * Math.sin(v * Math.PI * 3.5) + 0.008 * Math.sin(v * Math.PI));
          _scratchP.addScaledVector(_scratchNorm, ribFold);
        }

        const outIdx = (baseVertex + r * cols + c) * 3;
        posArray[outIdx] = _scratchP.x;
        posArray[outIdx + 1] = _scratchP.y;
        posArray[outIdx + 2] = _scratchP.z;
      }
    }
  }

  posAttr.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Builds an armored dragon talon foot resting cleanly at local y = 0 with
 * articulated toe groups (`userData.toes`) that splay on plant and curl during swing/flight.
 */
export function createTalonFootParts(materials, side = 1) {
  const footGroup = new THREE.Group();
  footGroup.name = side > 0 ? 'leftTalonFoot' : 'rightTalonFoot';

  const collarGeom = createArmoredLimbShellGeometry(0.052, 0.068, 0.056, 0.006, 'z', 1);
  collarGeom.rotateX(-Math.PI * 0.5);
  collarGeom.translate(0, 0.052, -0.01);
  const shieldGeom = createBeveledPlateGeometry(0.112, 0.036, 0.115, 0.008, 0.008, 0.78);
  shieldGeom.rotateX(0.24);
  shieldGeom.translate(0, 0.042, 0.025);
  const padGeom = new THREE.CylinderGeometry(0.052, 0.06, 0.026, 8);
  padGeom.translate(0, 0.014, 0.005);
  footGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries([collarGeom, shieldGeom, padGeom]), materials.primaryArmor)));
  collarGeom.dispose();
  shieldGeom.dispose();
  padGeom.dispose();

  const phalanxProxGeom = createArmoredLimbShellGeometry(0.044, 0.019, 0.015, 0.004, 'z', 1);
  const phalanxDistGeom = createArmoredLimbShellGeometry(0.034, 0.015, 0.012, 0.003, 'z', 1);
  const knucklePinGeom = createRivetGeometry(0.0085);
  const clawGeom = createTwistedHornGeometry(
    0.08,
    0.014,
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0.005, 0.026),
      new THREE.Vector3(0, -0.012, 0.056),
      new THREE.Vector3(0, -0.024, 0.078),
    ],
    0.4,
  );

  const toesGroup = new THREE.Group();
  toesGroup.name = 'articulatedToes';
  const toeProxGeoms = [];
  const toeDistGeoms = [];
  const toeClawGeoms = [];
  const toePinGeoms = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();

  const toeAngles = [-0.42, 0, 0.42];
  for (let i = 0; i < toeAngles.length; i++) {
    const yaw = toeAngles[i] * side;
    const lenScale = i === 1 ? 1.15 : 0.96;
    p.set(Math.sin(yaw) * 0.038, 0.024, 0.042);
    e.set(0, yaw, 0);
    q.setFromEuler(e);

    const gProx = phalanxProxGeom.clone();
    s.set(1, 1, lenScale);
    m.compose(p, q, s);
    gProx.applyMatrix4(m);
    toeProxGeoms.push(gProx);

    const distOffset = new THREE.Vector3(0, -0.002, 0.042 * lenScale).applyQuaternion(q).add(p);
    const gDist = phalanxDistGeom.clone();
    m.compose(distOffset, q, s);
    gDist.applyMatrix4(m);
    toeDistGeoms.push(gDist);

    const clawOffset = new THREE.Vector3(0, -0.002, 0.075 * lenScale).applyQuaternion(q).add(p);
    const gClaw = clawGeom.clone();
    s.setScalar(lenScale * 0.92);
    m.compose(clawOffset, q, s);
    gClaw.applyMatrix4(m);
    toeClawGeoms.push(gClaw);

    const pinOffset = new THREE.Vector3(0, 0.012, 0.042 * lenScale).applyQuaternion(q).add(p);
    const gPin = knucklePinGeom.clone();
    s.set(1, 1, 1);
    m.compose(pinOffset, q, s);
    gPin.applyMatrix4(m);
    toePinGeoms.push(gPin);
  }

  // Rear dewclaw merged cleanly into foot base
  p.set(-side * 0.016, 0.028, -0.042);
  e.set(0, Math.PI - side * 0.18, 0);
  q.setFromEuler(e);
  const gDewSeg = phalanxProxGeom.clone();
  s.set(0.85, 0.85, 0.72);
  m.compose(p, q, s);
  gDewSeg.applyMatrix4(m);
  toeProxGeoms.push(gDewSeg);

  const dewClawOffset = new THREE.Vector3(0, 0, 0.036).applyQuaternion(q).add(p);
  const gDewClaw = clawGeom.clone();
  s.setScalar(0.76);
  m.compose(dewClawOffset, q, s);
  gDewClaw.applyMatrix4(m);
  toeClawGeoms.push(gDewClaw);

  phalanxProxGeom.dispose();
  phalanxDistGeom.dispose();
  knucklePinGeom.dispose();
  clawGeom.dispose();

  const proxMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(toeProxGeoms), materials.scalePlate));
  const distMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(toeDistGeoms), materials.primaryArmor));
  const clawMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(toeClawGeoms), materials.clawMetal));
  const pinMesh = setShadowFlags(new THREE.Mesh(mergeGeometries(toePinGeoms), materials.accentTrim));
  toeProxGeoms.forEach((g) => g.dispose());
  toeDistGeoms.forEach((g) => g.dispose());
  toeClawGeoms.forEach((g) => g.dispose());
  toePinGeoms.forEach((g) => g.dispose());

  toesGroup.add(proxMesh, distMesh, clawMesh, pinMesh);
  footGroup.add(toesGroup);
  footGroup.userData.toes = [toesGroup];
  footGroup.userData.toesGroup = toesGroup;
  return footGroup;
}

export function createTailBladeTip(materials) {
  const tipGroup = new THREE.Group();
  tipGroup.name = 'tailBladeTip';

  const collarGeom = new THREE.CylinderGeometry(0.034, 0.038, 0.045, 10);
  collarGeom.rotateX(Math.PI * 0.5);
  collarGeom.translate(0, 0, -0.018);
  const spineGeom = createBeveledPlateGeometry(0.018, 0.022, 0.24, 0.004, 0.004, 0.72);
  spineGeom.translate(0, 0.014, -0.155);
  tipGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries([collarGeom, spineGeom]), materials.accentTrim)));
  collarGeom.dispose();
  spineGeom.dispose();

  const bladeRings = [
    [
      new THREE.Vector3(-0.024, 0, -0.03),
      new THREE.Vector3(0, -0.016, -0.03),
      new THREE.Vector3(0.024, 0, -0.03),
      new THREE.Vector3(0, 0.02, -0.03),
    ],
    [
      new THREE.Vector3(-0.108, -0.004, -0.13),
      new THREE.Vector3(0, -0.022, -0.12),
      new THREE.Vector3(0.108, -0.004, -0.13),
      new THREE.Vector3(0, 0.028, -0.12),
    ],
    [
      new THREE.Vector3(-0.072, -0.002, -0.23),
      new THREE.Vector3(0, -0.015, -0.22),
      new THREE.Vector3(0.072, -0.002, -0.23),
      new THREE.Vector3(0, 0.022, -0.22),
    ],
  ];
  const mainBladeGeom = buildLoftedGeometry(bladeRings, {
    closedStart: true,
    closedEnd: true,
    endApex: new THREE.Vector3(0, 0.002, -0.365),
    sharpFacets: true,
  });
  tipGroup.add(setShadowFlags(new THREE.Mesh(mainBladeGeom, materials.primaryArmor)));

  const flukeGeom = createSpikeGeometry(0.092, 0.016, 0.044);
  const flukes = [];
  for (const side of [-1, 1]) {
    const fg = flukeGeom.clone();
    fg.rotateZ(-side * 0.92);
    fg.rotateX(-Math.PI * 0.5);
    fg.translate(side * 0.082, 0.0, -0.12);
    flukes.push(fg);
  }
  flukeGeom.dispose();
  tipGroup.add(setShadowFlags(new THREE.Mesh(mergeGeometries(flukes), materials.clawMetal)));
  flukes.forEach((g) => g.dispose());

  return tipGroup;
}

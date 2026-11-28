import * as THREE from 'three';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Open cone with a ragged, seeded hem (deterministic: the seam vertices share their jitter). */
export function buildWraithGeometry() {
  const radial = 7;
  const geo = new THREE.ConeGeometry(0.42, 1.6, radial, 4, true);
  const rnd = mulberry32(0xd1a6);
  const dy = [];
  const dr = [];
  for (let i = 0; i < radial; i++) {
    dy.push((rnd() - 0.5) * 0.46);
    dr.push(1 + (rnd() - 0.5) * 0.5);
  }
  const pos = geo.attributes.position;
  const stride = radial + 1;
  for (let v = 0; v < pos.count; v++) {
    const ring = Math.floor(v / stride);
    if (ring < 3) continue; // only the lowest two rings are ragged
    const k = (v % stride) % radial;
    const w = ring === 4 ? 1 : 0.35;
    pos.setY(v, pos.getY(v) + dy[k] * w);
    pos.setX(v, pos.getX(v) * (1 + (dr[k] - 1) * w));
    pos.setZ(v, pos.getZ(v) * (1 + (dr[k] - 1) * w));
  }
  geo.computeVertexNormals();
  return geo;
}

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const LIGHTING_PRESETS = [
  { id: 'stormRuins', label: 'Storm Ruins' },
  { id: 'forgeStudio', label: 'Volcanic Ember' },
  { id: 'obsidianGallery', label: 'Moonlit Obsidian' },
];

const UP_VEC = new THREE.Vector3(0, 1, 0);
const TORSO_SCALE_BATCH_NAMES = new Set(['chestScales', 'midThoraxScales', 'pelvisScales', 'headMicroScales']);
const STATIC_SCALE_SCRATCH = new THREE.Matrix4();

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic C1-continuous volcanic basalt & ruined courtyard terrain heightfield.
 * Flat weathered stone courtyard near (0,0,0) transitions smoothly into rugged volcanic ridges.
 */
export function getTerrainHeight(x, z) {
  const nx = Number.isFinite(x) ? x : 0;
  const nz = Number.isFinite(z) ? z : 0;
  const r = Math.hypot(nx, nz);
  if (r <= 5.8) return 0;

  const ridgeBlend = smoothstep(5.8, 12.5, r);
  const macro =
    Math.sin(nx * 0.11 + 0.4) * Math.cos(nz * 0.12 - 0.3) * 1.45 +
    Math.sin((nx + nz) * 0.075) * 0.95;
  const micro =
    Math.sin(nx * 0.42 + nz * 0.31) * 0.16 +
    Math.cos(nz * 0.37 - nx * 0.24) * 0.14;
  const basinRim = smoothstep(16.0, 44.0, r) * 3.8;
  return (macro + micro + basinRim) * ridgeBlend;
}

/**
 * Consolidates static torso/head scale InstancedMeshes into 1 dynamic InstancedMesh,
 * merges unnamed sibling leaf meshes sharing parent + material, and keeps shadow casting
 * strictly on 5 core dragon hulls so total RenderPass draw calls stay <= 90 and tris <= 85,000.
 */
export function optimizeDragonShadowCasters(root) {
  if (!root) return () => {};

  // 1. Merge unnamed sibling leaf meshes sharing exact same parent transform and material
  const parents = [];
  root.traverse((obj) => {
    if (obj.children && obj.children.length > 1) parents.push(obj);
  });

  for (const parent of parents) {
    const buckets = new Map();
    for (const child of parent.children) {
      const canMerge =
        child.isMesh &&
        !child.isInstancedMesh &&
        child.children.length === 0 &&
        child.geometry &&
        child.material &&
        !Array.isArray(child.material) &&
        (!child.name || /^blender_/.test(child.name));
      if (canMerge) {
        const list = buckets.get(child.material);
        if (list) list.push(child);
        else buckets.set(child.material, [child]);
      }
    }
    for (const [mat, list] of buckets.entries()) {
      if (list.length < 2) continue;
      const geoms = [];
      let allCastShadow = false;
      let anyReceiveShadow = false;
      for (const m of list) {
        m.updateMatrix();
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        g.applyMatrix4(m.matrix);
        if (!g.attributes.normal) g.computeVertexNormals();
        if (!g.attributes.uv) {
          const count = g.attributes.position.count;
          g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
        }
        for (const key of Object.keys(g.attributes)) {
          if (key !== 'position' && key !== 'normal' && key !== 'uv') {
            g.deleteAttribute(key);
          }
        }
        geoms.push(g);
        if (m.castShadow) allCastShadow = true;
        if (m.receiveShadow) anyReceiveShadow = true;
      }
      const merged = mergeGeometries(geoms, false);
      for (const g of geoms) g.dispose();
      if (!merged) continue;
      const combined = new THREE.Mesh(merged, mat);
      combined.name = list[0].parent?.name ? `${list[0].parent.name}_merged` : 'dragonHullMerged';
      combined.castShadow = allCastShadow;
      combined.receiveShadow = anyReceiveShadow;
      for (const m of list) {
        parent.remove(m);
        m.geometry.dispose();
      }
      parent.add(combined);
    }
  }

  // 2. Batch static torso & head scale InstancedMeshes into a single draw call (saves 3 calls)
  let syncConsolidatedScales = null;
  if (!root.getObjectByName('dragonConsolidatedScales')) {
    const scaleBatches = [];
    root.traverse((obj) => {
      if (obj.isInstancedMesh && obj.visible && TORSO_SCALE_BATCH_NAMES.has(obj.name)) {
        scaleBatches.push(obj);
      }
    });
    if (scaleBatches.length > 1) {
      let totalInstances = 0;
      for (const b of scaleBatches) totalInstances += b.count;

      const consolidated = new THREE.InstancedMesh(
        scaleBatches[0].geometry,
        scaleBatches[0].material,
        totalInstances,
      );
      consolidated.name = 'dragonConsolidatedScales';
      consolidated.castShadow = false;
      consolidated.receiveShadow = true;
      consolidated.frustumCulled = false;
      root.add(consolidated);

      const entries = [];
      for (const b of scaleBatches) {
        const parentBone = b.parent;
        for (let i = 0; i < b.count; i++) {
          const localMat = new THREE.Matrix4();
          b.getMatrixAt(i, localMat);
          entries.push({ parentBone, localMat });
        }
        b.visible = false;
        b.parent.remove(b);
      }

      const rootInv = new THREE.Matrix4();
      syncConsolidatedScales = () => {
        root.updateMatrixWorld(true);
        rootInv.copy(root.matrixWorld).invert();
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          STATIC_SCALE_SCRATCH.multiplyMatrices(e.parentBone.matrixWorld, e.localMat);
          STATIC_SCALE_SCRATCH.premultiply(rootInv);
          consolidated.setMatrixAt(i, STATIC_SCALE_SCRATCH);
        }
        consolidated.instanceMatrix.needsUpdate = true;
      };
      syncConsolidatedScales();
    }
  }

  // 3. Keep shadow casting strictly on 4 major dragon hulls + 1 env batch (~4,800 shadow tris)
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const pName = obj.parent?.name || '';
    if (obj.name === 'wingMembrane' || obj.name === 'tailVertebrae') {
      obj.castShadow = true;
      return;
    }
    if (!obj.isInstancedMesh && pName === 'chestSegment') {
      const idx = obj.geometry.getIndex();
      const tris = idx ? idx.count / 3 : (obj.geometry.attributes.position?.count || 0) / 3;
      obj.castShadow = tris >= 240 && tris <= 650;
      return;
    }
    obj.castShadow = false;
  });

  return syncConsolidatedScales || (() => {});
}

function createBasaltTextures() {
  if (typeof document === 'undefined') {
    return { map: null, bumpMap: null };
  }

  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cctx = colorCanvas.getContext('2d');

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bctx = bumpCanvas.getContext('2d');

  if (!cctx || !bctx) return { map: null, bumpMap: null };

  cctx.fillStyle = '#a4acb8';
  cctx.fillRect(0, 0, size, size);
  bctx.fillStyle = '#808080';
  bctx.fillRect(0, 0, size, size);

  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Volcanic rock pores & grain (mid-light base so vertexColors multiply cleanly without crushing black)
  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 3.5;
    const v = Math.floor(132 + rand() * 76);
    cctx.fillStyle = `rgb(${v},${v + 4},${v + 12})`;
    cctx.fillRect(x, y, r, r);

    const bv = Math.floor(70 + rand() * 115);
    bctx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bctx.fillRect(x, y, r, r);
  }

  // Sharp angular stone fissures
  cctx.strokeStyle = 'rgba(42, 46, 56, 0.78)';
  bctx.strokeStyle = 'rgba(20, 20, 20, 0.82)';
  for (let i = 0; i < 48; i++) {
    let px = rand() * size;
    let py = rand() * size;
    const steps = 4 + Math.floor(rand() * 5);
    cctx.lineWidth = 0.8 + rand() * 1.4;
    bctx.lineWidth = 1.2 + rand() * 1.8;
    cctx.beginPath();
    bctx.beginPath();
    cctx.moveTo(px, py);
    bctx.moveTo(px, py);
    for (let s = 0; s < steps; s++) {
      px += (rand() - 0.5) * 38;
      py += (rand() - 0.5) * 38;
      cctx.lineTo(px, py);
      bctx.lineTo(px, py);
    }
    cctx.stroke();
    bctx.stroke();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(16, 16);

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(16, 16);

  return { map, bumpMap };
}

function createDustTexture() {
  if (typeof document === 'undefined') return null;
  const size = 64;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
  g.addColorStop(0.0, 'rgba(255,255,255,0.95)');
  g.addColorStop(0.45, 'rgba(210,200,195,0.45)');
  g.addColorStop(1.0, 'rgba(0,0,0,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function panel(w, h, color, intensity, pos, rot) {
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (rot) mesh.rotation.set(rot[0], rot[1], rot[2]);
  return mesh;
}

function buildStormEnvironmentTexture(renderer, presetId) {
  const env = new THREE.Scene();
  let key = '#b8cff6';
  let rim = '#ff8a48';
  let sky = '#22314a';
  let ground = '#141112';
  let keyI = 0.85;
  let rimI = 0.68;

  if (presetId === 'forgeStudio') {
    key = '#ffcca0';
    rim = '#9ebcf0';
    sky = '#281d1b';
    ground = '#1b110d';
    keyI = 0.86;
    rimI = 0.66;
  } else if (presetId === 'obsidianGallery') {
    key = '#dce6f8';
    rim = '#8aa8df';
    sky = '#161c28';
    ground = '#0a0c10';
    keyI = 0.88;
    rimI = 0.72;
  }

  env.background = new THREE.Color(sky).multiplyScalar(0.36);

  // Bounded HDR panels (<= 0.96 linear) prevent metallic GGX white blowout
  env.add(panel(9.0, 2.8, key, keyI, [-1.5, 5.4, 0.5], [Math.PI * 0.5, 0, 0]));
  env.add(panel(6.0, 0.8, '#dce6fa', keyI * 0.95, [0, 5.0, -2.6], [Math.PI * 0.5 + 0.25, 0, 0]));
  env.add(panel(0.65, 6.4, rim, rimI, [4.8, 1.8, -1.2], [0, -Math.PI * 0.5, 0]));
  env.add(panel(0.65, 6.4, key, keyI * 0.72, [-4.8, 1.8, 1.2], [0, Math.PI * 0.5, 0]));
  env.add(panel(7.0, 3.0, '#04060a', 1.0, [0, 1.2, -5.2], [0, 0, 0]));
  env.add(panel(12, 12, ground, 1.05, [0, -4, 0], [-Math.PI * 0.5, 0, 0]));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.014);
  env.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
  pmrem.dispose();
  return rt;
}

function buildShatteredPillarGeometry() {
  const parts = [];

  const plinth = new THREE.BoxGeometry(1.28, 0.36, 1.28);
  plinth.translate(0, 0.18, 0);
  parts.push(plinth.toNonIndexed());
  plinth.dispose();

  const baseMolding = new THREE.CylinderGeometry(0.56, 0.68, 0.24, 8);
  baseMolding.translate(0, 0.48, 0);
  parts.push(baseMolding.toNonIndexed());
  baseMolding.dispose();

  const shaft = new THREE.CylinderGeometry(0.45, 0.5, 2.4, 8, 2);
  const pos = shaft.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y > 1.0) {
      // Jagged broken stone crown
      const ang = Math.atan2(pos.getZ(i), pos.getX(i));
      pos.setY(i, y + Math.sin(ang * 3.0) * 0.24 + Math.cos(ang * 2.0) * 0.14);
    }
  }
  shaft.computeVertexNormals();
  shaft.translate(0, 1.78, 0);
  parts.push(shaft.toNonIndexed());
  shaft.dispose();

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  merged.computeVertexNormals();
  return merged;
}

function buildObsidianSpireGeometry() {
  const geo = new THREE.ConeGeometry(0.92, 4.6, 6, 3);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const warp = Math.sin(y * 1.4 + x * 2.1) * 0.14;
    pos.setX(i, x + warp);
    pos.setZ(i, z + Math.cos(y * 1.1 + z * 1.8) * 0.12);
  }
  geo.translate(0, 2.1, 0);
  geo.computeVertexNormals();
  return geo;
}

function buildDeadTreeGeometry() {
  const parts = [];
  const trunk = new THREE.CylinderGeometry(0.11, 0.28, 2.8, 6);
  trunk.rotateZ(0.08);
  trunk.translate(0, 1.35, 0);
  parts.push(trunk.toNonIndexed());
  trunk.dispose();

  const branch1 = new THREE.CylinderGeometry(0.03, 0.1, 1.6, 5);
  branch1.rotateZ(0.68);
  branch1.rotateY(0.4);
  branch1.translate(-0.55, 2.3, 0.18);
  parts.push(branch1.toNonIndexed());
  branch1.dispose();

  const branch2 = new THREE.CylinderGeometry(0.03, 0.09, 1.5, 5);
  branch2.rotateZ(-0.62);
  branch2.rotateY(-0.5);
  branch2.translate(0.5, 2.45, -0.2);
  parts.push(branch2.toNonIndexed());
  branch2.dispose();

  const branch3 = new THREE.CylinderGeometry(0.025, 0.075, 1.2, 5);
  branch3.rotateX(0.55);
  branch3.translate(0.05, 2.75, 0.42);
  parts.push(branch3.toNonIndexed());
  branch3.dispose();

  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  merged.computeVertexNormals();
  return merged;
}

/**
 * Creates the Dark-Fantasy Basalt Ridge & Ruined Gothic Courtyard world environment.
 * Strict draw-call & polygon budget: <= 15,000 env tris & ~7-9 draw calls total.
 */
export function createDarkFantasyEnvironment(renderer, scene) {
  const group = new THREE.Group();
  group.name = 'darkFantasyWorld';
  scene.add(group);

  let envRT = null;
  const colliders = [];

  // ---------------------------------------------------------------------------
  // 1. Stormy Moonlit Sky Dome Shader (with periodic distant lightning)
  // ---------------------------------------------------------------------------
  const skyGeo = new THREE.SphereGeometry(120, 20, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uLightning: { value: 0 },
      uSkyTop: { value: new THREE.Color('#192842') },
      uSkyMid: { value: new THREE.Color('#2c4266') },
      uHorizonGlow: { value: new THREE.Color('#66301d') },
      uMoonDir: { value: new THREE.Vector3(-0.42, 0.32, -0.85).normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uLightning;
      uniform vec3 uSkyTop;
      uniform vec3 uSkyMid;
      uniform vec3 uHorizonGlow;
      uniform vec3 uMoonDir;
      varying vec3 vWorldDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.5);
        return fract(p.x * p.y);
      }

      float noise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizonGlow, uSkyMid, smoothstep(0.0, 0.24, h));
        col = mix(col, uSkyTop, smoothstep(0.22, 0.82, h));

        vec2 cloudUv = d.xz / max(0.18, h + 0.16);
        float n1 = noise2(cloudUv * 1.4 + vec2(uTime * 0.015, uTime * 0.008));
        float n2 = noise2(cloudUv * 3.1 - vec2(uTime * 0.022, 0.0));
        float cloud = n1 * 0.65 + n2 * 0.35;
        col += vec3(0.18, 0.25, 0.36) * smoothstep(0.38, 0.85, cloud) * smoothstep(0.01, 0.35, h);

        // Cold moon disc & storm-cloud silver corona
        float moonDot = max(dot(d, normalize(uMoonDir)), 0.0);
        float moonHalo = pow(moonDot, 12.0) * 0.45 + pow(moonDot, 140.0) * 0.95;
        col += vec3(0.76, 0.86, 1.0) * moonHalo * (1.0 - cloud * 0.35);

        // Distant storm cloud lightning flash
        float flashMask = smoothstep(0.45, 0.92, n2) * smoothstep(0.03, 0.45, h);
        col += vec3(0.65, 0.78, 1.0) * flashMask * uLightning;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'stormSkyDome';
  group.add(skyDome);

  // ---------------------------------------------------------------------------
  // 2. Sculpted Charred Basalt & Ruined Courtyard Terrain (~5,000 tris, 1 draw call)
  // ---------------------------------------------------------------------------
  const { map: basaltMap, bumpMap: basaltBump } = createBasaltTextures();
  const terrainGeo = new THREE.PlaneGeometry(110, 110, 50, 50);
  terrainGeo.rotateX(-Math.PI * 0.5);
  const tPos = terrainGeo.attributes.position;
  const tColors = new Float32Array(tPos.count * 3);
  const cCourtyard = new THREE.Color('#3b4252');
  const cStoneRing = new THREE.Color('#78613d'); // Baked courtyard bronze rune circle (-1 draw call)
  const cCinder = new THREE.Color('#2a2830');
  const cBasaltPeak = new THREE.Color('#394356');
  const tmpCol = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const x = tPos.getX(i);
    const z = tPos.getZ(i);
    const y = getTerrainHeight(x, z);
    tPos.setY(i, y);

    const r = Math.hypot(x, z);
    if (r < 5.9) {
      const ringBand = Math.abs(r - 4.7) < 0.35 || Math.abs(r - 2.3) < 0.18;
      tmpCol.copy(ringBand ? cStoneRing : cCourtyard);
    } else if (r < 15.0) {
      tmpCol.lerpColors(cCourtyard, cCinder, smoothstep(5.9, 13.5, r));
    } else {
      tmpCol.lerpColors(cCinder, cBasaltPeak, smoothstep(0.0, 4.2, y));
    }
    tColors[i * 3] = tmpCol.r;
    tColors[i * 3 + 1] = tmpCol.g;
    tColors[i * 3 + 2] = tmpCol.b;
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: basaltMap,
    bumpMap: basaltBump,
    bumpScale: 0.08,
    metalness: 0.14,
    roughness: 0.88,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.name = 'basaltCourtyardTerrain';
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = false;
  group.add(terrainMesh);

  // ---------------------------------------------------------------------------
  // 3. Single Merged World Architecture Mesh (Pillars + Spires + Trees + Boulders = 1 draw call!)
  // ---------------------------------------------------------------------------
  const _m = new THREE.Matrix4();
  const _p = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  const _e = new THREE.Euler();
  const _s = new THREE.Vector3();

  function stampGeoInstances(baseGeo, matrices, tintHex) {
    const tint = new THREE.Color(tintHex);
    const out = [];
    const nonIdx = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo.clone();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    if (!nonIdx.attributes.uv) {
      const cnt = nonIdx.attributes.position.count;
      nonIdx.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
    }
    for (const k of Object.keys(nonIdx.attributes)) {
      if (k !== 'position' && k !== 'normal' && k !== 'uv') nonIdx.deleteAttribute(k);
    }
    const vCount = nonIdx.attributes.position.count;
    const cols = new Float32Array(vCount * 3);
    for (let v = 0; v < vCount; v++) {
      cols[v * 3] = tint.r;
      cols[v * 3 + 1] = tint.g;
      cols[v * 3 + 2] = tint.b;
    }
    nonIdx.setAttribute('color', new THREE.BufferAttribute(cols, 3));

    for (const mat4 of matrices) {
      const g = nonIdx.clone();
      g.applyMatrix4(mat4);
      out.push(g);
    }
    nonIdx.dispose();
    return out;
  }

  const propGeometries = [];

  // Shattered Gothic Pillars (12 instances, colliders added)
  const pillarGeo = buildShatteredPillarGeometry();
  const pillarMatrices = [];
  for (let i = 0; i < 12; i++) {
    const ang = (i / 12) * Math.PI * 2 + 0.32;
    const rad = 8.4 + (i % 3) * 2.1;
    const px = Math.cos(ang) * rad;
    const pz = Math.sin(ang) * rad;
    const py = getTerrainHeight(px, pz) - 0.15;
    const scaleY = 0.95 + (i % 4) * 0.34;
    const scaleXZ = 0.9 + (i % 2) * 0.16;
    _p.set(px, py, pz);
    _e.set(((i % 3) - 1) * 0.04, ang * 1.7, (((i + 1) % 3) - 1) * 0.04);
    _q.setFromEuler(_e);
    _s.set(scaleXZ, scaleY, scaleXZ);
    _m.compose(_p, _q, _s);
    pillarMatrices.push(_m.clone());
    // height = scaled prop top above baseY (pillar mesh tops out near 3.4 m before scaling)
    colliders.push({ x: px, z: pz, radius: 0.72 * scaleXZ, baseY: py, height: 3.4 * scaleY });
  }
  propGeometries.push(...stampGeoInstances(pillarGeo, pillarMatrices, '#6c7486'));
  pillarGeo.dispose();

  // Outer Obsidian Spires (18 instances)
  const spireGeo = buildObsidianSpireGeometry();
  const spireMatrices = [];
  for (let i = 0; i < 18; i++) {
    const ang = (i / 18) * Math.PI * 2 + 0.14;
    const rad = 17.5 + (i % 4) * 3.8;
    const px = Math.cos(ang) * rad;
    const pz = Math.sin(ang) * rad;
    const py = getTerrainHeight(px, pz) - 0.35;
    const sy = 1.0 + (i % 5) * 0.42;
    const sxz = 1.1 + (i % 3) * 0.45;
    _p.set(px, py, pz);
    _e.set(((i % 3) - 1) * 0.12, ang, ((i % 2) - 0.5) * 0.16);
    _q.setFromEuler(_e);
    _s.set(sxz, sy, sxz);
    _m.compose(_p, _q, _s);
    spireMatrices.push(_m.clone());
    if (rad < 32) {
      colliders.push({ x: px, z: pz, radius: 0.9 * sxz, baseY: py, height: 4.4 * sy });
    }
  }
  propGeometries.push(...stampGeoInstances(spireGeo, spireMatrices, '#384152'));
  spireGeo.dispose();

  // Gnarled Dead Trees (10 instances)
  const treeGeo = buildDeadTreeGeometry();
  const treeMatrices = [];
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2 + 0.55;
    const rad = 12.2 + (i % 3) * 4.2;
    const px = Math.cos(ang) * rad;
    const pz = Math.sin(ang) * rad;
    const py = getTerrainHeight(px, pz) - 0.12;
    const scale = 1.05 + (i % 3) * 0.35;
    _p.set(px, py, pz);
    _e.set(0, ang * 2.1, ((i % 2) - 0.5) * 0.08);
    _q.setFromEuler(_e);
    _s.set(scale, scale, scale);
    _m.compose(_p, _q, _s);
    treeMatrices.push(_m.clone());
    colliders.push({ x: px, z: pz, radius: 0.52 * scale, baseY: py, height: 3.2 * scale });
  }
  propGeometries.push(...stampGeoInstances(treeGeo, treeMatrices, '#433834'));
  treeGeo.dispose();

  // Shattered Basalt Boulders & Rubble (26 instances)
  const boulderGeo = new THREE.DodecahedronGeometry(0.68, 0);
  const boulderMatrices = [];
  for (let i = 0; i < 26; i++) {
    const ang = (i * 2.39996) % (Math.PI * 2);
    const rad = 6.9 + ((i * 7) % 24);
    const px = Math.cos(ang) * rad;
    const pz = Math.sin(ang) * rad;
    const py = getTerrainHeight(px, pz) - 0.08;
    const sx = 0.55 + (i % 5) * 0.25;
    const sy = 0.38 + (i % 4) * 0.18;
    const sz = 0.55 + ((i + 2) % 5) * 0.24;
    _p.set(px, py, pz);
    _e.set(i * 0.7, ang, i * 0.4);
    _q.setFromEuler(_e);
    _s.set(sx, sy, sz);
    _m.compose(_p, _q, _s);
    boulderMatrices.push(_m.clone());
    if (sx > 0.95 && rad < 30) {
      colliders.push({ x: px, z: pz, radius: 0.62 * sx, baseY: py, height: 0.68 * Math.max(sx, sy, sz) });
    }
  }
  propGeometries.push(...stampGeoInstances(boulderGeo, boulderMatrices, '#5c6475'));
  boulderGeo.dispose();

  const mergedArchGeo = mergeGeometries(propGeometries, false);
  for (const g of propGeometries) g.dispose();

  const worldArchMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: basaltMap,
    bumpMap: basaltBump,
    bumpScale: 0.07,
    metalness: 0.22,
    roughness: 0.78,
  });
  const worldArchMesh = new THREE.Mesh(mergedArchGeo, worldArchMat);
  worldArchMesh.name = 'worldArchitectureRuins';
  worldArchMesh.castShadow = true;
  worldArchMesh.receiveShadow = true;
  group.add(worldArchMesh);

  // ---------------------------------------------------------------------------
  // 4. Lighting Rig (Moonlit Key +/-26m tracking + Volcanic Rim + Storm Lightning)
  // ---------------------------------------------------------------------------
  const key = new THREE.DirectionalLight('#c4dafc', 1.15);
  key.position.set(-14, 22, 12);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.camera.left = -26;
  key.shadow.camera.right = 26;
  key.shadow.camera.top = 26;
  key.shadow.camera.bottom = -26;
  key.shadow.camera.near = 1.0;
  key.shadow.camera.far = 72;
  key.shadow.bias = -0.00035;
  key.shadow.normalBias = 0.025;
  key.shadow.radius = 2;
  group.add(key);
  group.add(key.target);

  const rim = new THREE.DirectionalLight('#ff8444', 0.56);
  rim.position.set(16, 8, -18);
  group.add(rim);

  const hemi = new THREE.HemisphereLight('#6e8ec0', '#2b1e16', 0.78);
  group.add(hemi);

  const lightningLight = new THREE.DirectionalLight('#b8ccff', 0);
  lightningLight.position.set(-18, 28, -22);
  group.add(lightningLight);

  // ---------------------------------------------------------------------------
  // 5. Drifting Ash Motes, Pooled Dust Bursts & Roar Shockwave Ring
  // ---------------------------------------------------------------------------
  const dustTex = createDustTexture();

  const ASH_COUNT = 160;
  const ashPos = new Float32Array(ASH_COUNT * 3);
  const ashVel = new Float32Array(ASH_COUNT * 3);
  for (let i = 0; i < ASH_COUNT; i++) {
    ashPos[i * 3] = (Math.random() - 0.5) * 32;
    ashPos[i * 3 + 1] = 0.2 + Math.random() * 7.5;
    ashPos[i * 3 + 2] = (Math.random() - 0.5) * 32;
    ashVel[i * 3] = (Math.random() - 0.5) * 0.45 + 0.25;
    ashVel[i * 3 + 1] = 0.15 + Math.random() * 0.35;
    ashVel[i * 3 + 2] = (Math.random() - 0.5) * 0.45;
  }
  const ashGeo = new THREE.BufferGeometry();
  const ashAttr = new THREE.BufferAttribute(ashPos, 3);
  ashAttr.setUsage(THREE.DynamicDrawUsage);
  ashGeo.setAttribute('position', ashAttr);
  const ashMat = new THREE.PointsMaterial({
    size: 0.09,
    color: '#c98862',
    map: dustTex,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const ashPoints = new THREE.Points(ashGeo, ashMat);
  ashPoints.name = 'ambientAshMotes';
  ashPoints.frustumCulled = false;
  group.add(ashPoints);

  // Pooled Ground Dust Bursts (footstep plants & landing)
  const DUST_COUNT = 48;
  const dustPos = new Float32Array(DUST_COUNT * 3);
  const dustVel = new Float32Array(DUST_COUNT * 3);
  const dustAge = new Float32Array(DUST_COUNT);
  const dustLife = new Float32Array(DUST_COUNT);
  for (let i = 0; i < DUST_COUNT; i++) dustAge[i] = 1;

  const dustGeo = new THREE.BufferGeometry();
  const dustPosAttr = new THREE.BufferAttribute(dustPos, 3);
  dustPosAttr.setUsage(THREE.DynamicDrawUsage);
  dustGeo.setAttribute('position', dustPosAttr);
  const dustMat = new THREE.PointsMaterial({
    size: 0.42,
    color: '#6b6468',
    map: dustTex,
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
  });
  const dustPoints = new THREE.Points(dustGeo, dustMat);
  dustPoints.name = 'footstepDustBursts';
  dustPoints.frustumCulled = false;
  dustPoints.visible = false;
  group.add(dustPoints);

  let dustCursor = 0;
  function spawnDustBurst(worldPos, intensity = 1.0) {
    if (!worldPos) return;
    const count = Math.min(10, Math.max(3, Math.round(6 * intensity)));
    const gy = getTerrainHeight(worldPos.x, worldPos.z);
    for (let s = 0; s < count; s++) {
      const idx = dustCursor;
      dustCursor = (dustCursor + 1) % DUST_COUNT;
      const i3 = idx * 3;
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.9 + Math.random() * 1.4) * Math.min(1.6, intensity);
      dustPos[i3] = worldPos.x + Math.cos(ang) * 0.16;
      dustPos[i3 + 1] = gy + 0.12;
      dustPos[i3 + 2] = worldPos.z + Math.sin(ang) * 0.16;
      dustVel[i3] = Math.cos(ang) * spd;
      dustVel[i3 + 1] = 0.55 + Math.random() * 0.7;
      dustVel[i3 + 2] = Math.sin(ang) * spd;
      dustAge[idx] = 0;
      dustLife[idx] = 0.55 + Math.random() * 0.35;
    }
  }

  // Roar / Landing Air-Ripple Shockwave Ring
  const shockGeo = new THREE.RingGeometry(0.9, 1.0, 48);
  shockGeo.rotateX(-Math.PI * 0.5);
  const shockMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uAlpha: { value: 0 },
      uColor: { value: new THREE.Color('#ffaa5c') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uAlpha;
      uniform vec3 uColor;
      varying vec3 vLocalPos;
      void main() {
        float r = length(vLocalPos.xz);
        float edge = 1.0 - abs((r - 0.95) * 20.0);
        float a = clamp(edge, 0.0, 1.0) * uAlpha;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
  const shockMesh = new THREE.Mesh(shockGeo, shockMat);
  shockMesh.name = 'roarShockwaveRing';
  shockMesh.visible = false;
  group.add(shockMesh);

  let shockActive = false;
  let shockAge = 0;
  const shockDuration = 0.48;
  function spawnShockwave(worldPos) {
    if (!worldPos) return;
    shockActive = true;
    shockAge = 0;
    const gy = getTerrainHeight(worldPos.x, worldPos.z);
    shockMesh.position.set(worldPos.x, gy + 0.16, worldPos.z);
    shockMesh.scale.set(0.7, 1, 0.7);
    shockMesh.visible = true;
  }

  function applyPreset(presetId) {
    if (envRT) {
      envRT.dispose();
      envRT = null;
    }
    if (renderer) {
      envRT = buildStormEnvironmentTexture(renderer, presetId);
      scene.environment = envRT.texture;
    }

    if (presetId === 'forgeStudio') {
      skyMat.uniforms.uSkyTop.value.set('#1f1412');
      skyMat.uniforms.uSkyMid.value.set('#38221b');
      skyMat.uniforms.uHorizonGlow.value.set('#7a2e14');
      scene.fog = new THREE.FogExp2('#241816', 0.0115);
      key.color.set('#ffdcb8');
      key.intensity = 1.05;
      rim.color.set('#8cb6f5');
      rim.intensity = 0.56;
    } else if (presetId === 'obsidianGallery') {
      skyMat.uniforms.uSkyTop.value.set('#111624');
      skyMat.uniforms.uSkyMid.value.set('#1f293d');
      skyMat.uniforms.uHorizonGlow.value.set('#2c3a54');
      scene.fog = new THREE.FogExp2('#151c29', 0.011);
      key.color.set('#dce6fa');
      key.intensity = 1.1;
      rim.color.set('#7a9ad6');
      rim.intensity = 0.58;
    } else {
      skyMat.uniforms.uSkyTop.value.set('#192842');
      skyMat.uniforms.uSkyMid.value.set('#2c4266');
      skyMat.uniforms.uHorizonGlow.value.set('#66301d');
      scene.fog = new THREE.FogExp2('#1b2638', 0.0115);
      key.color.set('#c4dafc');
      key.intensity = 1.15;
      rim.color.set('#ff8444');
      rim.intensity = 0.56;
    }
    scene.background = scene.fog.color;
  }

  applyPreset('stormRuins');

  function setShadowResolution(size) {
    const s = Math.max(512, Math.min(4096, size || 2048));
    key.shadow.mapSize.set(s, s);
    if (key.shadow.map) {
      key.shadow.map.dispose();
      key.shadow.map = null;
    }
  }

  let nextLightningTimer = 14.0;
  let lightningFlash = 0;

  function update(dt, dragonWorldPos) {
    const clampedDt = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.05);
    skyMat.uniforms.uTime.value += clampedDt;

    // Distant storm lightning every 12 - 25 seconds
    nextLightningTimer -= clampedDt;
    if (nextLightningTimer <= 0) {
      nextLightningTimer = 12.0 + Math.random() * 13.0;
      lightningFlash = 1.0;
    }
    if (lightningFlash > 0.005) {
      lightningFlash *= Math.exp(-6.2 * clampedDt);
      const pulse = lightningFlash > 0.35 ? 1.0 : 0.45;
      const flashIntensity = lightningFlash * pulse;
      skyMat.uniforms.uLightning.value = flashIntensity * 1.4;
      lightningLight.intensity = flashIntensity * 1.15;
    } else {
      lightningFlash = 0;
      skyMat.uniforms.uLightning.value = 0;
      lightningLight.intensity = 0;
    }

    const cx = dragonWorldPos ? dragonWorldPos.x : 0;
    const cz = dragonWorldPos ? dragonWorldPos.z : 0;

    // Track dragon XZ with shadow frustum (+/-26m)
    if (dragonWorldPos) {
      key.target.position.set(cx, 0, cz);
      key.position.set(cx - 14, 22, cz + 12);
      key.target.updateMatrixWorld();
      skyDome.position.set(cx, 0, cz);
    }

    // Drift ash motes around dragon XZ
    for (let i = 0; i < ASH_COUNT; i++) {
      const i3 = i * 3;
      ashPos[i3] += ashVel[i3] * clampedDt;
      ashPos[i3 + 1] += ashVel[i3 + 1] * clampedDt;
      ashPos[i3 + 2] += ashVel[i3 + 2] * clampedDt;
      if (ashPos[i3 + 1] > 9.0 || Math.abs(ashPos[i3] - cx) > 18 || Math.abs(ashPos[i3 + 2] - cz) > 18) {
        ashPos[i3] = cx + (Math.random() - 0.5) * 32;
        ashPos[i3 + 1] = Math.max(0.15, getTerrainHeight(ashPos[i3], cz) + 0.15);
        ashPos[i3 + 2] = cz + (Math.random() - 0.5) * 32;
      }
    }
    ashAttr.needsUpdate = true;

    // Integrate dust bursts
    let liveDust = 0;
    for (let i = 0; i < DUST_COUNT; i++) {
      const life = dustLife[i];
      if (life <= 0) continue;
      dustAge[i] += clampedDt;
      if (dustAge[i] >= life) {
        dustLife[i] = 0;
        dustPos[i * 3 + 1] = -999;
        continue;
      }
      liveDust += 1;
      const i3 = i * 3;
      dustVel[i3] *= Math.exp(-3.2 * clampedDt);
      dustVel[i3 + 1] *= Math.exp(-2.4 * clampedDt);
      dustVel[i3 + 2] *= Math.exp(-3.2 * clampedDt);
      dustPos[i3] += dustVel[i3] * clampedDt;
      dustPos[i3 + 1] += dustVel[i3 + 1] * clampedDt;
      dustPos[i3 + 2] += dustVel[i3 + 2] * clampedDt;
    }
    dustPoints.visible = liveDust > 0;
    if (liveDust > 0) dustPosAttr.needsUpdate = true;

    // Expand roar/landing shockwave
    if (shockActive) {
      shockAge += clampedDt;
      if (shockAge >= shockDuration) {
        shockActive = false;
        shockMesh.visible = false;
      } else {
        const u = shockAge / shockDuration;
        const sc = 0.7 + u * 6.5;
        shockMesh.scale.set(sc, 1, sc);
        shockMat.uniforms.uAlpha.value = (1 - u) * (1 - u) * 0.28;
      }
    }
  }

  function dispose() {
    if (envRT) envRT.dispose();
    if (basaltMap) basaltMap.dispose();
    if (basaltBump) basaltBump.dispose();
    if (dustTex) dustTex.dispose();
    group.traverse((o) => {
      if (o.isMesh || o.isPoints) {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      }
    });
    scene.remove(group);
  }

  return {
    group,
    key,
    rim,
    hemi,
    lightningLight,
    colliders,
    getTerrainHeight,
    setPreset: applyPreset,
    setShadowResolution,
    trackTarget: (pos) => update(0, pos),
    update,
    spawnDustBurst,
    spawnShockwave,
    dispose,
  };
}

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

function ensureValidGeometry(geom) {
  if (!geom || !geom.attributes?.position) return;
  const pos = geom.attributes.position;
  if (!geom.attributes.normal) {
    geom.computeVertexNormals();
  }
  const norm = geom.attributes.normal;
  let needsUv = !geom.attributes.uv || geom.attributes.uv.count !== pos.count;
  if (!needsUv) {
    const uvArr = geom.attributes.uv.array;
    let maxSpan = 0;
    const u0 = uvArr[0] || 0;
    const v0 = uvArr[1] || 0;
    for (let i = 0; i < uvArr.length; i += 2) {
      if (!Number.isFinite(uvArr[i]) || !Number.isFinite(uvArr[i + 1])) {
        needsUv = true;
        break;
      }
      const d = Math.abs(uvArr[i] - u0) + Math.abs(uvArr[i + 1] - v0);
      if (d > maxSpan) maxSpan = d;
    }
    if (maxSpan < 1e-5) needsUv = true;
  }

  if (needsUv) {
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const nx = norm ? Math.abs(norm.getX(i)) : 0;
      const ny = norm ? Math.abs(norm.getY(i)) : 0;
      const nz = norm ? Math.abs(norm.getZ(i)) : 1;
      if (nx >= ny && nx >= nz) {
        uvs[i * 2] = z * 4.0;
        uvs[i * 2 + 1] = y * 4.0;
      } else if (ny >= nx && ny >= nz) {
        uvs[i * 2] = x * 4.0;
        uvs[i * 2 + 1] = z * 4.0;
      } else {
        uvs[i * 2] = x * 4.0;
        uvs[i * 2 + 1] = y * 4.0;
      }
    }
    geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
}

function applyMaterialRecursive(root, mat) {
  root.traverse((obj) => {
    if (obj.isMesh) {
      ensureValidGeometry(obj.geometry);
      obj.material = mat;
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

function hideFallbackNamed(root, targetName) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.name === targetName) obj.visible = false;
  });
}

/**
 * Loads Blender-generated modular Draco GLBs onto exact rig sockets with clean procedural fallback.
 * Never throws; if offline or headless, the procedural rig continues rendering cleanly.
 */
export async function loadBlenderAttachments(rig, materials, options = {}) {
  if (typeof window === 'undefined' || !rig) {
    return { loaded: [], failed: [], totalTriangles: 0 };
  }

  const baseModelsPath = options.modelsPath || './models/';
  const dracoPath = options.dracoPath || './draco/';

  let loader;
  let dracoLoader;
  try {
    dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(dracoPath);
    loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);
  } catch (err) {
    return { loaded: [], failed: ['loader-init'], totalTriangles: 0, error: String(err) };
  }

  const loadOne = (file) =>
    new Promise((resolve, reject) => {
      loader.load(baseModelsPath + file, resolve, undefined, reject);
    });

  const loaded = [];
  const failed = [];
  let totalTriangles = 0;

  function countTris(root) {
    let tris = 0;
    root.traverse((o) => {
      if (o.isMesh && o.geometry) {
        const g = o.geometry;
        tris += g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0;
      }
    });
    return Math.round(tris);
  }

  // 1. Skull horns & brow crest
  try {
    const gltf = await loadOne('skull_horns_crest.glb');
    const scene = gltf.scene;
    scene.name = 'blenderSkullHorns';
    applyMaterialRecursive(scene, materials.hornMetal);
    hideFallbackNamed(rig.headParts?.headGroup, 'fallbackSkullHorns');
    rig.headParts?.headGroup?.add(scene);
    totalTriangles += countTris(scene);
    loaded.push('skull_horns_crest.glb');
  } catch {
    failed.push('skull_horns_crest.glb');
  }

  // 2. Upper jaw fangs
  try {
    const gltf = await loadOne('upper_jaw_fangs.glb');
    const scene = gltf.scene;
    scene.name = 'blenderUpperFangs';
    applyMaterialRecursive(scene, materials.clawMetal);
    hideFallbackNamed(rig.headParts?.headGroup, 'fallbackUpperFangs');
    rig.headParts?.headGroup?.add(scene);
    totalTriangles += countTris(scene);
    loaded.push('upper_jaw_fangs.glb');
  } catch {
    failed.push('upper_jaw_fangs.glb');
  }

  // 3. Lower jaw fangs & chin spikes
  try {
    const gltf = await loadOne('lower_jaw_spikes.glb');
    const scene = gltf.scene;
    scene.name = 'blenderLowerSpikes';
    applyMaterialRecursive(scene, materials.clawMetal);
    hideFallbackNamed(rig.headParts?.jawGroup, 'fallbackLowerSpikes');
    rig.headParts?.jawGroup?.add(scene);
    totalTriangles += countTris(scene);
    loaded.push('lower_jaw_spikes.glb');
  } catch {
    failed.push('lower_jaw_spikes.glb');
  }

  // 4. Shoulder pauldrons (left + mirrored right on chestSegment)
  try {
    const gltf = await loadOne('shoulder_pauldron.glb');
    const chestParent = rig.torsoSegments?.chestGroup || rig.torsoGroup;
    hideFallbackNamed(chestParent, 'fallbackShoulderPauldron');
    for (const side of [-1, 1]) {
      const inst = gltf.scene.clone(true);
      inst.name = side > 0 ? 'blenderPauldronLeft' : 'blenderPauldronRight';
      applyMaterialRecursive(inst, materials.primaryArmor);
      inst.position.set(side * 0.21, 0.055, rig.torsoSegments ? 0.06 : 0.26);
      inst.scale.x = side;
      chestParent?.add(inst);
    }
    totalTriangles += countTris(gltf.scene);
    loaded.push('shoulder_pauldron.glb');
  } catch {
    failed.push('shoulder_pauldron.glb');
  }

  // 5. Wing wrist spurs (left + mirrored right)
  try {
    const gltf = await loadOne('wing_wrist_spur.glb');
    for (const w of [rig.wings?.left, rig.wings?.right]) {
      if (!w?.wrist) continue;
      hideFallbackNamed(w.wrist, 'fallbackWristSpur');
      const inst = gltf.scene.clone(true);
      inst.name = w.side > 0 ? 'blenderWristSpurLeft' : 'blenderWristSpurRight';
      applyMaterialRecursive(inst, materials.clawMetal);
      inst.scale.x = w.side;
      w.wrist.add(inst);
    }
    totalTriangles += countTris(gltf.scene);
    loaded.push('wing_wrist_spur.glb');
  } catch {
    failed.push('wing_wrist_spur.glb');
  }

  // 6. Tail spade/fluke
  try {
    const gltf = await loadOne('tail_spade_fluke.glb');
    const tailEnd = rig.tailJoints?.[rig.tailJoints.length - 1];
    if (tailEnd) {
      hideFallbackNamed(tailEnd, 'fallbackTailTip');
      const scene = gltf.scene;
      scene.name = 'blenderTailFluke';
      scene.position.set(0, 0, -0.1);
      applyMaterialRecursive(scene, materials.hornMetal);
      tailEnd.add(scene);
    }
    totalTriangles += countTris(gltf.scene);
    loaded.push('tail_spade_fluke.glb');
  } catch {
    failed.push('tail_spade_fluke.glb');
  }

  // 7. Dorsal spine ridge plates (replaced onto existing spine sockets using instancing on torso)
  try {
    const gltf = await loadOne('spine_ridge_plates.glb');
    let plateGeom = null;
    gltf.scene.traverse((o) => {
      if (!plateGeom && o.isMesh && o.geometry) plateGeom = o.geometry;
    });
    if (plateGeom && rig.torsoGroup) {
      ensureValidGeometry(plateGeom);
      const byParent = new Map();
      rig.torsoGroup.traverse((o) => {
        if (o.name === 'fallbackSpineBlade' && o.parent) {
          if (!byParent.has(o.parent)) byParent.set(o.parent, []);
          byParent.get(o.parent).push(o);
        }
      });
      const m = new THREE.Matrix4();
      for (const [parentObj, dorsalSpikes] of byParent.entries()) {
        const inst = new THREE.InstancedMesh(plateGeom, materials.hornMetal, dorsalSpikes.length);
        inst.name = 'blenderTorsoSpines';
        inst.castShadow = true;
        inst.receiveShadow = true;
        dorsalSpikes.forEach((sp, idx) => {
          sp.visible = false;
          sp.updateMatrix();
          m.copy(sp.matrix);
          inst.setMatrixAt(idx, m);
        });
        inst.instanceMatrix.needsUpdate = true;
        parentObj.add(inst);
      }
      totalTriangles += countTris(gltf.scene);
      loaded.push('spine_ridge_plates.glb');
    }
  } catch {
    failed.push('spine_ridge_plates.glb');
  }

  if (dracoLoader) dracoLoader.dispose();
  return { loaded, failed, totalTriangles };
}

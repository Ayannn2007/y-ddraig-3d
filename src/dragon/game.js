import * as THREE from 'three';
import { LOG_CATEGORIES } from './worldLogger.js';
import { BREATH_FLAME_REACH } from './breathFx.js';

/**
 * "Hollow Night": a short survival game on top of the dragon studio.
 * Guard the ember egg from the Hollow (wraiths) for 6 waves until dawn.
 * Everything inside update() is allocation free: scratch objects live at module scope,
 * wraiths live in typed-array pools drawn with two InstancedMesh draw calls.
 */

export const TOTAL_WAVES = 6;
export const MAX_WRAITHS = 32;
export const EGG_X = 0;
export const EGG_Z = -3.0;
// Flame cone reach is the real plasma stream length from breathFx (no terrain-independent fallback needed).
export const BREATH_RANGE = BREATH_FLAME_REACH;
export const BREATH_COS_HALF = Math.cos((20 * Math.PI) / 180);

const SPAWN_R_MIN = 33;
const SPAWN_R_MAX = 37;
const EGG_LATCH_DIST = 1.2;
const STALKER_HIT_DIST = 1.3;
const STALKER_HIT_HEIGHT = 2.6; // a dragon flying higher than this above a stalker is out of its reach
const DRAIN_PER_LATCH = 9;
const STALKER_DRAIN = 6;
const BREATH_DPS = 1.6;
const ROAR_RADIUS = 6.5;
const ROAR_SHOVE = 5;
const ROAR_SHOVE_SPEED = 20;
const ROAR_STUN = 1.2;
const ROAR_COOLDOWN = 7;
const COMBO_WINDOW = 2;
const COMBO_CAP = 5;
const KILL_SCORE = 100;
const FIRST_CALM = 2.0;
const CALM_SECONDS = 5;
const DAWN_SECONDS = 3;
const FOG_BASE = 0.026;
const FOG_PER_WAVE = 0.003;
const FOG_DAWN = 0.008;
const DAWN_EXPOSURE_MULT = 1.35;
const LIGHTNING_BOOST = 1.4; // exposure peaks at base * (1 + 1.4) = 2.4x
const SIM_DT_MAX = 0.066;
const EGG_BODY_HEIGHT = 0.48;
const WRAITH_HALF_HEIGHT = 0.8;
const EYE_GLOW = 8; // >1.66 luma so the bloom pass picks the eyes up through fog

/** Pure wave table: counts 8,11,14,17,20,23; spawn interval never below 0.55 s. */
export function waveSpec(n) {
  const w = Math.max(1, Math.floor(n) || 1);
  return {
    wave: w,
    count: 5 + 3 * w,
    interval: Math.max(0.55, 2.4 - 0.3 * w),
    speed: 1.1 + 0.18 * w,
    stalkerFraction: w >= 3 ? 0.25 + 0.05 * (w - 3) : 0,
  };
}

/** Is `point` inside the flame cone (origin + dir, half angle given as cosine, finite range)? Tolerates unnormalised dir. */
export function isInBreathCone(origin, dir, point, range, cosHalf) {
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  const dz = point.z - origin.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  if (!(d2 <= range * range)) return false;
  if (d2 < 1e-8) return true;
  const dl2 = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z;
  if (!(dl2 > 1e-8)) return false;
  const dot = dx * dir.x + dy * dir.y + dz * dir.z;
  if (dot <= 0) return false;
  return dot * dot >= cosHalf * cosHalf * d2 * dl2;
}

/** Score for one kill given how many kills landed within the combo window (1..5). */
export function comboScore(combo) {
  const c = Math.max(1, Math.min(COMBO_CAP, Math.floor(combo) || 1));
  return KILL_SCORE * c;
}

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
function buildWraithGeometry() {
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

// ---- module-scope scratch (never allocate inside update paths) ----
const _pt = new THREE.Vector3();
const _ndc = new THREE.Vector3();
const _bo = new THREE.Vector3();
const _bd = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qId = new THREE.Quaternion();
const _m4 = new THREE.Matrix4();
const _pm = new THREE.Matrix4();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const _frustum = new THREE.Frustum();
const _eggPos = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);

export function createHollowNightGame({ scene, camera, renderer, controller, rig, env, audio, logger, hud }) {
  const ui = hud || {};
  const log = (event, data, level) => {
    if (logger) logger.log(LOG_CATEGORIES.GAME, event, data, level);
  };
  const dragon = controller.state;
  const terrainAt = (x, z) => (env && env.getTerrainHeight ? env.getTerrainHeight(x, z) : 0);

  // ---- scene objects ----
  const group = new THREE.Group();
  group.name = 'hollowNight';
  scene.add(group);

  const eggY = terrainAt(EGG_X, EGG_Z) + EGG_BODY_HEIGHT;
  _eggPos.set(EGG_X, eggY, EGG_Z);
  const eggGeo = new THREE.SphereGeometry(1, 20, 14);
  const eggMat = new THREE.MeshStandardMaterial({
    color: '#2a0a04',
    emissive: '#ff4a14',
    emissiveIntensity: 1.4,
    roughness: 0.45,
    metalness: 0.1,
  });
  const egg = new THREE.Mesh(eggGeo, eggMat);
  egg.name = 'emberEgg';
  egg.scale.set(0.35, EGG_BODY_HEIGHT, 0.35);
  egg.position.copy(_eggPos);
  group.add(egg);

  // The light stays in the scene (intensity 0 when idle) so the scene's light count never changes
  // and no shader recompiles when a game starts.
  const eggLight = new THREE.PointLight('#ff7a2e', 0, 6, 2);
  eggLight.castShadow = false;
  eggLight.position.set(EGG_X, eggY + 0.3, EGG_Z);
  scene.add(eggLight);

  const bodyGeo = buildWraithGeometry();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#07070b',
    roughness: 1,
    metalness: 0,
    transparent: true,
    opacity: 0.88,
    side: THREE.DoubleSide,
  });
  const bodies = new THREE.InstancedMesh(bodyGeo, bodyMat, MAX_WRAITHS);
  bodies.name = 'hollowBodies';
  bodies.castShadow = false;
  bodies.receiveShadow = false;
  bodies.frustumCulled = false;
  bodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  const eyeGeo = new THREE.SphereGeometry(0.055, 8, 6);
  const eyeMat = new THREE.MeshBasicMaterial({ color: '#ff2a1a', fog: false, toneMapped: false });
  eyeMat.color.multiplyScalar(EYE_GLOW);
  const eyes = new THREE.InstancedMesh(eyeGeo, eyeMat, MAX_WRAITHS * 2);
  eyes.name = 'hollowEyes';
  eyes.castShadow = false;
  eyes.receiveShadow = false;
  eyes.frustumCulled = false;
  eyes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

  group.add(bodies);
  group.add(eyes);
  for (let i = 0; i < MAX_WRAITHS; i++) {
    bodies.setMatrixAt(i, _zero);
    eyes.setMatrixAt(i * 2, _zero);
    eyes.setMatrixAt(i * 2 + 1, _zero);
  }
  bodies.instanceMatrix.needsUpdate = true;
  eyes.instanceMatrix.needsUpdate = true;

  // Compile every game shader once while visible, then hide: no hitch on Begin.
  if (renderer && typeof renderer.compile === 'function') renderer.compile(scene, camera);
  group.visible = false;

  // ---- wraith pool (structure of arrays) ----
  const active = new Uint8Array(MAX_WRAITHS);
  const kind = new Uint8Array(MAX_WRAITHS); // 0 egg wraith, 1 stalker
  const latched = new Uint8Array(MAX_WRAITHS);
  const wx = new Float32Array(MAX_WRAITHS);
  const wz = new Float32Array(MAX_WRAITHS);
  const hover = new Float32Array(MAX_WRAITHS);
  const bob = new Float32Array(MAX_WRAITHS);
  const yaw = new Float32Array(MAX_WRAITHS);
  const hp = new Float32Array(MAX_WRAITHS);
  const stun = new Float32Array(MAX_WRAITHS);
  const blinkIn = new Float32Array(MAX_WRAITHS);
  const blinkOff = new Float32Array(MAX_WRAITHS);
  const shove = new Float32Array(MAX_WRAITHS);
  const shoveX = new Float32Array(MAX_WRAITHS);
  const shoveZ = new Float32Array(MAX_WRAITHS);
  const killTimes = new Float32Array(16).fill(-99);
  let killHead = 0;
  let activeCount = 0;

  // ---- game state ----
  const state = {
    running: false,
    paused: false,
    phase: 'off', // off | calm | wave | dawn | won | lost
    wave: 0,
    totalWaves: TOTAL_WAVES,
    warmth: 100,
    score: 0,
    finalScore: 0,
    active: 0,
    spawned: 0,
    waveCount: 0,
    kills: 0,
    roarCd: 0,
    roarReady: true,
    fogDensity: 0,
    dread: 0,
  };
  let spec = waveSpec(1);
  let simTime = 0;
  let calmLeft = 0;
  let spawnLeft = 0;
  let scareLeft = 5;
  let roarPrev = false;
  let damageFlash = 0;
  let lastEggLog = -99;
  let shakeT = 0;
  let lightningWait = 12;
  let lightningT = 0;
  let lightningOn = false;
  let thunderIn = 0;
  let thunderPending = false;
  let originalFog = null;
  let originalExposure = 1.05;
  let baseExposure = 1.05;
  let fogDensity = FOG_BASE;
  let dawnT = 0;
  let dawnFog0 = FOG_BASE;
  let dawnExpo0 = 1.05;
  let running = false;
  let paused = false;
  let phase = 'off';

  function setPhase(p) {
    phase = p;
    state.phase = p;
  }

  function applyFog(d) {
    fogDensity = d;
    if (scene.fog) scene.fog.density = d;
  }

  function writeEye(slot, x, y, z, s) {
    _pos.set(x, y, z);
    _scl.set(s, s, s);
    _m4.compose(_pos, _qId, _scl);
    eyes.setMatrixAt(slot, _m4);
  }

  function writeWraith(i, wy) {
    const sc = kind[i] === 1 ? 1.18 : 1;
    _pos.set(wx[i], wy, wz[i]);
    _q.setFromAxisAngle(_Y, yaw[i]);
    _scl.set(sc, sc, sc);
    _m4.compose(_pos, _q, _scl);
    bodies.setMatrixAt(i, _m4);
    const s = blinkOff[i] > 0 ? 0 : sc;
    const sn = Math.sin(yaw[i]);
    const cs = Math.cos(yaw[i]);
    const lz = 0.1 * sc;
    for (let e = 0; e < 2; e++) {
      const lx = (e === 0 ? -0.11 : 0.11) * sc;
      writeEye(i * 2 + e, wx[i] + lx * cs + lz * sn, wy + 0.3 * sc, wz[i] - lx * sn + lz * cs, s);
    }
  }

  function clearSlot(i) {
    if (!active[i]) return;
    active[i] = 0;
    activeCount -= 1;
    bodies.setMatrixAt(i, _zero);
    eyes.setMatrixAt(i * 2, _zero);
    eyes.setMatrixAt(i * 2 + 1, _zero);
  }

  function clearPool() {
    for (let i = 0; i < MAX_WRAITHS; i++) {
      active[i] = 1; // force clearSlot to zero the matrices
      activeCount += 1;
      clearSlot(i);
    }
    activeCount = 0;
    bodies.instanceMatrix.needsUpdate = true;
    eyes.instanceMatrix.needsUpdate = true;
  }

  function spawnWraith() {
    let i = 0;
    while (i < MAX_WRAITHS && active[i]) i++;
    if (i >= MAX_WRAITHS) return false;
    const ang = Math.random() * Math.PI * 2;
    const r = SPAWN_R_MIN + Math.random() * (SPAWN_R_MAX - SPAWN_R_MIN);
    active[i] = 1;
    activeCount += 1;
    kind[i] = Math.random() < spec.stalkerFraction ? 1 : 0;
    latched[i] = 0;
    wx[i] = Math.cos(ang) * r;
    wz[i] = Math.sin(ang) * r;
    hover[i] = 0.4 + Math.random() * 1.2;
    bob[i] = Math.random() * Math.PI * 2;
    yaw[i] = Math.atan2(-wx[i], -wz[i]);
    hp[i] = 1;
    stun[i] = 0;
    shove[i] = 0;
    blinkIn[i] = 1.2 + Math.random() * 3.5;
    blinkOff[i] = 0;
    return true;
  }

  function wraithY(i) {
    return terrainAt(wx[i], wz[i]) + hover[i] + WRAITH_HALF_HEIGHT + Math.sin(bob[i]) * 0.12;
  }

  function registerKillCombo() {
    killTimes[killHead] = simTime;
    killHead = (killHead + 1) % 16;
    let c = 0;
    for (let k = 0; k < 16; k++) if (simTime - killTimes[k] <= COMBO_WINDOW) c++;
    return Math.min(COMBO_CAP, Math.max(1, c));
  }

  function noteEggDamage() {
    damageFlash = Math.max(damageFlash, 0.6);
    if (simTime - lastEggLog >= 0.5) {
      lastEggLog = simTime;
      log('egg.damage', { warmth: Math.round(state.warmth), wave: state.wave });
    }
  }

  function killWraith(i, wy) {
    _pt.set(wx[i], wy, wz[i]);
    if (env && env.spawnDustBurst) env.spawnDustBurst(_pt, 1.0);
    const combo = registerKillCombo();
    const gain = comboScore(combo);
    state.score += gain;
    state.kills += 1;
    _ndc.copy(_pt).project(camera);
    if (ui.floatScore) ui.floatScore(gain, combo, _ndc.x, _ndc.y);
    log('wraith.kill', { wave: state.wave, combo, score: state.score });
    clearSlot(i);
  }

  function doRoar() {
    if (phase !== 'wave') return;
    if (state.roarCd > 0) {
      log('roar.effect', { hit: 0, cooldown: true });
      return;
    }
    state.roarCd = ROAR_COOLDOWN;
    let hit = 0;
    for (let i = 0; i < MAX_WRAITHS; i++) {
      if (!active[i]) continue;
      const dx = wx[i] - dragon.position.x;
      const dz = wz[i] - dragon.position.z;
      const dy = wraithY(i) - dragon.position.y;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > ROAR_RADIUS * ROAR_RADIUS) continue;
      const dh = Math.sqrt(dx * dx + dz * dz);
      if (dh > 1e-4) {
        shoveX[i] = dx / dh;
        shoveZ[i] = dz / dh;
      } else {
        shoveX[i] = 1;
        shoveZ[i] = 0;
      }
      shove[i] = ROAR_SHOVE;
      stun[i] = ROAR_STUN;
      latched[i] = 0;
      hit += 1;
    }
    log('roar.effect', { hit });
  }

  function blinkStep() {
    _pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_pm);
    const start = (Math.random() * MAX_WRAITHS) | 0;
    for (let k = 0; k < MAX_WRAITHS; k++) {
      const i = (start + k) % MAX_WRAITHS;
      if (!active[i] || latched[i]) continue;
      const wy = wraithY(i);
      _pt.set(wx[i], wy, wz[i]);
      if (_frustum.containsPoint(_pt)) continue;
      const ddx = dragon.position.x - wx[i];
      const ddz = dragon.position.z - wz[i];
      if (ddx * ddx + ddz * ddz <= 36) continue; // must be > 6 m from the dragon
      const tx = kind[i] === 1 ? dragon.position.x : EGG_X;
      const tz = kind[i] === 1 ? dragon.position.z : EGG_Z;
      const dx = tx - wx[i];
      const dz = tz - wz[i];
      const dist = Math.sqrt(dx * dx + dz * dz);
      const jump = Math.min(4, dist - 1.5);
      if (!(jump > 0.5)) continue;
      wx[i] += (dx / dist) * jump;
      wz[i] += (dz / dist) * jump;
      if (audio) audio.triggerWhisper();
      log('scare.blink', { wave: state.wave, jump: Math.round(jump * 10) / 10 });
      return;
    }
  }

  function beginWave(n) {
    spec = waveSpec(n);
    state.wave = n;
    state.waveCount = spec.count;
    state.spawned = 0;
    spawnLeft = 0.4;
    scareLeft = 4 + Math.random() * 3;
    setPhase('wave');
    log('wave.start', { wave: n, count: spec.count });
  }

  function enterCalm(nextWave, seconds) {
    calmLeft = seconds;
    setPhase('calm');
    if (ui.banner) ui.banner(`The dark gathers... Wave ${nextWave}/${TOTAL_WAVES}`, seconds * 1000 - 400);
  }

  function startDawn() {
    setPhase('dawn');
    dawnT = 0;
    dawnFog0 = fogDensity;
    dawnExpo0 = baseExposure;
    lightningOn = false;
    thunderPending = false;
    if (audio) audio.setHeartbeat(0);
    if (ui.banner) ui.banner('DAWN — the ember egg survives', 4200);
  }

  function finishDawn() {
    state.finalScore = state.score + Math.round(state.warmth) * 20;
    setPhase('won');
    if (ui.showEnd) ui.showEnd({ won: true, score: state.finalScore, kills: state.score, warmth: Math.round(state.warmth), wave: state.wave });
    log('game.dawn', { score: state.finalScore });
  }

  function failGame() {
    state.warmth = 0;
    state.finalScore = state.score;
    setPhase('lost');
    egg.visible = false;
    eggLight.intensity = 0;
    if (env && env.spawnShockwave) env.spawnShockwave(_eggPos);
    if (audio) {
      audio.setHeartbeat(0);
      audio.triggerShriek();
    }
    clearPool();
    if (ui.setDread) ui.setDread(0);
    if (ui.showEnd) ui.showEnd({ won: false, score: state.score, kills: state.score, warmth: 0, wave: state.wave });
    log('game.over', { score: state.score, wave: state.wave });
  }

  function updateLightning(step) {
    if (!lightningOn) {
      lightningWait -= step;
      if (lightningWait <= 0) {
        lightningOn = true;
        lightningT = 0;
        thunderPending = true;
        thunderIn = 0.6 + Math.random() * 0.9;
        lightningWait = 9 + Math.random() * 9;
        log('scare.lightning', { wave: state.wave });
      }
    }
    if (lightningOn) {
      lightningT += step;
      if (lightningT >= 0.35) {
        lightningOn = false;
        renderer.toneMappingExposure = baseExposure;
      } else {
        const f1 = (1 - lightningT / 0.35) * (1 - lightningT / 0.35);
        const f2 = lightningT >= 0.12 && lightningT < 0.32 ? 0.55 * (1 - (lightningT - 0.12) / 0.2) : 0;
        renderer.toneMappingExposure = baseExposure * (1 + LIGHTNING_BOOST * Math.max(f1, f2));
      }
    }
    if (thunderPending) {
      thunderIn -= step;
      if (thunderIn <= 0) {
        thunderPending = false;
        if (audio) audio.triggerThunder();
      }
    }
  }

  function updateWraiths(step, breathing) {
    let nearest = 1e9;
    let latchedCount = 0;
    const waveSpeed = spec.speed;
    for (let i = 0; i < MAX_WRAITHS; i++) {
      if (!active[i]) continue;
      bob[i] += step * 2.1;

      blinkIn[i] -= step;
      if (blinkOff[i] > 0) blinkOff[i] -= step;
      else if (blinkIn[i] <= 0) {
        blinkOff[i] = 0.08 + Math.random() * 0.12;
        blinkIn[i] = 1.2 + Math.random() * 3.5;
      }

      if (shove[i] > 0) {
        const s = Math.min(shove[i], ROAR_SHOVE_SPEED * step);
        wx[i] += shoveX[i] * s;
        wz[i] += shoveZ[i] * s;
        shove[i] -= s;
      }

      const stalker = kind[i] === 1;
      const tx = stalker ? dragon.position.x : EGG_X;
      const tz = stalker ? dragon.position.z : EGG_Z;
      const dx = tx - wx[i];
      const dz = tz - wz[i];
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (stun[i] > 0) {
        stun[i] -= step;
      } else if (!stalker && dist <= EGG_LATCH_DIST) {
        latched[i] = 1;
      } else if (!latched[i] && dist > 1e-4) {
        const mv = Math.min(waveSpeed * (stalker ? 1.2 : 1) * step, dist);
        wx[i] += (dx / dist) * mv;
        wz[i] += (dz / dist) * mv;
        yaw[i] = Math.atan2(dx, dz);
      }
      if (latched[i]) latchedCount += 1;

      const wy = wraithY(i);
      if (stalker) {
        const ddy = dragon.position.y - wy;
        if (dist < STALKER_HIT_DIST && ddy < STALKER_HIT_HEIGHT && ddy > -STALKER_HIT_HEIGHT) {
          state.warmth -= STALKER_DRAIN;
          dragon.cameraShake = 1;
          shakeT = 1;
          noteEggDamage();
          if (audio) audio.triggerShriek();
          _pt.set(wx[i], wy, wz[i]);
          if (env && env.spawnDustBurst) env.spawnDustBurst(_pt, 0.8);
          clearSlot(i);
          continue;
        }
      }

      if (breathing) {
        _pt.set(wx[i], wy, wz[i]);
        if (isInBreathCone(_bo, _bd, _pt, BREATH_RANGE, BREATH_COS_HALF)) {
          hp[i] -= BREATH_DPS * step;
          if (hp[i] <= 0) {
            killWraith(i, wy);
            continue;
          }
        }
      }

      const ex = wx[i] - EGG_X;
      const ez = wz[i] - EGG_Z;
      const dEgg = Math.sqrt(ex * ex + ez * ez);
      const px = wx[i] - dragon.position.x;
      const pz = wz[i] - dragon.position.z;
      const dDragon = Math.sqrt(px * px + pz * pz);
      const near = dEgg < dDragon ? dEgg : dDragon;
      if (near < nearest) nearest = near;
      writeWraith(i, wy);
    }
    if (latchedCount > 0) {
      state.warmth -= DRAIN_PER_LATCH * latchedCount * step;
      noteEggDamage();
    }
    bodies.instanceMatrix.needsUpdate = true;
    eyes.instanceMatrix.needsUpdate = true;
    return nearest;
  }

  function updateEggVisual() {
    const wf = Math.max(0, state.warmth) / 100;
    const pulse = 0.5 + 0.5 * Math.sin(simTime * 2.0);
    const k = 0.8 + 0.2 * pulse;
    eggMat.emissiveIntensity = (0.5 + 1.6 * wf) * k;
    eggLight.intensity = (4 + 22 * wf) * k;
  }

  function syncState() {
    state.active = activeCount;
    state.roarReady = state.roarCd <= 0;
    state.fogDensity = fogDensity;
  }

  function update(dt, nowSec) {
    if (!running || paused) return;
    if (!(dt > 0)) return; // also rejects NaN
    const step = dt > SIM_DT_MAX ? SIM_DT_MAX : dt;
    if (phase === 'lost' || phase === 'won' || phase === 'off') return;
    simTime += step;
    if (state.roarCd > 0) state.roarCd = Math.max(0, state.roarCd - step);

    if (shakeT > 0) {
      shakeT = Math.max(0, shakeT - step * 2.2);
      if (shakeT > dragon.cameraShake) dragon.cameraShake = shakeT;
    }

    const roarNow = Boolean(dragon.isRoaring);
    if (roarNow && !roarPrev) doRoar();
    roarPrev = roarNow;

    if (phase === 'dawn') {
      dawnT += step;
      const u = Math.min(1, dawnT / DAWN_SECONDS);
      applyFog(dawnFog0 + (FOG_DAWN - dawnFog0) * u);
      baseExposure = dawnExpo0 + (originalExposure * DAWN_EXPOSURE_MULT - dawnExpo0) * u;
      renderer.toneMappingExposure = baseExposure;
      updateEggVisual();
      if (dawnT >= DAWN_SECONDS + 0.8) finishDawn();
      syncState();
      return;
    }

    updateLightning(step);
    const fogTarget = FOG_BASE + FOG_PER_WAVE * (Math.max(1, state.wave) - 1);
    applyFog(fogDensity + (fogTarget - fogDensity) * Math.min(1, step * 1.5));

    let heartbeat = 0;
    if (phase === 'calm') {
      calmLeft -= step;
      if (calmLeft <= 0) beginWave(state.wave + 1);
    } else {
      spawnLeft -= step;
      while (state.spawned < spec.count && spawnLeft <= 0) {
        if (spawnWraith()) {
          state.spawned += 1;
          spawnLeft += spec.interval;
        } else {
          spawnLeft = 0.25; // pool full: retry shortly
          break;
        }
      }
      scareLeft -= step;
      if (scareLeft <= 0) {
        scareLeft = 4 + Math.random() * 3;
        blinkStep();
      }
      const breathing = dragon.breathStage === 'stream';
      if (breathing) controller.getBreathRay(_bo, _bd);
      const nearest = updateWraiths(step, breathing);
      heartbeat = Math.max(0, Math.min(1, (15 - nearest) / 12));
      if (state.warmth <= 0) {
        failGame();
        syncState();
        return;
      }
      if (state.spawned >= spec.count && activeCount === 0) {
        log('wave.clear', { wave: state.wave, score: state.score });
        if (state.wave >= TOTAL_WAVES) startDawn();
        else enterCalm(state.wave + 1, CALM_SECONDS);
      }
    }

    damageFlash = Math.max(0, damageFlash - step * 1.2);
    state.dread = Math.max(heartbeat * 0.35, damageFlash);
    if (audio) audio.setHeartbeat(heartbeat);
    if (ui.setDread) ui.setDread(state.dread);
    updateEggVisual();
    syncState();
  }

  function start() {
    if (!running) {
      originalFog = scene.fog ? scene.fog.density : null;
      originalExposure = renderer.toneMappingExposure;
    }
    running = true;
    paused = false;
    state.running = true;
    state.paused = false;
    clearPool();
    state.wave = 0;
    state.score = 0;
    state.finalScore = 0;
    state.kills = 0;
    state.warmth = 100;
    state.roarCd = 0;
    state.spawned = 0;
    state.waveCount = 0;
    state.dread = 0;
    simTime = 0;
    killTimes.fill(-99);
    killHead = 0;
    damageFlash = 0;
    lastEggLog = -99;
    shakeT = 0;
    lightningOn = false;
    thunderPending = false;
    lightningWait = 9 + Math.random() * 9;
    baseExposure = originalExposure;
    renderer.toneMappingExposure = originalExposure;
    applyFog(FOG_BASE);
    roarPrev = Boolean(dragon.isRoaring);
    group.visible = true;
    egg.visible = true;
    spec = waveSpec(1);
    updateEggVisual();
    enterCalm(1, FIRST_CALM);
    syncState();
    log('game.start', { fogOriginal: originalFog, exposureOriginal: originalExposure });
  }

  /** Leave the game and put the studio back exactly as it was (fog, exposure, silence). */
  function stop() {
    const wasRunning = running;
    running = false;
    paused = false;
    state.running = false;
    state.paused = false;
    setPhase('off');
    clearPool();
    group.visible = false;
    eggLight.intensity = 0;
    lightningOn = false;
    thunderPending = false;
    if (wasRunning) {
      renderer.toneMappingExposure = originalExposure;
      if (scene.fog && originalFog !== null) scene.fog.density = originalFog;
    }
    if (audio) audio.setHeartbeat(0);
    if (ui.setDread) ui.setDread(0);
    state.dread = 0;
    state.active = 0;
    if (wasRunning) log('game.stop', {});
  }

  function pause() {
    if (!running || paused || phase === 'won' || phase === 'lost') return;
    paused = true;
    state.paused = true;
    if (audio) audio.setHeartbeat(0);
    log('game.pause', { wave: state.wave });
  }

  function resume() {
    if (!running || !paused) return;
    paused = false;
    state.paused = false;
    log('game.resume', { wave: state.wave });
  }

  function dispose() {
    stop();
    scene.remove(group);
    scene.remove(eggLight);
    bodies.dispose();
    eyes.dispose();
    bodyGeo.dispose();
    eyeGeo.dispose();
    eggGeo.dispose();
    bodyMat.dispose();
    eyeMat.dispose();
    eggMat.dispose();
    eggLight.dispose();
  }

  return {
    start,
    stop,
    update,
    pause,
    resume,
    getState: () => state,
    onRoar: doRoar,
    dispose,
    // exposed for tests and the headless verifier
    group,
    bodies,
    eyes,
    egg,
    eggLight,
  };
}

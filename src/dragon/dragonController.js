import * as THREE from 'three';
import { updateFurnaceAndEyes } from './materials.js';
import { createAnimStateMachine } from './animStateMachine.js';

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (current, target, lambda, dt) =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));

export const ARENA_RADIUS = 38;
const ARENA_BRAKE_RATE = 12; // 1/s: how fast outward speed is cancelled at the arena rim
const DRAGON_COLLISION_RADIUS = 0.72;
const FLIGHT_MIN_ALTITUDE = 1.2;
const FLIGHT_MAX_ALTITUDE = 10.0;
const FLIGHT_DEFAULT_ALTITUDE = 2.6;

const ROAR_DURATION = 1.65;
const BREATH_DURATION = 1.8;
const BITE_DURATION = 0.7;
const TAIL_WHIP_DURATION = 0.9;
const TAKEOFF_DURATION = 0.48;
const LAND_DURATION = 0.55;

/**
 * Fraction (0..1) of outward velocity cancelled this frame near the arena rim.
 * Frame-rate independent (scaled by dt) and capped at 1 so it can never reverse the velocity.
 */
export function arenaEdgeBrake(pushFactor, dt) {
  return Math.min(1, clamp01(pushFactor) * ARENA_BRAKE_RATE * Math.max(0, dt));
}

/** True when a dragon at height y is low enough to hit a collider (legacy colliders without height use the old 2.2 m rule). */
export function colliderBlocks(c, y, groundY) {
  if (typeof c.height === 'number') return y < (typeof c.baseY === 'number' ? c.baseY : groundY) + c.height;
  return y - groundY <= 2.2;
}

/**
 * Interactive locomotion, terrain-pinned kinematics, collision, flight, and combat controller
 * powered by `animStateMachine.js`.
 */
export function createDragonController(rig, breathFx, materials, audio, worldEnv = null) {
  const getTerrainHeight = (x, z) => (worldEnv?.getTerrainHeight ? worldEnv.getTerrainHeight(x, z) : 0);
  const getColliders = () => (worldEnv?.colliders ? worldEnv.colliders : []);

  const state = {
    mode: 'perched',
    animState: 'IDLE_STALK',
    breathStage: 'idle',
    position: new THREE.Vector3(0, 0, 0),
    velocity: new THREE.Vector3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    roll: 0,
    speed: 0,
    altitude: 0,
    flightBlend: 0,
    isRoaring: false,
    roarTimer: 0,
    isBreathing: false,
    breathTimer: 0,
    isBiting: false,
    biteTimer: 0,
    isTailWhipping: false,
    tailWhipTimer: 0,
    isTakingOff: false,
    takeoffTimer: 0,
    isLanding: false,
    landTimer: 0,
    isWingFolded: false,
    wingFoldBlend: 0,
    cameraShake: 0,
    manualPose: {
      enabled: false,
      wingFold: 0,
      jawOpen: 0,
      neckPitch: 0,
      neckYaw: 0,
      tailCurl: 0,
    },
    input: {
      forward: false,
      backward: false,
      left: false,
      right: false,
      up: false,
      down: false,
      boost: false,
    },
    lookTarget: { x: 0, y: 0 },
  };

  let targetAltitude = 0;
  let turnVelocity = 0;
  let breathHeldKey = false;
  let breathHeldPointer = false;
  let virtualBreathHeld = false;
  let breathTriggerPending = false;

  const breathOriginWorld = new THREE.Vector3();
  const breathDirWorld = new THREE.Vector3(0, 0, 1);
  const headWorldPos = new THREE.Vector3();
  const forwardDir = new THREE.Vector3(0, 0, 1);
  const teleOut = {
    worldPos: new THREE.Vector3(),
    headWorldPos: new THREE.Vector3(),
    forwardDir: new THREE.Vector3(0, 0, 1),
    speed: 0,
    altitude: 0,
    mode: 'perched',
    animState: 'IDLE_STALK',
    breathStage: 'idle',
    cameraShake: 0,
  };

  const anim = createAnimStateMachine(rig, {
    getTerrainHeight,
    onFootPlant: (_legKey, worldPos, weight) => {
      if (audio) audio.triggerFootstep(weight);
      if (worldEnv?.spawnDustBurst) worldEnv.spawnDustBurst(worldPos, 0.55 * weight);
    },
    onWingFlap: (strength) => {
      if (audio) audio.triggerWingFlap(strength);
    },
  });

  function enterFlightMode() {
    if (state.mode !== 'flight') {
      state.mode = 'flight';
      state.isWingFolded = false;
      state.isLanding = false;
      state.isTakingOff = true;
      state.takeoffTimer = TAKEOFF_DURATION;
      const groundY = getTerrainHeight(state.position.x, state.position.z);
      if (targetAltitude < groundY + FLIGHT_MIN_ALTITUDE) {
        targetAltitude = groundY + FLIGHT_DEFAULT_ALTITUDE;
      }
      if (state.velocity.y < 1.6) {
        state.velocity.y = 2.0;
      }
      if (audio) audio.triggerWingFlap(1.2);
    }
  }

  function enterPerchedMode() {
    if (state.mode === 'flight') {
      state.mode = 'perched';
      state.isTakingOff = false;
      state.isLanding = true;
      state.landTimer = LAND_DURATION;
    } else {
      state.mode = 'perched';
    }
    targetAltitude = getTerrainHeight(state.position.x, state.position.z);
  }

  function triggerAction(action) {
    switch (action) {
      case 'toggleFlight':
        if (state.mode === 'perched') enterFlightMode();
        else enterPerchedMode();
        break;
      case 'fly':
        enterFlightMode();
        break;
      case 'land':
      case 'perch':
        enterPerchedMode();
        break;
      case 'roar':
        state.isRoaring = true;
        state.roarTimer = ROAR_DURATION;
        if (audio) audio.triggerRoar();
        if (worldEnv?.spawnShockwave) worldEnv.spawnShockwave(state.position);
        break;
      case 'breath':
        state.isBreathing = true;
        state.breathTimer = BREATH_DURATION;
        breathTriggerPending = true;
        break;
      case 'bite':
        state.isBiting = true;
        state.biteTimer = BITE_DURATION;
        if (audio) audio.triggerBite();
        break;
      case 'tailWhip':
        state.isTailWhipping = true;
        state.tailWhipTimer = TAIL_WHIP_DURATION;
        if (audio) audio.triggerTailWhip();
        break;
      case 'toggleWingFold':
        state.isWingFolded = !state.isWingFolded;
        break;
      default:
        break;
    }
  }

  function setKey(code, pressed) {
    const isDown = Boolean(pressed);
    switch (code) {
      case 'KeyW':
      case 'ArrowUp':
        state.input.forward = isDown;
        break;
      case 'KeyS':
      case 'ArrowDown':
        state.input.backward = isDown;
        break;
      case 'KeyA':
      case 'ArrowLeft':
        state.input.left = isDown;
        break;
      case 'KeyD':
      case 'ArrowRight':
        state.input.right = isDown;
        break;
      case 'Space':
        state.input.up = isDown;
        if (isDown && state.mode === 'perched') enterFlightMode();
        break;
      case 'KeyC':
        state.input.down = isDown;
        break;
      case 'ShiftLeft':
      case 'ShiftRight':
        state.input.boost = isDown;
        break;
      case 'KeyF':
        breathHeldKey = isDown;
        if (isDown) breathTriggerPending = true;
        break;
      case 'KeyR':
        if (isDown) triggerAction('roar');
        break;
      case 'KeyE':
        if (isDown) triggerAction('bite');
        break;
      case 'KeyQ':
        if (isDown) triggerAction('tailWhip');
        break;
      case 'KeyG':
        if (isDown) triggerAction('toggleWingFold');
        break;
      default:
        break;
    }
  }

  function setPointerBreath(active) {
    const isDown = Boolean(active);
    breathHeldPointer = isDown;
    if (isDown) breathTriggerPending = true;
  }

  function setVirtualControl(name, active) {
    const isDown = Boolean(active);
    if (name in state.input) {
      state.input[name] = isDown;
      if (name === 'up' && isDown && state.mode === 'perched') enterFlightMode();
      return;
    }
    if (name === 'breath') {
      virtualBreathHeld = isDown;
      if (isDown) triggerAction('breath');
      else if (!breathHeldKey && !breathHeldPointer) state.breathTimer = 0; // no 1.8 s latch after release
      return;
    }
    if (isDown) triggerAction(name);
  }

  /** Drop every held key / pointer / virtual input (window blur, tab hidden). */
  function releaseAllInputs() {
    for (const k of Object.keys(state.input)) state.input[k] = false;
    breathHeldKey = false;
    breathHeldPointer = false;
    virtualBreathHeld = false;
    if (state.isBreathing) state.breathTimer = 0;
  }

  /** Zero-alloc copy of the flame mouth position and direction (world space). */
  function getBreathRay(outOrigin, outDir) {
    outOrigin.copy(breathOriginWorld);
    outDir.copy(breathDirWorld);
  }

  function setManualPose(partial = {}) {
    if (typeof partial.enabled === 'boolean') state.manualPose.enabled = partial.enabled;
    if (typeof partial.wingFold === 'number' && Number.isFinite(partial.wingFold)) {
      state.manualPose.wingFold = clamp01(partial.wingFold);
    }
    if (typeof partial.jawOpen === 'number' && Number.isFinite(partial.jawOpen)) {
      state.manualPose.jawOpen = clamp01(partial.jawOpen);
    }
    if (typeof partial.neckPitch === 'number' && Number.isFinite(partial.neckPitch)) {
      state.manualPose.neckPitch = clamp(partial.neckPitch, -1, 1);
    }
    if (typeof partial.neckYaw === 'number' && Number.isFinite(partial.neckYaw)) {
      state.manualPose.neckYaw = clamp(partial.neckYaw, -1, 1);
    }
    if (typeof partial.tailCurl === 'number' && Number.isFinite(partial.tailCurl)) {
      state.manualPose.tailCurl = clamp(partial.tailCurl, -1, 1);
    }
  }

  function setLookTarget(x, y) {
    if (typeof x === 'number' && Number.isFinite(x)) state.lookTarget.x = clamp(x, -1, 1);
    if (typeof y === 'number' && Number.isFinite(y)) state.lookTarget.y = clamp(y, -1, 1);
  }

  function reset() {
    state.mode = 'perched';
    state.animState = 'IDLE_STALK';
    state.breathStage = 'idle';
    const gy = getTerrainHeight(0, 0);
    state.position.set(0, gy, 0);
    state.velocity.set(0, 0, 0);
    state.yaw = 0;
    state.pitch = 0;
    state.roll = 0;
    state.speed = 0;
    state.altitude = 0;
    state.flightBlend = 0;
    state.isRoaring = false;
    state.roarTimer = 0;
    state.isBreathing = false;
    state.breathTimer = 0;
    state.isBiting = false;
    state.biteTimer = 0;
    state.isTailWhipping = false;
    state.tailWhipTimer = 0;
    state.isTakingOff = false;
    state.takeoffTimer = 0;
    state.isLanding = false;
    state.landTimer = 0;
    state.isWingFolded = false;
    state.wingFoldBlend = 0;
    state.cameraShake = 0;
    state.manualPose = { enabled: false, wingFold: 0, jawOpen: 0, neckPitch: 0, neckYaw: 0, tailCurl: 0 };
    state.input = { forward: false, backward: false, left: false, right: false, up: false, down: false, boost: false };
    state.lookTarget = { x: 0, y: 0 };

    targetAltitude = gy;
    turnVelocity = 0;
    breathHeldKey = false;
    breathHeldPointer = false;
    virtualBreathHeld = false;
    breathTriggerPending = false;

    anim.reset();
    rig.root.position.set(0, gy, 0);
    rig.root.rotation.set(0, 0, 0);
    anim.update(0.016, {
      mode: 'perched',
      position: state.position,
      yaw: 0,
      pitch: 0,
      roll: 0,
      horizSpeed: 0,
      vertVel: 0,
      turnVelocity: 0,
      isBoost: false,
      isWingFolded: false,
      manualPose: state.manualPose,
      aimYaw: 0,
      aimPitch: 0,
    });
    rig.updateWingMembranes();

    if (breathFx) breathFx.update(0.016, false, null, null, 0);
    updateFurnaceAndEyes(materials, 0.2, 1.0);
  }

  function updateTimers(dt) {
    const anyBreathHeld = breathHeldKey || breathHeldPointer || virtualBreathHeld;
    if (anyBreathHeld && !state.isBreathing) {
      state.isBreathing = true;
      state.breathTimer = 0.25;
    }

    if (state.isRoaring) {
      state.roarTimer = Math.max(0, state.roarTimer - dt);
      if (state.roarTimer <= 0) state.isRoaring = false;
    }
    if (state.isBiting) {
      state.biteTimer = Math.max(0, state.biteTimer - dt);
      if (state.biteTimer <= 0) state.isBiting = false;
    }
    if (state.isTailWhipping) {
      state.tailWhipTimer = Math.max(0, state.tailWhipTimer - dt);
      if (state.tailWhipTimer <= 0) state.isTailWhipping = false;
    }
    if (state.isTakingOff) {
      state.takeoffTimer = Math.max(0, state.takeoffTimer - dt);
      if (state.takeoffTimer <= 0) state.isTakingOff = false;
    }
    if (state.isLanding) {
      state.landTimer = Math.max(0, state.landTimer - dt);
      if (state.landTimer <= 0) state.isLanding = false;
    }
    if (state.isBreathing) {
      if (anyBreathHeld) state.breathTimer = Math.max(state.breathTimer, 0.35);
      else {
        state.breathTimer = Math.max(0, state.breathTimer - dt);
        if (state.breathTimer <= 0) state.isBreathing = false;
      }
    }

    const targetFold = state.manualPose.enabled
      ? state.manualPose.wingFold
      : state.isWingFolded
        ? 1
        : 0;
    state.wingFoldBlend = damp(state.wingFoldBlend, targetFold, 7.5, dt);
  }

  function resolvePillarCollisions() {
    const colliders = getColliders();
    if (!colliders.length) return;
    const gy = getTerrainHeight(state.position.x, state.position.z);
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!colliderBlocks(c, state.position.y, gy)) continue;
      const dx = state.position.x - c.x;
      const dz = state.position.z - c.z;
      const minDist = (c.radius || 0.7) + DRAGON_COLLISION_RADIUS;
      const d2 = dx * dx + dz * dz;
      if (d2 < minDist * minDist) {
        const d = Math.sqrt(d2);
        if (d > 1e-4) {
          const push = (minDist - d) / d;
          state.position.x += dx * push;
          state.position.z += dz * push;
        } else {
          state.position.x += minDist;
        }
      }
    }
  }

  function updateLocomotion(dt) {
    const isFlying = state.mode === 'flight';
    state.flightBlend = damp(state.flightBlend, isFlying ? 1 : 0, isFlying ? 4.2 : 5.0, dt);

    const forwardInput = (state.input.forward ? 1 : 0) - (state.input.backward ? 1 : 0);
    const turnInput = (state.input.left ? 1 : 0) - (state.input.right ? 1 : 0);
    const boostMult = state.input.boost ? 1.75 : 1.0;

    const maxTurnRate = lerp(1.85, 2.25, state.flightBlend) * (state.input.boost ? 1.12 : 1.0);
    turnVelocity = damp(turnVelocity, turnInput * maxTurnRate, 9.0, dt);
    state.yaw += turnVelocity * dt;

    const fwdX = Math.sin(state.yaw);
    const fwdZ = Math.cos(state.yaw);
    forwardDir.set(fwdX, 0, fwdZ);

    const maxMoveSpeed = isFlying ? 5.6 * boostMult : 1.85 * boostMult;
    const backwardMult = forwardInput < 0 ? 0.55 : 1.0;
    const desiredHorizSpeed = forwardInput * maxMoveSpeed * backwardMult;

    const accelLambda = isFlying ? 4.2 : 9.5;
    state.velocity.x = damp(state.velocity.x, fwdX * desiredHorizSpeed, accelLambda, dt);
    state.velocity.z = damp(state.velocity.z, fwdZ * desiredHorizSpeed, accelLambda, dt);

    const radialDist = Math.hypot(state.position.x, state.position.z);
    if (radialDist > ARENA_RADIUS - 2.5 && radialDist > 1e-4) {
      const nx = state.position.x / radialDist;
      const nz = state.position.z / radialDist;
      const outDot = state.velocity.x * nx + state.velocity.z * nz;
      if (outDot > 0) {
        const k = arenaEdgeBrake((radialDist - (ARENA_RADIUS - 2.5)) / 2.5, dt);
        state.velocity.x -= nx * outDot * k;
        state.velocity.z -= nz * outDot * k;
      }
    }

    const groundY = getTerrainHeight(state.position.x, state.position.z);
    if (isFlying) {
      const climbInput = (state.input.up ? 1 : 0) - (state.input.down ? 1 : 0);
      if (climbInput < 0 && targetAltitude > state.position.y) {
        // Cancel residual climb target buffer immediately so pressing C descends right away
        targetAltitude = state.position.y;
      }
      targetAltitude = clamp(
        targetAltitude + climbInput * 3.4 * boostMult * dt,
        groundY + 0.15,
        Math.min(groundY + FLIGHT_MAX_ALTITUDE, state.position.y + 1.15),
      );
      if (state.input.down && targetAltitude <= groundY + 0.35 && state.position.y <= groundY + 0.45) {
        enterPerchedMode();
      } else {
        const altError = targetAltitude - state.position.y;
        const desiredVy = clamp(altError * 3.6, -4.5, 4.6);
        const vyLambda = climbInput < 0 && state.velocity.y > 0 ? 18.0 : 5.5;
        state.velocity.y = damp(state.velocity.y, desiredVy, vyLambda, dt);
      }
    } else {
      targetAltitude = groundY;
      const altError = groundY - state.position.y;
      state.velocity.y = damp(state.velocity.y, clamp(altError * 6.0, -5.0, 4.0), 9.0, dt);
    }

    state.position.addScaledVector(state.velocity, dt);
    resolvePillarCollisions();

    const postDist = Math.hypot(state.position.x, state.position.z);
    if (postDist > ARENA_RADIUS) {
      const s = ARENA_RADIUS / postDist;
      state.position.x *= s;
      state.position.z *= s;
    }

    const postGroundY = getTerrainHeight(state.position.x, state.position.z);
    if (state.position.y < postGroundY) {
      if (state.velocity.y < -1.8 && worldEnv?.spawnDustBurst) {
        worldEnv.spawnDustBurst(state.position, 1.35);
      }
      state.position.y = postGroundY;
      if (state.velocity.y < 0) state.velocity.y = 0;
    }

    const horizSpeed = Math.hypot(state.velocity.x, state.velocity.z);
    state.speed = Math.hypot(horizSpeed, state.velocity.y);
    state.altitude = Math.max(0, state.position.y - postGroundY);

    const targetPitch = isFlying
      ? clamp(-state.velocity.y * 0.085 + forwardInput * 0.06, -0.42, 0.42)
      : 0;
    const speedFactor = clamp01(horizSpeed / 2.2 + 0.35);
    const targetRoll = isFlying ? clamp(-turnVelocity * 0.24 * speedFactor, -0.58, 0.58) : 0;

    state.pitch = damp(state.pitch, targetPitch, 6.5, dt);
    state.roll = damp(state.roll, targetRoll, 7.0, dt);
    return horizSpeed;
  }

  function update(rawDt) {
    const dt = clamp(rawDt || 0.016, 0.0005, 0.066);

    updateTimers(dt);
    const horizSpeed = updateLocomotion(dt);

    let roarEnv = 0;
    if (state.isRoaring) {
      const p = 1 - state.roarTimer / ROAR_DURATION;
      roarEnv = p < 0.2 ? p / 0.2 : p < 0.72 ? 1 : (1 - p) / 0.28;
    }
    const biteProgress = state.isBiting ? 1 - state.biteTimer / BITE_DURATION : 0;
    const biteEnv = state.isBiting ? Math.sin(biteProgress * Math.PI) : 0;
    const whipProgress = state.isTailWhipping ? 1 - state.tailWhipTimer / TAIL_WHIP_DURATION : 0;
    const whipEnv = state.isTailWhipping ? Math.sin(whipProgress * Math.PI) : 0;

    const anyBreathHeld = breathHeldKey || breathHeldPointer || virtualBreathHeld || state.breathTimer > 0;
    const animOut = anim.update(dt, {
      mode: state.mode,
      position: state.position,
      yaw: state.yaw,
      pitch: state.pitch,
      roll: state.roll,
      horizSpeed,
      vertVel: state.velocity.y,
      turnVelocity,
      isBoost: state.input.boost,
      isRoaring: state.isRoaring,
      roarEnvelope: roarEnv,
      isBiting: state.isBiting,
      biteEnvelope: biteEnv,
      biteProgress,
      isTailWhipping: state.isTailWhipping,
      whipEnvelope: whipEnv,
      whipProgress,
      isTakingOff: state.isTakingOff,
      isLanding: state.isLanding,
      isWingFolded: state.isWingFolded,
      breathHeld: anyBreathHeld,
      breathTrigger: breathTriggerPending,
      breathMinDuration: 0.65,
      manualPose: state.manualPose,
      aimYaw: -state.lookTarget.x * 1.15,
      aimPitch: state.lookTarget.y * 0.65,
    });
    breathTriggerPending = false;

    state.animState = animOut.state;
    state.breathStage = animOut.breathStage;
    state.isBreathing = animOut.breathStage === 'charge' || animOut.breathStage === 'stream' || state.breathTimer > 0;
    state.cameraShake = animOut.cameraShake;

    rig.updateWingMembranes();

    rig.headParts.breathOrigin.getWorldPosition(breathOriginWorld);
    rig.headParts.breathOrigin.getWorldDirection(breathDirWorld);
    rig.headParts.headGroup.getWorldPosition(headWorldPos);

    if (breathFx) {
      const fxActive = animOut.breathStage === 'stream' || animOut.breathStage === 'charge';
      const fxStrength = animOut.breathStage === 'stream' ? 1.0 : animOut.breathStage === 'charge' ? 0.35 : 0;
      const groundFn = worldEnv && typeof worldEnv.getTerrainHeight === 'function' ? worldEnv.getTerrainHeight : null;
      breathFx.update(dt, fxActive, breathOriginWorld, breathDirWorld, fxStrength, groundFn);
    }

    updateFurnaceAndEyes(materials, animOut.heatIntensity, animOut.pupilScale);
    if (audio) {
      audio.setIdleRumble(Math.sin(anim.state.simTime * 1.65), animOut.heatIntensity);
      audio.setBreathActive(animOut.breathIntensity);
    }

    teleOut.worldPos.copy(state.position);
    teleOut.headWorldPos.copy(headWorldPos);
    teleOut.forwardDir.copy(forwardDir);
    teleOut.speed = state.speed;
    teleOut.altitude = state.altitude;
    teleOut.mode = state.mode;
    teleOut.animState = state.animState;
    teleOut.breathStage = state.breathStage;
    teleOut.cameraShake = state.cameraShake;
    return teleOut;
  }

  return {
    state,
    anim,
    setKey,
    setPointerBreath,
    setVirtualControl,
    triggerAction,
    setManualPose,
    setLookTarget,
    releaseAllInputs,
    getBreathRay,
    update,
    reset,
  };
}

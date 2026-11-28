import * as THREE from 'three';

export const DRAGON_STATES = {
  IDLE_STALK: 'IDLE_STALK',
  WALK: 'WALK',
  SPRINT: 'SPRINT',
  ROAR_THREAT: 'ROAR_THREAT',
  FLAME_BREATH: 'FLAME_BREATH',
  TAKEOFF: 'TAKEOFF',
  FLAP_FLIGHT: 'FLAP_FLIGHT',
  GLIDE: 'GLIDE',
  HOVER: 'HOVER',
  DIVE: 'DIVE',
  LAND: 'LAND',
  BITE: 'BITE',
  TAIL_WHIP: 'TAIL_WHIP',
};

const TAU = Math.PI * 2;
const MAX_NECK_YAW = THREE.MathUtils.degToRad(72);
const MIN_NECK_PITCH = THREE.MathUtils.degToRad(-42);
const MAX_NECK_PITCH = THREE.MathUtils.degToRad(32);
const MAX_JAW_OPEN = THREE.MathUtils.degToRad(62);

const NECK_WEIGHTS = [0.15, 0.15, 0.15, 0.15, 0.15, 0.125, 0.125]; // Base 30%, Mid 45%, Upper 25%
const GAIT_PHASES = {
  frontLeft: 0.0,
  backRight: Math.PI * 0.5,
  frontRight: Math.PI,
  backLeft: Math.PI * 1.5,
};

// Module-level pre-allocated scratch buffers (zero per-frame heap allocations)
const _scratchPos = new THREE.Vector3();
const _scratchRot = new THREE.Euler();

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}
function safeFinite(v, fallback = 0) {
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Analytic 2-bone Law-of-Cosines IK solver in sagittal plane.
 * Clamps cosAngle strictly to [-0.999, 0.999] so singular extensions never emit NaN.
 */
export function solveTwoBoneLegIK(l1, l2, targetZ, targetDropY, isFront) {
  const minReach = Math.abs(l1 - l2) + 0.025;
  const maxReach = (l1 + l2) * 0.992;
  const dist = clamp(Math.hypot(targetZ, targetDropY), minReach, maxReach);

  const cosKnee = clamp((l1 * l1 + l2 * l2 - dist * dist) / Math.max(2 * l1 * l2, 1e-5), -0.999, 0.999);
  const interiorKnee = Math.acos(cosKnee);

  const cosHip = clamp((l1 * l1 + dist * dist - l2 * l2) / Math.max(2 * l1 * dist, 1e-5), -0.999, 0.999);
  const hipOffset = Math.acos(cosHip);

  const aimAngle = Math.atan2(targetZ, Math.max(0.08, targetDropY));
  const bendDir = isFront ? -1 : 1;
  const upperPitch = aimAngle + bendDir * hipOffset;
  const kneeBend = Math.PI - interiorKnee;

  return {
    upperPitch: safeFinite(upperPitch, 0),
    kneeBend: safeFinite(kneeBend, 0.5),
    dist: safeFinite(dist, 0.48),
  };
}

/**
 * Asymmetric 3.8s breathing envelope: 1.4s inhale -> 0.3s taut hold -> 2.1s slow exhale.
 */
function sampleAsymmetricBreath(t) {
  const phase = ((t % 3.8) + 3.8) % 3.8;
  if (phase < 1.4) {
    const u = phase / 1.4;
    return 0.5 - 0.5 * Math.cos(u * Math.PI);
  }
  if (phase < 1.7) {
    return 1.0;
  }
  const u = (phase - 1.7) / 2.1;
  return 0.5 + 0.5 * Math.cos(u * Math.PI);
}

/**
 * Builds the Phase 2 hyper-articulated biomechanical animation state machine.
 */
export function createAnimStateMachine(rig, options = {}) {
  const getTerrainHeight = typeof options.getTerrainHeight === 'function' ? options.getTerrainHeight : () => 0;

  const restPositions = new WeakMap();
  const restRotations = new WeakMap();
  const ZERO_V = new THREE.Vector3();
  const ZERO_E = new THREE.Euler();

  function captureRest(obj) {
    if (!obj) return;
    if (!restPositions.has(obj)) restPositions.set(obj, obj.position.clone());
    if (!restRotations.has(obj)) restRotations.set(obj, obj.rotation.clone());
  }

  captureRest(rig.bodyPivot);
  if (rig.torsoSegments) {
    captureRest(rig.torsoSegments.pelvisGroup);
    captureRest(rig.torsoSegments.midThoraxGroup);
    captureRest(rig.torsoSegments.chestGroup);
  }
  (rig.neckJoints || []).forEach(captureRest);
  (rig.tailJoints || []).forEach(captureRest);

  const hp = rig.headParts || {};
  captureRest(hp.headGroup);
  captureRest(hp.jawGroup);
  captureRest(hp.leftEye);
  captureRest(hp.rightEye);
  captureRest(hp.leftBrow);
  captureRest(hp.rightBrow);
  captureRest(hp.leftNostril);
  captureRest(hp.rightNostril);
  captureRest(hp.gularPouch);
  if (hp.leftEye?.userData?.upperLid) captureRest(hp.leftEye.userData.upperLid);
  if (hp.rightEye?.userData?.upperLid) captureRest(hp.rightEye.userData.upperLid);

  for (const sideKey of ['left', 'right']) {
    const w = rig.wings?.[sideKey];
    if (!w) continue;
    captureRest(w.shoulder);
    captureRest(w.upperArm);
    captureRest(w.forearm);
    captureRest(w.wrist);
    (w.fingers || []).forEach((f) => {
      captureRest(f.base);
      captureRest(f.mid);
      captureRest(f.tip);
    });
  }

  for (const legKey of Object.keys(rig.legs || {})) {
    const leg = rig.legs[legKey];
    captureRest(leg.scapula);
    captureRest(leg.hip);
    captureRest(leg.upper);
    captureRest(leg.lower);
    captureRest(leg.foot);
    (leg.toes || []).forEach((t) => {
      captureRest(t);
      if (t.userData?.distPivot) captureRest(t.userData.distPivot);
    });
  }

  const getRestPos = (o) => (o ? restPositions.get(o) || o.position || ZERO_V : ZERO_V);
  const getRestRot = (o) => (o ? restRotations.get(o) || o.rotation || ZERO_E : ZERO_E);

  // Tail spring-chain arrays (zero runtime allocations)
  const tailCount = (rig.tailJoints || []).length;
  const tailYaw = new Float32Array(tailCount);
  const tailYawVel = new Float32Array(tailCount);
  const tailPitch = new Float32Array(tailCount);
  const tailPitchVel = new Float32Array(tailCount);

  // Foot-plant tracking for step thuds + dust bursts
  const prevFootSwing = { frontLeft: 0, backRight: 0, frontRight: 0, backLeft: 0 };
  const prevWingSign = { value: 1 };

  const sm = {
    currentState: DRAGON_STATES.IDLE_STALK,
    previousState: DRAGON_STATES.IDLE_STALK,
    stateTime: 0,
    crossFade: 1.0,
    crossFadeDuration: 0.24,
    breathStage: 'idle', // 'idle' | 'charge' | 'stream' | 'cooldown'
    breathStageTime: 0,
    breathIntensity: 0,
    heatIntensity: 0.2,
    pupilScale: 1.0,
    cameraShake: 0,
    blinkTimer: 4.2,
    blinkAmount: 0,
    simTime: 0,
    gaitPhase: 0,
    wingPhase: 0,
    smoothAimYaw: 0,
    smoothAimPitch: 0,
    smoothJaw: 0,
    smoothWingFold: 0,
    smoothRoar: 0,
    smoothBite: 0,
    smoothWhip: 0,
    smoothWalk: 0,
    smoothSprint: 0,
    smoothFlight: 0,
    smoothGlide: 0,
    smoothDive: 0,
  };

  function transitionTo(nextState, duration = 0.24) {
    if (!DRAGON_STATES[nextState] || sm.currentState === nextState) return;
    sm.previousState = sm.currentState;
    sm.currentState = nextState;
    sm.stateTime = 0;
    sm.crossFade = 0;
    sm.crossFadeDuration = clamp(duration, 0.18, 0.32);
  }

  function reset() {
    sm.currentState = DRAGON_STATES.IDLE_STALK;
    sm.previousState = DRAGON_STATES.IDLE_STALK;
    sm.stateTime = 0;
    sm.crossFade = 1.0;
    sm.breathStage = 'idle';
    sm.breathStageTime = 0;
    sm.breathIntensity = 0;
    sm.heatIntensity = 0.2;
    sm.pupilScale = 1.0;
    sm.cameraShake = 0;
    sm.blinkTimer = 4.2;
    sm.blinkAmount = 0;
    sm.simTime = 0;
    sm.gaitPhase = 0;
    sm.wingPhase = 0;
    sm.smoothAimYaw = 0;
    sm.smoothAimPitch = 0;
    sm.smoothJaw = 0;
    sm.smoothWingFold = 0;
    sm.smoothRoar = 0;
    sm.smoothBite = 0;
    sm.smoothWhip = 0;
    sm.smoothWalk = 0;
    sm.smoothSprint = 0;
    sm.smoothFlight = 0;
    sm.smoothGlide = 0;
    sm.smoothDive = 0;
    tailYaw.fill(0);
    tailYawVel.fill(0);
    tailPitch.fill(0);
    tailPitchVel.fill(0);
    prevWingSign.value = 1;
    for (const k of Object.keys(prevFootSwing)) prevFootSwing[k] = 0;
  }

  function update(rawDt, ctx) {
    const dt = Math.min(Math.max(rawDt || 0.016, 0.0005), 0.066);
    sm.simTime += dt;
    sm.stateTime += dt;
    if (sm.crossFade < 1) {
      sm.crossFade = Math.min(1, sm.crossFade + dt / sm.crossFadeDuration);
    }

    const isAirborne = ctx.mode === 'flight';
    const horizSpeed = safeFinite(ctx.horizSpeed, 0);
    const vertVel = safeFinite(ctx.vertVel, 0);
    const turnVel = safeFinite(ctx.turnVelocity, 0);
    const isBoost = Boolean(ctx.isBoost);
    const isMoving = horizSpeed > 0.14;

    // 3-stage breath lifecycle: 0.32s charge -> sustained stream -> 0.55s cooldown
    if (ctx.breathHeld || ctx.breathTrigger) {
      if (sm.breathStage === 'idle' || sm.breathStage === 'cooldown') {
        sm.breathStage = 'charge';
        sm.breathStageTime = 0;
      }
    }
    if (sm.breathStage === 'charge') {
      sm.breathStageTime += dt;
      if (sm.breathStageTime >= 0.32) {
        sm.breathStage = 'stream';
        sm.breathStageTime = 0;
      }
    } else if (sm.breathStage === 'stream') {
      sm.breathStageTime += dt;
      if (!ctx.breathHeld && sm.breathStageTime >= (ctx.breathMinDuration || 0.6)) {
        sm.breathStage = 'cooldown';
        sm.breathStageTime = 0;
      }
    } else if (sm.breathStage === 'cooldown') {
      sm.breathStageTime += dt;
      if (sm.breathStageTime >= 0.55) {
        sm.breathStage = 'idle';
        sm.breathStageTime = 0;
      }
    }

    // Priority-driven high-level animation state selection
    let desiredState = DRAGON_STATES.IDLE_STALK;
    if (ctx.isLanding) desiredState = DRAGON_STATES.LAND;
    else if (ctx.isTakingOff) desiredState = DRAGON_STATES.TAKEOFF;
    else if (ctx.isRoaring) desiredState = DRAGON_STATES.ROAR_THREAT;
    else if (ctx.isBiting) desiredState = DRAGON_STATES.BITE;
    else if (ctx.isTailWhipping) desiredState = DRAGON_STATES.TAIL_WHIP;
    else if (sm.breathStage !== 'idle') desiredState = DRAGON_STATES.FLAME_BREATH;
    else if (isAirborne) {
      if (isBoost && vertVel < -0.35) desiredState = DRAGON_STATES.DIVE;
      else if (horizSpeed > 2.2 && !isBoost && Math.sin(sm.simTime * 0.45) > 0.35) desiredState = DRAGON_STATES.GLIDE;
      else if (!isMoving) desiredState = DRAGON_STATES.HOVER;
      else desiredState = DRAGON_STATES.FLAP_FLIGHT;
    } else if (isMoving) {
      desiredState = isBoost ? DRAGON_STATES.SPRINT : DRAGON_STATES.WALK;
    }
    transitionTo(desiredState, 0.22);

    // Damped state weights
    const flightTarget = isAirborne ? 1 : 0;
    sm.smoothFlight = damp(sm.smoothFlight, flightTarget, isAirborne ? 4.8 : 5.4, dt);
    const walkTarget = !isAirborne && isMoving ? clamp01(horizSpeed / 1.4) : 0;
    sm.smoothWalk = damp(sm.smoothWalk, walkTarget, 10, dt);
    sm.smoothSprint = damp(sm.smoothSprint, !isAirborne && isMoving && isBoost ? 1 : 0, 8, dt);
    sm.smoothGlide = damp(sm.smoothGlide, desiredState === DRAGON_STATES.GLIDE ? 1 : 0, 4.5, dt);
    sm.smoothDive = damp(sm.smoothDive, desiredState === DRAGON_STATES.DIVE ? 1 : 0, 6.0, dt);

    // Roar, Bite, Tail Whip envelopes
    const roarEnv = ctx.isRoaring ? clamp01(ctx.roarEnvelope || 0) : 0;
    sm.smoothRoar = damp(sm.smoothRoar, roarEnv, 14, dt);

    const biteEnv = ctx.isBiting ? clamp01(ctx.biteEnvelope || 0) : 0;
    sm.smoothBite = damp(sm.smoothBite, biteEnv, 20, dt);

    const whipEnv = ctx.isTailWhipping ? clamp01(ctx.whipEnvelope || 0) : 0;
    sm.smoothWhip = damp(sm.smoothWhip, whipEnv, 18, dt);

    // Breath intensities
    let targetBreathEmit = 0;
    let targetBreathHeat = 0;
    let targetBreathJaw = 0;
    if (sm.breathStage === 'charge') {
      const p = clamp01(sm.breathStageTime / 0.32);
      targetBreathHeat = 0.35 + p * 0.65;
      targetBreathJaw = p * 0.35;
    } else if (sm.breathStage === 'stream') {
      targetBreathEmit = 1.0;
      targetBreathHeat = 1.0;
      targetBreathJaw = 0.85;
    } else if (sm.breathStage === 'cooldown') {
      const p = 1 - clamp01(sm.breathStageTime / 0.55);
      targetBreathHeat = p * 0.45;
      targetBreathJaw = p * 0.2;
    }
    sm.breathIntensity = damp(sm.breathIntensity, targetBreathEmit, 16, dt);

    // Asymmetric breathing & idle rumble
    const breathPhase = sampleAsymmetricBreath(sm.simTime);
    sm.heatIntensity = clamp01(Math.max(0.15 + breathPhase * 0.14, sm.smoothRoar * 0.85, targetBreathHeat));
    const predatoryFocus = Math.max(sm.smoothRoar, sm.smoothBite, targetBreathHeat, sm.smoothSprint * 0.5);
    sm.pupilScale = clamp(1.05 - predatoryFocus * 0.68, 0.32, 1.1);
    sm.cameraShake = Math.max(0, sm.cameraShake - dt * 2.8);
    if (sm.smoothRoar > 0.6) sm.cameraShake = Math.max(sm.cameraShake, 0.25);

    // Randomized 3-7s eyelid blinks
    sm.blinkTimer -= dt;
    if (sm.blinkTimer <= 0) {
      sm.blinkAmount = 1.0;
      sm.blinkTimer = 3.0 + ((Math.sin(sm.simTime * 19.7) * 0.5 + 0.5) * 4.0);
    }
    sm.blinkAmount = damp(sm.blinkAmount, 0, 18, dt);

    // Advance gait and aerodynamic wingbeat phase
    const gaitSpeed = lerp(4.2, 6.4, sm.smoothSprint);
    sm.gaitPhase += (horizSpeed * gaitSpeed + 0.15 * walkTarget) * dt;

    const flapFreq = lerp(1.2, 7.6 + clamp01(horizSpeed / 5.5) * 2.2, sm.smoothFlight) * (1 - sm.smoothGlide * 0.78);
    sm.wingPhase += flapFreq * dt;

    // Wingbeat downstroke audio trigger
    const wingSign = Math.sin(sm.wingPhase) >= 0 ? 1 : -1;
    if (sm.smoothFlight > 0.4 && sm.smoothGlide < 0.6 && prevWingSign.value > 0 && wingSign < 0) {
      if (options.onWingFlap) options.onWingFlap(0.75 + sm.smoothFlight * 0.45);
    }
    prevWingSign.value = wingSign;

    // Manual pose vs autonomous state
    const manual = ctx.manualPose && ctx.manualPose.enabled ? ctx.manualPose : null;
    const targetFold = manual
      ? manual.wingFold
      : ctx.isWingFolded
        ? 1
        : lerp(0.88 * sm.smoothWalk + 0.35 * (1 - sm.smoothFlight) * (1 - sm.smoothRoar), sm.smoothDive * 0.72, sm.smoothFlight);
    sm.smoothWingFold = damp(sm.smoothWingFold, clamp01(targetFold), 7.5, dt);

    // Jaw target (0 to 62 deg = 1.082 rad)
    const biteJaw = sm.smoothBite > 0 ? Math.sin(clamp01(ctx.biteProgress || 0) * Math.PI) * 0.92 : 0;
    const targetJawNorm = manual
      ? manual.jawOpen
      : Math.max(sm.smoothRoar * 0.96, targetBreathJaw, biteJaw);
    sm.smoothJaw = damp(sm.smoothJaw, clamp01(targetJawNorm), 16, dt);

    // Neck/head anatomical look-IK (strict clamps: yaw ±72 deg, pitch -42/+32 deg)
    const rawAimYaw = (ctx.aimYaw || 0) * 0.95 + turnVel * 0.24;
    const rawAimPitch = (ctx.aimPitch || 0) * 0.55;
    const clampedAimYaw = clamp(rawAimYaw + (manual ? manual.neckYaw * 0.8 : 0), -MAX_NECK_YAW, MAX_NECK_YAW);
    const clampedAimPitch = clamp(rawAimPitch + (manual ? manual.neckPitch * 0.5 : 0), MIN_NECK_PITCH, MAX_NECK_PITCH);
    sm.smoothAimYaw = damp(sm.smoothAimYaw, clampedAimYaw, 9.5, dt);
    sm.smoothAimPitch = damp(sm.smoothAimPitch, clampedAimPitch, 9.5, dt);

    // Apply Root transform
    rig.root.position.set(safeFinite(ctx.position?.x), safeFinite(ctx.position?.y), safeFinite(ctx.position?.z));
    rig.root.rotation.set(0, safeFinite(ctx.yaw), 0);

    // Body pivot vertical bounce & bank
    const restBody = getRestPos(rig.bodyPivot);
    const wingLiftBob = -Math.sin(sm.wingPhase) * 0.08 * sm.smoothFlight * (1 - sm.smoothGlide);
    const walkBob = Math.abs(Math.sin(sm.gaitPhase * 2.0)) * 0.025 * sm.smoothWalk;
    const roarRear = sm.smoothRoar * 0.16 * (1 - sm.smoothFlight);
    const breathLift = breathPhase * 0.014 * (1 - sm.smoothFlight);

    rig.bodyPivot.position.set(
      restBody.x,
      restBody.y + wingLiftBob + walkBob + breathLift + roarRear * 0.35,
      restBody.z,
    );
    rig.bodyPivot.rotation.set(
      safeFinite(ctx.pitch) - roarRear + breathPhase * 0.015 * (1 - sm.smoothFlight) + sm.smoothDive * 0.28,
      0,
      safeFinite(ctx.roll),
    );

    // 3-segment Core Torso (Pelvis -> MidThorax -> Chest) breathing & counter-rotation
    if (rig.torsoSegments) {
      const { pelvisGroup, midThoraxGroup, chestGroup } = rig.torsoSegments;
      const sway = Math.sin(sm.gaitPhase) * 0.055 * sm.smoothWalk;
      const whipCoil = sm.smoothWhip * Math.sin((ctx.whipProgress || 0) * Math.PI * 2) * 0.22;

      const pRest = getRestRot(pelvisGroup);
      pelvisGroup.rotation.set(pRest.x, pRest.y - sway * 0.7 + whipCoil, pRest.z);

      const mRest = getRestRot(midThoraxGroup);
      midThoraxGroup.rotation.set(mRest.x + breathPhase * 0.018, mRest.y + sway * 1.1 - whipCoil * 0.4, mRest.z);

      const cRest = getRestRot(chestGroup);
      chestGroup.rotation.set(
        cRest.x - breathPhase * 0.028 - sm.smoothRoar * 0.09,
        cRest.y + sway * 1.3,
        cRest.z,
      );
      const swell = 1 + breathPhase * 0.032 + sm.smoothRoar * 0.04 + sm.breathIntensity * 0.03;
      chestGroup.scale.set(swell, 1 + (swell - 1) * 0.7, 1);
    }

    // 7-Vertebra Cervical Spine with weighted IK curve (30% base, 45% mid, 25% upper) + Bite/Flame recoil
    const biteLunge = sm.smoothBite * Math.sin(clamp01(ctx.biteProgress || 0) * Math.PI) * 0.14;
    const breathRecoil = sm.breathStage === 'charge' ? -0.14 : sm.breathIntensity * 0.05;
    for (let i = 0; i < (rig.neckJoints || []).length; i++) {
      const joint = rig.neckJoints[i];
      const rest = getRestRot(joint);
      const w = NECK_WEIGHTS[i] || 0.14;
      const idleSway = Math.sin(sm.simTime * 1.65 - i * 0.38) * 0.02 * (1 - sm.smoothFlight * 0.4);
      const roarArch = sm.smoothRoar * (-0.075 * (1 - (i / 7) * 0.4));
      const flightExtend = sm.smoothFlight * (0.04 - (i / 7) * 0.02);

      joint.rotation.set(
        safeFinite(rest.x + idleSway + roarArch + flightExtend + sm.smoothAimPitch * w * 0.78 - biteLunge * w * 2.8 + breathRecoil * w * 2.2),
        safeFinite(rest.y + sm.smoothAimYaw * w * 0.82),
        safeFinite(rest.z + turnVel * 0.025 * sm.smoothFlight),
      );
    }

    // Head & 7 DOF Face
    if (hp.headGroup) {
      const hRest = getRestRot(hp.headGroup);
      const roarQuiver = sm.smoothRoar * Math.sin(sm.simTime * 28.0) * 0.024;
      hp.headGroup.rotation.set(
        safeFinite(hRest.x - sm.smoothRoar * 0.18 + sm.smoothAimPitch * 0.22 - sm.breathIntensity * 0.05),
        safeFinite(hRest.y + sm.smoothAimYaw * 0.18),
        safeFinite(hRest.z - safeFinite(ctx.roll) * 0.35 + roarQuiver),
      );
    }
    if (hp.jawGroup) {
      const jRest = getRestRot(hp.jawGroup);
      const roarQuiver = sm.smoothRoar * Math.sin(sm.simTime * 30.0) * 0.028;
      hp.jawGroup.rotation.x = safeFinite(jRest.x + sm.smoothJaw * MAX_JAW_OPEN + roarQuiver);
    }
    if (hp.gularPouch) {
      const pExpand = 1 + breathPhase * 0.25 + sm.smoothRoar * 0.42 + sm.heatIntensity * 0.55;
      hp.gularPouch.scale.set(1 + (pExpand - 1) * 0.45, pExpand, 1);
    }
    if (hp.leftBrow && hp.rightBrow) {
      const lbRest = getRestRot(hp.leftBrow);
      const rbRest = getRestRot(hp.rightBrow);
      const furrow = predatoryFocus * 0.22;
      hp.leftBrow.rotation.z = lbRest.z + furrow;
      hp.rightBrow.rotation.z = rbRest.z - furrow;
    }
    for (const eye of [hp.leftEye, hp.rightEye]) {
      if (!eye) continue;
      const eRest = getRestRot(eye);
      eye.rotation.set(eRest.x - sm.smoothAimPitch * 0.12, eRest.y + sm.smoothAimYaw * 0.14, eRest.z);
      if (eye.userData?.upperLid) {
        const lidRest = getRestRot(eye.userData.upperLid);
        eye.userData.upperLid.rotation.x = lidRest.x + sm.blinkAmount * 0.95;
      }
      if (eye.userData?.pupil) {
        eye.userData.pupil.scale.x = sm.pupilScale;
      }
    }
    if (hp.leftNostril && hp.rightNostril) {
      const flare = 1 + Math.max(0, -Math.sin(sm.simTime * 1.65)) * 0.18 + sm.breathIntensity * 0.32;
      hp.leftNostril.scale.setScalar(flare);
      hp.rightNostril.scale.setScalar(flare);
    }

    // Wings: ground-fold vs roar unfurl vs phase-lagged aerodynamic flapping
    const roarFlare = sm.smoothRoar * (1 - sm.smoothWingFold * 0.7);
    const activeFlight = sm.smoothFlight * (1 - sm.smoothWingFold * 0.85) * (1 - sm.smoothGlide * 0.85);
    const fold = sm.smoothWingFold;
    const twitch = Math.pow(Math.max(0, Math.sin(sm.simTime * 0.83) * Math.sin(sm.simTime * 3.7)), 6) * 0.14 * (1 - sm.smoothFlight);

    for (const sideKey of ['left', 'right']) {
      const w = rig.wings?.[sideKey];
      if (!w) continue;
      const s = w.side;
      const shRest = getRestRot(w.shoulder);
      const faRest = getRestRot(w.forearm);
      const wrRest = getRestRot(w.wrist);

      const flapShoulder = Math.sin(sm.wingPhase) * 0.64;
      const flapElbow = Math.sin(sm.wingPhase - 0.16) * 0.42;
      const flapWrist = Math.sin(sm.wingPhase - 0.36) * 0.32;
      const upstrokeTuck = Math.max(0, Math.sin(sm.wingPhase)) * 0.22 * activeFlight;

      const shoulderZ =
        breathPhase * 0.03 * (1 - sm.smoothFlight) +
        flapShoulder * activeFlight +
        roarFlare * 0.36 +
        fold * 0.42 +
        sm.smoothGlide * 0.12;
      const shoulderY =
        (0.06 * (1 - sm.smoothFlight) * (1 - fold)) +
        (-0.14 + Math.cos(sm.wingPhase) * 0.14) * activeFlight -
        roarFlare * 0.22 +
        fold * 0.62 +
        sm.smoothDive * 0.45;

      w.shoulder.rotation.set(shRest.x - fold * 0.14, shRest.y + s * shoulderY, shRest.z + s * shoulderZ);
      w.forearm.rotation.set(
        faRest.x,
        faRest.y - s * (fold * 0.76 + upstrokeTuck * 0.45),
        faRest.z + s * (flapElbow * activeFlight - fold * 0.42 + roarFlare * 0.15),
      );
      w.wrist.rotation.set(
        wrRest.x,
        wrRest.y + s * (fold * 0.58 - roarFlare * 0.12),
        wrRest.z + s * (flapWrist * activeFlight - fold * 0.35 + roarFlare * 0.1 + twitch),
      );

      for (let f = 0; f < w.fingers.length; f++) {
        const finger = w.fingers[f];
        const fFrac = f / Math.max(1, w.fingers.length - 1);
        const phaseLag = 0.36 + fFrac * 0.18;
        const baseFlex = Math.sin(sm.wingPhase - phaseLag) * 0.22 * activeFlight;
        const midFlex = Math.sin(sm.wingPhase - phaseLag - 0.22) * 0.26 * activeFlight;
        const tipFlex = Math.sin(sm.wingPhase - phaseLag - 0.44) * 0.3 * activeFlight;
        const foldCurl = fold * (0.28 + fFrac * 0.16);
        const foldFan = fold * ((1.5 - f) * 0.14);

        const bR = getRestRot(finger.base);
        const mR = getRestRot(finger.mid);
        const tR = getRestRot(finger.tip);

        finger.base.rotation.set(bR.x, bR.y + s * foldFan, bR.z + s * (baseFlex - foldCurl * 0.55 + twitch * 0.6));
        finger.mid.rotation.set(mR.x, mR.y, mR.z + s * (midFlex - foldCurl * 0.65 + twitch * 0.9));
        finger.tip.rotation.set(tR.x, tR.y, tR.z + s * (tipFlex - foldCurl * 0.5 + twitch * 1.2));
      }
    }

    // 4 Limbs × 5 Joints with Analytic 2-Bone Law-of-Cosines IK pinned to terrain height + Toe Splay/Curl
    const groundY = safeFinite(getTerrainHeight(rig.root.position.x, rig.root.position.z), 0);
    const bodyDeltaFromRest = rig.root.position.y - groundY + (rig.bodyPivot.position.y - restBody.y);

    for (const legKey of Object.keys(rig.legs || {})) {
      const leg = rig.legs[legKey];
      const isFront = leg.front;
      const s = leg.side || 1;
      const phase = sm.gaitPhase + (GAIT_PHASES[legKey] || 0);

      const swingRaw = Math.sin(phase);
      const liftRaw = Math.max(0, Math.cos(phase));
      const inSwing = liftRaw > 0.12 && sm.smoothWalk > 0.15;

      // Footplant event trigger (when transitioning out of swing into plant while grounded)
      if (!isAirborne && sm.smoothWalk > 0.2 && prevFootSwing[legKey] > 0.25 && liftRaw <= 0.25) {
        if (options.onFootPlant) {
          leg.foot.getWorldPosition(_scratchPos);
          options.onFootPlant(legKey, _scratchPos, sm.smoothSprint > 0.5 ? 1.25 : 0.9);
          sm.cameraShake = Math.max(sm.cameraShake, sm.smoothSprint > 0.5 ? 0.16 : 0.08);
        }
      }
      prevFootSwing[legKey] = liftRaw;

      const strideLen = lerp(0.18, 0.28, sm.smoothSprint) * sm.smoothWalk;
      const liftHeight = lerp(0.11, 0.18, sm.smoothSprint) * sm.smoothWalk;

      const targetZ = swingRaw * strideLen;
      const nominalDrop = 0.48;
      const groundDrop = clamp(nominalDrop + bodyDeltaFromRest - liftRaw * liftHeight, 0.24, 0.58);
      const ik = solveTwoBoneLegIK(leg.upperLen, leg.lowerLen, targetZ, groundDrop, isFront);

      // Weight-bearing scapula/hip lift
      const scRestP = getRestPos(leg.scapula);
      leg.scapula.position.y = scRestP.y + liftRaw * 0.032 * sm.smoothWalk * (1 - sm.smoothFlight);

      const hipRest = getRestRot(leg.hip);
      const upperRest = getRestRot(leg.upper);
      const lowerRest = getRestRot(leg.lower);
      const footRest = getRestRot(leg.foot);

      const groundHipX = isFront ? targetZ * 1.15 - liftRaw * 0.18 : targetZ * 1.15 + liftRaw * 0.15;
      const groundUpperDeltaZ = (0.52 - ik.kneeBend) * 0.24 * s;
      const groundLowerDeltaZ = (ik.kneeBend - 0.92) * 0.42 * s;
      const groundFootX = -groundHipX * 0.72 + liftRaw * 0.18;

      const flightHipX = isFront ? 0.48 : 0.62;
      const flightLowerDeltaZ = (isFront ? -0.52 : 0.42) * s;
      const flightFootX = isFront ? 0.38 : 0.35;

      const landingExtend = ctx.isLanding ? 0.25 : 0;

      leg.hip.rotation.set(safeFinite(hipRest.x + lerp(groundHipX, flightHipX - landingExtend, sm.smoothFlight)), hipRest.y, hipRest.z);
      leg.upper.rotation.set(upperRest.x, upperRest.y, safeFinite(upperRest.z + groundUpperDeltaZ * (1 - sm.smoothFlight)));
      leg.lower.rotation.set(
        lowerRest.x,
        lowerRest.y,
        safeFinite(lowerRest.z + lerp(groundLowerDeltaZ, flightLowerDeltaZ, sm.smoothFlight)),
      );
      leg.foot.rotation.set(
        safeFinite(footRest.x + lerp(groundFootX, flightFootX - landingExtend * 0.5, sm.smoothFlight)),
        footRest.y,
        footRest.z,
      );

      // Articulated toes: splay outward on ground plant, curl tight during swing & flight
      const curlAmt = clamp01(Math.max(sm.smoothFlight * 0.85, inSwing ? liftRaw * 0.75 : 0));
      const splayAmt = (1 - curlAmt) * 0.12;
      for (let t = 0; t < (leg.toes || []).length; t++) {
        const toe = leg.toes[t];
        const baseYaw = toe.userData?.baseYaw || 0;
        const sign = toe.userData?.splaySign || 0;
        toe.rotation.y = baseYaw + sign * splayAmt * s;
        toe.rotation.x = curlAmt * 0.42;
        if (toe.userData?.distPivot) {
          toe.userData.distPivot.rotation.x = curlAmt * 0.65;
        }
      }
    }

    // 14-Segment Damped Angular Spring-Chain Tail
    const manualTailCurl = manual ? manual.tailCurl : 0;
    const whipWave = sm.smoothWhip * Math.sin((ctx.whipProgress || 0) * Math.PI * 2.4);
    const tailStiffness = lerp(38, 64, sm.smoothFlight);
    const tailDamping = lerp(6.8, 9.2, sm.smoothFlight);

    for (let i = 0; i < tailCount; i++) {
      const joint = rig.tailJoints[i];
      const rest = getRestRot(joint);
      const frac = i / Math.max(1, tailCount - 1);

      const sWave = Math.sin(sm.simTime * lerp(1.9, 5.2, Math.max(sm.smoothFlight, sm.smoothWalk * 0.6)) - i * 0.42) *
        lerp(0.032, 0.1, Math.max(sm.smoothFlight, sm.smoothWalk * 0.5)) * (0.35 + 0.65 * frac);
      const targetYaw =
        sWave -
        turnVel * 0.16 * (0.25 + 0.75 * frac) +
        whipWave * (0.16 + 0.24 * frac) * Math.cos(frac * 1.4);

      const targetPitch =
        Math.cos(sm.simTime * 1.4 - i * 0.35) * 0.025 * (0.4 + 0.6 * frac) +
        sm.smoothFlight * -0.02 +
        manualTailCurl * (0.14 * (0.4 + 0.8 * frac));

      const ay = (targetYaw - tailYaw[i]) * tailStiffness - tailYawVel[i] * tailDamping;
      tailYawVel[i] += ay * dt;
      tailYaw[i] = clamp(tailYaw[i] + tailYawVel[i] * dt, -0.65, 0.65);

      const ap = (targetPitch - tailPitch[i]) * tailStiffness - tailPitchVel[i] * tailDamping;
      tailPitchVel[i] += ap * dt;
      tailPitch[i] = clamp(tailPitch[i] + tailPitchVel[i] * dt, -0.55, 0.55);

      joint.rotation.set(safeFinite(rest.x + tailPitch[i]), safeFinite(rest.y + tailYaw[i]), rest.z);
    }

    return {
      state: sm.currentState,
      breathStage: sm.breathStage,
      breathIntensity: sm.breathIntensity,
      heatIntensity: sm.heatIntensity,
      pupilScale: sm.pupilScale,
      cameraShake: sm.cameraShake,
      isBreathingActive: sm.breathStage === 'stream',
    };
  }

  return {
    state: sm,
    update,
    reset,
    transitionTo,
  };
}

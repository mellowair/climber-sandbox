import { v } from './math.ts';
import type { Abilities, Body, HoldType } from './model.ts';

export const DEFAULT_ABILITIES: Abilities = {
  Strength: 60, Grip: 60, Power: 60, Core: 60, Flexibility: 60,
  Balance: 60, Coordination: 60, Endurance: 60, Recovery: 60,
};

export const DEFAULT_BODY: Body = {
  heightCm: 175, armSpanCm: 175, weightKg: 70, legLengthCm: 94,
  shoulderWidthCm: 36.6, hipWidthCm: 21,
  handLengthCm: 10.5, handWidthCm: 8.6, fingerLengthCm: 8, fingerWidthCm: 1.75, footLengthCm: 25.5, footWidthCm: 9.6,
  upperArmCm: 31, forearmCm: 28, thighCm: 46, shinCm: 42,
  shoulderRangeDeg: 155, hipRangeDeg: 147, elbowMinDeg: 6, elbowMaxDeg: 156, kneeMinDeg: 7, kneeMaxDeg: 152,
};

export const WORLD = { minX: -1.42, maxX: 1.42, minY: 0, maxY: 2.58, minWallDeg: -45, maxWallDeg: 90, initialWallDeg: 0 };
export const CLOCK = { stepsPerSecond: 30, maxStepsPerFrame: 5 };
export const MASS = {
  head: 0.10, torso: 0.50, arm: 0.05, leg: 0.15, upper: 0.52, lower: 0.35, end: 0.13,
  pelvisShare: 0.25, headCenter: 1, torsoCenter: 0.49 / 0.75, upperCenter: 0.48, lowerCenter: 0.47, endCenter: 0.5,
};
export const RIG = {
  torso: 0.468, neck: 0.156, palm: 0.075, foot: 0.115,
  bodyThickness: 0.083, reachTolerance: 0.00001, flexibilityNeutral: 60, flexibilityRange: 0.15,
};

export const POSE = {
  minDepth: 0.115, maxDepth: 0.9, maxLean: 26, maxPitch: 18, bodyFollow: 0.14,
  depthBase: 0.28, depthAngle: 0.21, depthCore: 0.10, depthFatigue: 0.12, depthFree: 0.044,
  depthInertia: 0.055, depthSpring: 0.0075, searchStep: [0.045, 0.085, 0.15, 0.235, 0.32],
  positionTolerance: 0.00005, pathSpaceStep: 0.024, leanCost: 0.65, depthCost: 0.9,
  manualStep: 0.028, manualLean: 3, pitchOnOverhang: 9, pitchFollow: 0.12, leanFollow: 0.16, searchDepth: 0.065,
};

export const POSE_STAGE = {
  contactTolerance: 0.00001, boneTolerance: 0.0000001, jointTolerance: 0.000001,
  maxCandidates: 420, tickCandidates: 28, tickRadius: 0.028, tickDepth: 0.018,
  prepareSeconds: 1 / CLOCK.stepsPerSecond, settleSeconds: 2 / CLOCK.stepsPerSecond,
  maxPelvisStep: 0.065, maxEndpointStep: 0.14, maxJointStep: 0.16,
  maxAngleStep: 7, pathSubdivisions: 5,
  follow: 0.24, forceFollow: 0.08, angleVariants: [0, -9, 9, -17, 17],
  referenceHoldDepth: 0.08, depthSensitivity: 0.32, wallDepthInfluence: 0.022,
  cost: { position: 4, rotation: 0.55, depth: 1.6, joint: 0.33, direction: 0.25 },
};

export const MOVE = {
  minForce: 0.018, normalTravel: 1, adjustmentTravel: 0.098, minDuration: 0.19, maxDuration: 0.55,
  adjustmentDuration: 0.30, adjustmentSupport: 0.51, adjustmentCost: 1.45, adjustmentMissCost: 0.55,
  overshootStarts: 0.76, overshoot: 0.065, impulseStart: 0.70, impulse: 13,
  impulseDamping: 5.5, handCost: 4.8, footCost: 3.2, minSeparation: 0.062, stickDeadzone: 0.10,
  depthMovingOffset: 0.05, minStamina: 1.1,
  costBase: 0.18, costExponent: 1.46, costCoordination: [1.22, 0.73], durationPower: [1.15, 0.85],
};

export const CLIMB_INPUT = {
  chargeSeconds: 1.2, tapSeconds: 0.16, tapMinTravel: 0.024, tapMaxTravel: 0.043,
  bufferSeconds: 0.55, transitionSeconds: 0.065, neutral: 0.10,
  dyno: { holdMs: 180, minSwipe: 26, maxSwipe: 38, viewportScale: .078, minUpwardRatio: .76 },
};

export const LOAD = {
  baseWeight: 70, baseGravity: 100, iterations: 78, coefficientPenalty: 0.0018, forcePenalty: 0.015,
  continuity: 0.052, torqueWeight: 0.9, zeroCapacity: 0.00001, ratioCeiling: 8, convergence: 0.0005,
  referenceLengthScale: 0.58, referenceLengthMin: 0.08, handShearOffset: 0.24, handEdgeFriction: 0.70,
  footNormalRise: 0.08, footNormalSideRise: 0.24,
  handAbility: 132, footAbility: 141, minimumFatigue: 0.17, fatigueExponent: 0.65, jointEndFactor: 0.58,
  freeHoldCost: 2.5, freeStretch: 52, freeCross: 32, freeHigh: 68, armLock: 11, extended: 8.5, highFoot: 10, coreTension: 23, adjustingMuscle: 6,
  motionMuscle: 4, freeTireBelow: 12, freeRelaxAbove: 15, freeRelaxSpeed: 1.7,
  instabilityThreshold: 0.48, forceToStability: 1.8, momentToStability: 1.5, overloadToStability: 0.12,
  instabilityMax: 100, globalIncrease: 185, globalRecovery: 125, limbRecovery: 33, slipDuration: 0.36, slipMotion: 0.10,
  impactGravity: 2.85, floor: 0.62, fallDepth: 1.7,
};

export const CONTACT_ABILITY = {
  handRemaining: { strength: 0.82, core: 0.18 },
  foot: { strength: 0.26, balance: 0.52, core: 0.22 },
  grip: { Jug: 0.48, Crimp: 0.82, Sloper: 0.6, Pinch: 0.72, Pocket: 0.86, Edge: 0.68, Foothold: 0.32, Macro: .58, Volume: 0.4 } as Record<HoldType, number>,
};

export const ENERGY = {
  max: 100,
  rates: [
    { ratio: 0, hand: 3, foot: 4 }, { ratio: 0.15, hand: 1, foot: 2 },
    { ratio: 0.30, hand: -0.5, foot: -0.1 }, { ratio: 0.5, hand: -1.5, foot: -0.25 },
    { ratio: 0.80, hand: -3, foot: -0.6 }, { ratio: 1, hand: -6, foot: -1.2 },
    { ratio: 1.2, hand: -10, foot: -2.5 },
  ],
  abilityNeutral: 60,
  fatigueLimit: 45, fatigueConversion: .20, groundFatigueRecovery: .04,
  groundRecovery: { hand: 2.5, foot: 3.5 },
  competitionSeconds: 300,
  exhaustion: { hand: 26, foot: 20 },
  ability: [
    { stamina: 0, factor: .20 }, { stamina: 10, factor: .40 }, { stamina: 25, factor: .65 },
    { stamina: 50, factor: .85 }, { stamina: 75, factor: .95 }, { stamina: 100, factor: 1 },
  ],
  action: {
    adjust: .2, adjustDistance: .075, direct: [.2, .8], directDistance: .30,
    match: [.2, .8], swap: [.5, 1.5], static: [1, 5], wideFoot: [1, 4], wideFootDistance: .32,
    dynamic: [3, 12], launchReference: 4, catch: [1, 8], impactReference: 700, motionThreshold: .003,
  },
};

export const STABILITY = {
  max: 100, loadThreshold: 1, recoveryThreshold: .9, localIncrease: 100, localRecovery: 30, hardLimit: 1.8,
  approximate: .05, unstable: .15, forceBaseline: .06, torqueBaseline: .14,
  response: 12, bodyIncrease: 240, bodyRecovery: 65, dynamicWeight: .20,
  directionTolerance: 1e-5,
};

export const DEFAULT_VIEW = { pelvis: v(0, 1.03, 0.275), lean: 0, pitch: 0 };

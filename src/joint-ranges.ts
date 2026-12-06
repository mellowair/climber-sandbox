import { POSE, RIG } from './config.ts';
import { growthFraction } from './growth.ts';
import { clamp, rad } from './math.ts';
import type { Body } from './model.ts';

export const JOINT_GROWTH = {
  hingeMax: 175, rootMax: 178,
  elbowExtension: 2, kneeExtension: 3,
  torso: { lean: 24, pitch: 22, turn: 38, neck: 13 },
  wrist: { flex: 70, extension: 65, grow: 31 },
  ankle: { flex: 45, extension: 30, grow: 28 },
};

export function limbJointRanges(body: Body, flexibility: number) {
  const rated = clamp(flexibility, 0, 100);
  const growth = growthFraction(flexibility, 'Flexibility');
  const expand = 1 + (rated - RIG.flexibilityNeutral) * RIG.flexibilityRange / 40 + growth * GROWTH_RANGE;
  const hinge = (min: number, max: number, extension: number) => ({
    min: rad(Math.max(1, min - growth * extension)),
    max: rad(Math.min(JOINT_GROWTH.hingeMax, Math.max(min + 1, clamp(max, 35, 172) * expand))),
  });
  const terminal = (joint: typeof JOINT_GROWTH.wrist) => ({
    min: -rad(joint.extension + growth * joint.grow), max: rad(joint.flex + growth * joint.grow),
  });
  return {
    shoulder: rad(Math.min(JOINT_GROWTH.rootMax, body.shoulderRangeDeg * expand)),
    elbow: hinge(body.elbowMinDeg, body.elbowMaxDeg, JOINT_GROWTH.elbowExtension),
    wrist: terminal(JOINT_GROWTH.wrist),
    hip: rad(Math.min(JOINT_GROWTH.rootMax, body.hipRangeDeg * expand)),
    knee: hinge(body.kneeMinDeg, body.kneeMaxDeg, JOINT_GROWTH.kneeExtension),
    ankle: terminal(JOINT_GROWTH.ankle),
  };
}

const GROWTH_RANGE = .70;

export function torsoJointRanges(flexibility: number, spatial: boolean) {
  const growth = growthFraction(flexibility, 'Flexibility');
  const { lean, pitch, turn, neck } = JOINT_GROWTH.torso;
  return { lean: rad(POSE.maxLean + lean * growth), pitchMin: -rad(POSE.maxPitch + pitch * growth),
    pitchMax: rad((spatial ? 65 : POSE.maxPitch) + pitch * growth),
    turn: rad(35 + turn * growth), neck: rad(36 + neck * growth) };
}

import { add, clamp01, ease, mix, scale, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, side } from './model.ts';
import type { Limb, Pose } from './model.ts';

export const CHARGE_ACTIONS = {
  precision: .20, normal: .60, wide: .85,
  handPrep: .12, footPrep: .15, handDip: .072, footDip: .054,
  handLift: .075, footDrive: .064, settle: .14,
};
export const ACTION_LABELS = { precision: '精细调整', normal: '常规动作', wide: '大跨度', burst: '爆发动作' };
export type ActionTier = keyof typeof ACTION_LABELS;
export type ActionProfile = {
  tier: ActionTier; drive: 'hand' | 'foot'; direction: Vec3; prepare: number; settle: number;
};

export function actionTier(charge: number): ActionTier {
  return charge <= CHARGE_ACTIONS.precision ? 'precision' : charge < CHARGE_ACTIONS.normal ? 'normal'
    : charge < CHARGE_ACTIONS.wide ? 'wide' : 'burst';
}

export function actionProfile(limb: Limb, direction: Vec3, charge: number): ActionProfile {
  const tier = actionTier(charge);
  const drive = isHand(limb) ? 'hand' : 'foot';
  return { tier, drive, direction, prepare: tier === 'burst' ? (drive === 'hand' ? CHARGE_ACTIONS.handPrep : CHARGE_ACTIONS.footPrep) : 0,
    settle: tier === 'burst' ? CHARGE_ACTIONS.settle : 0 };
}

export function coilPose(base: Pose, limb: Limb, profile: ActionProfile, amount: number): Pose {
  const hand = profile.drive === 'hand';
  const dip = hand ? CHARGE_ACTIONS.handDip : CHARGE_ACTIONS.footDip;
  const x = -profile.direction.x * (hand ? .027 : .016) - (hand ? 0 : .032 * side(limb));
  return { ...base, pelvis: add(base.pelvis, scale(v(x, -dip, hand ? .024 : .036), amount)),
    lean: base.lean + (hand ? profile.direction.x * .035 : side(limb) * .05) * amount,
    pitch: base.pitch - (hand ? .095 : .058) * amount };
}

export function burstTravel(progress: number, profile: ActionProfile) {
  const t = clamp01(progress);
  const smooth = ease(t);
  const rhythm = profile.drive === 'hand' ? smooth : mix(smooth, ease(smooth), .36);
  return { limb: rhythm, body: clamp01(rhythm + Math.sin(Math.PI * rhythm) * (profile.drive === 'hand' ? .16 : .10)),
    extension: Math.sin(Math.PI * rhythm) };
}

export function burstFollow(pose: Pose, profile: ActionProfile, extension: number, bias = 1): Pose {
  const { x, y } = profile.direction;
  const hand = profile.drive === 'hand';
  const impulse = hand
    ? v(x * .038, CHARGE_ACTIONS.handLift * mix(.38, 1, Math.max(0, y)), -.016)
    : v(x * CHARGE_ACTIONS.footDrive, y * .037 + .016, .024);
  return { ...pose, pelvis: add(pose.pelvis, scale(impulse, extension * bias)),
    lean: pose.lean - x * extension * (hand ? .034 : .075) * bias,
    pitch: pose.pitch + extension * (hand ? .11 : .055) * bias };
}

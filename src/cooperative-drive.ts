import { footSupportFactor } from './foot-support.ts';
import { add, clamp, clamp01, dot, length, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, side } from './model.ts';
import type { Limb, LimbMap, Pose } from './model.ts';
import type { Support } from './loads.ts';
import type { Skeleton } from './rig.ts';
import { forceQuality, supportCone } from './support-cone.ts';
import type { SupportSnapshot } from './support-loads.ts';
import { abilityScale, readAbility } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';
import { performanceRating } from './growth.ts';

export const COOP = { starts: .46, release: .80, minimumFoot: .12, minimumOutput: .14, minimumStep: .0025,
  maximumSetbacks: .23, maximumPelvisDrive: .042, maxYaw: 7, maxForceError: .39, maxMomentError: .49 };
export type CooperativeTraits = { deadpointTiming?: number; contactControl?: number; oneFootPower?: number; inertiaControl?: number };
export type CooperativeDrive = {
  direction: Vec3; charge: number; output: number; shares: LimbMap<number>; feet: readonly { limb: Limb; score: number }[];
  push: Vec3; turn: number; releaseFoot?: Limb;
};

export function cooperativeDrive(acting: Limb, direction: Vec3, charge: number, contacts: readonly Support[],
  rig: Skeleton, loaded: SupportSnapshot, profile: AbilityProfile, fatigue: LimbMap<number>, traits: CooperativeTraits = {}): CooperativeDrive | null {
  if (!isHand(acting) || charge < COOP.starts || charge >= 1 || length(direction) < 1e-5) return null;
  const shares = limbMap(() => 0);
  const heading = unit(direction);
  const feet: { limb: Limb; score: number }[] = [];
  let weightedPush = v();
  for (const { limb, contact, strength } of contacts) {
    if (limb === acting || strength <= 0) continue;
    const hand = isHand(limb);
    const cone = supportCone(limb, contact);
    const chain = rig.limbs[limb];
    const extension = unit(sub(chain.root, contact.point), heading);
    const supportDirection = unit(add(scale(heading, .70), scale(extension, .30)));
    const alignment = Math.max(0, ...cone.rays.map((ray) => Math.max(0, dot(ray, supportDirection))
      * Math.sqrt(forceQuality(contact, ray))));
    if (alignment < .12) continue;
    const reading = loaded.limbs[limb];
    const bearing = !hand && contact.auxiliary ? clamp01(reading.pressure / 14) : 1;
    const engagement = hand ? contact.placement?.engagement ?? 1 : footSupportFactor(contact, chain.wrist);
    const quality = contact.quality * (contact.volumeSurface?.quality ?? (hand ? contact.hold.grip : contact.hold.step))
      * (contact.placement?.fit ?? 1) * engagement;
    const context = { limb, action: 'charged-static' as const, holdType: contact.hold.type, gripMode: contact.placement?.gripMode };
    const strengthAttribute = hand ? 'Strength' : 'LegStrength';
    const leverage = hand ? .58 : (.69 + .28 * Math.sin(chain.flex));
    const score = clamp01(quality) * alignment * bearing * strength * leverage * fatigue[limb] *
      Math.sqrt(abilityScale(readAbility(profile, 'Power', context), 'Power') * abilityScale(readAbility(profile, strengthAttribute, context), strengthAttribute));
    if (!hand && score < COOP.minimumFoot) continue;
    shares[limb] = score;
    if (!hand) {
      feet.push({ limb, score });
      weightedPush = add(weightedPush, scale(extension, score));
    }
  }
  feet.sort((a, b) => b.score - a.score);
  if (!feet.length) return null;
  const context = { limb: acting, action: 'charged-static' as const };
  const coordinated = .33 + .0032 * performanceRating(readAbility(profile, 'Coordination', context), 'Coordination')
    + .0037 * performanceRating(readAbility(profile, 'Core', context), 'Core')
    + .0014 * performanceRating(readAbility(profile, 'Flexibility', context), 'Flexibility');
  const arm = Math.sqrt(abilityScale(readAbility(profile, 'Strength', context), 'Strength')) * fatigue[acting];
  const leg = feet.length === 1 ? clamp(traits.oneFootPower ?? 1, .75, 1.25) : 1;
  const raw = feet.reduce((sum, { score }) => sum + score, 0) * coordinated * arm * leg * (.55 + .45 * charge);
  const output = raw <= .80 ? raw : .80 + .20 * (1 - Math.exp(-(raw - .80) / .20));
  if (output < COOP.minimumOutput) return null;
  const push = unit(add(scale(heading, .65), scale(unit(weightedPush, heading), .35)));
  const turn = rad(COOP.maxYaw) * side(acting) * (.55 + .45 * charge) * output;
  return { direction: heading, charge, output, shares, feet, push, turn };
}

export function cooperativePose(pose: Pose, drive: CooperativeDrive, amount: number): Pose {
  return { ...pose, pelvis: add(pose.pelvis, scale(drive.push, COOP.maximumPelvisDrive * drive.output * amount)),
    turn: (pose.turn ?? 0) + drive.turn * amount,
    lean: pose.lean - drive.direction.x * .048 * drive.output * amount };
}

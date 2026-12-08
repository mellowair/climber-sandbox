import { LOAD, MOVE, STABILITY } from './config.ts';
import { safeLoadRatio, solveWrench } from './loads.ts';
import type { LimbLoad, LoadSnapshot, Support, Wrench } from './loads.ts';
import { add, angleBetween, clamp, clamp01, cross, deg, dot, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Body, Contact, Limb, LimbMap, LimbState } from './model.ts';
import type { Skeleton } from './rig.ts';
import { forceQuality, HOLD_SUPPORT, supportCone } from './support-cone.ts';
import type { SupportCone } from './support-cone.ts';
import { ABILITY_CURVE, abilityScale, readAbility } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';
import { contactPressure, footSupportFactor } from './foot-support.ts';
import { performanceRating } from './growth.ts';

export const SUPPORT = {
  hardLimit: STABILITY.hardLimit, vectors: { residualForce: .20, residualMoment: .29 }, iterations: 74, capacityPenalty: .16,
  stableRatio: 1.06,
  standing: { minimumLift: .72, minimumPressure: .005, forceResidual: .24, momentResidual: .34, belowContact: .045 },
  coreLever: .34, coreClearance: .12, coreFree: .27, balanceAcceleration: .56,
  launchContact: { acting: .44, leverage: .42, lateral: .52 }, impactOverload: 1.18, impactReject: 1.93,
  impactGripAllowance: 4.2, impactMuscleAllowance: 3.9, catchResidual: .91,
  reserveIterations: 6, reserveRatioTolerance: .015, reserveForceSlack: .025, reserveTorqueSlack: .035,
};

export type SupportState = 'Stable' | 'Overloaded' | 'Unstable' | 'Detached';
export type SupportLimb = LimbLoad & {
  gripCapacity: number; muscleCapacity: number; gripRatio: number; muscleRatio: number; hardCapacity: number;
  baseStrength: number; baseGrip: number; fitFactor: number; cone: SupportCone | null;
  pressure: number; frictionForce: number; engagement: number;
};
export type SupportSnapshot = LoadSnapshot & {
  limbs: LimbMap<SupportLimb>; core: { demand: number; capacity: number; ratio: number };
  bodyTension: { demand: number; capacity: number; ratio: number; feet: Limb[] };
  center: Vec3;
};
export function worldGravity(weight: number): Vec3 { return v(0, -LOAD.baseGravity * weight / LOAD.baseWeight); }

export function currentSupports(limbs: LimbMap<LimbState>): Support[] {
  return LIMBS.flatMap((id) => {
    const { contact, phase } = limbs[id];
    return contact ? [{ limb: id, contact, strength: phase === 'Adjusting' ? MOVE.adjustmentSupport : 1 }] : [];
  });
}

type Frame = {
  rig: Skeleton; body: Body; profile: AbilityProfile; contacts: readonly Support[]; fatigue: LimbMap<number>;
  previous?: Wrench['warm']; acceleration?: Vec3; angularAcceleration?: number; yawAcceleration?: number;
  impact?: { force: Vec3; limb: Limb };
  brakingEffort?: LimbMap<number>;
  peakLimit?: number;
};

export function postureEffort(rig: Skeleton, id: Limb, attached: boolean, coordination: number, weightKg: number) {
  const chain = rig.limbs[id];
  const hand = isHand(id);
  const extension = clamp01((chain.reach - .89) / .11);
  const folded = clamp01((chain.flex - rad(106)) / rad(57));
  const jointFactor = 1 - Math.max(extension * .10, folded * .17);
  const high = clamp01((chain.end.y - (hand ? chain.root.y + .27 : rig.pelvis.y - .20)) / .48);
  const crossed = clamp01(Math.abs(chain.end.x - chain.root.x) / chain.maxReach);
  const horizontal = Math.min(1, Math.hypot(chain.end.x - chain.root.x, chain.end.z - chain.root.z) / chain.maxReach);
  const againstGravity = clamp01((chain.end.y - chain.root.y) / chain.maxReach);
  const lock = hand ? clamp01((chain.flex - rad(22)) / rad(100)) : folded * .75;
  const motionCost = mix(1.18, .82, performanceRating(coordination, 'Coordination') / 100);
  const posture = attached ? 18 * lock + 8 * extension + (hand ? 0 : 16 * high)
    : 26 * horizontal + 28 * againstGravity + 15 * crossed + 9 * extension * Math.max(horizontal, againstGravity);
  const muscle = posture * motionCost * weightKg / LOAD.baseWeight;
  return { muscle, jointFactor };
}

export function strengthCapacity(id: Limb, profile: AbilityProfile, contact?: Contact): number {
  const attribute = isHand(id) ? 'Strength' : 'LegStrength';
  return abilityScale(readAbility(profile, attribute, { limb: id, action: 'support', holdType: contact?.hold.type,
    gripMode: contact?.placement?.gripMode }), attribute)
    * (isHand(id) ? ABILITY_CURVE.handStrength : ABILITY_CURVE.legStrength);
}

function gripBase(id: Limb, profile: AbilityProfile, contact?: Contact): number {
  const context = { limb: id, action: 'support' as const, holdType: contact?.hold.type, gripMode: contact?.placement?.gripMode };
  const style = contact?.placement?.footprint.mode ?? contact?.style;
  const type = contact?.hold.type;
  const mode = style ?? type?.toLowerCase();
  const fingerShare = mode === 'pocket' || mode === 'crimp' || mode === 'edge' || contact?.placement?.engagement !== undefined ? 1
    : mode === 'pinch' ? .25 : 0;
  const fingers = abilityScale(readAbility(profile, 'FingerStrength', context), 'FingerStrength');
  const grip = abilityScale(readAbility(profile, 'GripStrength', context), 'GripStrength');
  return mix(grip, fingers, fingerShare) * ABILITY_CURVE.handGrip;
}

export function evaluateSupport(frame: Frame): SupportSnapshot {
  const { rig, body, profile, contacts } = frame;
  const gravity = worldGravity(body.weightKg);
  const radius = body.heightCm / 100 * LOAD.referenceLengthScale;
  const bases = limbMap((id) => {
    const hand = isHand(id);
    const anchor = contacts.find(({ limb }) => limb === id);
    const contact = anchor?.contact;
    const cone = contact ? supportCone(id, contact) : null;
    const hold = contact?.hold;
    const defaults = hold && HOLD_SUPPORT[hold.type];
    const holdQuality = hold ? (contact.volumeSurface?.quality ?? (hand ? hold.grip ?? defaults!.grip : hold.step ?? defaults!.foot)) : 0;
    const fatigueFactor = clamp01(frame.fatigue[id]);
    const baseStrength = strengthCapacity(id, profile, contact);
    const baseGrip = hand ? gripBase(id, profile, contact) : baseStrength;
    const posture = postureEffort(rig, id, !!contact, readAbility(profile, 'Coordination', { limb: id, action: 'support' }), body.weightKg);
    const { jointFactor } = posture;
    const muscle = posture.muscle + (contact ? frame.brakingEffort?.[id] ?? 0 : 0);
    const quality = contact?.quality ?? 0;
    const muscleCapacity = baseStrength * jointFactor * fatigueFactor;
    const fitFactor = contact?.placement?.fit ?? (contact ? 1 : 0);
    const engagement = !contact ? 1 : hand ? contact.placement?.engagement ?? 1 : footSupportFactor(contact, rig.limbs[id].wrist);
    const gripUnscaled = baseGrip * holdQuality * quality * fatigueFactor * fitFactor * engagement * (anchor?.strength ?? 1);
    const impactBase = hold?.impactTolerance ?? hold?.extensions.impactTolerance ?? defaults?.impact ?? 1;
    const impactTolerance = typeof impactBase === 'number' && Number.isFinite(impactBase) ? clamp(impactBase, .1, 3) : 1;
    return { cone, contact, baseStrength, baseGrip, fitFactor, jointFactor, holdQuality, fatigueFactor, muscle, muscleCapacity, gripUnscaled, impactTolerance, engagement };
  });
  const abilityLimit = (id: Limb, ray: Vec3, impact = false) => {
    const b = bases[id];
    const grip = b.gripUnscaled * forceQuality(b.contact!, ray) * (impact ? SUPPORT.impactGripAllowance * b.impactTolerance : 1);
    const muscle = b.muscleCapacity * (impact ? SUPPORT.impactMuscleAllowance : 1);
    return { grip, muscle, effort: b.muscle };
  };
  const applied = frame.impact ? add(gravity, scale(frame.impact.force, -1))
    : sub(gravity, scale(frame.acceleration ?? v(), -gravity.y / 9.81));
  const wrench = solveWrench(applied, rig.centerOfMass, contacts, radius, frame.previous, {
    rays: ({ limb }) => bases[limb].cone!.rays,
    limit: ({ limb }, ray) => {
      const { grip, muscle, effort } = abilityLimit(limb, ray, !!frame.impact);
      const hard = SUPPORT.hardLimit * Math.min(grip, Math.max(0, muscle - effort));
      return frame.peakLimit === undefined ? hard
        : Math.min(hard, grip * frame.peakLimit, Math.max(0, muscle * frame.peakLimit - effort));
    },
    penalty: ({ limb }, ray) => {
      const { grip, muscle, effort } = abilityLimit(limb, ray, !!frame.impact);
      return SUPPORT.capacityPenalty / (.27 + Math.min(grip, Math.max(0, muscle - effort)) / 100) ** 2;
    },
    iterations: SUPPORT.iterations, normalization: frame.impact ? Math.max(length(applied), -gravity.y) : -gravity.y,
    moment: frame.impact ? scale(cross(sub(rig.limbs[frame.impact.limb].end, rig.centerOfMass), frame.impact.force), -.35)
      : scale(v(0, frame.yawAcceleration ?? 0, frame.angularAcceleration ?? 0), gravity.y / 9.81 * radius ** 2 * .21),
  });
  const limbs = limbMap((id): SupportLimb => {
    const b = bases[id];
    const force = wrench.forces[id];
    const demand = length(force);
    const directionQuality = b.contact ? forceQuality(b.contact, force) : 0;
    const gripCapacity = b.gripUnscaled * directionQuality * (frame.impact ? SUPPORT.impactGripAllowance * b.impactTolerance : 1);
    const muscleCapacity = b.muscleCapacity * (frame.impact ? SUPPORT.impactMuscleAllowance : 1);
    const gripRatio = safeLoadRatio(demand, gripCapacity);
    const muscleRatio = safeLoadRatio(demand + b.muscle, muscleCapacity);
    const preferredDirection = b.cone?.preferred ?? null;
    const actualDirection = demand > 1e-7 ? unit(force) : null;
    const { pressure, friction } = b.cone ? contactPressure(force, b.cone.normal) : { pressure: 0, friction: 0 };
    return { ...b, force, demand, directionQuality, gripCapacity, muscleCapacity, gripRatio, muscleRatio,
      pressure, frictionForce: friction,
      capacity: Math.min(gripCapacity, muscleCapacity),
      hardCapacity: Math.min(gripCapacity, Math.max(0, muscleCapacity - b.muscle)) * SUPPORT.hardLimit,
      ratio: Math.max(gripRatio, muscleRatio), positionQuality: b.contact?.quality ?? 0, preferredDirection, actualDirection,
      angleErrorDeg: preferredDirection && actualDirection ? deg(angleBetween(preferredDirection, actualDirection)) : null };
  });
  const externalMagnitude = LIMBS.reduce((sum, id) => sum + limbs[id].demand, 0);
  const leverage = contacts.reduce((sum, { limb, contact }) => sum + length(cross(sub(contact.point, rig.pelvis), wrench.forces[limb])), 0) / radius;
  const clearance = contacts.reduce((sum, { limb, contact }) => sum + Math.abs(dot(sub(rig.centerOfMass, contact.point), limbs[limb].cone!.wall))
    * limbs[limb].demand, 0) / radius;
  const free = LIMBS.reduce((sum, id) => sum + (bases[id].contact ? 0 : bases[id].muscle), 0);
  const demand = leverage * SUPPORT.coreLever + clearance * SUPPORT.coreClearance + free * SUPPORT.coreFree;
  const capacity = ABILITY_CURVE.core * abilityScale(readAbility(profile, 'Core', { action: 'support' }), 'Core');
  const core = { demand, capacity, ratio: safeLoadRatio(demand, capacity) };
  const feet = contacts.some(({ limb }) => isHand(limb)) ? contacts.filter(({ limb }) => {
    const foot = limbs[limb];
    return !isHand(limb) && foot.cone && foot.cone.wall.y < 0 && foot.pressure > 3 && dot(foot.force, foot.cone.wall) > 1;
  }).map(({ limb }) => limb) : [];
  const tensionCapacity = capacity * (.58 + .42 * (contacts.length ? Math.min(...contacts.map(({ limb }) => frame.fatigue[limb])) : 1));
  const bodyTension = { demand: feet.length ? demand : 0, capacity: tensionCapacity,
    ratio: feet.length ? safeLoadRatio(demand, tensionCapacity) : 0, feet };
  const stability = contacts.length ? clamp01(1 - wrench.normalizedForce - wrench.normalizedMoment
    - Math.max(0, core.ratio - 1, ...contacts.map(({ limb }) => limbs[limb].ratio - 1))) : 0;
  return { ...wrench, gravity, limbs, core, bodyTension, center: rig.centerOfMass, stability, externalMagnitude, tension: demand };
}

export function assessSupport(load: SupportSnapshot, contacts: readonly Support[]) {
  const ratio = Math.max(load.core.ratio, ...contacts.map(({ limb }) => load.limbs[limb].ratio));
  const unstable = load.normalizedForce > SUPPORT.vectors.residualForce || load.normalizedMoment > SUPPORT.vectors.residualMoment;
  const state: SupportState = !contacts.length ? 'Detached' : unstable ? 'Unstable' : ratio > SUPPORT.stableRatio ? 'Overloaded' : 'Stable';
  const reason = state === 'Unstable' ? (load.normalizedForce / SUPPORT.vectors.residualForce > load.normalizedMoment / SUPPORT.vectors.residualMoment
    ? '支撑方向或承载不足' : '当前支撑无法抵消力矩') : state === 'Overloaded' ? (load.core.ratio === ratio ? '核心超载' : '肢体超载')
    : state === 'Detached' ? '无有效接触' : '';
  return { state, reason };
}

export function describeSupportReserve(load: SupportSnapshot, contacts: readonly Support[]) {
  const top = contacts.reduce<Limb | null>((peak, { limb }) => !peak || load.limbs[limb].ratio > load.limbs[peak].ratio ? limb : peak, null);
  const coreLoadRatio = Math.max(load.core.ratio, load.bodyTension.ratio);
  const peakLoadRatio = Math.max(coreLoadRatio, top ? load.limbs[top].ratio : 0);
  const assessment = assessSupport(load, contacts);
  const footOnly = independentFootSupport(load, contacts, load.center);
  const wrenchFeasible = (assessment.state === 'Stable' || assessment.state === 'Overloaded') && (footOnly?.feasible ?? true);
  const staticEquilibriumFeasible = wrenchFeasible && peakLoadRatio <= 1 + SUPPORT.reserveRatioTolerance;
  return { staticEquilibriumFeasible, wrenchFeasible, peakLoadRatio, supportReserve: wrenchFeasible ? 100 * clamp01(1 - peakLoadRatio) : null,
    forceResidual: load.normalizedForce, torqueResidual: load.normalizedMoment, coreLoadRatio: load.core.ratio,
    tensionLoadRatio: load.bodyTension.ratio,
    limitingContact: contacts.length && top && load.limbs[top].ratio >= coreLoadRatio ? top : null,
    limitingCore: !!contacts.length && (!top || coreLoadRatio > load.limbs[top].ratio),
    instabilityReason: footOnly && !footOnly.feasible ? footOnly.reason : assessment.reason || (wrenchFeasible && !staticEquilibriumFeasible ? '有平衡解，当前能力余量不足' : '') };
}

/** An upper estimate of the lowest peak this bounded solver can find. It is advisory only. */
export function evaluateSupportReserve(frame: Pick<Frame, 'rig' | 'body' | 'profile' | 'contacts' | 'fatigue'>, baseline = evaluateSupport(frame)) {
  let best = describeSupportReserve(baseline, frame.contacts);
  if (!best.wrenchFeasible) return best;
  let lower = 0, upper = best.peakLoadRatio;
  let previous = baseline.warm;
  const forceLimit = baseline.normalizedForce + SUPPORT.reserveForceSlack;
  const torqueLimit = baseline.normalizedMoment + SUPPORT.reserveTorqueSlack;
  for (let attempt = 0; attempt < SUPPORT.reserveIterations && upper - lower > SUPPORT.reserveRatioTolerance; attempt++) {
    const limit = (lower + upper) / 2;
    const candidate = evaluateSupport({ ...frame, previous, peakLimit: limit });
    const reading = describeSupportReserve(candidate, frame.contacts);
    if (reading.wrenchFeasible && reading.forceResidual <= forceLimit && reading.torqueResidual <= torqueLimit
      && reading.peakLoadRatio <= limit + SUPPORT.reserveRatioTolerance && reading.peakLoadRatio < best.peakLoadRatio) {
      best = reading;
      upper = reading.peakLoadRatio;
      previous = candidate.warm;
    } else lower = limit;
  }
  return best;
}

export function independentFootSupport(load: SupportSnapshot, contacts: readonly Support[], center: Vec3) {
  if (!contacts.length || contacts.some(({ limb }) => isHand(limb))) return null;
  const upward = unit(scale(load.gravity, -1));
  const weight = Math.max(1, length(load.gravity));
  const lift = contacts.reduce((sum, { limb }) => sum + dot(load.forces[limb], upward), 0) / weight;
  const cones = contacts.flatMap(({ limb }) => load.limbs[limb].cone ?? []);
  const opposing = cones.flatMap(({ normal, wall, surface }) => [normal, wall, surface]).find((axis) =>
    -dot(upward, axis) > SUPPORT.vectors.residualForce && cones.every(({ rays }) => rays.every((ray) => dot(ray, axis) >= -1e-6)));
  const limits = SUPPORT.standing;
  const belowFeet = contacts.every(({ contact }) => dot(sub(center, contact.point), upward) < -limits.belowContact);
  const pressure = contacts.reduce((sum, { limb }) => sum + load.limbs[limb].pressure, 0) / weight;
  const compressiveSupport = !opposing && pressure > limits.minimumPressure;
  const feasible = compressiveSupport && lift >= limits.minimumLift && load.normalizedForce <= limits.forceResidual
    && load.normalizedMoment <= (belowFeet ? SUPPORT.vectors.residualMoment : limits.momentResidual);
  return { feasible, lift, pressure, hasStandingPressure: compressiveSupport && !belowFeet,
    force: load.normalizedForce, moment: load.normalizedMoment,
    reason: feasible ? '' : opposing ? '压缩脚点无法提供所需的朝墙合力' : '剩余脚点无法抵消重力或力矩' };
}

export function supportDrive(contacts: readonly Support[], profile: AbilityProfile, acting: Limb, direction: Vec3, fatigue: LimbMap<number>, rig: Skeleton) {
  const ext = SUPPORT.launchContact;
  const shares = limbMap(() => 0);
  let raw = 0, available = 0;
  for (const { limb, contact, strength } of contacts) {
    const { rays } = supportCone(limb, contact);
    const alignment = Math.max(0, ...rays.map((ray) => dot(ray, direction)));
    const hand = isHand(limb);
    const chain = rig.limbs[limb];
    const engagement = hand ? contact.placement?.engagement ?? 1 : footSupportFactor(contact, chain.wrist);
    const alone = hand ? contact.hold.grip : contact.hold.step;
    const quality = contact.quality * (contact.volumeSurface?.quality ?? alone) * (contact.placement?.fit ?? 1) * engagement;
    if (!rays.length) continue;
    // The operating limb can preload its original contact before release.
    const factor = limb === acting ? ext.acting * (.75 + .25 * alignment) : ext.lateral + ext.leverage * alignment;
    const context = { limb, action: 'dyno' as const, holdType: contact.hold.type, gripMode: contact.placement?.gripMode };
    const power = limb === acting ? 1 : Math.sqrt(abilityScale(readAbility(profile, 'Power', context), 'Power'));
    const powerLeg = hand ? 1 : Math.sqrt(abilityScale(readAbility(profile, 'LegStrength', context), 'LegStrength'))
      * (1 - .24 * clamp01((chain.reach - .87) / .13));
    const contribution = power * powerLeg * strength * clamp01(quality) * factor
      * (contact.auxiliary || contact.volumeSurface ? alignment : 1);
    raw += contribution;
    shares[limb] = contribution * fatigue[limb];
    available += shares[limb];
  }
  const actingShare = raw * .30;
  shares[acting] += actingShare * fatigue[acting];
  return { leverage: clamp01(raw), fatigue: raw > 0 ? (available + actingShare * fatigue[acting]) / (raw + actingShare) : 0, shares };
}

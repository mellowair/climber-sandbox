import { CONTACT_ABILITY, ENERGY, LOAD } from './config.ts';
import { add, angleBetween, clamp01, cross, deg, dot, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS, side } from './model.ts';
import type { Abilities, Body, Contact, Limb, LimbMap, LimbState, Pose } from './model.ts';
import type { Skeleton } from './rig.ts';
import { performanceRating } from './growth.ts';
import type { GrowthAttribute } from './growth.ts';
import { abilityProfile, readAbility } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';

export type Support = { limb: Limb; contact: Contact; strength: number };
type WarmContact = { holdId: string; force: Vec3; weights: number[] };
type Warm = Partial<LimbMap<WarmContact>>;
export type Wrench = {
  forces: LimbMap<Vec3>; residualForce: Vec3; residualMoment: Vec3;
  forceError: number; momentError: number; normalizedForce: number; normalizedMoment: number; warm: Warm;
};
export type LimbLoad = {
  force: Vec3; demand: number; capacity: number; ratio: number; muscle: number;
  positionQuality: number; directionQuality: number; fatigueFactor: number; jointFactor: number;
  holdQuality: number; preferredDirection: Vec3 | null; actualDirection: Vec3 | null; angleErrorDeg: number | null;
};
export type LoadSnapshot = Wrench & {
  gravity: Vec3; limbs: LimbMap<LimbLoad>; stability: number; externalMagnitude: number; tension: number;
};

export function wallGravity(weightKg: number, angleDeg: number): Vec3 {
  const force = LOAD.baseGravity * weightKg / LOAD.baseWeight;
  return v(0, -force * Math.cos(rad(angleDeg)), force * Math.sin(rad(angleDeg)));
}

export function supportRays(support: Support): Vec3[] {
  const hold = support.contact.hold;
  const f = hold.friction;
  if (!isHand(support.limb)) {
    // Ordinary feet can push into the wall and stand on the edge. They cannot pull.
    return [v(0, 1), v(f, 1), v(-f, 1), v(0, LOAD.footNormalRise, 1), v(f, LOAD.footNormalSideRise, 1), v(-f, LOAD.footNormalSideRise, 1)].map((ray) => unit(ray));
  }
  const shear = LOAD.handShearOffset + f;
  const rays = [v(0, 0, -1), v(shear, 0, -1), v(-shear, 0, -1), v(0, shear, -1), v(0, -shear, -1)];
  if (hold.type !== 'Sloper' && hold.type !== 'Volume') rays.push(v(0, 1, 0), v(f * LOAD.handEdgeFriction, 1, 0), v(-f * LOAD.handEdgeFriction, 1, 0));
  if (hold.palmPush) rays.push(v(0, 0, 1), v(f, 1, 1), v(-f, 1, 1));
  return rays.map((ray) => unit(ray));
}

export type WrenchOptions = {
  rays: (support: Support) => readonly Vec3[];
  limit: (support: Support, ray: Vec3) => number;
  penalty: (support: Support, ray: Vec3) => number;
  iterations: number;
  moment?: Vec3;
  normalization?: number;
};
type Column = { slot: number; limit: number; budget: number; penalty: number; ray: Vec3; wrench: readonly number[]; weight: number; normSq: number };
const components = (vector: Vec3) => [vector.x, vector.y, vector.z];

export function solveWrench(gravity: Vec3, center: Vec3, support: readonly Support[], referenceLength: number, previous: Warm = {}, options?: WrenchOptions): Wrench {
  const radius = Math.max(LOAD.referenceLengthMin, referenceLength);
  const regularization = LOAD.forcePenalty + LOAD.continuity;
  const appliedMoment = options?.moment ?? v();
  const residual = [...components(scale(gravity, -1)), ...components(scale(appliedMoment, -LOAD.torqueWeight / radius))];
  const used: number[] = [];
  const previousForces: Vec3[] = [];
  const forcesBySlot: Vec3[] = [];
  const columns: Column[] = [];
  const torques = support.map(({ contact }) => sub(contact.point, center));
  support.forEach((item, slot) => {
    const prior = previous[item.limb];
    const warm = prior?.holdId === item.contact.hold.id ? prior : undefined;
    previousForces.push(warm?.force ?? v());
    forcesBySlot.push(v());
    used.push(0);
    (options?.rays(item) ?? supportRays(item)).forEach((ray, index) => {
      const moment = scale(cross(torques[slot], ray), LOAD.torqueWeight / radius);
      const wrench = [...components(ray), ...components(moment)];
      const limit = options?.limit(item, ray) ?? Infinity;
      const penalty = (options?.penalty(item, ray) ?? 0) + LOAD.coefficientPenalty;
      const budget = options ? 1 / Math.max(limit, LOAD.zeroCapacity) : 0;
      const weight = Math.min(warm?.weights[index] ?? 0, options ? Math.max(0, 1 - used[slot]) / budget : Infinity);
      used[slot] += weight * budget;
      const normSq = wrench.reduce((sum, x) => sum + x * x, 0) + regularization + penalty;
      columns.push({ slot, ray, wrench, weight, normSq, limit, budget, penalty });
      if (weight !== 0) {
        forcesBySlot[slot] = add(forcesBySlot[slot], scale(ray, weight));
        for (let row = 0; row < 6; row++) residual[row] -= wrench[row] * weight;
      }
    });
  });

  const gradient = (column: Column): number => {
    const { ray, wrench, slot } = column;
    return LOAD.continuity * dot(ray, previousForces[slot]) - regularization * dot(ray, forcesBySlot[slot])
      - column.penalty * column.weight + residual.reduce((sum, value, i) => sum + value * wrench[i], 0);
  };
  const update = (column: Column, step: number) => {
    column.weight += step;
    used[column.slot] += step * column.budget;
    const actual = forcesBySlot[column.slot];
    actual.x += column.ray.x * step;
    actual.y += column.ray.y * step;
    actual.z += column.ray.z * step;
    for (let row = 0; row < 6; row++) residual[row] -= column.wrench[row] * step;
  };
  const blocks = options ? support.map((_, slot) => columns.filter((column) => column.slot === slot && column.limit > 0)) : [];
  for (let i = 0; i < (options?.iterations ?? LOAD.iterations); i++) {
    let maxChange = 0;
    for (const column of columns) {
      const available = options ? column.weight + Math.max(0, 1 - used[column.slot]) / column.budget : Infinity;
      const next = Math.min(available, column.limit, Math.max(0, column.weight + gradient(column) / column.normSq));
      const step = next - column.weight;
      if (step === 0) continue;
      update(column, step);
      maxChange = Math.max(maxChange, Math.abs(step));
    }
    // A saturated budget needs a feasible exchange between two rays. Single-column
    // steps alone cannot improve the direction if every individual step is blocked.
    for (const block of blocks) {
      if (!block.length || used[block[0].slot] < .9999) continue;
      let donor: Column | undefined;
      let receiver: Column | undefined;
      let low = Infinity, high = -Infinity;
      for (const column of block) {
        const gain = gradient(column) / column.budget;
        if (column.weight > LOAD.convergence && gain < low) { low = gain; donor = column; }
        if (gain > high) { high = gain; receiver = column; }
      }
      if (!donor || !receiver || donor === receiver || !(high > low)) continue;
      const a = 1 / donor.budget, b = 1 / receiver.budget;
      const curve = donor.wrench.reduce((sum, value, index) => sum + (b * receiver!.wrench[index] - a * value) ** 2, 0)
        + regularization * length(sub(scale(receiver.ray, b), scale(donor.ray, a))) ** 2
        + donor.penalty * a ** 2 + receiver.penalty * b ** 2;
      const fraction = Math.min(donor.weight * donor.budget, (high - low) / curve);
      update(donor, -a * fraction);
      update(receiver, b * fraction);
      maxChange = Math.max(maxChange, Math.max(a, b) * fraction);
    }
    if (maxChange < LOAD.convergence) break;
  }

  const forces = limbMap(() => v());
  const warm: Warm = {};
  let residualForce = gravity;
  let residualMoment = appliedMoment;
  support.forEach(({ limb, contact }, slot) => {
    const force = forcesBySlot[slot];
    forces[limb] = force;
    warm[limb] = { holdId: contact.hold.id, force, weights: columns.filter((column) => column.slot === slot).map((column) => column.weight) };
    residualForce = add(residualForce, force);
    residualMoment = add(residualMoment, cross(torques[slot], force));
  });
  const forceError = length(residualForce);
  const momentError = length(residualMoment);
  const normalization = Math.max(options?.normalization ?? length(gravity), 1);
  return { forces, residualForce, residualMoment, forceError, momentError, normalizedForce: forceError / normalization, normalizedMoment: momentError / radius / normalization, warm };
}

export function directionQuality(contact: Contact, force: Vec3): number {
  if (length(force) < 1e-7) return 1;
  const hold = contact.hold;
  return clamp01(1 - (angleBetween(hold.preferredDirection, force) / rad(Math.max(0.5, hold.toleranceDeg))) ** hold.directionFalloff);
}

export function safeLoadRatio(demand: number, capacity: number): number {
  if (demand < LOAD.zeroCapacity) return 0;
  return capacity < LOAD.zeroCapacity ? LOAD.ratioCeiling : Math.min(LOAD.ratioCeiling, demand / capacity);
}

function baseAbility(limb: Limb, contact: Contact, profile: AbilityProfile): number {
  const { hold } = contact;
  const context = { limb, action: 'support' as const, holdType: hold.type, gripMode: contact.placement?.gripMode };
  const rating = (key: GrowthAttribute) => performanceRating(readAbility(profile, key, context), key);
  if (isHand(limb)) {
    const weight = CONTACT_ABILITY.grip[hold.type];
    const { strength, core } = CONTACT_ABILITY.handRemaining;
    const finger = contact.placement?.fingers || hold.type === 'Crimp' || hold.type === 'Pocket' || hold.type === 'Edge';
    return LOAD.handAbility * (rating(finger ? 'FingerStrength' : 'GripStrength') * weight
      + (rating('Strength') * strength + rating('Core') * core) * (1 - weight)) / ENERGY.abilityNeutral;
  }
  const { strength, core, balance } = CONTACT_ABILITY.foot;
  return LOAD.footAbility * (rating('LegStrength') * strength + rating('Balance') * balance + rating('Core') * core) / ENERGY.abilityNeutral;
}

export function evaluateLoads(pose: Pose, skeleton: Skeleton, gravity: Vec3, body: Body, abilities: Abilities,
  limbs: LimbMap<LimbState>, support: readonly Support[], previous: Warm, profile = abilityProfile(abilities)): LoadSnapshot {
  const wrench = solveWrench(gravity, skeleton.centerOfMass, support, body.heightCm / 100 * LOAD.referenceLengthScale, previous);
  const core = performanceRating(readAbility(profile, 'Core', { action: 'support' }), 'Core');
  const tension = LOAD.coreTension * Math.max(0, gravity.z) / LOAD.baseGravity * clamp01(skeleton.centerOfMass.z / 0.55) * (1.55 - core / 110);
  const loads = limbMap((id): LimbLoad => {
    const state = limbs[id];
    const anchor = support.find((item) => item.limb === id);
    const chain = skeleton.limbs[id];
    const hand = isHand(id);
    const force = wrench.forces[id];
    const lock = hand ? LOAD.armLock * clamp01((chain.flex - rad(30)) / rad(75)) : 0;
    const stretch = LOAD.extended * clamp01((chain.reach - 0.83) / 0.17);
    const highFoot = hand ? 0 : LOAD.highFoot * clamp01((chain.end.y - pose.pelvis.y + 0.11) / 0.45);
    const crossBody = clamp01((-(chain.end.x - pose.pelvis.x) * side(id) - 0.04) / 0.36);
    const highHold = clamp01((chain.end.y - chain.root.y - (hand ? 0.28 : 0.05)) / (hand ? 0.35 : 0.43));
    const freeMuscle = LOAD.freeHoldCost * clamp01(chain.reach) + LOAD.freeStretch * clamp01((chain.reach - 0.68) / 0.32) ** 1.4
      + LOAD.freeCross * crossBody + LOAD.freeHigh * highHold;
    const coordination = mix(1.18, 0.72, performanceRating(readAbility(profile, 'Coordination', { limb: id, action: 'support' }), 'Coordination') / 100);
    const fatigueFactor = state.stamina <= 0 ? 0 : mix(LOAD.minimumFatigue, 1, (state.stamina / ENERGY.max) ** LOAD.fatigueExponent);
    const jointFactor = mix(1, LOAD.jointEndFactor, Math.max(clamp01((chain.reach - 0.95) / 0.05), clamp01((chain.flex - rad(126)) / rad(40))));
    const actionMuscle = (state.phase === 'Adjusting' ? LOAD.adjustingMuscle : state.phase === 'Moving' ? LOAD.motionMuscle : 0) * coordination;
    const muscle = anchor ? lock + stretch + highFoot + tension * 0.25 + actionMuscle : freeMuscle + actionMuscle;
    if (!anchor) return { force, demand: 0, capacity: 0,
      ratio: safeLoadRatio(muscle, (hand ? LOAD.handAbility : LOAD.footAbility) * jointFactor * fatigueFactor),
      muscle, positionQuality: 0, directionQuality: 0, fatigueFactor, jointFactor,
      holdQuality: 0, preferredDirection: null, actualDirection: null, angleErrorDeg: null };
    const { contact } = anchor;
    const dq = directionQuality(contact, force);
    const holdQuality = hand ? contact.hold.grip : contact.hold.step;
    const capacity = baseAbility(id, contact, profile) * holdQuality * contact.quality * dq * fatigueFactor
      * (contact.placement?.fit ?? 1) * (contact.placement?.engagement ?? 1) * jointFactor * anchor.strength;
    const demand = length(force) + state.impulse;
    const preferredDirection = unit(contact.hold.preferredDirection);
    const actualDirection = length(force) > 1e-7 ? unit(force) : null;
    return { force, demand, capacity, ratio: safeLoadRatio(demand, capacity), muscle, positionQuality: contact.quality, directionQuality: dq,
      fatigueFactor, jointFactor, holdQuality, preferredDirection, actualDirection, angleErrorDeg: actualDirection ? deg(angleBetween(actualDirection, preferredDirection)) : null };
  });
  const overload = Math.max(...LIMBS.map((id) => Math.max(0, loads[id].ratio - 1)));
  const stability = support.length ? clamp01(1 - wrench.normalizedForce * LOAD.forceToStability - wrench.normalizedMoment * LOAD.momentToStability - overload * LOAD.overloadToStability) : 0;
  const externalMagnitude = LIMBS.reduce((total, id) => total + length(wrench.forces[id]), 0);
  return { ...wrench, gravity, limbs: loads, stability, externalMagnitude, tension };
}

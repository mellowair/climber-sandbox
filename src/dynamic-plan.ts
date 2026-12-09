import { contactPatchesFor, hasContactSurface } from './contact-surfaces.ts';
import { DYNAMIC as C } from './dynamic-config.ts';
import { contactConflictText } from './contact-management.ts';
import type { ContactConflict } from './contact-management.ts';
import { panelContact, wallPoint } from './holds.ts';
import { add, blend, clamp, clamp01, distance, dot, length, mix, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import type { Contact, Limb, PlayerIntent } from './model.ts';
import { traceHoldPath } from './route-geometry.ts';
import type { PathObstacle } from './route-geometry.ts';
import type { Preview, Simulation } from './simulation.ts';
import { currentSupports, supportDrive } from './support-loads.ts';
import { abilityScale, readAbility } from './support-profile.ts';
import { growthFraction, performanceRating } from './growth.ts';
import { tracePanels } from './wall-segments.ts';
import { volumeContacts, volumeFaces } from './volume-contact.ts';

export type DynamicPlan = {
  limb: Limb; origin: Vec3; goal: Vec3; direction: Vec3; launch: Vec3; charge: number; force: number;
  duration: number; target: Contact | null; lift: Vec3; obstacle?: PathObstacle; conflict?: ContactConflict;
  launchAvailability: number; markedHold?: string;
};

export function dynamicPoint(plan: DynamicPlan, progress: number): Vec3 {
  const t = clamp01(progress);
  // Move away from the wall first, then bring the tip back toward the chosen surface.
  const earlyLift = clamp01((t - .075) / .88);
  const travel = earlyLift * earlyLift * (3 - 2 * earlyLift);
  return add(blend(plan.origin, plan.goal, travel), scale(plan.lift, Math.sin(Math.PI * t)));
}

export function* captureProbes(from: Vec3, tip: Vec3) {
  yield { point: tip, earlier: false };
  const travel = distance(from, tip);
  if (travel <= 1e-6) return;
  const steps = clamp(Math.ceil(travel / C.captureSampleStep), 1, C.maxCaptureSamples);
  for (let part = 0; part < steps; part++) yield { point: blend(from, tip, part / steps), earlier: true };
}

function obstruction(sim: Simulation, plan: DynamicPlan): PathObstacle | undefined {
  let from = plan.origin;
  for (let i = 1; i <= 20; i++) {
    const to = dynamicPoint(plan, i / 20);
    const wall = tracePanels(sim.wallPanels, from, to);
    if (wall) return { holdId: wall, point: to, ratio: i / 20 };
    const hit = traceHoldPath(sim.holdVolumes, from, to);
    if (hit) return { ...hit, ratio: (i - 1 + hit.ratio) / 20 };
    from = to;
  }
}

export function planDynamic(sim: Simulation, intent: PlayerIntent): DynamicPlan {
  const limb = intent.limb;
  const origin = sim.rig.limbs[limb].end;
  const panel = sim.inputPanel(limb);
  const normal = panel?.normal ?? v(0,0,1);
  const offset = v(intent.direction.x, intent.direction.y);
  const stick = unit(panel?.vector(offset) ?? offset, panel?.up ?? v(0,1));
  const direction = intent.target ? unit(sub(intent.target.point, origin), stick) : stick;
  const charge = clamp01(intent.charge ?? intent.force);
  const force = clamp01(intent.force);
  const supports = LIMBS.flatMap((id) => sim.limbs[id].contact ? [{ id, contact: sim.limbs[id].contact! }] : []);
  const feet = supports.filter(({ id }) => !isHand(id));
  const footQuality = feet.reduce((score, { contact }) => score + Math.min(1, contact.hold.step * contact.quality), 0);
  const handQuality = supports.filter(({ id }) => isHand(id)).reduce((score, { contact }) => score + Math.min(1, contact.quality * contact.hold.grip), 0);
  const leverage = feet.reduce((best, { contact }) => Math.max(best, dot(unit(sub(sim.pose.pelvis, contact.point)), direction)), 0);
  const kSupport = clamp(.20 + footQuality * .31 + handQuality * .11, .18, 1);
  const kDirection = .62 + .38 * clamp01(feet.length ? leverage : handQuality * .23);
  const support = sim.numericSupport ? supportDrive(currentSupports(sim.limbs), sim.profile, limb, direction, sim.fatigue, sim.rig) : null;
  const power = readAbility(sim.profile, 'Power', { limb, action: 'dyno', holdType: sim.limbs[limb].contact?.hold.type });
  const potential = support
    ? C.launchSpeed * Math.sqrt(abilityScale(power, 'Power')) * charge
      * support.leverage * kDirection
    : supports.length ? C.launchSpeed * (.58 + performanceRating(power, 'Power') * .007) * charge * kSupport * kDirection : 0;
  const fatigue = support?.fatigue ?? 1;
  const massScale = support ? C.referenceMass / Math.max(1, sim.body.weightKg) : 1;
  const core = performanceRating(readAbility(sim.profile, 'Core', { limb, action: 'dyno' }), 'Core');
  const precision = performanceRating(readAbility(sim.profile, 'Precision', { limb, action: 'dyno' }), 'Precision');
  const headingWeight = .52 * (.85 + precision / 400);
  const control = support ? .88 + core * .002 : 1;
  const speed = potential * fatigue * massScale * control;
  const drive = unit(add(direction, scale(normal, C.outwardSpeed * (.32 + charge * .68))));
  let launch = scale(drive, speed);
  const duration = mix(C.minDuration, C.maxDuration, charge);
  const limbReach = sim.rig.limbs[limb].maxReach;
  const reach = (isHand(limb) ? .64 : .54) * (.34 + .66 * force) + (speed + length(sim.velocity) * .36) * duration * .39;
  const expected = add(origin, scale(direction, reach * .80));
  let chosen: Contact | null = null;
  let bestScore = Infinity;
  let conflict: ContactConflict | undefined;
  for (const volume of sim.holdVolumes) {
    const { hold } = volume;
    if (hold.onRoute === false || !hasContactSurface(hold, limb) || intent.target && intent.target.holdId !== hold.id) continue;
    const samples = intent.target ? [volume.panel?.local(intent.target.point) ?? intent.target.point]
      : [hold.position, ...(contactPatchesFor(hold, isHand(limb) ? 'hand' : 'foot')?.map(({ center }) =>
        wallPoint(hold, center)) ?? []), ...volumeFaces(volume).filter((face) => face.edge).flatMap(({ geometry }) =>
        geometry.points.map((point, i) => {
          const edge = blend(point, geometry.points[(i + 1) % geometry.points.length], .5);
          return volume.panel?.local(edge) ?? edge;
        }))];
    for (const sample of samples) {
      const contact = panelContact(volume, sample, limb) ??
        volumeContacts(volume, limb, volume.panel?.at(sample) ?? sample, .025)[0];
      if (!contact) continue;
      const capacity = sim.contactDecision(limb, contact, true);
      if (capacity.kind === 'blocked') {
        if (intent.target) conflict = capacity.reason;
        continue;
      }
      const delta = sub(contact.point, origin);
      const span = length(delta);
      if (span < .09 || span > reach + .16 || dot(unit(delta), direction) < C.steeringAngle) continue;
      const root = sim.rig.limbs[limb].root;
      const predict = add(launch, sim.velocity);
      const window = [0, .22, .43, .64, .84].map((portion) => {
        const dt = duration * portion;
        return distance(contact.point, add(root, add(scale(predict, dt), v(0, -.5 * C.gravity * dt ** 2))));
      });
      if (Math.min(...window) > limbReach + .25) continue;
      const score = distance(contact.point, expected) + (1 - dot(unit(delta), direction)) * headingWeight;
      if (score < bestScore) { bestScore = score; chosen = contact; }
    }
  }

  const goal = chosen?.point ?? expected;
  if (chosen) {
    const limit = (1.8 + distance(origin, goal) * 2.75) * mix(C.launchChargeCapFloor, 1, charge)
      * (1 + C.trainedLaunchHeadroom * growthFraction(power, 'Power'));
    launch = scale(drive, Math.min(potential, limit) * fatigue * massScale * control);
  }
  const arrival = chosen ? sim.panelAt(chosen.point, chosen.hold.wallRegion)?.normal : undefined;
  const averageNormal = unit(add(normal, arrival ?? normal), normal);
  const allowance = Math.min(C.maxArc, .10 + charge * (.36 + speed * .025));
  const lip = Math.min(allowance, .055 + distance(origin, goal) * .14);
  const side = panel?.right ?? v(1);
  const travelTime = chosen ? Math.min(duration, .31 + distance(origin, goal) * .14) : duration;
  const plan: DynamicPlan = { limb, origin, goal, direction, launch, charge, force, duration: travelTime / sim.actionSpeed,
    target: chosen, markedHold: intent.target?.holdId, lift: scale(averageNormal, lip),
    launchAvailability: support ? support.leverage * support.fatigue : 1, conflict: chosen ? undefined : conflict };
  const variants = [v(), plan.lift, scale(averageNormal, allowance), add(scale(averageNormal, allowance * .75), scale(side, allowance * .58)),
    add(scale(averageNormal, allowance * .75), scale(side, -allowance * .58))];
  let best = plan;
  for (const lift of variants) {
    const candidate = { ...plan, lift };
    const hit = obstruction(sim, candidate);
    if (!hit) return candidate;
    if (!best.obstacle || hit.ratio > best.obstacle.ratio) best = { ...candidate, obstacle: hit };
  }
  return best;
}

export function previewDynamic(sim: Simulation, plan: DynamicPlan): Preview {
  return { origin: plan.origin, target: plan.goal, direction: plan.direction, distance: distance(plan.origin, plan.goal),
    possibleContact: plan.target, pose: sim.pose, fromRoot: sim.rig.limbs[plan.limb].root,
    projectedRange: sim.rig.limbs[plan.limb].maxReach + length(plan.launch) * plan.duration * .6,
    reason: plan.conflict ? contactConflictText[plan.conflict] + '。' : plan.obstacle ? `预计受 ${plan.obstacle.holdId} 阻挡，仍可尝试。` : (plan.target ? '预计抓点' : '空向爆发'),
    obstacle: plan.obstacle, region: sim.inputPanel(plan.limb),
    path: Array.from({ length: 17 }, (_, i) => dynamicPoint(plan, i / 16)) };
}

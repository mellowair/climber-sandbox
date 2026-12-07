import { CLIMB_INPUT } from './config.ts';
import { performanceRating } from './growth.ts';
import { add, clamp, clamp01, cross, dot, finitePoint, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, side } from './model.ts';
import type { Limb, LimbMap, Pose } from './model.ts';
import type { Support } from './loads.ts';
import type { Skeleton } from './rig.ts';
import { forceQuality } from './support-cone.ts';
import type { SupportLimb, SupportSnapshot } from './support-loads.ts';
import { abilityScale, readAbility } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';

export const COOP = {
  starts: CLIMB_INPUT.tapSeconds / CLIMB_INPUT.chargeSeconds, release: CLIMB_INPUT.tapSeconds / CLIMB_INPUT.chargeSeconds,
  minimumStep: .0025, maximumSetbacks: .23, maximumPelvisDrive: .055, maxForceError: .39, maxMomentError: .49,
  minimumReaction: .035, minimumAlignment: .18,
  driveTicks: 2, driveAttempts: 3, baseTravel: .32, driveTravel: .53, bridgeFootBelowPelvis: .43,
  retainedVelocityTime: .16, catchEffectiveMass: .19, oneDriveCost: .55, impulseCost: 1.65,
};
export type CooperativeTraits = { deadpointTiming?: number; contactControl?: number; oneFootPower?: number; inertiaControl?: number };
type Hand = 'leftHand' | 'rightHand';
type Foot = 'leftFoot' | 'rightFoot';
export type DriveKind = 'Frontal' | 'Rotational' | 'Supported';
type DriveTemplate = { kind: DriveKind; pushFoot: Foot; releaseFoot?: Foot; tensionFoot: Foot; supportHand: Hand };
export const COOPERATIVE_TEMPLATES: Readonly<Record<Hand, readonly DriveTemplate[]>> = {
  rightHand: [
    { kind: 'Frontal', pushFoot: 'leftFoot', releaseFoot: 'leftFoot', tensionFoot: 'rightFoot', supportHand: 'leftHand' },
    { kind: 'Rotational', pushFoot: 'rightFoot', releaseFoot: 'leftFoot', tensionFoot: 'rightFoot', supportHand: 'leftHand' },
  ],
  leftHand: [
    { kind: 'Frontal', pushFoot: 'rightFoot', releaseFoot: 'rightFoot', tensionFoot: 'leftFoot', supportHand: 'rightHand' },
    { kind: 'Rotational', pushFoot: 'leftFoot', releaseFoot: 'rightFoot', tensionFoot: 'leftFoot', supportHand: 'rightHand' },
  ],
};
export type SupportedPowerMove = DriveTemplate & {
  direction: Vec3; charge: number; output: number; feet: readonly { limb: Foot; score: number }[];
  push: Vec3; legAxis: Vec3; turn: number; torsoTurn: number; reaction: Vec3; driveAcceleration: number;
  preload: number; wallNormal: Vec3; wallRight: Vec3; score: number; coordination: number; balance: number;
};
export type CooperativeDrive = SupportedPowerMove;

export type CooperativeContext = { pose?: Pose; target?: Vec3; targetNormal?: Vec3 };

function availableForce({ contact, strength, limb }: Support, reading: SupportLimb, axis: Vec3): number {
  const contactLimit = reading.baseGrip * reading.holdQuality * contact.quality * reading.fatigueFactor * reading.fitFactor
    * reading.engagement * strength * forceQuality(contact, axis);
  let capacity = Math.min(contactLimit, Math.max(0, reading.muscleCapacity - reading.muscle));
  if (!isHand(limb) && reading.cone?.mode === 'friction') {
    // Smearing requires compression already present in the pose; a floating foot cannot self-preload a friction hold.
    const normal = reading.cone.normal;
    const normalPart = dot(axis, normal);
    capacity = normalPart > 1e-6 ? Math.min(capacity, reading.pressure * 1.3 / normalPart) : 0;
  }
  return capacity;
}

function reactionFor(support: Support, reading: SupportLimb, heading: Vec3, leg: Vec3, scaleForCharge: number) {
  const cone = reading.cone;
  if (!cone) return null;
  const desired = unit(add(scale(heading, .68), scale(leg, .32)));
  let best: { reaction: Vec3; alignment: number; projected: number; score: number } | null = null;
  for (const axis of cone.rays) {
    const alignment = dot(axis, heading);
    if (alignment < COOP.minimumAlignment || dot(axis, cone.normal) <= 1e-6 || dot(axis, leg) < .10) continue;
    const capacity = availableForce(support, reading, axis);
    // Other valid reaction rays also remain available to the wrench solver during the live drive.
    const force = Math.max(0, capacity - Math.max(0, dot(reading.force, axis)) * .52) * scaleForCharge;
    const projected = force * alignment;
    const score = projected * Math.max(.18, dot(axis, desired));
    if (score > (best?.score ?? 0)) best = { reaction: scale(axis, force), alignment, projected, score };
  }
  return best;
}

function holdsLoad(support: Support, reading: SupportLimb, bodyWeight: number): boolean {
  return support.strength > 0 && reading.cone !== null &&
    reading.cone.rays.some((axis) => availableForce(support, reading, axis) > bodyWeight * COOP.minimumReaction);
}

export function cooperativeDrives(acting: Limb, direction: Vec3, charge: number, contacts: readonly Support[],
  rig: Skeleton, loaded: SupportSnapshot, profile: AbilityProfile, fatigue: LimbMap<number>, traits: CooperativeTraits = {},
  context: CooperativeContext = {}): CooperativeDrive[] {
  if (!isHand(acting) || !Number.isFinite(charge) || charge < COOP.starts || charge >= 1 || !finitePoint(direction) || length(direction) < 1e-5) return [];
  const handId = acting as Hand;
  const heading = unit(direction);
  const bodyWeight = Math.max(1, length(loaded.gravity));
  const action = { limb: acting, action: 'charged-static' as const };
  const skill = (attribute: 'Coordination' | 'Core' | 'Flexibility' | 'Balance') => performanceRating(readAbility(profile, attribute, action), attribute);
  const coordination = skill('Coordination'), core = skill('Core'), flexibility = skill('Flexibility'), balance = skill('Balance');
  const arm = Math.sqrt(abilityScale(readAbility(profile, 'Strength', action), 'Strength')) * fatigue[acting];
  const stance = new Map(contacts.map((contact) => [contact.limb, contact]));
  const candidates: CooperativeDrive[] = [];
  const standard = COOPERATIVE_TEMPLATES[handId];
  const alternate = standard[0];
  const oneFoot: DriveTemplate = { kind: 'Supported', pushFoot: alternate.pushFoot, tensionFoot: alternate.pushFoot, supportHand: alternate.supportHand };
  // If the normal roles cannot reach, a genuine Volume ledge can supply a different supported takeoff.
  const volumeExit = standard.filter(({ pushFoot, kind }) => kind === 'Rotational' && stance.get(pushFoot)?.contact.hold.type === 'Volume')
    .map((template): DriveTemplate => ({ ...template, kind: 'Supported', releaseFoot: template.pushFoot, tensionFoot: alternate.pushFoot }));
  const templates = stance.has(alternate.tensionFoot) ? [...standard, ...volumeExit] : [oneFoot];
  for (const template of templates) {
    const { pushFoot, tensionFoot, supportHand, kind } = template;
    const pushing = stance.get(pushFoot), tension = stance.get(tensionFoot), gripping = stance.get(supportHand);
    if (!pushing || !tension || !gripping || !holdsLoad(tension, loaded.limbs[tensionFoot], bodyWeight) ||
      !holdsLoad(gripping, loaded.limbs[supportHand], bodyWeight)) continue;
    const pushLoad = loaded.limbs[pushFoot];
    const chain = rig.limbs[pushFoot];
    if (!pushLoad.cone || pushing.strength <= 0 || chain.reach > .986) continue;
    const normal = unit(add(pushLoad.cone.wall, loaded.limbs[tensionFoot].cone!.wall), pushLoad.cone.wall);
    const right = unit(cross(v(0, 1), normal), v(1));
    const leg = unit(sub(chain.root, pushing.contact.point), heading);
    const leverage = clamp01((chain.maxReach - length(sub(chain.root, pushing.contact.point))) / Math.max(.04, chain.maxReach * .23));
    const legContext = { limb: pushFoot, action: 'charged-static' as const, holdType: pushing.contact.hold.type };
    const power = Math.sqrt(abilityScale(readAbility(profile, 'Power', legContext), 'Power'));
    const coordinated = clamp(.36 + .0028 * coordination + .0027 * core + .0013 * flexibility, .35, 1.12);
    const chargeOutput = clamp((.35 + .65 * charge) * coordinated * (.66 + .34 * leverage) * power
      * clamp(traits.oneFootPower ?? 1, .75, 1.25), .10, 1);
    const support = reactionFor(pushing, pushLoad, heading, leg, chargeOutput);
    if (!support || support.projected < bodyWeight * COOP.minimumReaction) continue;
    const driveAcceleration = support.projected / bodyWeight * 9.81;
    const rawOutput = (driveAcceleration / 8.7) * (.70 + .30 * arm);
    const output = rawOutput <= .80 ? rawOutput : .80 + .20 * (1 - Math.exp(-(rawOutput - .80) / .20));
    const lateral = dot(heading, right);
    const desiredHand = context.target ?? add(rig.limbs[acting].end, scale(heading, .45));
    const reach = sub(desiredHand, rig.limbs[acting].root);
    const crossBody = clamp01(-dot(unit(reach, heading), right) * side(acting));
    const climbAngle = clamp01(-(context.targetNormal ?? normal).y);
    const outsideReach = clamp01((length(reach) / rig.limbs[acting].maxReach - .95) / .45);
    const localUp = unit(cross(normal, right), v(0, 1));
    const manualYaw = dot(context.pose?.wallRotation ?? v(), localUp);
    const currentTurn = (context.pose?.turn ?? 0) + manualYaw;
    const turnNeed = clamp01(.61 * Math.abs(lateral) + .27 * crossBody + .22 * climbAngle
      + .22 * outsideReach + .62 * Math.abs(currentTurn));
    const neutralSign = Math.sign(side(acting) * (.38 - dot(unit(reach, heading), normal)) + lateral * .44) || side(acting);
    const turnSign = Math.abs(manualYaw) > rad(8) ? Math.sign(manualYaw) : neutralSign;
    const rotation = kind === 'Rotational' || kind === 'Supported' && template.releaseFoot;
    const turn = rotation ? turnSign * rad(14 + 9 * turnNeed + .055 * flexibility) * (.56 + .44 * output)
      : currentTurn * -.52 + lateral * rad(3);
    const preparedTwist = clamp01((Math.abs(manualYaw) - rad(8)) / rad(20));
    const turnSuitability = kind === 'Rotational' ? .65 + turnNeed * .84 + .24 * preparedTwist
      : 1.25 - turnNeed * .57 - .12 * preparedTwist;
    const push = unit(add(scale(heading, rotation ? .76 : .79), scale(unit(support.reaction), rotation ? .24 : .21)));
    const torsoTurn = rotation ? -.31 * turn : -.15 * turn;
    candidates.push({ ...template, direction: heading, charge, output, feet: [{ limb: pushFoot, score: support.projected / bodyWeight }],
      push, legAxis: leg, turn, torsoTurn, reaction: support.reaction, driveAcceleration, wallNormal: normal, wallRight: right, coordination, balance,
      preload: (.032 + .054 * charge) * (.66 + .34 * output), score: turnSuitability * support.score * (1 + balance * .001) });
  }
  return candidates.sort((a, b) => Number(a.kind === 'Supported') - Number(b.kind === 'Supported') || b.score - a.score);
}

export function cooperativeDrive(acting: Limb, direction: Vec3, charge: number, contacts: readonly Support[],
  rig: Skeleton, loaded: SupportSnapshot, profile: AbilityProfile, fatigue: LimbMap<number>, traits: CooperativeTraits = {},
  context?: CooperativeContext): CooperativeDrive | null {
  return cooperativeDrives(acting, direction, charge, contacts, rig, loaded, profile, fatigue, traits, context)[0] ?? null;
}

export function cooperativePreparation(pose: Pose, drive: CooperativeDrive, amount: number): Pose {
  const progress = clamp01(amount);
  const shift = add(scale(drive.push, -.62), add(v(0, -.38), scale(drive.wallNormal, -.16)));
  return { ...pose, pelvis: add(pose.pelvis, scale(shift, drive.preload * progress)),
    turn: (pose.turn ?? 0) + drive.turn * .46 * progress,
    torsoTurn: (pose.torsoTurn ?? 0) + drive.torsoTurn * .52 * progress,
    pitch: pose.pitch + rad(mix(4, 8, drive.charge)) * progress };
}

export function cooperativePose(pose: Pose, drive: CooperativeDrive, amount: number, stage: 'drive' | 'transfer' = 'drive'): Pose {
  const phase = clamp01(amount);
  const travel = COOP.maximumPelvisDrive * drive.output * phase;
  const pressingTurn = (drive.kind === 'Rotational' || drive.kind === 'Supported' && drive.releaseFoot) && stage === 'drive';
  // While the foot is still planted, a lateral shift alone can close the pushing hip. Move along the leg axis
  // as well and reserve the larger hip rotation for transfer after the contact is released.
  const legShare = pressingTurn ? .16 + .37 * clamp01((.65 - dot(drive.push, drive.legAxis)) / .65) : 0;
  const heading = unit(add(scale(drive.push, 1 - legShare), scale(drive.legAxis, legShare)), drive.push);
  const intoWall = drive.kind === 'Rotational' && stage === 'transfer' ? -.022 * phase * drive.output : 0;
  return { ...pose, pelvis: add(pose.pelvis, add(scale(heading, travel), scale(drive.wallNormal, intoWall))),
    turn: (pose.turn ?? 0) + drive.turn * phase * (pressingTurn ? .44 : 1),
    torsoTurn: (pose.torsoTurn ?? 0) + drive.torsoTurn * phase,
    lean: pose.lean - drive.direction.x * (drive.kind === 'Rotational' ? .085 : .048) * drive.output * phase };
}

/** Shoulder follows the transfer slightly ahead of the hand; the last part of the reach decelerates. */
export function supportedTransfer(clock: number, drive: SupportedPowerMove) {
  const rate = clamp01(clock);
  const limb = rate * rate * (3 - 2 * rate);
  const body = clamp01(limb + Math.sin(Math.PI * rate) * (.045 + .10 * drive.output + .0003 * drive.coordination));
  return { limb, body, extension: Math.sin(Math.PI * rate) };
}

import { POSE, POSE_STAGE, RIG } from './config.ts';
import { add, angleBetween, blend, clamp, distance, dot, finitePoint, mix, rad, scale, sub, unit, v } from './math.ts';
import type { MassProfile } from './center-of-mass.ts';
import type { Vec3 } from './math.ts';
import { LIMBS, limbMap } from './model.ts';
import type { Abilities, Body, Limb, LimbMap, Pose, RouteData } from './model.ts';
import { blendPose, boundedPose, limitPose, poseAngleDelta, poseParametersFinite } from './pose.ts';
import type { Targets } from './pose.ts';
import { chainFor, frame, solveLimb, solveSkeleton, withBendHint } from './rig.ts';
import type { LimbSolution, Skeleton } from './rig.ts';
import { limbObstacle } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';
import { tracePanels } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { bodyCollision, limbCollision, sweepBody } from './body-collision.ts';
import type { BodyCollision } from './body-collision.ts';

export type PoseFailure = 'invalid-input' | 'wall-clearance' | 'fixed-contact' | 'target-reach' | 'bone-or-joint' | 'motion-boundary' | 'hold-obstacle';
export const poseFailureText: Record<PoseFailure, string> = {
  'invalid-input': '姿态参数或目标坐标无效',
  'wall-clearance': '身体或关节受到墙面边界限制',
  'fixed-contact': '无法同时保持其余固定接触',
  'target-reach': '目标超出当前四肢可达范围或关节限位',
  'bone-or-joint': '骨骼长度或关节范围不满足约束',
  'motion-boundary': '动作路径或移动幅度超出连续姿态约束',
  'hold-obstacle': '肢体路径受到岩点体积阻挡',
};
export type PoseCheck = {
  rig: Skeleton; feasible: boolean; reason: PoseFailure | null; contactErrors: TargetsError;
  boneError: number; jointError: number;
  obstacleId?: string;
  collision?: BodyCollision;
  corrected?: boolean;
  goalLimit?: 'REACH_LIMIT' | 'JOINT_LIMIT';
};
type TargetsError = Partial<LimbMap<number>>;
export type PoseResult = PoseCheck & { pose: Pose; displacement: number; candidates: number; milliseconds: number;
  endpointFeasible?: boolean; exhausted?: boolean; boundary?: { limb: Limb; jointStep: number; endStep: number; swing: number } };
export type PosePreference = { poles?: Partial<LimbMap<Vec3>>; poleWeights?: Partial<LimbMap<number>>; terminalHints?: Partial<LimbMap<number>>;
  followBend?: readonly Limb[]; hipTurn?: number; shoulderTurn?: number; lean?: number; pitch?: number };
type Context = {
  current: Pose; previous: Skeleton; body: Body; abilities: Abilities; anchors: Targets;
  free: LimbMap<Vec3>; goals: Targets; mass: MassProfile; volumes: readonly HoldVolume[]; bounds: RouteData['bounds'];
  panels?: readonly SegmentFrame[];
  preference?: PosePreference;
};
export type PoseRequest = Context & { direction: Vec3; force: number; wallAngle: number; depth: number; endpointOnly?: boolean };
type TickRequest = Context & { requested: Pose; candidateLimit?: number; manual?: boolean;
  onReject?: (reason: PoseFailure, collision?: BodyCollision, boundary?: PoseResult['boundary']) => void };

export function limbPole(limb: LimbSolution): Vec3 {
  const axis = unit(sub(limb.end, limb.root));
  const bend = sub(limb.joint, limb.root);
  return unit(sub(bend, scale(axis, dot(bend, axis))), v());
}

const stage = POSE_STAGE;
const dirs = [v(0, 1), v(1), v(0, -1), v(-1), v(.707, .707), v(-.707, .707), v(.707, -.707), v(-.707, -.707)];
const offsets = (n: number) => [0, -n, n];

export function checkPose(context: Context, pose: Pose, solved?: Skeleton): PoseCheck {
  const { previous, body, abilities, anchors, free, goals } = context;
  const contactErrors: TargetsError = {};
  let boneError = 0;
  let jointError = 0;
  let reason: PoseFailure | null = null;
  let goalLimit: PoseCheck['goalLimit'];
  const validInput = poseParametersFinite(pose)
    && LIMBS.every((id) => finitePoint(anchors[id] ?? goals[id] ?? free[id]));
  if (!validInput) return { rig: previous, feasible: false, reason: 'invalid-input', contactErrors, boneError, jointError };
  const basis = frame(pose, body);
  const panels = context.panels ?? [];
  const targets = limbMap((id) => anchors[id] ?? goals[id] ?? free[id]);
  const { poles, poleWeights, terminalHints, followBend } = context.preference ?? {};
  let rig = solved ?? solveSkeleton(body, abilities, pose, targets, previous, context.mass, panels, {}, poles, poleWeights, true, terminalHints, followBend);
  const needsGeometry = panels.length && LIMBS.every((id) => !(anchors[id] || goals[id]) || rig.limbs[id].valid);
  let clipping = needsGeometry ? bodyCollision(body, rig, panels, context.volumes) : undefined;
  const firstCollision = clipping;
  const overrides: Partial<LimbMap<LimbSolution>> = {};
  for (let i = 0; !solved && clipping && i < 2; i++) {
    const limb = LIMBS.find((id) => clipping!.part.startsWith(id));
    if (!limb || overrides[limb]) break;
    const old = previous.limbs[limb];
    const replacement = solveLimb(withBendHint(chainFor(body, abilities, pose, limb, basis), poles?.[limb], poleWeights?.[limb], terminalHints?.[limb],
      followBend?.includes(limb), !!anchors[limb]), targets[limb], sub(old.joint, old.root), panels,
      (candidate) => {
        const hit = limbCollision(body, limb, candidate, panels, context.volumes);
        return hit ? 4 + hit.depth * 100 : 0;
      }, old.forwardKnee);
    if (!replacement.valid) break;
    overrides[limb] = replacement;
    rig = solveSkeleton(body, abilities, pose, targets, previous, context.mass, panels, overrides, poles, poleWeights, true, terminalHints, followBend);
    clipping = bodyCollision(body, rig, panels, context.volumes);
  }
  if (panels.length) {
    if (tracePanels(panels, rig.pelvis, rig.chest, RIG.bodyThickness * basis.size) ||
      tracePanels(panels, rig.chest, rig.head, RIG.bodyThickness * basis.size)) reason = 'wall-clearance';
  } else if ([rig.pelvis, rig.chest, rig.head].some((part) => part.z < RIG.bodyThickness * basis.size)) reason = 'wall-clearance';
  for (const id of LIMBS) {
    const { root, joint, wrist, end, flex, baseAngle, terminalAngle, valid } = rig.limbs[id];
    const chain = chainFor(body, abilities, pose, id, basis);
    if (![root, joint, wrist, end].every(finitePoint) || !Number.isFinite(flex + baseAngle + terminalAngle)) {
      return { rig: previous, feasible: false, reason: 'invalid-input', contactErrors, boneError, jointError };
    }
    const lengths = [distance(root, joint), distance(joint, wrist), distance(wrist, end)];
    boneError = Math.max(boneError, ...lengths.map((value, i) => Math.abs(value - chain.lengths[i])));
    jointError = Math.max(jointError, chain.minFlex - flex, flex - chain.maxFlex, baseAngle - chain.baseLimit,
      chain.terminalRange.min - terminalAngle, terminalAngle - chain.terminalRange.max);
    if (panels.length ? tracePanels(panels, root, joint) || tracePanels(panels, joint, wrist) || tracePanels(panels, wrist, end)
      : Math.min(root.z, joint.z, wrist.z, end.z) < 0) reason ??= 'wall-clearance';
    const target = anchors[id] ?? goals[id];
    if (target) {
      const error = distance(end, target);
      if (anchors[id]) contactErrors[id] = error;
      if (!valid || error > stage.contactTolerance) {
        if (anchors[id] && reason !== 'wall-clearance') reason = 'fixed-contact';
        else {
          reason ??= 'target-reach';
          goalLimit = distance(root, target) > rig.limbs[id].maxReach + stage.contactTolerance ? 'REACH_LIMIT' : 'JOINT_LIMIT';
        }
      }
    }
  }
  if (boneError > stage.boneTolerance || jointError > stage.jointTolerance) reason ??= 'bone-or-joint';
  const obstacleId = clipping?.obstacle ?? (reason === null ? limbObstacle(context.volumes, rig) ?? undefined : undefined);
  if (obstacleId) reason = clipping?.kind === 'wall' ? 'wall-clearance' : 'hold-obstacle';
  return { rig, feasible: reason === null, reason, contactErrors, boneError, jointError, obstacleId, goalLimit,
    collision: clipping ?? firstCollision, corrected: !clipping && !!firstCollision && reason === null };
}

function preferPose(pose: Pose, preference?: PosePreference): Pose {
  if (!preference) return pose;
  const towards = (value: number, desired?: number) => desired !== undefined && Number.isFinite(desired) ? mix(value, desired, .65) : value;
  return { ...pose, lean: towards(pose.lean, preference.lean), pitch: towards(pose.pitch, preference.pitch),
    turn: towards(pose.turn ?? 0, preference.hipTurn), torsoTurn: towards(pose.torsoTurn ?? 0, preference.shoulderTurn) };
}

function collisionCorrections(pose: Pose, collision: BodyCollision, amount: number): Pose[] {
  const n = collision.normal;
  const escape = Math.min(amount, collision.depth + .009);
  const pitch = (n.y < -.25 ? 1 : Math.sign(n.z) || 1) * .14;
  const shifted = { ...pose, pelvis: add(pose.pelvis, scale(n, escape)) };
  const turns = [{ ...pose, pitch: pose.pitch + pitch }, shifted, { ...shifted, pitch: pose.pitch + pitch },
    { ...shifted, lean: pose.lean - n.x * .13 }];
  return collision.part === 'head'
    ? [...[1, -1, 2.5, -2.5].map((factor) => ({ ...pose, headPitch: (pose.headPitch ?? 0) + rad(13 * factor) })), ...turns] : turns;
}

export function solvePose(input: PoseRequest): PoseResult {
  const started = performance.now();
  const { current, direction, force, wallAngle, depth, body, abilities, anchors, bounds } = input;
  let candidates = 0;
  let endpointFeasible = false;
  const finish = (pose: Pose, result: PoseCheck, reason = result.reason): PoseResult =>
    ({ ...result, feasible: reason === null, reason, pose, displacement: distance(current.pelvis, pose.pelvis), candidates,
      endpointFeasible, exhausted: reason !== null && candidates >= stage.maxCandidates, milliseconds: performance.now() - started });
  const initial = checkPose({ ...input, goals: {} }, current);
  if (!finitePoint(direction) || ![force, wallAngle, depth].every(Number.isFinite) || Object.values(input.goals).some((point) => !finitePoint(point))) {
    return finish(current, initial, 'invalid-input');
  }
  const movement = LIMBS.reduce((sum, id) => input.goals[id] ? add(sum, sub(input.goals[id]!, input.previous.limbs[id].end)) : sum, v());
  const follow = stage.follow + clamp(force, 0, 1) * stage.forceFollow;
  const preferred = boundedPose(preferPose({
    ...current,
    pelvis: add(current.pelvis, v(movement.x * follow, movement.y * follow, clamp(depth - current.pelvis.z, -POSE.searchDepth, POSE.searchDepth))),
    lean: current.lean - movement.x * POSE.leanFollow,
    pitch: current.pitch + movement.y * POSE.pitchFollow * Math.cos(rad(wallAngle)),
  }, input.preference), bounds, abilities.Flexibility, abilities.jointFlexibility);
  let best: { pose: Pose; check: PoseCheck; cost: number } | undefined;
  let fixedFeasible = false;
  let goalLimit: PoseCheck['goalLimit'];
  let heldBack = false;
  let pathBlocked = false;
  let obstruction: string | undefined;
  let collision: BodyCollision | undefined;
  const tryPose = (candidate: Pose) => {
    if (candidates >= stage.maxCandidates) return;
    candidates++;
    const check = checkPose(input, candidate);
    if (!check.feasible) {
      if (check.reason === 'target-reach' && checkPose({ ...input, goals: {} }, candidate).feasible) {
        fixedFeasible = true;
        if (goalLimit !== 'JOINT_LIMIT') goalLimit = check.goalLimit;
      }
      if (!heldBack && check.reason === 'fixed-contact' && Object.keys(input.goals).length
        && checkPose({ ...input, anchors: {} }, candidate).feasible) heldBack = true;
      obstruction ??= check.obstacleId;
      collision ??= check.collision;
      return;
    }
    fixedFeasible = true;
    endpointFeasible = true;
    if (!input.endpointOnly && limitPose(current, candidate, body, abilities, anchors, bounds, input.panels).limited) { pathBlocked = true; return; }
    const delta = sub(candidate.pelvis, current.pelvis);
    const continuity = LIMBS.reduce((sum, id) => {
      const before = input.previous.limbs[id];
      const after = check.rig.limbs[id];
      return sum + angleBetween(sub(before.joint, before.root), sub(after.joint, after.root));
    }, 0) / LIMBS.length;
    const cost = distance(candidate.pelvis, preferred.pelvis) * stage.cost.position
      + (Math.abs(candidate.lean - preferred.lean) + Math.abs(candidate.pitch - preferred.pitch)
        + Math.abs((candidate.torsoTurn ?? 0) - (preferred.torsoTurn ?? 0))) * stage.cost.rotation
      + Math.abs(candidate.pelvis.z - preferred.pelvis.z) * stage.cost.depth + continuity * stage.cost.joint
      + Math.max(0, -dot(delta, unit(direction, v()))) * stage.cost.direction;
    if (!best || cost < best.cost) best = { pose: candidate, check, cost };
  };
  tryPose(preferred);
  tryPose(current);
  if (collision) for (const pose of collisionCorrections(preferred, collision, .14)) tryPose(boundedPose(pose, bounds, abilities.Flexibility, abilities.jointFlexibility));
  if (!best) for (const variant of abilities.Flexibility > 100 ? [-9, 9, -17, 17, -30, 30] : [-9, 9, -17, 17]) {
    tryPose(boundedPose({ ...preferred, lean: preferred.lean + rad(variant) }, bounds, abilities.Flexibility, abilities.jointFlexibility));
    tryPose(boundedPose({ ...preferred, pitch: preferred.pitch + rad(variant) }, bounds, abilities.Flexibility, abilities.jointFlexibility));
    if (Math.abs(movement.x) > .035 || abilities.Flexibility > 100) tryPose(boundedPose({ ...preferred, turn: (preferred.turn ?? 0) + rad(variant) }, bounds, abilities.Flexibility, abilities.jointFlexibility));
  }
  const radii = best ? [0, POSE.searchStep[0]] : [0, ...POSE.searchStep];
  for (const variant of stage.angleVariants) {
    for (const radius of radii) {
      if (candidates >= stage.maxCandidates) break;
      for (const directionOffset of radius ? dirs : [v()]) {
        for (const dz of radius ? offsets(radius * .65) : offsets(POSE.searchDepth)) {
          const pelvis = add(preferred.pelvis, add(scale(directionOffset, radius), v(0, 0, dz)));
          tryPose(boundedPose({ ...preferred, pelvis, lean: preferred.lean + rad(variant) }, bounds, abilities.Flexibility, abilities.jointFlexibility));
          if (variant) tryPose(boundedPose({ ...preferred, pelvis, pitch: preferred.pitch + rad(variant) }, bounds, abilities.Flexibility, abilities.jointFlexibility));
        }
      }
    }
    if (best && (candidates > 100 || variant !== 0)) break;
  }
  return best ? finish(best.pose, { ...best.check, collision: collision ?? best.check.collision, corrected: !!collision || best.check.corrected }) : finish(current, { ...initial, obstacleId: obstruction, goalLimit, collision },
    pathBlocked ? 'motion-boundary' : obstruction ? 'hold-obstacle' : heldBack ? 'fixed-contact'
      : fixedFeasible ? 'target-reach' : (initial.reason ?? 'fixed-contact'));
}

/** Re-solve both fixed contacts and moving endpoints over the current fixed step. */
export function solvePoseTick(input: TickRequest): PoseResult {
  const started = performance.now();
  const { current, previous, body, abilities, anchors, bounds } = input;
  const next = boundedPose(preferPose(input.requested, input.preference), bounds, abilities.Flexibility, abilities.jointFlexibility);
  let candidates = 0;
  let reason: PoseFailure = 'motion-boundary';
  let obstacleId: string | undefined;
  let goalLimit: PoseCheck['goalLimit'];
  let collision: BodyCollision | undefined;
  let boundary: PoseResult['boundary'];
  const finish = (pose: Pose, check: PoseCheck, failure = check.reason): PoseResult =>
    ({ ...check, feasible: failure === null, reason: failure, pose, displacement: distance(pose.pelvis, current.pelvis), candidates,
      exhausted: failure !== null && candidates >= (input.candidateLimit ?? stage.tickCandidates), milliseconds: performance.now() - started });
  const fallback = checkPose({ ...input, goals: {} }, current);
  if (!poseParametersFinite(input.requested)
    || Object.values(input.goals).some((target) => !finitePoint(target))) return finish(current, fallback, 'invalid-input');
  const travel = distance(next.pelvis, current.pelvis);
  const angle = poseAngleDelta(next, current);
  const limitedStep = blendPose(current, next, Math.min(1, stage.maxPelvisStep / travel, rad(stage.maxAngleStep) / angle));
  const requested = input.manual ? limitedStep : limitPose(current, limitedStep, body, abilities, anchors, bounds, input.panels).pose;
  const rough = checkPose(input, requested);
  collision = !rough.feasible ? rough.collision : undefined;
  const variants = [requested, ...(collision ? collisionCorrections(requested, collision, .043).map((pose) => {
    const delta = Math.abs((pose.headPitch ?? 0) - (current.headPitch ?? 0));
    return boundedPose({ ...pose, headPitch: mix(current.headPitch ?? 0, pose.headPitch ?? 0, Math.min(1, rad(stage.maxAngleStep) / delta)) }, bounds, abilities.Flexibility, abilities.jointFlexibility);
  }) : []), current, blendPose(current, requested, .5),
    ...dirs.flatMap((dir) => offsets(stage.tickDepth).map((dz) => boundedPose({ ...requested, pelvis: add(requested.pelvis, add(scale(dir, stage.tickRadius), v(0, 0, dz))) }, bounds, abilities.Flexibility, abilities.jointFlexibility)))];
  for (const candidate of variants) {
    if (candidates >= (input.candidateLimit ?? stage.tickCandidates)) break;
    candidates++;
    if (distance(candidate.pelvis, current.pelvis) > stage.maxPelvisStep + stage.contactTolerance || !input.manual && limitPose(current, candidate, body, abilities, anchors, bounds, input.panels).limited) {
      input.onReject?.('motion-boundary');
      continue;
    }
    let last = previous;
    let accepted: PoseCheck | undefined;
    for (let i = 1; i <= stage.pathSubdivisions; i++) {
      const progress = i / stage.pathSubdivisions;
      const goals: Targets = {};
      for (const id of LIMBS) if (input.goals[id]) goals[id] = blend(previous.limbs[id].end, input.goals[id]!, progress);
      const preference = input.manual && input.preference?.poles ? { ...input.preference,
        terminalHints: Object.fromEntries(LIMBS.flatMap((id) => {
          const target = input.preference!.terminalHints?.[id];
          return target === undefined ? [] : [[id, mix(previous.limbs[id].terminalAngle, target, progress)]];
        })),
        poles: Object.fromEntries(LIMBS.flatMap((id) => {
          const pole = input.preference!.poles![id];
          return pole && input.preference?.poleWeights?.[id] === 1
            ? [[id, unit(blend(limbPole(previous.limbs[id]), pole, progress), pole)]] : pole ? [[id, pole]] : [];
        })) } : input.preference;
      const check = checkPose({ ...input, goals, previous: last, preference }, blendPose(current, candidate, progress));
      if (!check.feasible) {
        reason = check.reason!; obstacleId = check.obstacleId; goalLimit = check.goalLimit; collision ??= check.collision;
        input.onReject?.(reason, check.collision);
        break;
      }
      const constrained = LIMBS.find((id) => input.manual && angleBetween(sub(check.rig.limbs[id].joint, check.rig.limbs[id].root),
        sub(last.limbs[id].joint, last.limbs[id].root)) > rad(14)
        || distance(check.rig.limbs[id].joint, last.limbs[id].joint) > stage.maxJointStep / stage.pathSubdivisions
        || distance(check.rig.limbs[id].end, last.limbs[id].end) > stage.maxEndpointStep / stage.pathSubdivisions);
      if (constrained) {
        const a = check.rig.limbs[constrained], b = last.limbs[constrained];
        boundary = { limb: constrained, jointStep: distance(a.joint, b.joint), endStep: distance(a.end, b.end),
          swing: angleBetween(sub(a.joint, a.root), sub(b.joint, b.root)) };
        reason = 'motion-boundary';
        obstacleId = undefined;
        input.onReject?.(reason, undefined, boundary);
        break;
      }
      if (input.manual) {
        const swept = sweepBody(body, last, check.rig, input.panels ?? [], input.volumes);
        if (swept) {
          collision = swept;
          obstacleId = swept.obstacle;
          reason = swept.kind === 'hold' ? 'hold-obstacle' : 'wall-clearance';
          input.onReject?.(reason, swept);
          break;
        }
      }
      accepted = check;
      last = check.rig;
      if (i === stage.pathSubdivisions) return finish(candidate, { ...accepted,
        collision: collision ?? accepted.collision, corrected: !!collision || accepted.corrected });
    }
  }
  return { ...finish(current, { ...fallback, obstacleId, goalLimit, collision }, reason), endpointFeasible: rough.feasible, boundary };
}

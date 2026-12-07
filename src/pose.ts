import { POSE, RIG, WORLD } from './config.ts';
import { add, blend, clamp, distance, finitePoint, length, mix, rad, scale, sub, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { LIMBS } from './model.ts';
import type { Abilities, Body, LimbMap, Pose, RouteData } from './model.ts';
import { chainFor, frame, solveLimb } from './rig.ts';
import { tracePanels } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { torsoJointRanges } from './joint-ranges.ts';
import { growthFraction, performanceRating } from './growth.ts';

export type Targets = Partial<LimbMap<Vec3>>;
export const manualJointRange = (flexibility: number): number => rad(23 + (clamp(flexibility, 0, 100) - 60) * .15 + 21 * growthFraction(flexibility, 'Flexibility'));
export const manualBodyRange = (flexibility: number): number => rad(32 + (clamp(flexibility, 0, 100) - 60) * .16 + 29.6 * growthFraction(flexibility, 'Flexibility'));

const feet = ['leftFoot', 'rightFoot'] as const;
export const poseParametersFinite = (pose: Pose): boolean => finitePoint(pose.pelvis)
  && Number.isFinite(pose.lean) && Number.isFinite(pose.pitch) && Number.isFinite(pose.headPitch ?? 0)
  && Number.isFinite(pose.turn ?? 0) && Number.isFinite(pose.torsoTurn ?? 0)
  && (!pose.wallRotation || finitePoint(pose.wallRotation))
  && LIMBS.every((id) => Number.isFinite(pose.jointTurn?.[id] ?? 0))
  && Number.isFinite(pose.kneeBias?.leftFoot ?? 0) && Number.isFinite(pose.kneeBias?.rightFoot ?? 0);

export const poseAngleDelta = (a: Pose, b: Pose): number => Math.max(Math.abs(a.lean - b.lean), Math.abs(a.pitch - b.pitch),
  Math.abs((a.headPitch ?? 0) - (b.headPitch ?? 0)), Math.abs((a.turn ?? 0) - (b.turn ?? 0)),
  Math.abs((a.torsoTurn ?? 0) - (b.torsoTurn ?? 0)),
  Math.abs((a.turn ?? 0) + (a.torsoTurn ?? 0) - (b.turn ?? 0) - (b.torsoTurn ?? 0)),
  length(sub(a.wallRotation ?? v(), b.wallRotation ?? v())),
  ...LIMBS.map((id) => Math.abs((a.jointTurn?.[id] ?? 0) - (b.jointTurn?.[id] ?? 0))),
  Math.abs((a.kneeBias?.leftFoot ?? 0) - (b.kneeBias?.leftFoot ?? 0)) * rad(75),
  Math.abs((a.kneeBias?.rightFoot ?? 0) - (b.kneeBias?.rightFoot ?? 0)) * rad(75));

export const blendPose = (a: Pose, b: Pose, t: number): Pose => ({ pelvis: blend(a.pelvis, b.pelvis, t),
  lean: mix(a.lean, b.lean, t), pitch: mix(a.pitch, b.pitch, t),
  ...(a.wallRotation || b.wallRotation ? { wallRotation: blend(a.wallRotation ?? v(), b.wallRotation ?? v(), t) } : {}),
  ...(a.jointTurn || b.jointTurn ? { jointTurn: Object.fromEntries(LIMBS.filter((id) => a.jointTurn?.[id] !== undefined || b.jointTurn?.[id] !== undefined)
    .map((id) => [id, mix(a.jointTurn?.[id] ?? 0, b.jointTurn?.[id] ?? 0, t)])) } : {}),
  ...(a.headPitch !== undefined || b.headPitch !== undefined ? { headPitch: mix(a.headPitch ?? 0, b.headPitch ?? 0, t) } : {}),
  ...(a.turn !== undefined || b.turn !== undefined ? { turn: mix(a.turn ?? 0, b.turn ?? 0, t) } : {}),
  ...(a.torsoTurn !== undefined || b.torsoTurn !== undefined ? { torsoTurn: mix(a.torsoTurn ?? 0, b.torsoTurn ?? 0, t) } : {}),
  ...(a.kneeBias || b.kneeBias ? { kneeBias: Object.fromEntries(feet.flatMap((id) => a.kneeBias?.[id] !== undefined || b.kneeBias?.[id] !== undefined
    ? [[id, mix(a.kneeBias?.[id] ?? 0, b.kneeBias?.[id] ?? 0, t)]] : [])) } : {}) });

export function boundedPose(pose: Pose, bounds: RouteData['bounds'] = WORLD, flexibility = 60, perLimb?: Partial<LimbMap<number>>): Pose {
  const ranges = torsoJointRanges(flexibility, bounds.maxZ !== undefined);
  const torsoRange = pose.torsoTurn === undefined ? 0 : rad(24 + 22 * growthFraction(flexibility, 'Flexibility'));
  const kneeRange = pose.kneeBias ? Math.min(1, .52 + .004 * performanceRating(flexibility, 'Flexibility')) : 0;
  const wallAngle = pose.wallRotation ? length(pose.wallRotation) : 0;
  const wallRange = manualBodyRange(flexibility);
  return {
    ...(pose.wallRotation ? { wallRotation: scale(pose.wallRotation, wallAngle > wallRange ? wallRange / wallAngle : 1) } : {}),
    ...(pose.jointTurn ? { jointTurn: Object.fromEntries(LIMBS.filter((id) => pose.jointTurn?.[id] !== undefined)
      .map((id) => {
        const limit = manualJointRange(perLimb?.[id] ?? flexibility);
        return [id, clamp(pose.jointTurn![id]!, -limit, limit)];
      })) } : {}),
    pelvis: v(clamp(pose.pelvis.x, bounds.minX + 0.06, bounds.maxX - 0.06), clamp(pose.pelvis.y, bounds.minY + 0.28, bounds.maxY - 0.18),
      clamp(pose.pelvis.z, bounds.minZ ?? POSE.minDepth, bounds.maxZ ?? POSE.maxDepth)),
    lean: clamp(pose.lean, -ranges.lean, ranges.lean),
    pitch: clamp(pose.pitch, ranges.pitchMin, ranges.pitchMax),
    ...(pose.headPitch !== undefined ? { headPitch: clamp(pose.headPitch, -ranges.neck, ranges.neck) } : {}),
    ...(pose.turn !== undefined ? { turn: clamp(pose.turn, -ranges.turn, ranges.turn) } : {}),
    ...(pose.torsoTurn !== undefined ? { torsoTurn: clamp(pose.torsoTurn, -torsoRange, torsoRange) } : {}),
    ...(pose.kneeBias ? { kneeBias: Object.fromEntries(feet.flatMap((id) => pose.kneeBias?.[id] !== undefined
      ? [[id, clamp(pose.kneeBias[id], 0, kneeRange)]] : [])) } : {}),
  };
}

export function legalPose(pose: Pose, body: Body, abilities: Abilities, targets: Targets, panels: readonly SegmentFrame[] = []): boolean {
  if (!poseParametersFinite(pose)) return false;
  const bodyFrame = frame(pose, body);
  if (panels.length) {
    const { pelvis, chest, head, size } = bodyFrame;
    if (tracePanels(panels, pelvis, chest, RIG.bodyThickness * size) || tracePanels(panels, chest, head, RIG.bodyThickness * size)) return false;
  } else if (Math.min(bodyFrame.pelvis.z, bodyFrame.chest.z, bodyFrame.head.z) < RIG.bodyThickness * bodyFrame.size) return false;
  return LIMBS.every((id) => {
    const target = targets[id];
    return target === undefined || solveLimb(chainFor(body, abilities, pose, id, bodyFrame), target, undefined, panels).valid;
  });
}

export function limitPose(from: Pose, to: Pose, body: Body, abilities: Abilities, targets: Targets, bounds?: RouteData['bounds'],
  panels?: readonly SegmentFrame[]): { pose: Pose; limited: boolean } {
  if (!poseParametersFinite(to)) return { pose: from, limited: true };
  const target = boundedPose(to, bounds, abilities.Flexibility, abilities.jointFlexibility);
  const slices = Math.max(1, Math.ceil(distance(from.pelvis, target.pelvis) / POSE.pathSpaceStep), Math.ceil(poseAngleDelta(from, target) / rad(3)));
  for (let i = 1; i <= slices; i++) {
    if (legalPose(blendPose(from, target, i / slices), body, abilities, targets, panels)) continue;
    let lo = (i - 1) / slices;
    let hi = i / slices;
    for (let step = 0; step < 11; step++) {
      const mid = (lo + hi) / 2;
      if (legalPose(blendPose(from, target, mid), body, abilities, targets, panels)) lo = mid;
      else hi = mid;
    }
    return { pose: blendPose(from, target, lo), limited: true };
  }
  const limited = distance(target.pelvis, to.pelvis) > POSE.positionTolerance || poseAngleDelta(target, to) > 1e-8;
  return { pose: target, limited };
}

export function searchPose(from: Pose, body: Body, abilities: Abilities, anchors: Targets, goal: Targets, movement: Vec3, depth: number): Pose | null {
  const preferred = boundedPose({
    ...from,
    pelvis: add(from.pelvis, v(movement.x * POSE.bodyFollow, movement.y * POSE.bodyFollow, clamp(depth - from.pelvis.z, -POSE.searchDepth, POSE.searchDepth))),
    lean: from.lean - movement.x * POSE.leanFollow, pitch: from.pitch + movement.y * POSE.pitchFollow,
  }, undefined, abilities.Flexibility);
  const all = { ...anchors, ...goal };
  if (legalPose(preferred, body, abilities, all) && !limitPose(from, preferred, body, abilities, anchors).limited) return preferred;
  const leanDeltas = [0, rad(-9), rad(9), rad(-17), rad(17)];
  const directions = [v(1, 0), v(-1, 0), v(0, 1), v(0, -1), v(0.7, 0.7), v(-0.7, 0.7), v(0.7, -0.7), v(-0.7, -0.7)];
  for (const radius of [0, ...POSE.searchStep]) {
    let best: Pose | null = null;
    let bestCost = Infinity;
    for (const direction of radius === 0 ? [v()] : directions) {
      for (const z of [0, -0.65 * radius, 0.65 * radius]) {
        for (const lean of leanDeltas) {
          const candidate = boundedPose({ ...preferred, pelvis: add(preferred.pelvis, add(scale(direction, radius), v(0, 0, z))), lean: preferred.lean + lean },
            undefined, abilities.Flexibility);
          const cost = distance(candidate.pelvis, preferred.pelvis) + Math.abs(candidate.lean - from.lean) * POSE.leanCost + Math.abs(candidate.pelvis.z - depth) * POSE.depthCost;
          if (cost >= bestCost || !legalPose(candidate, body, abilities, all) || limitPose(from, candidate, body, abilities, anchors).limited) continue;
          best = candidate;
          bestCost = cost;
        }
      }
    }
    if (best) return best;
  }
  return legalPose(from, body, abilities, all) ? from : null;
}

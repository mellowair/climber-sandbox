import { DEFAULT_BODY, MASS, RIG } from './config.ts';
import { add, angleBetween, clamp, dot, length, rad, rotateZ, scale, sub, unit, v } from './math.ts';
import { bodyMass } from './center-of-mass.ts';
import type { MassPoint, MassProfile } from './center-of-mass.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS, side } from './model.ts';
import type { Abilities, Body, Limb, LimbMap, Pose } from './model.ts';
import { nearestPanel, tracePanels } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';

export type Chain = {
  anchor: Vec3; lengths: readonly [number, number, number]; bend: Vec3; rest: Vec3;
  minFlex: number; maxFlex: number; baseLimit: number;
};
export type LimbSolution = {
  root: Vec3; joint: Vec3; wrist: Vec3; end: Vec3; reach: number; flex: number; baseAngle: number;
  valid: boolean; error: number; minReach: number; maxReach: number;
};
export type Bone = { parent: string | null; start: Vec3; end: Vec3; imageAnchor: Vec3 };
export type Skeleton = {
  pelvis: Vec3; chest: Vec3; head: Vec3; centerOfMass: Vec3; limbs: LimbMap<LimbSolution>; bones: Record<string, Bone>;
  massPoints: MassPoint[]; limbCenters: LimbMap<Vec3>;
};

type Frame = { pelvis: Vec3; chest: Vec3; head: Vec3; up: Vec3; right: Vec3; size: number };

export function frame(pose: Pose, body: Body): Frame {
  const size = body.heightCm / DEFAULT_BODY.heightCm;
  const yaw = pose.turn ?? 0;
  const transform = (axis: Vec3) => {
    const p = rotateZ(axis, pose.lean), c = Math.cos(yaw), s = Math.sin(yaw);
    return v(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
  };
  const up = transform(v(0, Math.cos(pose.pitch), Math.sin(pose.pitch)));
  const right = transform(v(1, 0, 0));
  const chest = add(pose.pelvis, scale(up, RIG.torso * size));
  const headPitch = pose.pitch + (pose.headPitch ?? 0);
  const neck = transform(v(0, Math.cos(headPitch), Math.sin(headPitch)));
  return { pelvis: pose.pelvis, chest, head: add(chest, scale(neck, RIG.neck * size)), up, right, size };
}

export function chainFor(body: Body, abilities: Abilities, pose: Pose, id: Limb, bodyFrame = frame(pose, body)): Chain {
  const hand = isHand(id);
  const sign = side(id);
  const { right, up, size } = bodyFrame;
  const spread = (hand ? body.shoulderWidthCm : body.hipWidthCm) / 200;
  const anchor = add(hand ? bodyFrame.chest : bodyFrame.pelvis, scale(right, sign * spread));
  const spanChange = ((body.armSpanCm - body.shoulderWidthCm) - (DEFAULT_BODY.armSpanCm - DEFAULT_BODY.shoulderWidthCm) * size) / 200;
  const legChange = (body.legLengthCm - DEFAULT_BODY.legLengthCm * size) / 100;
  const adjustment = hand ? spanChange : legChange;
  const palmScale = .72 * body.handLengthCm / DEFAULT_BODY.handLengthCm + .28 * body.fingerLengthCm / DEFAULT_BODY.fingerLengthCm;
  const lengths: [number, number, number] = [
    Math.max(.08, (hand ? body.upperArmCm : body.thighCm) / 100 + adjustment * .52),
    Math.max(.08, (hand ? body.forearmCm : body.shinCm) / 100 + adjustment * .48),
    hand ? RIG.palm * palmScale : RIG.foot * body.footLengthCm / DEFAULT_BODY.footLengthCm,
  ];
  const flexibility = 1 + (abilities.Flexibility - RIG.flexibilityNeutral) * RIG.flexibilityRange / 40;
  const minFlex = rad(hand ? body.elbowMinDeg : body.kneeMinDeg);
  const maxFlex = Math.max(minFlex + rad(1), rad(clamp(hand ? body.elbowMaxDeg : body.kneeMaxDeg, 35, 172) * flexibility));
  const outward = scale(right, sign);
  return {
    anchor, lengths,
    bend: add(scale(outward, hand ? 0.94 : 0.79), add(scale(up, hand ? -0.17 : 0.22), v(0, 0, hand ? 0.44 : 0.66))),
    rest: unit(add(scale(outward, 0.56), scale(up, hand ? 0.83 : -0.83))),
    minFlex, maxFlex: Math.min(rad(175), maxFlex), baseLimit: Math.min(rad(178), rad(hand ? body.shoulderRangeDeg : body.hipRangeDeg) * flexibility),
  };
}

function perpendicular(axis: Vec3, guide: Vec3): Vec3 {
  const projection = sub(guide, scale(axis, dot(guide, axis)));
  if (length(projection) > 1e-7) return unit(projection);
  const other = Math.abs(axis.z) < 0.9 ? v(0, 0, 1) : v(0, 1, 0);
  return unit(sub(other, scale(axis, dot(other, axis))));
}

export function solveLimb(chain: Chain, requested: Vec3, fromBend?: Vec3, panels: readonly SegmentFrame[] = [],
  penalty?: (limb: LimbSolution) => number): LimbSolution {
  const [first, second, tip] = chain.lengths;
  const distal = second + tip;
  const reachAt = (angle: number) => Math.sqrt(first * first + distal * distal + 2 * first * distal * Math.cos(angle));
  const minReach = reachAt(chain.maxFlex);
  const maxReach = reachAt(chain.minFlex);
  const offset = sub(requested, chain.anchor);
  const unreachableNumber = !Number.isFinite(length(offset)) || length(offset) > Number.MAX_SAFE_INTEGER;
  const delta = unreachableNumber ? scale(chain.rest, maxReach) : offset;
  const requestedReach = length(delta);
  const reach = clamp(requestedReach, minReach, maxReach);
  const axis = unit(delta, chain.rest);
  const angle = Math.acos(clamp((reach * reach + first * first - distal * distal) / (2 * reach * first), -1, 1));
  const reachEnd = add(chain.anchor, scale(axis, reach));
  const preferred = perpendicular(axis, chain.bend);
  const outward = nearestPanel(panels, chain.anchor)?.normal ?? v(0, 0, 1);
  const wallClear = perpendicular(axis, outward);
  const extra = penalty ? [unit(add(preferred, scale(wallClear, 2.5))), unit(add(scale(preferred, 2.5), wallClear)),
    unit(sub(scale(preferred, 2), wallClear))] : [];
  const guides = [preferred, unit(add(preferred, wallClear)), wallClear, ...extra].filter((guide) => dot(guide, preferred) >= -0.001);
  let result: LimbSolution | null = null;
  let resultCost = Infinity;
  for (const bend of guides) {
    const firstAxis = add(scale(axis, Math.cos(angle)), scale(bend, Math.sin(angle)));
    const baseAngle = angleBetween(firstAxis, chain.rest);
    const legalBase = Math.min(baseAngle, chain.baseLimit);
    const clampedAxis = baseAngle > chain.baseLimit
      ? add(scale(chain.rest, Math.cos(legalBase)), scale(perpendicular(chain.rest, firstAxis), Math.sin(legalBase))) : firstAxis;
    const joint = add(chain.anchor, scale(clampedAxis, first));
    const distalAxis = unit(sub(reachEnd, add(chain.anchor, scale(firstAxis, first))));
    const flex = angleBetween(firstAxis, distalAxis);
    const plane = perpendicular(clampedAxis, distalAxis);
    const lowerAxis = baseAngle > chain.baseLimit
      ? add(scale(clampedAxis, Math.cos(flex)), scale(plane, Math.sin(flex))) : distalAxis;
    const wrist = add(joint, scale(lowerAxis, second));
    const end = add(wrist, scale(lowerAxis, tip));
    const error = unreachableNumber ? Number.MAX_VALUE : length(sub(end, requested));
    const clearance = panels.length
      ? (tracePanels(panels, chain.anchor, joint) || tracePanels(panels, joint, wrist) || tracePanels(panels, wrist, end) ? .1 : 0)
      : Math.max(0, -Math.min(joint.z, wrist.z, end.z));
    const valid = clearance < RIG.reachTolerance && error < RIG.reachTolerance && baseAngle <= chain.baseLimit + 1e-8;
    const continuity = fromBend ? angleBetween(sub(joint, chain.anchor), fromBend) : 0;
    const candidate = { root: chain.anchor, joint, wrist, end, reach: reach / (first + distal), flex, baseAngle: legalBase, valid, error, minReach, maxReach };
    const cost = (valid ? penalty?.(candidate) ?? 0 : 100 + Math.min(error, 100) * 120 + clearance * 120) + continuity * 0.75 + (1 - dot(bend, preferred)) * 0.2;
    if (cost < resultCost) {
      result = candidate;
      resultCost = cost;
    }
  }
  if (panels.length || Math.min(result!.joint.z, result!.wrist.z, result!.end.z) >= 0) return result!;
  // A free target can be invalid after clamping. Hold the nearest safe neutral
  // bend in that case, preserving lengths and reporting the failed target.
  const safeAxis = unit(add(chain.rest, v(0, 0, 0.18)));
  const safeBend = perpendicular(safeAxis, v(0, 0, 1));
  const flex = chain.minFlex + (chain.maxFlex - chain.minFlex) * 0.38;
  const lower = add(scale(safeAxis, Math.cos(flex)), scale(safeBend, Math.sin(flex)));
  const joint = add(chain.anchor, scale(safeAxis, first));
  const wrist = add(joint, scale(lower, second));
  const end = add(wrist, scale(lower, tip));
  return { root: chain.anchor, joint, wrist, end, reach: length(sub(end, chain.anchor)) / (first + distal),
    flex, baseAngle: angleBetween(safeAxis, chain.rest), valid: false,
    error: unreachableNumber ? Number.MAX_VALUE : length(sub(end, requested)), minReach, maxReach };
}

export function solveSkeleton(body: Body, abilities: Abilities, pose: Pose, targets: LimbMap<Vec3>, previous?: Skeleton, mass: MassProfile = MASS,
  panels: readonly SegmentFrame[] = [], overrides: Partial<LimbMap<LimbSolution>> = {}): Skeleton {
  const current = frame(pose, body);
  const { pelvis, chest, head } = current;
  const limbs = limbMap((id) => {
    const old = previous?.limbs[id];
    return overrides[id] ?? solveLimb(chainFor(body, abilities, pose, id, current), targets[id], old ? sub(old.joint, old.root) : undefined, panels);
  });
  const bones: Record<string, Bone> = {};
  const bone = (name: string, parent: string | null, start: Vec3, end: Vec3) => { bones[name] = { parent, start, end, imageAnchor: v() }; };
  bone('pelvis', null, pelvis, pelvis);
  bone('torso', 'pelvis', pelvis, chest);
  bone('head', 'torso', chest, head);
  for (const id of LIMBS) {
    const { root, joint, wrist, end } = limbs[id];
    bone(`${id}Upper`, isHand(id) ? 'torso' : 'pelvis', root, joint);
    bone(`${id}Lower`, `${id}Upper`, joint, wrist);
    bone(`${id}End`, `${id}Lower`, wrist, end);
  }
  return { pelvis, chest, head, limbs, bones, ...bodyMass(bones, mass) };
}

import { DEFAULT_BODY, MASS, POSE_STAGE, RIG } from './config.ts';
import { add, angleBetween, clamp, cross, dot, ease, length, rad, rotateAround, rotateZ, scale, sub, unit, v } from './math.ts';
import { bodyMass } from './center-of-mass.ts';
import type { MassPoint, MassProfile } from './center-of-mass.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS, side } from './model.ts';
import type { Abilities, Body, Limb, LimbMap, Pose } from './model.ts';
import { nearestPanel, tracePanels } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { limbJointRanges } from './joint-ranges.ts';
import { growthFraction, performanceRating } from './growth.ts';

export type Chain = {
  anchor: Vec3; lengths: readonly [number, number, number]; bend: Vec3; rest: Vec3;
  minFlex: number; maxFlex: number; baseLimit: number;
  terminalRange: { min: number; max: number }; useTerminalBend: boolean; terminalHint?: number; followBend?: boolean; fixedEnd?: boolean;
  kneeForward?: Vec3; kneeUp?: Vec3;
  foldLimit?: number;
  explicitPole?: { direction: Vec3; weight: number };
  kneeIntent?: { direction: Vec3; amount: number };
};
export type LimbSolution = {
  root: Vec3; joint: Vec3; wrist: Vec3; end: Vec3; reach: number; flex: number; baseAngle: number;
  terminalAngle: number; valid: boolean; error: number; minReach: number; maxReach: number;
  forwardKnee?: true;
};
export type Bone = { parent: string | null; start: Vec3; end: Vec3; imageAnchor: Vec3 };
export type Skeleton = {
  pelvis: Vec3; chest: Vec3; head: Vec3; centerOfMass: Vec3; limbs: LimbMap<LimbSolution>; bones: Record<string, Bone>;
  massPoints: MassPoint[]; limbCenters: LimbMap<Vec3>;
};

type Frame = { pelvis: Vec3; chest: Vec3; head: Vec3; up: Vec3; right: Vec3; hipRight: Vec3; size: number };

export function frame(pose: Pose, body: Body): Frame {
  const size = body.heightCm / DEFAULT_BODY.heightCm;
  const yaw = pose.turn ?? 0;
  const manualAngle = pose.wallRotation ? length(pose.wallRotation) : 0;
  const manualAxis = unit(pose.wallRotation ?? v());
  const transform = (axis: Vec3) => {
    const p = rotateZ(axis, pose.lean), c = Math.cos(yaw), s = Math.sin(yaw);
    const facing = v(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
    return manualAngle ? rotateAround(facing, manualAxis, manualAngle) : facing;
  };
  const up = transform(v(0, Math.cos(pose.pitch), Math.sin(pose.pitch)));
  const hipRight = transform(v(1, 0, 0));
  const ribTurn = pose.torsoTurn ?? 0;
  const twist = (axis: Vec3) => {
    const upComponent = scale(up, dot(axis, up));
    return add(upComponent, add(scale(sub(axis, upComponent), Math.cos(ribTurn)), scale(cross(up, axis), Math.sin(ribTurn))));
  };
  const chest = add(pose.pelvis, scale(up, RIG.torso * size));
  const headPitch = pose.pitch + (pose.headPitch ?? 0);
  const neck = transform(v(0, Math.cos(headPitch), Math.sin(headPitch)));
  return { pelvis: pose.pelvis, chest, head: add(chest, scale(ribTurn ? twist(neck) : neck, RIG.neck * size)),
    up, right: ribTurn ? twist(hipRight) : hipRight, hipRight, size };
}

export function chainFor(body: Body, abilities: Abilities, pose: Pose, id: Limb, bodyFrame = frame(pose, body)): Chain {
  const hand = isHand(id);
  const sign = side(id);
  const { up, size } = bodyFrame;
  const right = hand ? bodyFrame.right : bodyFrame.hipRight;
  const spread = (hand ? body.shoulderWidthCm : body.hipWidthCm) / 200;
  const offset = scale(right, sign * spread);
  const jointTurn = pose.jointTurn?.[id] ?? 0;
  const anchor = add(hand ? bodyFrame.chest : bodyFrame.pelvis, jointTurn ? rotateAround(offset, up, jointTurn * .26) : offset);
  const spanChange = ((body.armSpanCm - body.shoulderWidthCm) - (DEFAULT_BODY.armSpanCm - DEFAULT_BODY.shoulderWidthCm) * size) / 200;
  const legChange = (body.legLengthCm - DEFAULT_BODY.legLengthCm * size) / 100;
  const adjustment = hand ? spanChange : legChange;
  const palmScale = .72 * body.handLengthCm / DEFAULT_BODY.handLengthCm + .28 * body.fingerLengthCm / DEFAULT_BODY.fingerLengthCm;
  const lengths: [number, number, number] = [
    Math.max(.08, (hand ? body.upperArmCm : body.thighCm) / 100 + adjustment * .52),
    Math.max(.08, (hand ? body.forearmCm : body.shinCm) / 100 + adjustment * .48),
    hand ? RIG.palm * palmScale : RIG.foot * body.footLengthCm / DEFAULT_BODY.footLengthCm,
  ];
  const flexibility = abilities.jointFlexibility?.[id] ?? abilities.Flexibility;
  const limits = limbJointRanges(body, flexibility);
  const hinge = hand ? limits.elbow : limits.knee;
  const outward = scale(right, sign);
  const hipFront = unit(cross(up, bodyFrame.hipRight), v(0, 0, -1));
  const front = jointTurn ? rotateAround(hipFront, up, jointTurn * .58) : hipFront;
  const knee = hand ? 0 : pose.kneeBias?.[id] ?? 0;
  const rest = unit(add(scale(outward, 0.56), scale(up, hand ? 0.83 : -0.83)));
  return {
    anchor, lengths,
    bend: add(scale(outward, hand ? .94 : .79), add(scale(up, hand ? -.17 : .22), v(0, 0, hand ? .44 : .66))),
    rest: jointTurn ? rotateAround(rest, up, jointTurn) : rest,
    minFlex: hinge.min, maxFlex: hinge.max, baseLimit: hand ? limits.shoulder : limits.hip,
    terminalRange: hand ? limits.wrist : limits.ankle, useTerminalBend: flexibility > 100,
    ...(!hand ? { kneeForward: add(front, scale(outward, .18)), kneeUp: up,
      foldLimit: .65 + .0025 * (performanceRating(flexibility, 'Flexibility') - 60)
        + .0009 * (performanceRating(abilities.Coordination, 'Coordination') - 60) + .32 * growthFraction(flexibility, 'Flexibility') } : {}),
    ...(knee > 0 ? { kneeIntent: { direction: add(scale(outward, -.68), v(0, -.91, .29)), amount: knee } } : {}),
  };
}

function perpendicular(axis: Vec3, guide: Vec3): Vec3 {
  const projection = sub(guide, scale(axis, dot(guide, axis)));
  if (length(projection) > 1e-7) return unit(projection);
  const other = Math.abs(axis.z) < 0.9 ? v(0, 0, 1) : v(0, 1, 0);
  return unit(sub(other, scale(axis, dot(other, axis))));
}

export function solveLimb(chain: Chain, requested: Vec3, fromBend?: Vec3, panels: readonly SegmentFrame[] = [],
  penalty?: (limb: LimbSolution) => number, preferForward?: boolean): LimbSolution {
  if (chain.terminalHint !== undefined) {
    const placed = solveAtTerminalAngle(chain, requested, clamp(chain.terminalHint, chain.terminalRange.min, chain.terminalRange.max),
      fromBend, panels, penalty, preferForward);
    if (placed.valid && (!penalty || penalty(placed) === 0)) return placed;
  }
  const straight = solveAtTerminalAngle(chain, requested, 0, fromBend, panels, penalty, preferForward);
  if (!chain.useTerminalBend || straight.valid && (!penalty || penalty(straight) === 0)) return straight;
  let best = straight;
  let cost = straight.valid ? penalty?.(straight) ?? 0 : Infinity;
  for (const fraction of [.38, .72, 1]) {
    for (const limit of [chain.terminalRange.min, chain.terminalRange.max]) {
      const terminal = limit * fraction;
      const solution = solveAtTerminalAngle(chain, requested, terminal, fromBend, panels, penalty, preferForward);
      if (!solution.valid) continue;
      const next = (penalty?.(solution) ?? 0) + Math.abs(terminal) * .12;
      if (next < cost) {
        best = solution;
        cost = next;
      }
    }
    if (cost < .25) break;
  }
  return best;
}

function solveAtTerminalAngle(chain: Chain, requested: Vec3, terminalAngle: number, fromBend: Vec3 | undefined,
  panels: readonly SegmentFrame[], penalty?: (limb: LimbSolution) => number, preferForward?: boolean): LimbSolution {
  const [first, second, tip] = chain.lengths;
  const horizontal = second + tip * Math.cos(terminalAngle);
  const vertical = tip * Math.sin(terminalAngle);
  const distal = Math.hypot(horizontal, vertical);
  const beta = Math.atan2(vertical, horizontal);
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
  const bendAxis = unit(chain.bend);
  const ambiguous = Math.abs(dot(axis, bendAxis)) > .975;
  const previousPole = fromBend && sub(fromBend, scale(axis, dot(fromBend, axis)));
  let preferred = ambiguous && previousPole && length(previousPole) > .012
    ? unit(previousPole) : perpendicular(axis, chain.bend);
  if (chain.kneeIntent) {
    const { amount, direction } = chain.kneeIntent;
    const tangent = sub(direction, scale(axis, dot(axis, direction)));
    const weight = clamp(length(tangent) / .20, 0, 1);
    if (weight > 0) {
      const across = cross(axis, preferred);
      const desired = unit(tangent);
      const cosine = dot(preferred, desired), sine = dot(across, desired);
      // Avoid an ambiguous 180-degree knee pole when the intended bend points straight back.
      const nearOpposite = cosine < -.92 ? clamp(Math.abs(sine) / .39, 0, 1) : 1;
      const angle = clamp(Math.atan2(sine, cosine), -rad(78), rad(78)) * amount * weight * nearOpposite;
      preferred = add(scale(preferred, Math.cos(angle)), scale(across, Math.sin(angle)));
    }
  }
  const manual = chain.explicitPole;
  if (manual) {
    const hint = sub(manual.direction, scale(axis, dot(axis, manual.direction)));
    if (Math.sin(angle) * first < .014 && previousPole && length(previousPole) > 1e-7) preferred = unit(previousPole);
    else if (length(hint) > 1e-5) {
      const amount = manual.weight;
      preferred = unit(add(scale(preferred, 1 - amount), scale(unit(hint), amount)), preferred);
    }
  }
  const outward = nearestPanel(panels, chain.anchor)?.normal ?? v(0, 0, 1);
  const wallClear = perpendicular(axis, outward);
  const extra = penalty ? [unit(add(preferred, scale(wallClear, 2.5))), unit(add(scale(preferred, 2.5), wallClear)),
    unit(sub(scale(preferred, 2), wallClear))] : [];
  const guides = [preferred, unit(add(preferred, wallClear)), wallClear, ...extra].filter((guide) => dot(guide, preferred) >= -.001);
  const priorKnee = previousPole && length(previousPole) > .012 ? unit(previousPole) : undefined;
  const detourGuides = penalty && chain.followBend && !chain.kneeForward
    ? [-12, 12, -24, 24, -42, 42, -66, 66].map((angle) => rotateAround(priorKnee ?? preferred, axis, rad(angle))) : [];
  guides.push(...detourGuides);
  const continuousGuides: Vec3[] = [];
  if (chain.followBend && priorKnee) {
    const turn = Math.atan2(dot(axis, cross(priorKnee, preferred)), dot(priorKnee, preferred));
    const cap = Math.min(rad(5), .010 / Math.max(.05, first * Math.sin(angle)));
    continuousGuides.push(rotateAround(priorKnee, axis, clamp(turn, -cap, cap)), priorKnee,
      rotateAround(priorKnee, axis, cap), rotateAround(priorKnee, axis, -cap));
    guides.unshift(...continuousGuides);
  }
  const forwardPole = chain.kneeForward && !chain.kneeIntent && !manual && !chain.followBend ? perpendicular(axis, chain.kneeForward) : undefined;
  const forwardGuides: Vec3[] = [];
  if (forwardPole && chain.kneeUp) {
    const angleInPlane = (a: Vec3, b: Vec3) => Math.atan2(dot(axis, cross(a, b)), dot(a, b));
    const opening = ease(clamp((first * 1.04 + dot(delta, chain.kneeUp)) / (first * .90), 0, 1));
    const openAngle = angleInPlane(forwardPole, preferred) * opening;
    const direction = rotateAround(forwardPole, axis, openAngle);
    const priorAngle = priorKnee ? angleInPlane(forwardPole, priorKnee) : 0;
    const following = priorKnee && preferForward && (Math.abs(priorAngle) <= rad(72)
      || Math.sign(priorAngle) === Math.sign(openAngle) && Math.abs(priorAngle - openAngle) <= rad(44));
    if ((!fromBend || preferForward && !priorKnee) && opening < .25) forwardGuides.push(direction);
    if (priorKnee && following) {
      const step = Math.min(rad(9), POSE_STAGE.maxJointStep / POSE_STAGE.pathSubdivisions * .68 / Math.max(.04, first * Math.sin(angle)));
      const toward = clamp(angleInPlane(priorKnee, direction), -step, step);
      if (Math.abs(toward) > .0001) forwardGuides.push(rotateAround(priorKnee, axis, toward));
      forwardGuides.push(priorKnee, rotateAround(priorKnee, axis, step), rotateAround(priorKnee, axis, -step));
    }
    guides.unshift(...forwardGuides);
  }
  let result: LimbSolution | null = null;
  let resultCost = Infinity;
  for (const bend of guides) {
    if (bend === detourGuides[0] && result?.valid && penalty?.(result) === 0) break;
    const firstAxis = add(scale(axis, Math.cos(angle)), scale(bend, Math.sin(angle)));
    const baseAngle = angleBetween(firstAxis, chain.rest);
    const legalBase = Math.min(baseAngle, chain.baseLimit);
    const clampedAxis = baseAngle > chain.baseLimit
      ? add(scale(chain.rest, Math.cos(legalBase)), scale(perpendicular(chain.rest, firstAxis), Math.sin(legalBase))) : firstAxis;
    const joint = add(chain.anchor, scale(clampedAxis, first));
    const distalAxis = unit(sub(reachEnd, add(chain.anchor, scale(firstAxis, first))));
    const flex = angleBetween(firstAxis, distalAxis);
    const plane = perpendicular(clampedAxis, distalAxis);
    const combined = baseAngle > chain.baseLimit
      ? add(scale(clampedAxis, Math.cos(flex)), scale(plane, Math.sin(flex))) : distalAxis;
    let lowerAxis = combined, tipAxis = combined, actualFlex = flex;
    if (beta !== 0) {
      const towardJoint = perpendicular(combined, clampedAxis);
      lowerAxis = add(scale(combined, Math.cos(beta)), scale(towardJoint, -Math.sin(beta)));
      tipAxis = add(scale(combined, Math.cos(terminalAngle - beta)), scale(towardJoint, Math.sin(terminalAngle - beta)));
      actualFlex = angleBetween(clampedAxis, lowerAxis);
    }
    const wrist = add(joint, scale(lowerAxis, second));
    const end = add(wrist, scale(tipAxis, tip));
    const error = unreachableNumber ? Number.MAX_VALUE : length(sub(end, requested));
    const clearance = panels.length
      ? (tracePanels(panels, chain.anchor, joint) || tracePanels(panels, joint, wrist) || tracePanels(panels, wrist, end) ? .1 : 0)
      : Math.max(0, -Math.min(joint.z, wrist.z, end.z));
    const elevation = chain.kneeUp ? Math.max(0, dot(sub(end, chain.anchor), chain.kneeUp) / (first + second + tip)) : 0;
    const compression = chain.kneeUp ? clamp(dot(clampedAxis, chain.kneeUp), 0, 1) * clamp((actualFlex - rad(65)) / rad(70), 0, 1) : 0;
    const fold = .93 * elevation + .36 * compression;
    const deepFold = elevation > .59 && compression > .27;
    const valid = clearance < RIG.reachTolerance && error < RIG.reachTolerance && baseAngle <= chain.baseLimit + 1e-8
      && (!deepFold || fold <= (chain.foldLimit ?? Infinity) + 1e-8)
      && actualFlex >= chain.minFlex - 1e-8 && actualFlex <= chain.maxFlex + 1e-8;
    const continuity = fromBend ? angleBetween(sub(joint, chain.anchor), fromBend) : 0;
    const candidate = { root: chain.anchor, joint, wrist, end, reach: reach / (first + second + tip), flex: actualFlex,
      terminalAngle, baseAngle: legalBase, valid, error, minReach, maxReach };
    if (forwardGuides.includes(bend)) {
      // A forward knee needs enough room for the bones as well as the leg centerline.
      const room = Math.min(.056, first * .115);
      if (valid && (!penalty || penalty(candidate) === 0)
        && !(panels.length ? tracePanels(panels, chain.anchor, joint, room) : joint.z < room)
        && dot(tipAxis, outward) <= .16) return { ...candidate, forwardKnee: true };
      continue;
    }
    if (chain.fixedEnd && continuousGuides.includes(bend) && valid && (!penalty || penalty(candidate) === 0)) return candidate;
    const cost = (valid ? penalty?.(candidate) ?? 0 : 100 + Math.min(error, 100) * 120 + clearance * 120) + continuity * .75 + (1 - dot(bend, preferred)) * .2;
    if (manual?.weight === 1 && bend === preferred && valid && (!penalty || penalty(candidate) === 0)) return candidate;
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
    flex, terminalAngle: 0, baseAngle: angleBetween(safeAxis, chain.rest), valid: false,
    error: unreachableNumber ? Number.MAX_VALUE : length(sub(end, requested)), minReach, maxReach };
}

export function withBendHint(chain: Chain, pole?: Vec3, weight?: number, terminalHint?: number, followBend?: boolean, fixedEnd?: boolean): Chain {
  if (terminalHint !== undefined || followBend) chain = { ...chain, terminalHint, followBend, fixedEnd };
  if (!pole || !Number.isFinite(length(pole)) || length(pole) < .001) return chain;
  const standard = unit(chain.bend);
  const hint = unit(pole);
  if (weight !== undefined) return { ...chain, explicitPole: { direction: hint, weight } };
  return { ...chain, bend: unit(add(standard, scale(hint, .85)), standard) };
}

export function solveSkeleton(body: Body, abilities: Abilities, pose: Pose, targets: LimbMap<Vec3>, previous?: Skeleton, mass: MassProfile = MASS,
  panels: readonly SegmentFrame[] = [], overrides: Partial<LimbMap<LimbSolution>> = {}, poles?: Partial<LimbMap<Vec3>>,
  poleWeights?: Partial<LimbMap<number>>, seedKneesForward = true, terminalHints?: Partial<LimbMap<number>>, followBend?: readonly Limb[]): Skeleton {
  const current = frame(pose, body);
  const { pelvis, chest, head } = current;
  const limbs = limbMap((id) => {
    const old = previous?.limbs[id];
    const chain = chainFor(body, abilities, pose, id, current);
    if (!seedKneesForward && !old) delete chain.kneeForward;
    return overrides[id] ?? solveLimb(withBendHint(chain, poles?.[id], poleWeights?.[id], terminalHints?.[id], followBend?.includes(id),
      old && length(sub(old.end, targets[id])) < RIG.reachTolerance), targets[id],
      old && sub(old.joint, old.root), panels, undefined, old?.forwardKnee);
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

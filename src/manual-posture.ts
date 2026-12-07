import { add, clamp, dot, length, rad, rotateAround, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, side } from './model.ts';
import type { Limb, Pose } from './model.ts';
import { manualBodyRange, manualJointRange } from './pose.ts';
import { limbPole } from './pose-solver.ts';
import type { LimbSolution } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';

export type PostureInput = { subject: Limb | 'body'; wall: Vec2; screen: Vec2 };

export function postureTarget(pose: Pose, input: PostureInput, panel: SegmentFrame | undefined, limb: LimbSolution | undefined,
  flexibility: number, control: number, dt: number): { pose: Pose; pole?: Vec3 } {
  const right = panel?.right ?? v(1);
  const up = panel?.up ?? v(0, 1);
  const normal = panel?.normal ?? v(0, 0, 1);
  const { x, y } = input.wall;
  const amount = rad(86) * dt * control;
  if (input.subject === 'body') {
    const change = add(scale(up, x), add(scale(normal, -y * .55), scale(right, y * .32)));
    const rotation = add(pose.wallRotation ?? v(), scale(change, amount));
    return { pose: { ...pose, wallRotation: scale(unit(rotation, v()), Math.min(length(rotation), manualBodyRange(flexibility))),
      torsoTurn: clamp((pose.torsoTurn ?? 0) + x * amount * .34, -manualJointRange(flexibility), manualJointRange(flexibility)) } };
  }

  const id = input.subject;
  const chain = limb!;
  const axis = unit(sub(chain.end, chain.root));
  const current = limbPole(chain);
  const guide = add(up, scale(normal, .23));
  const vertical = sub(guide, scale(axis, dot(axis, guide)));
  const pole = unit(add(rotateAround(current, axis, x * amount * 1.36), scale(vertical, y * amount * 1.35)), current);
  const turn = clamp((pose.jointTurn?.[id] ?? 0) + (x + y * side(id) * .25) * amount * .85,
    -manualJointRange(flexibility), manualJointRange(flexibility));
  const next = { ...pose, jointTurn: { ...pose.jointTurn, [id]: turn } };
  if (!isHand(id)) {
    // The hip and torso follow a steered knee around the local wall axis.
    const rotation = add(pose.wallRotation ?? v(), scale(up, (x * .19 + y * side(id) * .21) * amount));
    next.wallRotation = scale(unit(rotation, v()), Math.min(length(rotation), manualBodyRange(flexibility)));
    next.torsoTurn = clamp((pose.torsoTurn ?? 0) + y * side(id) * amount * .14, -manualJointRange(flexibility), manualJointRange(flexibility));
  }
  return { pose: next, pole };
}

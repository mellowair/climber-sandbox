import { add, clamp, clamp01, cross, dot, length, rad, rotateAround, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, side } from './model.ts';
import type { Limb, Pose } from './model.ts';
import { manualBodyRange, manualJointRange } from './pose.ts';
import { limbPole } from './pose-solver.ts';
import type { LimbSolution } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { growthFraction } from './growth.ts';

export type PostureInput = { subject: Limb | 'body'; wall: Vec2; screen: Vec2 };
type PostureChain = { chain: LimbSolution; neutral: Vec3; retained?: Vec3; anchored: boolean; supported: boolean };

export function posturePoleRange(hand: boolean, flex: number, flexibility: number): number {
  const folded = clamp01((flex - rad(12)) / rad(88));
  return rad((hand ? 75 + 24 * folded : 42 + 33 * folded) + 24 * growthFraction(flexibility, 'Flexibility'));
}

export function postureTarget(pose: Pose, input: PostureInput, panel: SegmentFrame | undefined, limb: PostureChain | undefined,
  flexibility: number, control: number, dt: number): { pose: Pose; pole?: Vec3; limited?: boolean } {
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
  const { chain, neutral, retained, anchored, supported } = limb!;
  const axis = unit(sub(chain.end, chain.root));
  const planar = (value: Vec3) => sub(value, scale(axis, dot(axis, value)));
  const fallback = unit(planar(normal), unit(planar(right), up));
  const reference = unit(planar(neutral), fallback);
  const current = chain.flex < rad(9) && retained ? unit(planar(retained), reference) : unit(limbPole(chain), reference);
  const guide = add(up, scale(normal, .23));
  const candidate = unit(add(rotateAround(current, axis, x * amount * 1.36), scale(planar(guide), y * amount * 1.35)), current);
  const signed = (a: Vec3, b: Vec3) => Math.atan2(dot(axis, cross(a, b)), dot(a, b));
  const bend = signed(reference, current), delta = signed(current, candidate);
  const limit = posturePoleRange(isHand(id), chain.flex, flexibility);
  // An existing collision-avoidance pose outside this sector may return toward it without snapping.
  const step = clamp(bend + delta, Math.min(-limit, bend), Math.max(limit, bend)) - bend;
  if (Math.abs(delta) > 1e-6 && Math.abs(step) < 1e-7) return { pose, pole: current, limited: true };
  const pole = rotateAround(current, axis, step);
  const fraction = Math.abs(delta) > 1e-6 ? clamp01(step / delta) : 1;
  const intent = (x + y * side(id) * .25) * amount * fraction;
  const turn = clamp((pose.jointTurn?.[id] ?? 0) + intent * .85,
    -manualJointRange(flexibility), manualJointRange(flexibility));
  const next = { ...pose, jointTurn: { ...pose.jointTurn, [id]: turn } };
  if (supported) {
    const hand = isHand(id);
    const bendShare = clamp01(chain.flex / rad(125));
    const follow = (anchored ? 1 : .70) * (hand ? .18 + .20 * chain.reach : .24 + .25 * bendShare);
    const pelvisShare = hand ? .34 : 1;
    const rotation = add(pose.wallRotation ?? v(), scale(up, intent * follow * pelvisShare));
    next.wallRotation = scale(unit(rotation, v()), Math.min(length(rotation), manualBodyRange(flexibility)));
    next.torsoTurn = clamp((pose.torsoTurn ?? 0) + intent * follow * (hand ? .79 : .39),
      -manualJointRange(flexibility), manualJointRange(flexibility));
  }
  return { pose: next, pole };
}

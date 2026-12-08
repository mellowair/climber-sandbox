import { add, clamp, clamp01, cross, dot, length, rad, rotateAround, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { side } from './model.ts';
import type { Limb, Pose } from './model.ts';
import { manualBodyRange, manualJointRange } from './pose.ts';
import { limbPole } from './pose-solver.ts';
import type { LimbSolution } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { growthFraction } from './growth.ts';

export type Foot = Extract<Limb, 'leftFoot' | 'rightFoot'>;
export const isFoot = (id: Limb): id is Foot => id === 'leftFoot' || id === 'rightFoot';
export type PostureInput = { subject: Foot; wall: Vec2; screen: Vec2 };
export type PosturePhase = 'ManualAdjusting' | 'PreparedPose' | 'Executing' | 'Releasing' | 'AutoRecovery';
type PostureChain = { chain: LimbSolution; neutral: Vec3; retained?: Vec3; anchored: boolean; supported: boolean };

export const LEG_POSTURE = { preference: .54, preferenceSeconds: .24, recoverySeconds: .48, candidates: 26 };

export function posturePoleRange(flex: number, flexibility: number): number {
  const folded = clamp01((flex - rad(12)) / rad(88));
  return rad(49 + 36 * folded + 24 * growthFraction(flexibility, 'Flexibility'));
}

export function postureTarget(pose: Pose, input: PostureInput, panel: SegmentFrame | undefined, limb: PostureChain,
  flexibility: number, control: number, dt: number) {
  const right = panel?.right ?? v(1);
  const up = panel?.up ?? v(0, 1);
  const normal = panel?.normal ?? v(0, 0, 1);
  const { x, y } = input.wall;
  const amount = rad(86) * dt * control;
  const { chain, neutral, retained, anchored, supported } = limb;
  const axis = unit(sub(chain.end, chain.root));
  const planar = (value: Vec3) => sub(value, scale(axis, dot(axis, value)));
  const reference = unit(planar(neutral), unit(planar(normal), up));
  const current = chain.flex < rad(9) && retained ? unit(planar(retained), reference) : unit(limbPole(chain), reference);
  const tangent = cross(axis, current);
  const inward = Math.max(0, -side(input.subject) * x);
  // Map screen-right to wall-right knee travel, independent of the leg axis sign.
  const guide = add(scale(right, x), add(scale(up, y - .43 * inward), scale(normal, .23 * y)));
  const projected = dot(tangent, guide);
  const delta = clamp(projected * 1.85, -1.45, 1.45) * amount;
  const bend = Math.atan2(dot(axis, cross(reference, current)), dot(reference, current));
  const limit = posturePoleRange(chain.flex, flexibility);
  // Collision avoidance may leave a knee outside this sector. Let it move back inward continuously.
  const step = clamp(bend + delta, Math.min(-limit, bend), Math.max(limit, bend)) - bend;
  const pole = rotateAround(current, axis, step);
  const fraction = Math.abs(delta) > 1e-6 ? clamp01(step / delta) : 1;
  const intent = clamp(x - y * side(input.subject) * .32, -1, 1) * amount * fraction;
  const turnLimit = manualJointRange(flexibility);
  const jointTurn = clamp((pose.jointTurn?.[input.subject] ?? 0) - intent * .86, -turnLimit, turnLimit);
  const local = { ...pose, jointTurn: { ...pose.jointTurn, [input.subject]: jointTurn } };
  const follow = (anchored ? 1 : .61) * (.32 + .27 * clamp01(chain.flex / rad(125)));
  const rotation = add(pose.wallRotation ?? v(), scale(up, -intent * follow));
  const pelvisDelta = add(scale(right, (x + side(input.subject) * inward * 1.95) * amount * .22),
    add(scale(normal, amount * (anchored ? -.12 * inward : .04 * Math.abs(x))), scale(up, amount * y * .08)));
  const coordinated = supported ? { ...local, pelvis: add(pose.pelvis, pelvisDelta),
    wallRotation: scale(unit(rotation, v()), Math.min(length(rotation), manualBodyRange(flexibility))),
    torsoTurn: clamp((pose.torsoTurn ?? 0) - intent * follow * .49, -turnLimit, turnLimit) } : local;
  return { pose: coordinated, local, pole, limit, bend, step, delta, pelvisDelta,
    limited: Math.abs(delta) > 1e-6 && Math.abs(step) < 1e-7 };
}

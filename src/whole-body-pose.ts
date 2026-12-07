import { add, clamp, distance, dot, length, mix, rad, scale, sub, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, LIMBS, side } from './model.ts';
import type { Limb, Pose } from './model.ts';
import { performanceRating } from './growth.ts';
import type { Targets } from './pose.ts';
import type { Skeleton } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';

type Foot = 'leftFoot' | 'rightFoot';
const feet: readonly Foot[] = ['leftFoot', 'rightFoot'];
export type FlagStyle = 'side' | 'inside' | 'back' | 'outside' | 'wall' | 'hang';
export type FreeLegTarget = { limb: Foot; point: Vec3; style: FlagStyle };
export type WholeBodyStaticPlan = { pose: Pose; technique: 'centered' | 'rotate' | 'drop-knee' | 'flag';
  pivot?: { limb: Foot; radians: number }; flag?: FreeLegTarget };

export type WholeBodyPostureInput = { pose: Pose; rig: Skeleton; id: Limb; goal: Vec3; anchored: Targets;
  panel?: SegmentFrame; flexibility: number; coordination: number; balance: number; swing?: number };

/** Returns free endpoint proposals only. Even the wall option must use normal contact establishment to become support. */
export function freeLegStyles(input: WholeBodyPostureInput): FreeLegTarget[] {
  const { pose, rig, id, goal, anchored, panel } = input;
  const right = panel?.right ?? v(1), normal = panel?.normal ?? v(0, 0, 1);
  const supports = LIMBS.flatMap((limb) => anchored[limb] ? [{ limb, point: anchored[limb]! }] : []);
  const planted = feet.find((foot) => anchored[foot]);
  const pivot = planted ? anchored[planted]! : supports.length
    ? scale(supports.reduce((sum, { point }) => add(sum, point), v()), 1 / supports.length) : pose.pelvis;
  const lateral = dot(sub(rig.centerOfMass, pivot), right);
  const direction = dot(sub(goal, rig.limbs[id].end), right);
  const balance = performanceRating(input.balance, 'Balance');
  const flex = performanceRating(input.flexibility, 'Flexibility');
  const control = performanceRating(input.coordination, 'Coordination');
  const lean = clamp(lateral * 1.65 + direction * .7 + (input.swing ?? 0) * .27, -.45, .45);
  const extension = .67 + flex * .0044;
  const choices: { rank: number; flag: FreeLegTarget }[] = [];
  for (const limb of feet) {
    if (limb === id || anchored[limb]) continue;
    const chain = rig.limbs[limb], sign = side(limb);
    const span = chain.maxReach * .45 * extension;
    const down = chain.maxReach * .54;
    const options: readonly [FlagStyle, number, number, number][] = [
      ['side', sign * span, down * .73, .035], ['inside', -sign * span * .57, down * .72, .09],
      ['back', -sign * span, down * .91, .24], ['outside', sign * span * 1.12, down, .22],
      ['hang', sign * .065, down * 1.27, .08],
    ];
    for (const [style, across, drop, depth] of options) {
      let desired = add(pose.pelvis, add(v(0, -drop), add(scale(right, across), scale(normal, depth))));
      if (panel) {
        const local = panel.local(desired);
        if (local.z < .07) desired = add(desired, scale(normal, .07 - local.z));
      }
      const change = sub(desired, chain.end);
      const movement = .016 + balance * .00021 + control * .00017;
      const point = add(chain.end, scale(change, Math.min(1, movement / Math.max(.0001, length(change)))));
      const movementInPlane = dot(sub(desired, chain.end), right);
      const maneuverPenalty = style === 'back' ? Math.max(0, 100 - flex) * .0007
        : style === 'inside' ? Math.max(0, 90 - control) * .0004 : style === 'outside' ? .018 * (1 - Math.abs(lean)) : 0;
      const rank = Math.abs(lean + movementInPlane * .24) + length(change) * .045 + maneuverPenalty
        + (!supports.length || !planted && Math.abs(lean) < .06 ? style === 'hang' ? -.10 : .10 : 0);
      if (distance(point, chain.end) > .002) choices.push({ rank, flag: { limb, point, style } });
    }
    if (panel && supports.length) {
      const local = panel.local(chain.end);
      if (local.z < .18 && local.y > 0 && local.y < panel.segment.length && Math.abs(local.x) < panel.segment.width / 2) {
        const point = panel.at(v(local.x, local.y, Math.max(.008, local.z - .035)));
        choices.push({ rank: 10, flag: { limb, point, style: 'wall' } });
      }
    }
  }
  return choices.sort((a, b) => a.rank - b.rank).map(({ flag }) => flag);
}

/** Composable pose intentions for one static simulation step. The pose solver decides what stays feasible. */
export function wholeBodyStaticPlans(input: WholeBodyPostureInput & { turnEnabled?: boolean }): WholeBodyStaticPlan[] {
  const { pose, rig, id, goal, panel, anchored } = input;
  const delta = sub(goal, rig.limbs[id].end);
  const right = panel?.right ?? v(1), up = panel?.up ?? v(0, 1), normal = panel?.normal ?? v(0, 0, 1);
  const across = dot(delta, right), rise = dot(delta, up);
  const bodyReach = dot(sub(goal, rig.limbs[id].root), right);
  const hand = isHand(id);
  const turnDirection = Math.sign(Math.abs(across) >= .018 ? across : bodyReach) || side(id);
  const coordination = performanceRating(input.coordination, 'Coordination');
  const flexibility = performanceRating(input.flexibility, 'Flexibility');
  const loadControl = .60 + performanceRating(input.balance, 'Balance') * .006;
  const liveSupports = LIMBS.filter((limb) => limb !== id && anchored[limb]);
  const supportCenter = liveSupports.length ? scale(liveSupports.reduce((sum, limb) => add(sum, anchored[limb]!), v()), 1 / liveSupports.length) : rig.centerOfMass;
  const transfer = clamp(dot(sub(supportCenter, rig.centerOfMass), right), -.17, .17) * (hand ? .055 : .11) * loadControl;
  const neutral = { ...pose,
    pelvis: add(pose.pelvis, add(scale(right, across * .31 + transfer),
      add(scale(up, rise * (hand ? .44 : .33)), scale(normal, dot(delta, normal) * .38)))),
    lean: pose.lean - across * .16,
    torsoTurn: (pose.torsoTurn ?? 0) * .86,
    ...(pose.kneeBias ? { kneeBias: { leftFoot: (pose.kneeBias.leftFoot ?? 0) * .86, rightFoot: (pose.kneeBias.rightFoot ?? 0) * .86 } } : {}),
  };
  const plans: WholeBodyStaticPlan[] = [{ pose: neutral, technique: 'centered' }];
  const flag = freeLegStyles(input).find(({ style }) => style !== 'wall');
  if (flag && liveSupports.length && length(delta) > .004)
    plans.unshift({ pose: neutral, technique: 'flag', flag });
  if (input.turnEnabled === false || Math.abs(across) < .008 && Math.abs(bodyReach) < (hand ? .33 : .23)) return plans;
  const turn = rad((hand ? 3.1 : 2.1) * (.78 + flexibility * .005)) * turnDirection;
  const twisting = { ...neutral,
    pelvis: add(neutral.pelvis, scale(normal, -(.003 + .004 * Math.abs(across) * 9))),
    turn: (pose.turn ?? 0) + turn,
    torsoTurn: mix(pose.torsoTurn ?? 0, turnDirection * rad((hand ? 8 : 5) + coordination * .035), .23),
  };
  plans.unshift({ pose: twisting, technique: 'rotate', flag });
  if (hand && anchored.leftFoot && anchored.rightFoot && (panel?.segment.angle ?? 0) >= -12) {
    const foot = turnDirection < 0 ? 'leftFoot' : 'rightFoot';
    const targetDepth = .007 + .008 * Math.min(1, Math.abs(across) * 24);
    const drop = { ...twisting, pelvis: add(twisting.pelvis, scale(normal, -targetDepth)),
      kneeBias: { ...neutral.kneeBias, [foot]: mix(pose.kneeBias?.[foot] ?? 0, .36 + .0035 * flexibility, .24) },
    };
    const turning = Math.abs(pose.turn ?? 0) > rad(6) || Math.abs(bodyReach) > .32;
    if (turning && rig.limbs[foot].flex > rad(20) && rig.limbs[foot].flex < rad(139)) {
      plans.unshift({ pose: drop, technique: 'drop-knee', pivot: { limb: foot, radians: turn * (1 + coordination * .007) } });
    }
  }
  return plans;
}

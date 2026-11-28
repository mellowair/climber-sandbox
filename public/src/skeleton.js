import { solveTwoBone } from './ik.js';
import { add, clamp, rotate, wrap } from './math.js';
import { CHAINS, LIMBS, RIG } from './rig-config.js';

export class Skeleton {
  body(pose) {
    const { position, rotation } = pose;
    const torsoAngle = rotation + clamp(pose.torsoAngle ?? 0, ...RIG.torso.jointLimit);
    const torso = add(position, rotate({ x: 0, y: -RIG.torso.length }, torsoAngle));
    const head = add(torso, rotate(RIG.head.offset, torsoAngle));
    return { pelvis: position, torso, head, torsoAngle, centerOfMass: add(position, rotate(RIG.massOffset, torsoAngle)) };
  }

  limb(pose, id, target, body = this.body(pose)) {
    const chain = CHAINS[id];
    const angle = chain.kind === 'hand' ? body.torsoAngle : pose.rotation;
    const origin = add(body[chain.parent], rotate(chain.offset, angle));
    return solveTwoBone(origin, target, angle, chain, clamp(pose.tipAngles?.[id] ?? 0, ...chain.tipLimit));
  }

  solve(pose, targets, headAngle = 0, trackedLimbs = {}) {
    const body = this.body(pose);
    const bones = {};
    const limbs = {};
    const put = (id, parent, at, length, angle, limit, anchor = { x: 0, y: 0 }) => {
      const localAngle = parent ? wrap(angle - bones[parent].rotation) : angle;
      bones[id] = { id, parent, position: at, length, rotation: angle, localAngle, limit, anchor };
    };
    put('pelvis', null, body.pelvis, RIG.pelvis.length, pose.rotation, RIG.pelvis.jointLimit, RIG.pelvis.anchor);
    put('torso', 'pelvis', body.torso, RIG.torso.length, body.torsoAngle, RIG.torso.jointLimit, RIG.torso.anchor);
    put('head', 'torso', body.head, RIG.head.length, body.torsoAngle + clamp(headAngle, ...RIG.head.jointLimit), RIG.head.jointLimit, RIG.head.anchor);
    for (const id of LIMBS) {
      const chain = CHAINS[id];
      const limb = trackedLimbs[id] ?? this.limb(pose, id, targets[id], body);
      const [upper, lower, end] = chain.parts;
      const [a, b, tip] = chain.lengths;
      const lowerLimit = chain.flex.map((angle) => angle * chain.bend).sort((x, y) => x - y);
      put(upper, chain.parent, limb.origin, a, limb.baseAngle, [chain.neutral - chain.spread, chain.neutral + chain.spread]);
      put(lower, upper, limb.joint, b, limb.distalAngle, lowerLimit);
      put(end, lower, limb.wrist, tip, limb.endAngle, chain.tipLimit);
      limbs[id] = limb;
    }
    return { ...body, bones, limbs };
  }
}

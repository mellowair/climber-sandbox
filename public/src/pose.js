import { clamp, distance, mix, pointMix, rad } from './math.js';
import { RIG, WORLD } from './rig-config.js';

const poseAt = (from, to, t) => ({ ...from, position: pointMix(from.position, to.position, t), rotation: mix(from.rotation, to.rotation, t) });
const clampPosition = ({ x, y }) => ({ x: clamp(x, 23, WORLD.width - 23), y: clamp(y, 49, WORLD.floor - 24) });

export class PoseController {
  constructor(skeleton) {
    this.skeleton = skeleton;
  }

  feasible(pose, constraints) {
    const body = this.skeleton.body(pose);
    return constraints.every(([id, target]) => this.skeleton.limb(pose, id, target, body).reachable);
  }

  restrict(from, requested, constraints) {
    const target = { ...from, position: clampPosition(requested.position), rotation: clamp(requested.rotation, ...RIG.pelvis.jointLimit) };
    // Walk the path: a limb's minimum reach makes the feasible set nonconvex.
    const steps = Math.max(1, Math.ceil(distance(from.position, target.position)), Math.ceil(Math.abs(from.rotation - target.rotation) / rad(1)));
    for (let step = 1; step <= steps; step++) {
      const next = poseAt(from, target, step / steps);
      if (this.feasible(next, constraints)) continue;
      let low = (step - 1) / steps;
      let high = step / steps;
      for (let i = 0; i < 16; i++) {
        const mid = (low + high) / 2;
        if (this.feasible(poseAt(from, target, mid), constraints)) low = mid;
        else high = mid;
      }
      return { pose: poseAt(from, target, low), limited: true };
    }
    const limited = distance(target.position, requested.position) > 1e-6 || target.rotation !== requested.rotation;
    return { pose: target, limited };
  }
}

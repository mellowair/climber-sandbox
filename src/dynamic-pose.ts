import { RIG } from './config.ts';
import { add, blend, clamp, distance, length, rad, scale, sub, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Limb, LimbMap, Pose } from './model.ts';
import type { Targets } from './pose.ts';
import { checkPose } from './pose-solver.ts';
import { chainFor, solveLimb } from './rig.ts';
import type { Skeleton } from './rig.ts';
import { traceHoldPath } from './route-geometry.ts';
import type { Simulation } from './simulation.ts';
import { tracePanels } from './wall-segments.ts';
import { sweepBody } from './body-collision.ts';
import type { BodyCollision } from './body-collision.ts';
import { torsoJointRanges } from './joint-ranges.ts';

export function barrier(sim: Simulation, from: Vec3, to: Vec3, thickness = 0): string | undefined {
  return tracePanels(sim.wallPanels, from, to, thickness) ?? traceHoldPath(sim.holdVolumes, from, to)?.holdId;
}

function continuous(sim: Simulation, next: Skeleton): boolean {
  const previous = sim.rig;
  if (barrier(sim, next.pelvis, next.chest, RIG.bodyThickness)
    || barrier(sim, next.chest, next.head, RIG.bodyThickness)) return false;
  for (const part of ['pelvis', 'chest', 'head'] as const) {
    if (barrier(sim, previous[part], next[part], RIG.bodyThickness)) return false;
  }
  for (const id of LIMBS) {
    const before = previous.limbs[id], after = next.limbs[id];
    for (const point of ['root', 'joint', 'wrist', 'end'] as const) {
      if (distance(before[point], after[point]) > .16 || barrier(sim, before[point], after[point])) return false;
    }
    // Sweeping each midpoint limits tunnelling by the long bones between the joint samples.
    for (const [a,b] of [['root','joint'],['joint','wrist'],['wrist','end']] as const) {
      if (barrier(sim, blend(before[a],before[b],.5), blend(after[a],after[b],.5))) return false;
    }
  }
  return true;
}

export function dynamicPose(sim: Simulation, pose: Pose, anchors: Targets, free: LimbMap<Vec3>, goals: Targets = {}, blocked?: (hit: BodyCollision) => void) {
  const check = checkPose({ current: sim.pose, previous: sim.rig, body: sim.body, abilities: sim.abilities,
    anchors, free, goals, mass: sim.mass, volumes: sim.holdVolumes, bounds: sim.wall.bounds, panels: sim.wallPanels,
    preference: sim.manualPosture && sim.manualPosture.subject !== 'body' && !sim.actionBusy
      ? sim.posturePreferenceFor(sim.manualPosture.subject) : undefined }, pose);
  const hit = (!check.feasible && check.collision) || (check.feasible && sweepBody(sim.body, sim.rig, check.rig, sim.wallPanels, sim.holdVolumes));
  if (hit) { blocked?.(hit); return null; }
  return check.feasible && continuous(sim, check.rig) ? { pose, rig: check.rig } : null;
}

export function stepDynamicPose(sim: Simulation, advance: Vec3, pitch: number, lean: number,
  free: LimbMap<Vec3>, prune: boolean, preserve?: Limb, turn = 0) {
  const fixed = sim.anchors();
  if (preserve && !fixed[preserve]) fixed[preserve] = sim.rig.limbs[preserve].end;
  const out = sim.panelAt(sim.pose.pelvis)?.normal ?? v(0,0,1);
  const limits = torsoJointRanges(sim.abilities.Flexibility, true);
  const baseline = torsoJointRanges(60, true);
  const extraLean = limits.lean - baseline.lean;
  const extraPitch = limits.pitchMax - baseline.pitchMax;
  const maxGlide = .006 + length(advance) * .68;
  let fault: BodyCollision | undefined;
  const blocked = (hit: BodyCollision) => { fault ??= hit; };
  const variants = [{ fraction: 1, glide: 0 }, { fraction: .5, glide: 0 }, { fraction: .25, glide: 0 },
    { fraction: .72, glide: .018 }, { fraction: .42, glide: .032 }, { fraction: 0, glide: 0 }];
  for (const { fraction, glide } of variants) {
    const sideways = Math.min(glide, maxGlide);
    const pelvis = add(add(sim.pose.pelvis, scale(advance, fraction)), scale(fault?.normal ?? out, sideways));
    const pose: Pose = { ...sim.pose, pelvis, lean: clamp(sim.pose.lean + lean * fraction, -.8 - extraLean, .8 + extraLean),
      pitch: clamp(sim.pose.pitch + pitch * fraction, -.9 - extraPitch, 1.08 + extraPitch),
      turn: clamp((sim.pose.turn ?? 0) + turn * fraction, -limits.turn, limits.turn) };
    if (pelvis.y < (Object.keys(fixed).length ? .14 : -.02) || pelvis.y > sim.wall.bounds.maxY + 2.1) continue;
    const anchors: Targets = { ...fixed };
    const released: Limb[] = [];
    if (prune && fraction) for (const id of LIMBS) {
      const point = anchors[id];
      if (!point || id === preserve) continue;
      const { root, joint, forwardKnee } = sim.rig.limbs[id];
      const next = solveLimb(chainFor(sim.body, sim.abilities, pose, id), point, sub(joint, root), sim.wallPanels, undefined, forwardKnee);
      const obstruction = barrier(sim, next.root, next.joint) ?? barrier(sim, next.joint, next.wrist) ?? barrier(sim, next.wrist, next.end);
      // A lateral traverse can roll the elbow around the grip before yielding the pin.
      if (next.valid && obstruction && isHand(id) && obstruction === sim.limbs[id].contact?.hold.id
        && Math.abs(advance.x) > length(advance) * .38) continue;
      if (!next.valid || obstruction) {
        delete anchors[id];
        released.push(id);
      }
    }
    for (const amount of [1, .45, 0]) {
      const aims = limbMap((id) => {
        const from = sim.rig.limbs[id].end;
        const goal = amount ? blend(from, free[id], amount * (fraction || .65)) : from;
        const panel = sim.inputPanel(id);
        const normal = panel?.normal ?? out;
        const escape = add(from, scale(normal, sideways || .029));
        if (barrier(sim, from, goal)) return escape;
        return sideways ? add(goal, scale(normal, sideways)) : goal;
      });
      let result = dynamicPose(sim, pose, anchors, aims, {}, blocked);
      if (!result && fault?.part === 'head') for (const bend of [-5, 5]) {
        result = dynamicPose(sim, { ...pose, headPitch: clamp((pose.headPitch ?? 0) + rad(bend), -limits.neck, limits.neck) }, anchors, aims, {}, blocked);
        if (result) break;
      }
      if (result) {
        return { solution: { ...result, released, fraction }, collision: fault };
      }
    }
  }
  return { solution: null, collision: fault };
}

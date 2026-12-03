import { distance } from './math.ts';
import type { Vec2 } from './math.ts';
import { limbMap } from './model.ts';
import type { Limb, WorldTarget } from './model.ts';
import type { Simulation } from './simulation.ts';

export function reachFrame(sim: Simulation) {
  return {
    pose: sim.pose, centerOfMass: sim.rig.centerOfMass,
    limbs: limbMap((id) => {
      const { root, joint, wrist, end, maxReach, flex, baseAngle } = sim.rig.limbs[id];
      const { contact, phase, stamina, accumulatedFatigue } = sim.limbs[id];
      return { root, joint, wrist, end, visualTip: sim.rig.bones[`${id}End`].end,
        anchorError: contact ? distance(end, contact.point) : null, maxReach, flex, baseAngle,
        lengths: [distance(root, joint), distance(joint, wrist), distance(wrist, end)], phase,
        contact: contact && { holdId: contact.hold.id, point: contact.point, quality: contact.quality, normal: contact.normal,
          surfaceId: contact.volumeSurface?.id, footprint: contact.placement?.footprint },
        stamina, accumulatedFatigue };
    }),
  };
}

export function reachSnapshot(sim: Simulation, selected: Limb, target: WorldTarget | null, heading: Vec2, rawDirection: Vec2, view: unknown) {
  const direct = sim.directContactTrace?.limb === selected ? sim.directContactTrace : null;
  const marked = target ?? direct?.target ?? sim.lastReachInput?.target ?? null;
  const volume = sim.holdVolumes.find(({ id }) => id === marked?.holdId);
  const panel = volume?.panel ?? sim.inputPanel(selected);
  return { version: 2, route: sim.wall.id ?? sim.wall.label, seconds: sim.time, limb: direct?.limb ?? sim.lastReachInput?.limb ?? selected,
    view, heading, rawDirection, intent: sim.lastReachInput, body: sim.body, profile: sim.profile, traits: sim.cooperativeTraits,
    wall: panel && { id: panel.segment.id, angle: panel.segment.angle, origin: panel.origin, normal: panel.normal },
    target: marked && { ...marked, local: panel?.local(marked.point), contactPatches: volume?.hold.contactPatches,
      hold: volume?.hold, selectedPoint: sim.reachDebug?.goal },
    before: sim.lastReachStart, current: reachFrame(sim), reach: sim.reachDebug, levels: sim.reachLevels,
    direct, assist: sim.contactAssist?.limb === selected ? sim.contactAssist : null,
    error: sim.lastMotionFailure || sim.notice.text, collision: sim.poseReport?.collision,
    obstacle: sim.poseReport?.obstacleId, avoidance: sim.avoidance, support: sim.support, dynamic: sim.dynamic?.swingStatus };
}

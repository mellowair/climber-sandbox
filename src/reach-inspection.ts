import { distance } from './math.ts';
import type { Vec2 } from './math.ts';
import { limbMap } from './model.ts';
import type { Limb, WorldTarget } from './model.ts';
import { chainFor } from './rig.ts';
import type { Simulation } from './simulation.ts';

export function reachFrame(sim: Simulation) {
  return {
    pose: sim.pose, centerOfMass: sim.rig.centerOfMass,
    limbs: limbMap((id) => {
      const { root, joint, wrist, end, minReach, maxReach, flex, baseAngle, terminalAngle } = sim.rig.limbs[id];
      const { lengths: nominalLengths, minFlex, maxFlex, baseLimit, terminalRange } = chainFor(sim.body, sim.abilities, sim.pose, id);
      const { contact, phase, stamina, accumulatedFatigue } = sim.limbs[id];
      return { root, joint, wrist, end, visualTip: sim.rig.bones[`${id}End`].end,
        anchorError: contact ? distance(end, contact.point) : null, minReach, maxReach, flex, baseAngle, terminalAngle,
        nominalLengths, jointLimits: { minFlex, maxFlex, baseLimit, terminalRange },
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
  return { version: 6, route: sim.wall.id ?? sim.wall.label, seconds: sim.time, limb: direct?.limb ?? sim.lastReachInput?.limb ?? selected,
    view, heading, rawDirection, intent: sim.lastReachInput, body: sim.body, profile: sim.profile, traits: sim.cooperativeTraits,
    wall: panel && { id: panel.segment.id, angle: panel.segment.angle, origin: panel.origin, normal: panel.normal },
    target: marked && { ...marked, local: panel?.local(marked.point), contactPatches: volume?.hold.contactPatches,
      hold: volume?.hold, selectedPoint: sim.reachDebug?.goal, distanceFromRoot: distance(sim.rig.limbs[selected].root, marked.point) },
    before: sim.lastReachStart, current: reachFrame(sim), reach: sim.reachDebug, levels: sim.reachLevels,
    manualPosture: sim.manualPostureReport, savedPosture: sim.savedPosture, wholeBodyDrive: sim.wholeBodyDrive, wholeBodyStatic: sim.wholeBodyStatic, yawVelocity: sim.yawVelocity,
    direct, lastDirectConfirmation: sim.lastDirectConfirmation?.limb === selected ? sim.lastDirectConfirmation : null,
    assist: sim.contactAssist?.limb === selected ? sim.contactAssist : null,
    remainingSupport: sim.inspectRemainingSupport(selected),
    predictedSupport: sim.numericSupport ? sim.remainingSupport(selected) : null,
    actionFailure: sim.actionFailure, supportFailure: sim.supportFailure, chargedResolution: sim.chargedResolution,
    error: sim.lastMotionFailure || sim.notice.text, collision: sim.lastDynamicCollision ?? sim.poseReport?.collision,
    obstacle: sim.poseReport?.obstacleId, avoidance: sim.avoidance, support: sim.support, dynamic: sim.dynamic?.swingStatus,
    contactAudit: sim.contactAudit };
}

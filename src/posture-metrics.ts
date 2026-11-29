import { distance, dot, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { limbMap, LIMBS } from './model.ts';
import type { Limb, LimbMap, LimbState, Pose } from './model.ts';
import type { Skeleton } from './rig.ts';
import { gravityDirection } from './wall-geometry.ts';
import type { WallRegion } from './wall-geometry.ts';
import { nearestPanel } from './wall-segments.ts';
import type { SegmentFrame } from './wall-segments.ts';

export function postureMetrics(pose: Pose, rig: Skeleton, states: LimbMap<LimbState>, wall: WallRegion, centerVelocity: Vec3,
  panels: readonly SegmentFrame[] = []) {
  const center = rig.centerOfMass;
  const contacts = LIMBS.flatMap((id) => {
    const contact = states[id].contact;
    return contact ? [{ limb: id, holdId: contact.hold.id, regionId: contact.hold.wallRegion, point: contact.point,
      centerOffset: sub(center, contact.point), error: distance(rig.limbs[id].end, contact.point),
      normal: contact.normal, preferredWorldDirection: contact.preferredWorldDirection }] : [];
  });
  const axes = contacts.flatMap((a, i) => contacts.slice(i + 1).flatMap((b) => {
    const span = sub(b.point, a.point);
    const meters = distance(a.point, b.point);
    if (meters < 1e-9) return [];
    const direction = scale(span, 1 / meters);
    const offset = sub(center, a.point);
    const centerArm = sub(offset, scale(direction, dot(offset, direction)));
    return [{ limbs: [a.limb, b.limb] as [Limb, Limb], points: [a.point, b.point] as [Vec3, Vec3],
      meters, direction, centerArm }];
  }));
  const limbs = limbMap((id) => {
    const { root, joint, wrist, end, reach, flex, baseAngle, minReach, maxReach } = rig.limbs[id];
    const attached = states[id].contact !== null;
    return { root, joint, wrist, end, extension: reach, bend: flex, baseAngle, minReach, maxReach,
      lengths: [distance(root, joint), distance(joint, wrist), distance(wrist, end)],
      segments: [unit(sub(joint, root)), unit(sub(wrist, joint)), unit(sub(end, wrist))],
      direction: unit(sub(end, root), v()), state: states[id].phase, attached,
      free: attached ? null : { point: end, massCenter: rig.limbCenters[id] } };
  });
  const depth = (p: Vec3) => nearestPanel(panels, p)?.local(p).z ?? p.z;
  return { center, centerVelocity, pelvis: pose.pelvis, chest: rig.chest, head: rig.head, lean: pose.lean, pitch: pose.pitch,
    depths: { pelvis: depth(pose.pelvis), shoulders: [depth(limbs.leftHand.root), depth(limbs.rightHand.root)], center: depth(center) },
    limbs, contacts, axes, wall, wallAngle: wall.angleDeg, gravity: panels.length ? v(0, -1, 0) : gravityDirection(wall.angleDeg) };
}

export type PostureMetrics = ReturnType<typeof postureMetrics>;

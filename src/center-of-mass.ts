import { MASS } from './config.ts';
import { add, blend, scale, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { LimbMap } from './model.ts';
import type { Bone } from './rig.ts';

export type MassPoint = { name: string; weight: number; position: Vec3 };
export type MassProfile = typeof MASS;

export function weightedCenter(points: readonly MassPoint[], fallback = v()): Vec3 {
  const total = points.reduce((sum, part) => sum + part.weight, 0);
  if (!Number.isFinite(total) || total <= 0) return fallback;
  let moment = v();
  for (const { weight, position } of points) {
    moment = add(moment, scale(position, weight / total));
  }
  return moment;
}

export function bodyMass(bones: Record<string, Bone>, profile: MassProfile = MASS) {
  const { head, torso, pelvis } = bones;
  const points: MassPoint[] = [
    { name: 'head', weight: profile.head, position: blend(head.start, head.end, profile.headCenter) },
    { name: 'torso', weight: profile.torso * (1 - profile.pelvisShare), position: blend(torso.start, torso.end, profile.torsoCenter) },
    { name: 'pelvis', weight: profile.torso * profile.pelvisShare, position: pelvis.start },
  ];
  const limbCenters: LimbMap<Vec3> = limbMap(() => v());
  const segmentWeight = profile.upper + profile.lower + profile.end;
  for (const id of LIMBS) {
    const weight = isHand(id) ? profile.arm : profile.leg;
    const parts = ([['Upper', profile.upper, profile.upperCenter], ['Lower', profile.lower, profile.lowerCenter], ['End', profile.end, profile.endCenter]] as const)
      .map(([segment, share, center]) => {
        const name = id + segment;
        return { name, weight: weight * (share / segmentWeight), position: blend(bones[name].start, bones[name].end, center) };
      });
    limbCenters[id] = weightedCenter(parts, bones[id + 'Upper'].start);
    points.push(...parts);
  }
  return { centerOfMass: weightedCenter(points, pelvis.start), massPoints: points, limbCenters };
}

export function validMass(profile: MassProfile): boolean {
  const total = profile.head + profile.torso + 2 * (profile.arm + profile.leg);
  const segments = profile.upper + profile.lower + profile.end;
  return [profile.head, profile.torso, profile.arm, profile.leg, profile.upper, profile.lower, profile.end].every((n) => Number.isFinite(n) && n >= 0)
    && [total, segments].every((n) => Number.isFinite(n) && n > 0)
    && [profile.pelvisShare, profile.headCenter, profile.torsoCenter, profile.upperCenter, profile.lowerCenter, profile.endCenter]
      .every((n) => Number.isFinite(n) && n >= 0 && n <= 1);
}

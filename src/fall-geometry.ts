import { blend, clamp01, finitePoint, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { LandingZone, RouteData } from './model.ts';
import type { Skeleton } from './rig.ts';

const floorMargin = 2.4;
const floorHeight = 0;
type LandingHit = { point: Vec3; fraction: number };

function inside(zone: LandingZone, point: Vec3) {
  return point.x >= zone.minX && point.x <= zone.maxX && point.z >= zone.minZ && point.z <= zone.maxZ;
}

function floorOf(bounds: RouteData['bounds'], pad?: LandingZone): LandingZone {
  return { minX: (pad?.minX ?? bounds.minX) - floorMargin, maxX: (pad?.maxX ?? bounds.maxX) + floorMargin,
    minZ: (pad?.minZ ?? bounds.minZ ?? 0) - floorMargin, maxZ: (pad?.maxZ ?? bounds.maxZ ?? 3) + floorMargin, height: floorHeight };
}

export function sweptLanding(before: Skeleton, after: Skeleton, bounds: RouteData['bounds'], pad?: LandingZone): LandingHit | undefined {
  const floor = floorOf(bounds, pad);
  const samples = (rig: Skeleton) => [rig.limbs.leftFoot.end, rig.limbs.rightFoot.end,
    v(rig.pelvis.x, rig.pelvis.y - .095, rig.pelvis.z)];
  const a = samples(before), b = samples(after);
  let earliest: LandingHit | undefined;
  for (const zone of pad ? [pad, floor] : [floor]) {
    for (const [index, from] of a.entries()) {
      const to = b[index];
      if (to.y > zone.height + .018 || to.y > from.y + .004) continue;
      const fraction = from.y <= zone.height + .018 ? 0 : clamp01((from.y - zone.height - .018) / (from.y - to.y));
      const point = blend(from, to, fraction);
      if (inside(zone, point) && (!earliest || fraction < earliest.fraction))
        earliest = { fraction, point: v(point.x, zone.height, point.z) };
    }
  }
  return earliest;
}

export function outsideFallScene(point: Vec3, bounds: RouteData['bounds'], pad?: LandingZone): boolean {
  return !finitePoint(point) || point.y < floorHeight - .35 || !inside(floorOf(bounds, pad), point);
}

import { clamp, clamp01, rad, rotateZ, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Hold, Limb } from './model.ts';
import { pointInHoldFace } from './route-geometry.ts';

export function localPoint(hold: Hold, point: Vec2): Vec2 {
  return rotateZ(v(point.x - hold.position.x, point.y - hold.position.y), -rad(hold.rotationDeg));
}

export function wallPoint(hold: Hold, point: Vec2): Vec3 {
  const offset = rotateZ(v(point.x, point.y), rad(hold.rotationDeg));
  return v(hold.position.x + offset.x, hold.position.y + offset.y, hold.position.z);
}

function boundary(hold: Hold, p: Vec2): number {
  const x = p.x / hold.effective.x;
  const y = p.y / hold.effective.y;
  if (hold.shape === 'box') return Math.max(Math.abs(x), Math.abs(y));
  if (hold.shape === 'wedge') return Math.max(Math.abs(y), Math.abs(x) / (0.75 + 0.25 * clamp(y, -1, 1)));
  return Math.hypot(x, y);
}

export function positionQuality(hold: Hold, world: Vec2): number | null {
  const local = localPoint(hold, world);
  if (boundary(hold, local) > 1 + 1e-8 || !pointInHoldFace(hold, local)) return null;
  const spots = hold.sweetSpots.length ? hold.sweetSpots : [{ x: 0, y: 0 }];
  const normalizedDistance = Math.min(...spots.map((p) => Math.hypot((local.x - p.x) / hold.effective.x, (local.y - p.y) / hold.effective.y)));
  const decline = Math.pow(normalizedDistance, hold.positionFalloff);
  return Math.max(hold.edgeQuality, clamp01(1 - decline));
}

export function contactsAt(holds: readonly Hold[], limb: Limb, point: Vec2): Contact[] {
  const candidates: Contact[] = [];
  for (const hold of holds) {
    if (!(isHand(limb) ? hold.hands : hold.feet)) continue;
    const quality = positionQuality(hold, point);
    if (quality !== null) candidates.push({ hold, point: v(point.x, point.y, hold.position.z), quality });
  }
  return candidates.sort((a, b) => Math.hypot(a.hold.position.x - point.x, a.hold.position.y - point.y) - Math.hypot(b.hold.position.x - point.x, b.hold.position.y - point.y));
}

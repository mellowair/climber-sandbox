import { clamp, clamp01, distance, rad, rotateZ, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Hold, Limb } from './model.ts';
import { pointInHoldFace } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';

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
  if (hold.shape === 'box' || hold.shape === 'rail') return Math.max(Math.abs(x), Math.abs(y));
  if (hold.shape === 'wedge') return Math.max(Math.abs(y), Math.abs(x) / (0.75 + 0.25 * clamp(y, -1, 1)));
  return Math.hypot(x, y);
}

export function panelContact(volume: HoldVolume, point: Vec2): Contact | null {
  const { hold, panel } = volume;
  const quality = positionQuality(hold, point);
  if (quality === null) return null;
  const local = v(point.x, point.y, hold.position.z);
  return { hold, quality, point: panel?.at(local) ?? local, normal: volume.normal,
    preferredWorldDirection: panel?.vector(hold.preferredDirection) ?? hold.preferredDirection };
}

export function contactsAtWorld(volumes: readonly HoldVolume[], limb: Limb, point: Vec3, gap: number): Contact[] {
  const candidates: Contact[] = [];
  for (const volume of volumes) {
    const { hold, panel } = volume;
    if (hold.onRoute === false || !(isHand(limb) ? hold.hands : hold.feet)) continue;
    const local = panel?.local(point) ?? point;
    const distanceFromFace = local.z - hold.position.z;
    if (distanceFromFace < -.014 || distanceFromFace > gap) continue;
    const contact = panelContact(volume, local);
    if (contact) candidates.push(contact);
  }
  return candidates.sort((a, b) => distance(a.point, point) - distance(b.point, point));
}

export function positionQuality(hold: Hold, world: Vec2): number | null {
  const local = localPoint(hold, world);
  if (boundary(hold, local) > 1 + 1e-8 || !pointInHoldFace(hold, local)) return null;
  const spots = hold.sweetSpots.length ? hold.sweetSpots : [{ x: 0, y: 0 }];
  const normalizedDistance = Math.min(...spots.map((p) => Math.hypot((local.x - p.x) / hold.effective.x, (local.y - p.y) / hold.effective.y)));
  const decline = Math.pow(normalizedDistance, hold.positionFalloff);
  return Math.max(hold.edgeQuality, clamp01(1 - decline));
}

export function effectiveOutline(hold: Hold): Vec3[] {
  return Array.from({ length: 32 }, (_, index) => {
    const angle = index / 32 * Math.PI * 2;
    const x = Math.cos(angle), y = Math.sin(angle);
    let inside = 0, outside = Math.hypot(hold.size.x, hold.size.y);
    for (let i = 0; i < 10; i++) {
      const radius = (inside + outside) / 2;
      if (positionQuality(hold, wallPoint(hold, v(x * radius, y * radius))) === null) outside = radius;
      else inside = radius;
    }
    return wallPoint(hold, v(x * inside, y * inside));
  });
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

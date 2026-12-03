import { clamp, clamp01, distance, rad, rotateZ, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, ContactFitGeometry, ContactPatch, ContactRegion, Hold, Limb } from './model.ts';
import { holdSurfaceAt, pointInHoldFace } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';
import { volumeContacts, volumeFaceOutline, volumeFaces } from './volume-contact.ts';
import { inGripArea, patchQuality, positionInPatch } from './contact-regions.ts';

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

export function panelContact(volume: HoldVolume, point: Vec2, limb?: Limb): Contact | null {
  const { hold, panel } = volume;
  const sample = contactQuality(hold, point, limb);
  const top = sample && holdSurfaceAt(volume, point);
  if (!sample || !top) return null;
  const local = localPoint(hold, top.point);
  const support = limb && (isHand(limb) ? hold.support?.hand : hold.support?.foot);
  const worldVector = (value: Vec3) => {
    const rotated = rotateZ(value, rad(hold.rotationDeg));
    return panel?.vector(rotated) ?? rotated;
  };
  return { hold, ...sample, point: panel?.at(top.point) ?? top.point, normal: top.normal,
    surfaceLocal: v(local.x, local.y, top.point.z), surfaceRight: worldVector(v(1)), surfaceUp: worldVector(v(0, 1)),
    wallNormal: panel?.normal, wallUp: panel?.up,
    supportNormal: support && support.normal ? worldVector(support.normal) : undefined,
    allowedWorldDirections: support ? support.directions?.map(worldVector) : undefined,
    preferredWorldDirection: hold.sculpted ? worldVector(hold.preferredDirection) : panel?.vector(hold.preferredDirection) ?? hold.preferredDirection };
}

export function contactsAtWorld(volumes: readonly HoldVolume[], limb: Limb, point: Vec3, gap: number): Contact[] {
  const candidates: Contact[] = [];
  for (const volume of volumes) {
    const { hold, panel } = volume;
    if (hold.onRoute === false || !(isHand(limb) ? hold.hands : hold.feet)) continue;
    const local = panel?.local(point) ?? point;
    const top = holdSurfaceAt(volume, local);
    const depth = top ? local.z - top.point.z : Infinity;
    const contact = depth >= -.014 && depth <= gap ? panelContact(volume, local, limb) : null;
    if (contact) candidates.push(contact);
    if (!contact) candidates.push(...volumeContacts(volume, limb, point, gap));
  }
  return candidates.sort((a, b) => distance(a.point, point) - distance(b.point, point));
}

type ContactSample = { quality: number; optimalDistance?: number; region: ContactRegion; style?: ContactPatch['style']; fitGeometry?: ContactFitGeometry };

export function positionInContactRegion(contact: Contact, local: Vec2): boolean {
  if (contact.volumeSurface) return volumeFaceOutline(local, contact.volumeSurface.outline);
  if (!pointInHoldFace(contact.hold, local)) return false;
  const region = contact.region;
  if (!region) return true;
  if (region.shape === 'hold') return boundary(contact.hold, local) <= 1 + 1e-8;
  return Math.hypot((local.x - region.center.x) / region.radius.x, (local.y - region.center.y) / region.radius.y) <= 1 + 1e-8;
}

function contactQuality(hold: Hold, world: Vec2, limb?: Limb): ContactSample | null {
  const local = localPoint(hold, world);
  if (!pointInHoldFace(hold, local)) return null;
  const { contactPatches } = hold;
  if (contactPatches) {
    const patches = limb ? (isHand(limb) ? contactPatches.hand : contactPatches.foot) : [...contactPatches.hand, ...contactPatches.foot];
    let best: ContactSample | null = null;
    for (const patch of patches) {
      if (!inGripArea(local, patch)) continue;
      const { center, radius, style, fit } = patch;
      const result = positionInPatch(hold, patch, local);
      if (best === null || result.quality > best.quality) best = { ...result, style, region: { center, radius, shape: 'ellipse' }, fitGeometry: fit };
    }
    return best;
  }
  if (boundary(hold, local) > 1 + 1e-8) return null;
  const spots = hold.sweetSpots.length ? hold.sweetSpots : [{ x: 0, y: 0 }];
  const normalizedDistance = Math.min(...spots.map((p) => Math.hypot((local.x - p.x) / hold.effective.x, (local.y - p.y) / hold.effective.y)));
  const decline = Math.pow(normalizedDistance, hold.positionFalloff);
  return { quality: Math.max(hold.edgeQuality, clamp01(1 - decline)),
    region: { center: v(), radius: hold.effective, shape: 'hold' } };
}

export function positionQuality(hold: Hold, point: Vec2, limb?: Limb): number | null {
  return contactQuality(hold, point, limb)?.quality ?? null;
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

export function contactOutlines(volume: HoldVolume, limb: Limb, optimal = false): Vec3[][] {
  const { hold, panel } = volume;
  const valid = hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot'];
  const patches = optimal ? (valid ?? []).flatMap((patch) => patchQuality(hold, patch).optimal) : valid;
  const volumeOutlines = optimal ? [] : volumeFaces(volume).filter((face) => isHand(limb) ? face.edge > 0 : face.feet).map(({ geometry }) => [...geometry.points]);
  const shapes = patches ? patches.map(({ center, radius }) => Array.from({ length: 24 }, (_, i) => {
    const a = i * Math.PI / 12;
    const at = (t: number) => v(center.x + t * radius.x * Math.cos(a), center.y + t * radius.y * Math.sin(a));
    if (pointInHoldFace(hold, at(1))) return wallPoint(hold, at(1));
    let low = 0, high = 1;
    for (let step = 0; step < 12; step++) {
      const fraction = (low + high) / 2;
      if (pointInHoldFace(hold, at(fraction))) low = fraction;
      else high = fraction;
    }
    return wallPoint(hold, at(low));
  })) : volumeOutlines.length ? [] : [effectiveOutline(hold)];
  return [...volumeOutlines, ...shapes.map((outline) => outline.flatMap((p) => {
    const top = holdSurfaceAt(volume, p);
    return top ? [panel?.at(top.point) ?? top.point] : [];
  }))];
}

export function contactOptima(volume: HoldVolume, limb: Limb): Vec3[] {
  const { hold } = volume;
  const patches = hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot'];
  if (!patches && hold.type === 'Volume') return [];
  const points = patches?.flatMap((patch) => patchQuality(hold, patch).optimal.length ? [] :
    patch.best?.length ? patch.best : [patch.center]) ?? (hold.sweetSpots.length ? hold.sweetSpots : [v()]);
  return points.flatMap((point) => {
    const contact = panelContact(volume, wallPoint(hold, point), limb);
    return contact ? [contact.point] : [];
  });
}

export function contactsAt(holds: readonly Hold[], limb: Limb, point: Vec2): Contact[] {
  const candidates: Contact[] = [];
  for (const hold of holds) {
    if (hold.onRoute === false || !(isHand(limb) ? hold.hands : hold.feet)) continue;
    const sample = contactQuality(hold, point, limb);
    const local = localPoint(hold, point);
    const angle = rad(hold.rotationDeg);
    if (sample) candidates.push({ ...sample, hold, point: v(point.x, point.y, hold.position.z),
      surfaceLocal: v(local.x, local.y, hold.position.z), surfaceRight: rotateZ(v(1), angle), surfaceUp: rotateZ(v(0, 1), angle) });
  }
  return candidates.sort((a, b) => Math.hypot(a.hold.position.x - point.x, a.hold.position.y - point.y) - Math.hypot(b.hold.position.x - point.x, b.hold.position.y - point.y));
}

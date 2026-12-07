import { clamp01, dot, distance, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { hasContactSurface } from './contact-surfaces.ts';
import { localPoint, panelContact } from './holds.ts';
import type { Contact, Hold, Limb } from './model.ts';
import { holdSurfaceAt, pointInHoldFace } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';
import type { SegmentFrame } from './wall-segments.ts';

export const FOOT_SUPPORT = { wallGap: .13, rockGap: .045, edgeMargin: .02, wallDepth: .002,
  wallFriction: .55, braceForce: .22, smearForce: .28, fullCoverage: .75, treadProbe: .018 };

export function rockBrace(volume: HoldVolume, point: Vec3, gap: number, foot?: Limb): Contact | null {
  const { panel, hold } = volume;
  if (!panel || !hasContactSurface(hold, foot ?? 'leftFoot') || !(hold.step > 0)) return null;
  const local = panel.local(point);
  if (!pointInHoldFace(hold, localPoint(hold, local))) return null;
  const top = holdSurfaceAt(volume, local);
  if (!top || local.z < top.point.z - .005 || local.z - top.point.z > Math.min(gap, FOOT_SUPPORT.rockGap)) return null;
  const at = localPoint(hold, top.point);
  const projected = panel.at(top.point);
  if (foot) for (let i = 0; i < 8; i++) {
    const angle = 2 * Math.PI * i / 8;
    const probe = v(local.x + Math.cos(angle) * FOOT_SUPPORT.treadProbe, local.y + Math.sin(angle) * FOOT_SUPPORT.treadProbe);
    const tread = panelContact(volume, probe, foot);
    if (tread) return { ...tread, point: projected, quality: hold.edgeQuality, normal: top.normal,
      surfaceLocal: v(at.x, at.y, top.point.z), treadEdge: true };
  }
  return { hold, point: projected, quality: .5, normal: top.normal, supportNormal: top.normal, wallNormal: panel.normal,
    wallUp: panel.up, surfaceRight: panel.right, surfaceUp: panel.up, surfaceLocal: v(at.x, at.y, top.point.z),
    preferredWorldDirection: top.normal, style: 'sideEdge', auxiliary: 'BraceContact' };
}

export function wallSmear(panel: SegmentFrame, point: Vec3, volumes: readonly HoldVolume[], gap = FOOT_SUPPORT.wallGap): Contact | null {
  const local = panel.local(point);
  if (local.z < -.005 || local.z > gap || Math.abs(local.x) > panel.segment.width / 2 - FOOT_SUPPORT.edgeMargin
    || local.y < FOOT_SUPPORT.edgeMargin || local.y > panel.segment.length - FOOT_SUPPORT.edgeMargin) return null;
  const at = panel.at(v(local.x, local.y, FOOT_SUPPORT.wallDepth));
  if (volumes.some((volume) => volume.panel === panel && pointInHoldFace(volume.hold, localPoint(volume.hold, local))
    && holdSurfaceAt(volume, local))) return null;
  const hold: Hold = { id: '@wall:' + panel.segment.id, type: 'Foothold', position: v(), size: { x: .1, y: .1 },
    shape: 'box', rotationDeg: 0, wallRegion: panel.segment.id, grip: 0, step: 1, sweetSpots: [], effective: { x: .1, y: .1 },
    positionFalloff: 1, edgeQuality: 0, preferredDirection: v(0,0,1), toleranceDeg: 90, directionFalloff: 2,
    friction: panel.segment.material?.friction ?? FOOT_SUPPORT.wallFriction, palmPush: false, hands: false, feet: true, match: true,
    support: { foot: { mode: 'friction' } }, contactCapacity: { allowMatch: true, allowSwap: false, maxFootContacts: 2 }, extensions: {} };
  return { hold, point: at, quality: .5, normal: panel.normal, supportNormal: panel.normal, wallNormal: panel.normal,
    wallUp: panel.up, surfaceRight: panel.right, surfaceUp: panel.up, surfaceLocal: v(local.x, local.y, FOOT_SUPPORT.wallDepth),
    preferredWorldDirection: panel.normal, style: 'sideEdge', auxiliary: 'WallSmear' };
}

export function footSupportFactor(contact: Contact, wrist: Vec3): number {
  if (contact.auxiliary) {
    const normal = contact.normal ?? contact.wallNormal ?? v(0,0,1);
    const compression = dot(unit(sub(wrist, contact.point), v()), normal);
    return (contact.auxiliary === 'WallSmear' ? FOOT_SUPPORT.smearForce : FOOT_SUPPORT.braceForce)
      * clamp01((compression - .08) / .75);
  }
  const placement = contact.placement;
  const coverage = placement?.footMode === 'PartialContact' ? clamp01((placement.coverage ?? 0) / FOOT_SUPPORT.fullCoverage) : 1;
  if (contact.volumeSurface?.mode !== 'friction' && contact.surfaceSupport?.mode !== 'friction') return coverage;
  const normal = contact.normal ?? v(0,0,1);
  return coverage * clamp01((dot(unit(sub(wrist, contact.point), v()), normal) - .08) / .75);
}

export function contactPressure(force: Vec3, normal: Vec3) {
  const pressure = Math.max(0, dot(force, normal));
  return { pressure, friction: distance(force, scale(normal, pressure)) };
}

import { add, angleBetween, clamp, clamp01, cross, dot, length, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, ForceMode, HoldType, Limb } from './model.ts';

export const HOLD_SUPPORT: Record<HoldType, { grip: number; foot: number; friction: number; impact: number; spread: number }> = {
  Jug: { grip: .94, foot: .82, friction: .75, impact: 1.3, spread: 1.10 },
  Crimp: { grip: .47, foot: .64, friction: .65, impact: .54, spread: .64 },
  Sloper: { grip: .63, foot: .58, friction: .69, impact: .68, spread: .48 },
  Pinch: { grip: .62, foot: .67, friction: .73, impact: .78, spread: .72 },
  Pocket: { grip: .57, foot: .61, friction: .65, impact: .70, spread: .71 },
  Edge: { grip: .65, foot: .86, friction: .76, impact: .89, spread: .80 },
  Foothold: { grip: .25, foot: .93, friction: .78, impact: 1, spread: .58 },
  Macro: { grip: .63, foot: .73, friction: .76, impact: .90, spread: .72 },
  Volume: { grip: .54, foot: .78, friction: .72, impact: .87, spread: .64 },
};

export type SupportCone = { mode: ForceMode; normal: Vec3; surface: Vec3; wall: Vec3; preferred: Vec3; friction: number; rays: Vec3[] };

function cone(axis: Vec3, spread: number, count: number): Vec3[] {
  const tangent = unit(cross(Math.abs(axis.y) < .9 ? v(0, 1) : v(1), axis));
  const bitangent = cross(axis, tangent);
  return [axis, ...Array.from({ length: count }, (_, i) => {
    const angle = i * Math.PI * 2 / count;
    return unit(add(axis, scale(add(scale(tangent, Math.cos(angle)), scale(bitangent, Math.sin(angle))), spread)));
  })];
}

function pressureRays(rays: Vec3[], wall: Vec3): Vec3[] {
  const normalComponent = (ray: Vec3) => dot(ray, wall);
  const result = rays.filter((ray) => normalComponent(ray) >= 0);
  // Intersect the friction pyramid with the wall half-space, including its boundary.
  for (const a of result.slice()) for (const b of rays) {
    const out = normalComponent(a), into = normalComponent(b);
    if (out <= 1e-9 || into >= -1e-9) continue;
    const boundary = add(scale(a, -into), scale(b, out));
    if (length(boundary) > 1e-8) result.push(unit(boundary));
  }
  return result;
}

export function supportCone(id: Limb, contact: Contact): SupportCone {
  const { hold } = contact;
  const hand = isHand(id);
  const options = { ...(hand ? hold.support?.hand : hold.support?.foot), ...contact.surfaceSupport };
  const defaults = HOLD_SUPPORT[hold.type];
  const wall = unit(contact.wallNormal ?? v(0, 0, 1));
  const up = contact.wallUp ?? v(0, 1);
  const surface = unit(contact.normal ?? wall);
  const preferred = unit(contact.preferredWorldDirection ?? hold.preferredDirection);
  const friction = clamp(contact.volumeSurface?.friction ?? options?.friction ?? hold.friction ?? defaults.friction, 0, 3);
  const mode = contact.auxiliary ? 'friction' : contact.volumeSurface?.mode ?? options?.mode ?? (hand
    ? contact.style === 'palm' ? 'friction' : (contact.style ?? hold.type.toLowerCase()) === 'sloper' ? 'sloper' : 'grip'
    : (hold.type === 'Volume' || hold.type === 'Sloper' || contact.style === 'palm') ? 'friction' : 'pressure');
  const normal = contact.supportNormal ?? (mode === 'pressure' ? unit(add(scale(up, .94), scale(surface, .45))) : surface);
  let rays: Vec3[];
  if (mode === 'pressure' || mode === 'friction' || mode === 'heelHook' || mode === 'toeHook') {
    // Hook names are reserved. Their default cone remains compressive.
    const angle = contact.footPivot && contact.placement?.footprint.angle;
    const shoeAxis = typeof angle === 'number' ? add(scale(contact.surfaceRight ?? v(1), Math.cos(angle)),
      scale(contact.surfaceUp ?? up, Math.sin(angle))) : null;
    const axis = shoeAxis ? unit(sub(shoeAxis, scale(normal, dot(shoeAxis, normal)))) : null;
    const candidates = cone(normal, friction, 8).map((ray) => {
      if (!axis) return ray;
      const component = scale(normal, dot(ray, normal));
      const tangent = sub(ray, component);
      const along = scale(axis, dot(tangent, axis));
      return unit(add(component, add(scale(along, .76), sub(tangent, along))));
    });
    rays = pressureRays(candidates, contact.volumeSurface ? surface : wall);
  } else {
    const sloper = mode === 'sloper';
    const narrowPocket = contact.placement?.footprint.mode === 'pocket' && contact.placement.fingers;
    const spread = narrowPocket ? .75 + .25 * narrowPocket / 4 : 1;
    const inward = -dot(preferred, surface);
    const axis = sloper ? unit(add(preferred, scale(surface, -.20))) : unit(add(preferred, scale(surface, inward < .3 ? -.44 : 0)));
    rays = cone(axis, (options?.spread ?? defaults.spread * spread) * (.84 + friction * .21), 8);
    if (!sloper) {
      rays.push(preferred, scale(surface, -1));
      if (hold.palmPush) rays.push(...pressureRays(cone(surface, friction, 4), wall));
    } else if (dot(preferred, axis) > .93) rays.push(preferred);
  }
  if (!contact.auxiliary && (contact.allowedWorldDirections?.length || !contact.volumeSurface && options.directions?.length)) {
    const authored = (contact.allowedWorldDirections ?? options.directions ?? []).map((ray) => unit(ray));
    const compressive = mode === 'pressure' || mode === 'friction' || mode === 'heelHook' || mode === 'toeHook';
    rays = compressive ? authored.filter((ray) => {
      const pressure = dot(ray, normal);
      return pressure > 0 && dot(ray, contact.volumeSurface ? surface : wall) >= -1e-9 && length(sub(ray, scale(normal, pressure))) <= friction * pressure + 1e-9;
    }) : authored;
  }
  return { mode, normal, surface, wall, preferred, friction, rays };
}

export function forceQuality(contact: Contact, force: Vec3): number {
  if (contact.auxiliary || contact.surfaceSupport?.mode === 'friction' || contact.volumeSurface?.mode !== undefined && contact.volumeSurface.mode !== 'grip') return 1;
  if (length(force) < 1e-7) return 1;
  const angle = angleBetween(contact.preferredWorldDirection ?? contact.hold.preferredDirection, force);
  return clamp01(1 - (angle / rad(Math.max(.5, contact.hold.toleranceDeg))) ** contact.hold.directionFalloff);
}

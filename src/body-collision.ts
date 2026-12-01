import { DEFAULT_BODY } from './config.ts';
import { blend, clamp, distance, dot, length, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import type { Body, Limb } from './model.ts';
import type { LimbSolution, Skeleton } from './rig.ts';
import { hitSurface, holdSurfaceAt } from './route-geometry.ts';
import type { HoldVolume } from './route-geometry.ts';
import type { SegmentFrame } from './wall-segments.ts';

export const BODY_COLLISION = { skin: .005, padContact: .008, sampleStep: .043,
  head: .132, torso: .091, pelvis: .086, upperArm: .034, forearm: .026, thigh: .043, shin: .033 };
type Collider = { part: string; a: Vec3; b: Vec3; r: number; tip?: number; contactEnd?: Vec3 };
export type BodyCollision = { part: string; obstacle: string; kind: 'wall' | 'hold'; depth: number; normal: Vec3; point: Vec3 };

function limbColliders(body: Body, id: Limb, { root, joint, wrist, end }: LimbSolution): Collider[] {
  const height = body.heightCm / DEFAULT_BODY.heightCm;
  const hand = isHand(id);
  const pad = (hand ? body.handWidthCm : body.footWidthCm) / 100 * (hand ? .32 : .33);
  return [
    { part: id + 'Upper', a: root, b: joint, r: (hand ? BODY_COLLISION.upperArm : BODY_COLLISION.thigh) * height },
    { part: id + 'Lower', a: joint, b: wrist, r: (hand ? BODY_COLLISION.forearm : BODY_COLLISION.shin) * height,
      tip: (hand ? .012 : .016) * height, contactEnd: end },
    { part: id + 'End', a: wrist, b: end, r: pad, tip: BODY_COLLISION.padContact },
  ];
}

export function bodyColliders(body: Body, rig: Skeleton): Collider[] {
  const height = body.heightCm / DEFAULT_BODY.heightCm;
  const torso = BODY_COLLISION.torso * (body.shoulderWidthCm / DEFAULT_BODY.shoulderWidthCm);
  const hip = BODY_COLLISION.pelvis * (body.hipWidthCm / DEFAULT_BODY.hipWidthCm);
  const head = rig.head;
  return [
    { part: 'head', a: head, b: head, r: BODY_COLLISION.head * height },
    { part: 'torso', a: rig.pelvis, b: rig.chest, r: torso },
    { part: 'pelvis', a: rig.pelvis, b: rig.pelvis, r: hip },
    ...LIMBS.flatMap((id) => limbColliders(body, id, rig.limbs[id])),
  ];
}

function boxDistance(p: Vec3, min: Vec3, max: Vec3) {
  const closest = v(clamp(p.x, min.x, max.x), clamp(p.y, min.y, max.y), clamp(p.z, min.z, max.z));
  const gap = sub(p, closest);
  if (length(gap) > 1e-8) return { distance: length(gap), normal: unit(gap) };
  const sides = [[p.z - max.z, v(0, 0, 1)], [min.z - p.z, v(0, 0, -1)],
    [p.y - max.y, v(0, 1)], [min.y - p.y, v(0, -1)],
    [p.x - max.x, v(1)], [min.x - p.x, v(-1)]] as const;
  const [signed, normal] = sides.reduce((a, b) => a[0] >= b[0] ? a : b);
  return { distance: signed, normal };
}

function rockDistance(volume: HoldVolume, point: Vec3, radius: number) {
  const { worldMin, worldMax } = volume;
  const box = boxDistance(point, worldMin, worldMax);
  if (box.distance > radius) return null;
  const local = volume.panel?.local(point) ?? point;
  const inside = local.z >= volume.back && local.z <= volume.front && volume.planes
    .every(({ normal, offset }) => dot(normal, local) >= offset)
    && local.z <= (holdSurfaceAt(volume, local)?.point.z ?? -Infinity);
  let best = Infinity, normal = volume.normal;
  for (const face of volume.surfaces) {
    const d = dot(sub(point, face.points[0]), face.normal);
    if (Math.abs(d) >= best || (!inside && Math.abs(d) > radius)) continue;
    const projected = sub(point, scale(face.normal, d));
    if (hitSurface(face.points, face.normal, projected)) {
      best = Math.abs(d); normal = d >= 0 || inside ? face.normal : scale(face.normal, -1);
      continue;
    }
    for (const [i, a] of face.points.entries()) {
      const edge = sub(face.points[(i + 1) % face.points.length], a);
      const to = sub(point, a);
      const delta = sub(to, scale(edge, clamp(dot(to, edge) / dot(edge, edge), 0, 1)));
      const d = length(delta);
      if (d < best) { best = d; normal = inside ? face.normal : unit(delta, face.normal); }
    }
  }
  return best === Infinity ? null : { distance: best * (inside ? -1 : 1), normal };
}

const canMeet = (a: Vec3, b: Vec3, lo: Vec3, hi: Vec3, r: number) =>
  Math.max(a.x, b.x) + r >= lo.x && Math.min(a.x, b.x) - r <= hi.x
  && Math.max(a.y, b.y) + r >= lo.y && Math.min(a.y, b.y) - r <= hi.y
  && Math.max(a.z, b.z) + r >= lo.z && Math.min(a.z, b.z) - r <= hi.z;

function collide(parts: readonly Collider[], panels: readonly SegmentFrame[], volumes: readonly HoldVolume[]): BodyCollision | undefined {
  let deepest: BodyCollision | undefined;
  for (const { part, a, b, r, tip, contactEnd } of parts) {
    const walls = panels.flatMap((panel) => {
      const from = panel.local(a), to = panel.local(b);
      return canMeet(from, to, panel.collision.min, panel.collision.max, r) ? [{ panel, from, to }] : [];
    });
    const rocks = volumes.filter(({ worldMin, worldMax }) => canMeet(a, b, worldMin, worldMax, r));
    if (!walls.length && !rocks.length) continue;
    const samples = Math.ceil(distance(a, b) / BODY_COLLISION.sampleStep);
    const terminal = part.endsWith('End');
    const rockData = rocks.map((rock) => {
      const endpoint = terminal || contactEnd ? rockDistance(rock, contactEnd ?? b, .048) : null;
      return { rock, seated: endpoint && endpoint.distance >= -BODY_COLLISION.skin && endpoint.distance <= .043 };
    });
    for (let i = 0; i <= samples; i++) {
      const t = samples ? i / samples : 0;
      const radius = tip === undefined ? r : r * (1 - t) + tip * t;
      const point = blend(a, b, t);
      const skin = terminal ? BODY_COLLISION.skin + .004 * t : BODY_COLLISION.skin;
      const record = (obstacle: string, kind: BodyCollision['kind'], signed: number, normal: Vec3) => {
        const depth = radius - signed;
        if (depth > skin && depth > (deepest?.depth ?? 0)) deepest = { part, obstacle, kind, depth, normal, point };
      };
      for (const { panel, from, to } of walls) {
        const { min, max } = panel.collision;
        const answer = boxDistance(blend(from, to, t), min, max);
        record(panel.segment.id, 'wall', answer.distance, panel.vector(answer.normal));
      }
      for (const { rock, seated } of rockData) {
        const answer = rockDistance(rock, point, radius);
        if (!answer) continue;
        // Pads wrap a contact surface. Use the existing solid centerline for that rock
        // while keeping full thickness against neighboring solids and the wall.
        const compression = seated ? terminal ? radius + .002 : (handPart(part) ? .014 : .010) * t ** 3 : 0;
        record(rock.id, 'hold', answer.distance + compression, answer.normal);
      }
    }
  }
  return deepest;
}

const handPart = (part: string) => part.includes('Hand');

export function bodyCollision(body: Body, rig: Skeleton, panels: readonly SegmentFrame[], volumes: readonly HoldVolume[]) {
  return collide(bodyColliders(body, rig), panels, volumes);
}

export function limbCollision(body: Body, id: Limb, limb: LimbSolution, panels: readonly SegmentFrame[], volumes: readonly HoldVolume[]) {
  return collide(limbColliders(body, id, limb), panels, volumes);
}

export function sweepBody(body: Body, before: Skeleton, after: Skeleton, panels: readonly SegmentFrame[], volumes: readonly HoldVolume[]) {
  const previous = bodyColliders(body, before), next = bodyColliders(body, after);
  const travel = Math.max(...next.map(({ a, b }, i) => Math.max(distance(a, previous[i].a), distance(b, previous[i].b))));
  const steps = Math.min(7, Math.ceil(travel / BODY_COLLISION.sampleStep));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const hit = collide(next.map((shape, j) => ({ ...shape, a: blend(previous[j].a, shape.a, t), b: blend(previous[j].b, shape.b, t),
      contactEnd: shape.contactEnd && blend(previous[j].contactEnd!, shape.contactEnd, t) })), panels, volumes);
    if (hit) return hit;
  }
}

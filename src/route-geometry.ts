import { add, blend, clamp, distance, rad, rotateZ, scale, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import type { Hold, RouteData } from './model.ts';
import { LIMBS } from './model.ts';
import type { Skeleton } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { tracePanels } from './wall-segments.ts';

const ellipse = Array.from({ length: 20 }, (_, i) => {
  const angle = i * Math.PI * 2 / 20;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});
const outlines: Record<Hold['shape'], readonly Vec2[]> = {
  ellipse,
  box: [v(-1, -1), v(1, -1), v(1, 1), v(-1, 1)],
  wedge: [v(-.5, -1), v(.5, -1), v(1, 1), v(-1, 1)],
  rail: [v(-1,-.4), v(-.78,-1), v(.75,-1), v(1,-.3), v(.87,.84), v(-.86,1)],
  facet: [v(-1,-.38), v(-.53,-1), v(.68,-.88), v(1,.16), v(.32,1), v(-.72,.79)],
  asymmetric: [v(-1,-.55), v(.42,-1), v(1,-.10), v(.74,.89), v(-.77,1)],
};

export type HoldVolume = ReturnType<typeof holdVolume>;
export type RouteLandmark = 'start' | 'finish';
const collisionSkin = .0015;
const edgeTolerance = 1e-8;

export function holdVolume(hold: Hold, panel?: SegmentFrame) {
  const front = hold.position.z;
  const back = hold.baseDepth ?? 0;
  const depth = front - back;
  const face = outlines[hold.shape].map((point) => {
    const offset = rotateZ(v(point.x * hold.size.x, point.y * hold.size.y), rad(hold.rotationDeg));
    return v(hold.position.x + offset.x, hold.position.y + offset.y, front);
  });
  const base = face.map((point) => v(point.x, point.y, back));
  const planes = face.map((a, i) => {
    const b = face[(i + 1) % face.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const span = Math.hypot(dx, dy);
    const normal = v(-dy / span, dx / span);
    return { normal, offset: normal.x * a.x + normal.y * a.y };
  });
  const bounds = {
    minX: Math.min(...face.map((p) => p.x)), maxX: Math.max(...face.map((p) => p.x)),
    minY: Math.min(...face.map((p) => p.y)), maxY: Math.max(...face.map((p) => p.y)),
  };
  const worldFace = panel ? face.map(panel.at) : face;
  const worldBase = panel ? base.map(panel.at) : base;
  const solid = [...worldFace, ...worldBase];
  const worldMin = v(Math.min(...solid.map((p) => p.x)), Math.min(...solid.map((p) => p.y)), Math.min(...solid.map((p) => p.z)));
  const worldMax = v(Math.max(...solid.map((p) => p.x)), Math.max(...solid.map((p) => p.y)), Math.max(...solid.map((p) => p.z)));
  return { id: hold.id, hold, face: worldFace, base: worldBase, depth, bounds, planes, front, back, panel,
    point: panel ? panel.at(hold.position) : hold.position, worldMin, worldMax, normal: panel?.normal ?? v(0, 0, 1) };
}

export function pointInHoldFace(hold: Hold, local: Vec2): boolean {
  const outline = outlines[hold.shape];
  const x = local.x / hold.size.x;
  const y = local.y / hold.size.y;
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length];
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= -edgeTolerance;
  });
}

export function routeLandmarks(route: RouteData): Map<string, RouteLandmark> {
  const landmarks = new Map<string, RouteLandmark>();
  for (const { holdId } of Object.values(route.initialContacts)) landmarks.set(holdId, 'start');
  for (const holdId of route.finishHoldIds) landmarks.set(holdId, 'finish');
  return landmarks;
}

export type PathObstacle = { holdId: string; point: Vec3; ratio: number };

export function reachPathPoint(from: Vec3, to: Vec3, progress: number, adjusting: boolean, normal = v(0, 0, 1)): Vec3 {
  const point = blend(from, to, progress);
  return adjusting ? point : add(point, scale(normal, 4 * progress * (1 - progress) * clamp(distance(from, to) * .24, .025, .075)));
}

export function reachPathObstacle(volumes: readonly HoldVolume[], from: Vec3, to: Vec3, adjusting: boolean, normal?: Vec3,
  panels: readonly SegmentFrame[] = []): PathObstacle | null {
  const pieces = adjusting ? 1 : 16;
  let previous = from;
  for (let i = 1; i <= pieces; i++) {
    const next = reachPathPoint(from, to, i / pieces, adjusting, normal);
    const wall = tracePanels(panels, previous, next);
    if (wall) return { holdId: wall, point: next, ratio: i / pieces };
    const hit = traceHoldPath(volumes, previous, next);
    if (hit) return { ...hit, ratio: (i - 1 + hit.ratio) / pieces };
    previous = next;
  }
  return null;
}

export function traceHoldPath(volumes: readonly HoldVolume[], from: Vec3, to: Vec3): PathObstacle | null {
  let first: PathObstacle | null = null;
  for (const volume of volumes) {
    const { worldMin, worldMax, panel } = volume;
    if (Math.max(from.x, to.x) < worldMin.x || Math.min(from.x, to.x) > worldMax.x
      || Math.max(from.y, to.y) < worldMin.y || Math.min(from.y, to.y) > worldMax.y
      || Math.max(from.z, to.z) < worldMin.z || Math.min(from.z, to.z) > worldMax.z) continue;
    const t = volumeIntersection(volume, panel ? panel.local(from) : from, panel ? panel.local(to) : to);
    if (t !== null && (first === null || t < first.ratio)) first = { holdId: volume.id, point: blend(from, to, t), ratio: t };
  }
  return first;
}

function volumeIntersection(volume: HoldVolume, from: Vec3, to: Vec3): number | null {
  const { bounds, back, depth, planes } = volume;
  const front = volume.front - collisionSkin;
  if (depth <= collisionSkin || Math.min(from.z, to.z) >= front || Math.max(from.z, to.z) <= back
    || Math.min(from.x, to.x) >= bounds.maxX || Math.max(from.x, to.x) <= bounds.minX
    || Math.min(from.y, to.y) >= bounds.maxY || Math.max(from.y, to.y) <= bounds.minY) return null;
  let enter = 0;
  let exit = 1;
  const clip = (atStart: number, atEnd: number) => {
    if (atStart <= 0 && atEnd <= 0) return false;
    if (atStart >= 0 && atEnd >= 0) return true;
    const fraction = atStart / (atStart - atEnd);
    if (atStart < 0) enter = Math.max(enter, fraction);
    else exit = Math.min(exit, fraction);
    return enter < exit - edgeTolerance;
  };
  if (!clip(from.z - back, to.z - back) || !clip(front - from.z, front - to.z)) return null;
  for (const { normal, offset } of planes) {
    if (!clip(normal.x * from.x + normal.y * from.y - offset, normal.x * to.x + normal.y * to.y - offset)) return null;
  }
  return enter;
}

export function limbObstacle(volumes: readonly HoldVolume[], rig: Skeleton): string | null {
  for (const id of LIMBS) {
    const { root, joint, wrist, end } = rig.limbs[id];
    const hit = traceHoldPath(volumes, root, joint) ?? traceHoldPath(volumes, joint, wrist) ?? traceHoldPath(volumes, wrist, end);
    if (hit) return hit.holdId;
  }
  return null;
}

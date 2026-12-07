import { add, cross, distance, dot, length, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { reachPathObstacle } from './route-geometry.ts';
import type { HoldVolume, PathObstacle } from './route-geometry.ts';
import type { SegmentFrame } from './wall-segments.ts';

export const AVOIDANCE = { clearance: .041, maximumLift: .36, previewLimit: 8, directCandidates: 3, sampleLength: .047, maximumRadius: .38 };
export type AvoidanceReport = { original: Vec3[]; candidates: Vec3[][]; path: readonly Vec3[]; obstacle: string;
  reason: string; extra: number };

export function pathLength(points: readonly Vec3[]) {
  return points.slice(1).reduce((sum, p, n) => sum + distance(points[n], p), 0);
}

export function avoidancePaths(from: Vec3, to: Vec3, hit: PathObstacle, volumes: readonly HoldVolume[],
  panels: readonly SegmentFrame[], panel: SegmentFrame | undefined, clearance: number, flexibility: number) {
  const rock = volumes.find(({ id }) => hit.holdId === id);
  if (!rock || distance(from, to) < .008) return [];
  const normal = panel?.normal ?? rock.normal;
  const up = panel?.up ?? v(0, 1);
  const delta = sub(to, from);
  const tangent = unit(sub(delta, scale(normal, dot(delta, normal))), up);
  const side = unit(cross(normal, tangent));
  const vertices = rock.surfaces.flatMap(({ points }) => points);
  const hi = (axis: Vec3) => Math.max(...vertices.map((p) => dot(p, axis)));
  const low = (axis: Vec3) => Math.min(...vertices.map((p) => dot(p, axis)));
  const out = (point: Vec3, level: number) => add(point, scale(normal, Math.max(0, level - dot(point, normal))));
  const front = hi(normal) + clearance;
  const budget = AVOIDANCE.maximumRadius * (.72 + .28 * flexibility / 100);
  const lead = (point: Vec3, axis: Vec3, level: number) => add(point, scale(axis, level - dot(point, axis)));
  const routes: Vec3[][] = [];
  for (const gap of [0, .035]) {
    if (front + gap - Math.min(dot(from, normal), dot(to, normal)) <= AVOIDANCE.maximumLift)
      routes.push([out(from, front + gap), out(to, front + gap)]);
  }
  for (const [axis, level] of [[side, hi(side) + clearance], [side, low(side) - clearance], [up, hi(up) + clearance],
    [up, low(up) - clearance]] as const) {
    for (const lift of [.018, .065]) {
      if (Math.max(Math.abs(level - dot(from, axis)), Math.abs(level - dot(to, axis))) > budget) continue;
      const a = add(from, scale(normal, lift)), b = add(to, scale(normal, lift));
      routes.push([a, lead(a, axis, level), lead(b, axis, level), b]);
    }
  }
  return routes.filter((via) => !reachPathObstacle(volumes, from, to, false, undefined, panels, 0, via))
    .sort((a, b) => pathLength([from, ...a, to]) - pathLength([from, ...b, to])).slice(0, AVOIDANCE.previewLimit);
}

export function detourEnergy(base: number, travel: number, direct: number, coordination: number, flexibility: number, load: number) {
  const surplus = Math.max(0, travel / Math.max(.09, direct) - 1);
  return base * Math.min(1.25, surplus) * (.67 + .28 * (1 - coordination / 100)
    + .20 * (1 - flexibility / 100) + .16 * Math.min(1.5, load));
}

export function queuedGoal(from: Vec3, path: Vec3[], maxStep: number) {
  while (path.length && distance(from, path[0]) < .003) path.shift();
  if (!path.length) return null;
  const direction = sub(path[0], from);
  return add(from, scale(direction, Math.min(1, maxStep / length(direction))));
}

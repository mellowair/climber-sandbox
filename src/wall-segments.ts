import { add, blend, clamp, distance, dot, mix, rad, scale, sub, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { Hold, RouteData, WallSegment } from './model.ts';

export type SegmentFrame = ReturnType<typeof makeFrame>;

export function reachSectionRadius(root: Vec3, point: Vec3, length: number, panel?: SegmentFrame): number {
  const depth = dot(sub(root, point), panel?.normal ?? v(0, 0, 1));
  return Math.sqrt(Math.max(0, length ** 2 - depth ** 2));
}

function makeFrame(segment: WallSegment, origin: Vec3, start: number, holds: readonly Hold[]) {
  const a = rad(segment.angle);
  const h = rad(segment.yaw ?? 0);
  const right = v(Math.cos(h), 0, -Math.sin(h));
  const up = v(Math.sin(h) * Math.sin(a), Math.cos(a), Math.cos(h) * Math.sin(a));
  const normal = v(Math.sin(h) * Math.cos(a), -Math.sin(a), Math.cos(h) * Math.cos(a));
  const vector = ({ x, y, z }: Vec3) => v(right.x * x + up.x * y + normal.x * z,
    right.y * x + up.y * y + normal.y * z, right.z * x + up.z * y + normal.z * z);
  const at = (local: Vec3) => add(origin, vector(local));
  const local = (world: Vec3) => {
    const delta = sub(world, origin);
    return v(dot(delta, right), dot(delta, up), dot(delta, normal));
  };
  const half = segment.width / 2;
  const face = [at(v(-half, 0)), at(v(half, 0)), at(v(half, segment.length)), at(v(-half, segment.length))];
  return { segment, origin, start, end: start + segment.length, face, right, up, normal, at, local, vector, holds,
    finish: at(v(0, segment.length)),
    collision: { min: v(-half, 0, -segment.thickness), max: v(half, segment.length, 0) },
  };
}

export function wallFrames(route: RouteData): SegmentFrame[] {
  const result: SegmentFrame[] = [];
  for (const spec of route.segments ?? []) {
    const previous = spec.after ? result.find((item) => item.segment.id === spec.after) : result.at(-1);
    if (spec.after && !previous) throw new Error(`Unknown upstream wall segment ${spec.after}`);
    const origin = spec.origin ?? previous?.finish ?? v();
    result.push(makeFrame(spec, origin, previous?.end ?? 0, route.holds.filter((hold) => hold.wallRegion === spec.id)));
  }
  return result;
}

export function wallBounds(panels: readonly SegmentFrame[], fallback: RouteData['bounds']): RouteData['bounds'] {
  if (!panels.length) return fallback;
  const points = panels.flatMap(({ face }) => face);
  return { minX: Math.min(...points.map((p) => p.x)), maxX: Math.max(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)), maxY: Math.max(...points.map((p) => p.y)) + .24,
    minZ: Math.min(...points.map((p) => p.z)) - .5, maxZ: Math.max(...points.map((p) => p.z)) + 1.15 };
}

/** The closest point on the finite outside face, with a signed normal distance locally. */
export function nearestPanel(panels: readonly SegmentFrame[], point: Vec3, preferred?: string): SegmentFrame | undefined {
  let best: SegmentFrame | undefined;
  let score = Infinity;
  for (const panel of panels) {
    const p = panel.local(point);
    const { min, max } = panel.collision;
    const d = Math.hypot(p.x - clamp(p.x, min.x, max.x), p.y - clamp(p.y, min.y, max.y), p.z)
      - (panel.segment.id === preferred ? .025 : 0);
    if (d < score) { score = d; best = panel; }
  }
  return best;
}

export function stripPoint(panels: readonly SegmentFrame[], along: number, x: number, depth: number) {
  const last = panels.at(-1)!;
  const s = clamp(along, 0, last.end);
  const panel = panels.find((part) => s <= part.end) ?? last;
  return { panel, point: panel.at(v(x, s - panel.start, depth)) };
}

export function tracePanels(panels: readonly SegmentFrame[], from: Vec3, to: Vec3, clearance = 0): string | undefined {
  for (const panel of panels) {
    const a = panel.local(from);
    const b = panel.local(to);
    const { min, max } = panel.collision;
    let enter = 0;
    let exit = 1;
    for (const axis of ['x', 'y', 'z'] as const) {
      const lo = axis === 'z' ? min.z - clearance : min[axis] + .00002;
      const hi = axis === 'z' ? max.z + clearance - .0015 : max[axis] - .00002;
      const travel = b[axis] - a[axis];
      if (Math.abs(travel) < 1e-9) {
        if (a[axis] <= lo || a[axis] >= hi) { enter = 2; break; }
        continue;
      }
      const u = (lo - a[axis]) / travel;
      const w = (hi - a[axis]) / travel;
      enter = Math.max(enter, Math.min(u, w));
      exit = Math.min(exit, Math.max(u, w));
      if (enter >= exit) break;
    }
    if (enter < exit) return panel.segment.id;
  }
  return undefined;
}

function offsetEnds(panels: readonly SegmentFrame[], panel: SegmentFrame, depth: number) {
  const i = panels.indexOf(panel);
  const joint = (normal: Vec3, neighbor?: SegmentFrame) =>
    neighbor ? scale(add(normal, neighbor.normal), depth / Math.max(.4, 1 + dot(normal, neighbor.normal))) : scale(normal, depth);
  return [add(panel.origin, joint(panel.normal, panels[i - 1])), add(panel.finish, joint(panel.normal, panels[i + 1]))] as const;
}

export function stripAlong(panels: readonly SegmentFrame[], panel: SegmentFrame, point: Vec3): number {
  const local = panel.local(point);
  const [a, b] = offsetEnds(panels, panel, local.z).map(panel.local);
  return panel.start + panel.segment.length * clamp((local.y - a.y) / Math.max(.01, b.y - a.y), 0, 1);
}

/** The constant-clearance strip uses a common miter at each fold. */
export function followStrip(panels: readonly SegmentFrame[], along: number, point: Vec3,
  x: number, dy: number, depth: number, maxStep: number) {
  const s = clamp(along + dy, 0, panels.at(-1)!.end);
  const panel = panels.find((part) => s <= part.end) ?? panels.at(-1)!;
  const [a, b] = offsetEnds(panels, panel, depth);
  const progress = (s - panel.start) / panel.segment.length;
  const next = add(blend(a, b, progress), scale(panel.right, x));
  const span = distance(point, next);
  const fraction = span <= maxStep ? 1 : maxStep / span;
  return { panel, along: mix(along, s, fraction), point: blend(point, next, fraction) };
}

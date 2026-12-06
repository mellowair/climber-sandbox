import { add, blend, dot, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { RouteData } from './model.ts';
import type { SegmentFrame } from './wall-segments.ts';

export const GYM_SUN = unit(v(-.55, .51, .64));
export const GYM_WALL_PALETTE = [0xd5b58c, 0xcbb997, 0xc9aa84, 0xb7a787, 0x959f93] as const;

type Bounds = RouteData['bounds'];
type FloorArea = { minX: number; maxX: number; minZ: number; maxZ: number };

function skylights(bounds: Bounds) {
  const width = bounds.maxX - bounds.minX;
  const middle = (bounds.minX + bounds.maxX) * .5;
  const height = bounds.maxY + 1.24;
  return [[-.535, -.403], [-.374, -.195], [-.166, -.037]].map(([left, right]) => ({
    minX: middle + width * left, maxX: middle + width * right, minZ: 2.85, maxZ: 10.85, height,
  }));
}

function clip(points: readonly Vec3[], axis: 'x' | 'y', boundary: number, sign: number): Vec3[] {
  const result: Vec3[] = [];
  for (const [i, start] of points.entries()) {
    const end = points[(i + 1) % points.length];
    const from = sign * (start[axis] - boundary), to = sign * (end[axis] - boundary);
    if (from >= 0) result.push(start);
    if ((from >= 0) !== (to >= 0)) result.push(blend(start, end, from / (from - to)));
  }
  return result;
}

function windowLight(bounds: Bounds, origin: Vec3, horizontal: Vec3, vertical: Vec3, normal: Vec3,
  rect: { minX: number; maxX: number; minY: number; maxY: number }): Vec3[][] {
  const incidence = dot(normal, GYM_SUN);
  if (incidence < .12) return [];
  return skylights(bounds).flatMap(({ minX, maxX, minZ, maxZ, height }) => {
    const corners = [v(minX, height, minZ), v(maxX, height, minZ), v(maxX, height, maxZ), v(minX, height, maxZ)];
    const local = corners.map((point) => {
      const relative = sub(point, origin);
      const projected = sub(relative, scale(GYM_SUN, dot(relative, normal) / incidence));
      return v(dot(projected, horizontal), dot(projected, vertical));
    });
    const polygon = clip(clip(clip(clip(local, 'x', rect.minX, 1), 'x', rect.maxX, -1), 'y', rect.minY, 1), 'y', rect.maxY, -1);
    return polygon.length < 3 ? [] : [polygon.map(({ x, y }) => add(origin, add(scale(horizontal, x), scale(vertical, y))))];
  });
}

export function wallWindowLight(bounds: Bounds, panel: SegmentFrame): Vec3[][] {
  const { width, length } = panel.segment;
  return windowLight(bounds, panel.origin, panel.right, panel.up, panel.normal,
    { minX: -width / 2, maxX: width / 2, minY: 0, maxY: length });
}

export function floorWindowLight(bounds: Bounds, height: number, area?: FloorArea): Vec3[][] {
  return windowLight(bounds, v(0, height), v(1), v(0, 0, 1), v(0, 1), {
    minX: area?.minX ?? bounds.minX - 6.7, maxX: area?.maxX ?? bounds.maxX + 6.7,
    minY: area?.minZ ?? .12, maxY: area?.maxZ ?? 7,
  });
}

export function shadowOnFloor(point: Vec3): Vec3 {
  return sub(point, scale(GYM_SUN, point.y / GYM_SUN.y));
}

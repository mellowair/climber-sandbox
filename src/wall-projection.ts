import { add, clamp, dot, rad, scale, sub, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';

export type ProjectionMode = 'orthographic' | 'perspective';
/** Positive pitch looks down from above the subject. */
export type WallView = { yaw: number; pitch: number; distance?: number; mode?: ProjectionMode };
export const DEFAULT_WALL_VIEW = { yaw: 35, pitch: 10, distance: 9, mode: 'orthographic' } as const satisfies Required<WallView>;
export const WALL_VIEW_LIMITS = { yaw: [-65, 65], pitch: [0, 34] } as const;
export const WALL_DISTANCE_LIMITS = [6, 24] as const;

export function wallClimbView(base: Required<WallView>, wallAngle: number, section?: Partial<Pick<WallView, 'yaw' | 'pitch'>>): Required<WallView> {
  const steepness = clamp(wallAngle, 0, 90);
  const side = Math.sign(base.yaw) || 1;
  const yaw = section?.yaw ?? side * (15 + steepness * .25);
  const pitch = section?.pitch ?? Math.min(base.pitch, 8 - steepness * .085);
  return { ...base, yaw: clamp(yaw, ...WALL_VIEW_LIMITS.yaw), pitch: clamp(pitch, ...WALL_VIEW_LIMITS.pitch) };
}

/** Fixed world-space view. In perspective, the depth coordinate interpolates as reciprocal range. */
export class WallProjection {
  private right: Vec3 = { x: 1, y: 0, z: 0 };
  private up: Vec3 = { x: 0, y: 1, z: 0 };
  private near: Vec3 = { x: 0, y: 0, z: 1 };
  private determinant = 1;
  private perspective = false;
  private distance: number = DEFAULT_WALL_VIEW.distance;
  private imageOrigin = v();
  private eye = v();

  constructor(angle = 0, view: WallView = DEFAULT_WALL_VIEW, pivot = v()) { this.set(angle, view, pivot); }

  set(angle: number, view: WallView, pivot = v()): void {
    const yaw = rad(clamp(view.yaw, ...WALL_VIEW_LIMITS.yaw));
    const pitch = rad(clamp(view.pitch, ...WALL_VIEW_LIMITS.pitch));
    const wall = rad(angle);
    const local = (x: number, y: number, z: number): Vec3 =>
      ({ x, y: y * Math.cos(wall) + z * Math.sin(wall), z: z * Math.cos(wall) - y * Math.sin(wall) });
    this.right = local(Math.cos(yaw), 0, -Math.sin(yaw));
    this.up = local(-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch));
    this.near = local(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.determinant = this.right.x * this.up.y - this.right.y * this.up.x;
    this.perspective = view.mode === 'perspective';
    this.distance = clamp(view.distance ?? DEFAULT_WALL_VIEW.distance, ...WALL_DISTANCE_LIMITS);
    this.imageOrigin = this.basis(pivot);
    this.eye = add(pivot, scale(this.near, this.distance));
  }

  private basis(point: Vec2 | Vec3): Vec3 {
    const z = 'z' in point ? point.z : 0;
    const { x, y } = point;
    return {
      x: this.right.x * x + this.right.y * y + this.right.z * z,
      y: this.up.x * x + this.up.y * y + this.up.z * z,
      z: this.near.x * x + this.near.y * y + this.near.z * z,
    };
  }

  project(point: Vec2 | Vec3): Vec3 {
    const p = this.basis(point);
    if (!this.perspective) return p;
    const base = this.imageOrigin;
    const factor = this.distance / Math.max(.15, this.distance - (p.z - base.z));
    return v(base.x + (p.x - base.x) * factor, base.y + (p.y - base.y) * factor, (factor - 1) * this.distance + base.z);
  }

  direction(vector: Vec3, at = v()): Vec3 {
    if (!this.perspective) return this.basis(vector);
    // A local differential preserves the direction in which a tangent motion appears on screen.
    const p = this.basis(at), axis = this.basis(vector), base = this.imageOrigin;
    const range = Math.max(.15, this.distance - (p.z - base.z));
    const factor = this.distance / range;
    return v(factor * (axis.x + (p.x - base.x) * axis.z / range),
      factor * (axis.y + (p.y - base.y) * axis.z / range), factor * factor * axis.z);
  }

  frameForRendering() {
    return { right: this.right, up: this.up, near: this.near, eye: this.eye, imageOrigin: this.imageOrigin,
      perspective: this.perspective, distance: this.distance };
  }

  facing(normal: Vec3, at = v()): boolean {
    return dot(this.perspective ? sub(this.eye, at) : this.near, normal) > .0001;
  }

  atDepth(point: Vec2, z = 0): Vec3 {
    if (this.perspective) return this.hitPlane(point, v(0,0,z), v(0,0,1)) ?? v(0,0,z);
    const x = point.x - this.right.z * z;
    const y = point.y - this.up.z * z;
    const det = this.determinant;
    if (Math.abs(det) < .015) {
      // Near edge-on, XY manipulation must remain bounded.
      return { x: this.right.x * x + this.up.x * y, y: this.right.y * x + this.up.y * y, z };
    }
    return { x: (this.up.y * x - this.right.y * y) / det, y: (this.right.x * y - this.up.x * x) / det, z };
  }

  planeDirection(point: Vec2, right: Vec3, up: Vec3, at = v()): Vec2 {
    const a = this.direction(right, at), b = this.direction(up, at);
    const d = a.x * b.y - a.y * b.x;
    if (Math.abs(d) < .015) return { x: a.x * point.x + a.y * point.y, y: b.x * point.x + b.y * point.y };
    return { x: (b.y * point.x - b.x * point.y) / d, y: (a.x * point.y - a.y * point.x) / d };
  }

  hitPlane(point: Vec2, origin: Vec3, normal: Vec3, tolerance = .015): Vec3 | null {
    if (this.perspective) {
      const ray = sub(add(scale(this.right, (point.x - this.imageOrigin.x) / this.distance),
        scale(this.up, (point.y - this.imageOrigin.y) / this.distance)), this.near);
      const tilt = dot(ray, normal);
      if (Math.abs(tilt) < tolerance) return null;
      const range = dot(sub(origin, this.eye), normal) / tilt;
      return range > .15 ? add(this.eye, scale(ray, range)) : null;
    }
    const ray = add(scale(this.right, point.x), scale(this.up, point.y));
    const tilt = dot(this.near, normal);
    return Math.abs(tilt) < tolerance ? null : add(ray, scale(this.near, dot(sub(origin, ray), normal) / tilt));
  }
}

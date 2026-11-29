import { add, clamp, dot, rad, scale, sub } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';

export type WallView = { yaw: number; pitch: number };
export const DEFAULT_WALL_VIEW: WallView = { yaw: 23, pitch: 17 };
export const WALL_VIEW_LIMITS = { yaw: [-65, 65], pitch: [0, 34] } as const;

/** Orthographic view of world metres for the segmented wall. Larger Z is nearer the camera. */
export class WallProjection {
  private right: Vec3 = { x: 1, y: 0, z: 0 };
  private up: Vec3 = { x: 0, y: 1, z: 0 };
  private near: Vec3 = { x: 0, y: 0, z: 1 };
  private determinant = 1;

  constructor(angle = 0, view = DEFAULT_WALL_VIEW) { this.set(angle, view); }

  set(angle: number, view: WallView): void {
    const yaw = rad(clamp(view.yaw, ...WALL_VIEW_LIMITS.yaw));
    const pitch = rad(clamp(view.pitch, ...WALL_VIEW_LIMITS.pitch));
    const wall = rad(angle);
    const local = (x: number, y: number, z: number): Vec3 =>
      ({ x, y: y * Math.cos(wall) + z * Math.sin(wall), z: z * Math.cos(wall) - y * Math.sin(wall) });
    this.right = local(Math.cos(yaw), 0, -Math.sin(yaw));
    this.up = local(Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch));
    this.near = local(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.determinant = this.right.x * this.up.y - this.right.y * this.up.x;
  }

  project(point: Vec2 | Vec3): Vec3 {
    const z = 'z' in point ? point.z : 0;
    const { x, y } = point;
    return {
      x: this.right.x * x + this.right.y * y + this.right.z * z,
      y: this.up.x * x + this.up.y * y + this.up.z * z,
      z: this.near.x * x + this.near.y * y + this.near.z * z,
    };
  }

  facing(normal: Vec3): boolean { return dot(this.near, normal) > .0001; }

  atDepth(point: Vec2, z = 0): Vec3 {
    const x = point.x - this.right.z * z;
    const y = point.y - this.up.z * z;
    const det = this.determinant;
    if (Math.abs(det) < .015) {
      // Near edge-on, XY manipulation must remain bounded.
      return { x: this.right.x * x + this.up.x * y, y: this.right.y * x + this.up.y * y, z };
    }
    return { x: (this.up.y * x - this.right.y * y) / det, y: (this.right.x * y - this.up.x * x) / det, z };
  }

  planeDirection(point: Vec2, right: Vec3, up: Vec3): Vec2 {
    const a = this.project(right), b = this.project(up);
    const d = a.x * b.y - a.y * b.x;
    if (Math.abs(d) < .015) return { x: a.x * point.x + a.y * point.y, y: b.x * point.x + b.y * point.y };
    return { x: (b.y * point.x - b.x * point.y) / d, y: (a.x * point.y - a.y * point.x) / d };
  }

  hitPlane(point: Vec2, origin: Vec3, normal: Vec3, tolerance = .015): Vec3 | null {
    const ray = add(scale(this.right, point.x), scale(this.up, point.y));
    const tilt = dot(this.near, normal);
    return Math.abs(tilt) < tolerance ? null : add(ray, scale(this.near, dot(sub(origin, ray), normal) / tilt));
  }
}

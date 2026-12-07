export type Vec2 = { x: number; y: number };
export type Vec3 = Vec2 & { z: number };
export const v = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const finitePoint = ({ x, y, z }: Vec3): boolean => [x, y, z].every(Number.isFinite);
export const add = (a: Vec3, b: Vec3): Vec3 => v(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => v(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, n: number): Vec3 => v(a.x * n, a.y * n, a.z * n);
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => v(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));
export const unit = (a: Vec3, fallback = v(0, 1, 0)): Vec3 => {
  const norm = length(a);
  return norm > 1e-10 ? scale(a, 1 / norm) : fallback;
};
export function rotateAround(point: Vec3, axis: Vec3, angle: number): Vec3 {
  const cosine = Math.cos(angle);
  return add(add(scale(point, cosine), scale(cross(axis, point), Math.sin(angle))), scale(axis, dot(axis, point) * (1 - cosine)));
}

export const rotateZ = (a: Vec3, angle: number): Vec3 => v(a.x * Math.cos(angle) - a.y * Math.sin(angle), a.x * Math.sin(angle) + a.y * Math.cos(angle), a.z);
export const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));
export const clamp01 = (x: number): number => clamp(x, 0, 1);
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const blend = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, scale(sub(b, a), t));
export const ease = (t: number): number => t * t * (3 - 2 * t);
export const rad = (degrees: number): number => degrees * Math.PI / 180;
export const deg = (radians: number): number => radians * 180 / Math.PI;
export const angleBetween = (a: Vec3, b: Vec3): number => Math.acos(clamp(dot(unit(a), unit(b)), -1, 1));

import { POSE, POSE_STAGE, WORLD } from './config.ts';
import { clamp, rad, v } from './math.ts';
import type { Vec3 } from './math.ts';

export type WallRegion = { id: string; angleDeg: number };

export function wallAngle(degrees: number, fallback: number = WORLD.initialWallDeg): number {
  return Number.isFinite(degrees) ? clamp(degrees, WORLD.minWallDeg, WORLD.maxWallDeg) : fallback;
}

export function gravityDirection(angle: number): Vec3 {
  const theta = rad(wallAngle(angle));
  return v(0, -Math.cos(theta), Math.sin(theta));
}

/** Wall-local metres to a gravity-aligned side view, looking along the wall's X axis. */
export function wallSide(point: Vec3, angle: number) {
  const theta = rad(wallAngle(angle));
  return { x: point.y * Math.sin(theta) + point.z * Math.cos(theta),
    y: point.y * Math.cos(theta) - point.z * Math.sin(theta) };
}

export function depthPreference(pelvis: Vec3, angle: number, contacts: readonly Vec3[], override: number | null): number {
  if (override !== null) return override;
  const surface = contacts.length ? contacts.reduce((sum, p) => sum + p.z, 0) / contacts.length : POSE_STAGE.referenceHoldDepth;
  return clamp(pelvis.z + (surface - POSE_STAGE.referenceHoldDepth) * POSE_STAGE.depthSensitivity
    + Math.sin(rad(wallAngle(angle) * 2)) * POSE_STAGE.wallDepthInfluence, POSE.minDepth, POSE.maxDepth);
}

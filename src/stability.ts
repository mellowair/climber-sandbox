import { STABILITY } from './config.ts';
import { clamp, clamp01, distance, dot, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { Support } from './loads.ts';
import { forceQuality } from './support-cone.ts';
import type { SupportLimb, SupportSnapshot } from './support-loads.ts';

export type ContactFailure = 'geometry' | 'direction' | 'exhausted' | 'grip-overload' | 'muscle-overload' | 'body-balance' | 'foot-only' | 'tension';
export const FAILURE_LABELS: Record<ContactFailure, string> = {
  geometry: '几何接触失效', direction: '支撑方向无效', exhausted: '抓握体力耗尽', 'grip-overload': '抓握或踩踏超载',
  'muscle-overload': '肌肉超载', 'body-balance': '力或力矩持续失衡',
  'foot-only': '普通脚点无法独立承重', tension: '核心与脚部张力不足',
};

export function localInstability(value: number, ratio: number, dt: number): number {
  const rate = ratio > STABILITY.loadThreshold ? (ratio - STABILITY.loadThreshold) * STABILITY.localIncrease
    : ratio < STABILITY.recoveryThreshold ? -STABILITY.localRecovery : 0;
  return clamp(value + rate * dt, 0, STABILITY.max);
}

export function bodyInstability(value: number, load: SupportSnapshot, dt: number, moving: boolean): number {
  const measure = Math.max(load.normalizedForce - STABILITY.forceBaseline, load.normalizedMoment - STABILITY.torqueBaseline, load.core.ratio - 1);
  const gain = Math.max(0, measure - STABILITY.unstable) * STABILITY.bodyIncrease * (moving ? STABILITY.dynamicWeight : 1);
  const recovery = gain > 0 ? 0 : STABILITY.bodyRecovery * clamp01((STABILITY.unstable - measure) / (STABILITY.unstable - STABILITY.approximate));
  return clamp(value + (gain - recovery) * dt, 0, STABILITY.max);
}

export function contactFailure(item: SupportLimb, contact: Support['contact'], endpoint: Vec3, valid: boolean,
  strain: number, hardLoad: boolean, exhausted = false): ContactFailure | null {
  if (!valid || distance(endpoint, contact.point) > STABILITY.directionTolerance) return 'geometry';
  if (!item.cone?.rays.some((ray) => forceQuality(contact, ray) > STABILITY.directionTolerance)) return 'direction';
  if (exhausted && item.ratio > STABILITY.loadThreshold) return 'exhausted';
  if (strain >= STABILITY.max || hardLoad && item.ratio >= STABILITY.hardLimit - .025) {
    return item.gripRatio >= item.muscleRatio ? 'grip-overload' : 'muscle-overload';
  }
  return null;
}

export function supportReleaseScore(item: SupportLimb, load: SupportSnapshot, contact: Support['contact'], center: Vec3): number {
  const lever = unit(sub(contact.point, center), v());
  const compensate = unit(scale(load.residualForce, -1), v());
  const alignment = Math.max(0, ...item.cone?.rays.map((ray) => dot(ray, compensate)) ?? []);
  return item.ratio + .24 * Math.abs(lever.x) + (1 - alignment) * load.normalizedForce + .23 * (1 - item.positionQuality);
}

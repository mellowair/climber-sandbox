import { clamp, v } from './math.ts';
import type { Vec2 } from './math.ts';
import type { GripArea, ContactPatch, Hold, QualityFalloff } from './model.ts';

export function inGripArea(point: Vec2, { center, radius }: GripArea): boolean {
  return Math.hypot((point.x - center.x) / radius.x, (point.y - center.y) / radius.y) <= 1 + 1e-8;
}

export function nearestInGripArea(point: Vec2, area: GripArea): Vec2 {
  if (inGripArea(point, area)) return point;
  const { center, radius } = area;
  const x = point.x - center.x, y = point.y - center.y;
  const ax = radius.x ** 2, ay = radius.y ** 2;
  let low = 0, high = Math.hypot(radius.x * x, radius.y * y);
  for (let i = 0; i < 18; i++) {
    const lambda = (low + high) / 2;
    if (Math.hypot(radius.x * x / (ax + lambda), radius.y * y / (ay + lambda)) > 1) low = lambda;
    else high = lambda;
  }
  return v(center.x + ax * x / (ax + high), center.y + ay * y / (ay + high));
}

export function patchQuality(hold: Hold, patch: ContactPatch) {
  const { style, center, radius, best } = patch;
  const width = radius.x;
  const broad = style === 'jug' && width >= .105 || ['toe', 'sideEdge', 'sole'].includes(style) && width >= .09;
  const rail = ['edge', 'crimp'].includes(style) && width >= .075 && radius.y < .045;
  const defaults = (broad || rail) && !best?.length
    ? [{ center, radius: v(width * (broad ? .80 : .65), radius.y * (broad ? .61 : .25)) }] : [];
  const optimal = patch.optimal ?? defaults;
  const falloff: QualityFalloff = patch.falloff ?? { distance: Math.max(.012, Math.min(radius.x, radius.y) * (broad ? 1.12 : .64)),
    scale: broad ? .46 : .9, exponent: hold.positionFalloff, minimum: broad ? Math.max(.75, hold.edgeQuality) : hold.edgeQuality };
  return { optimal, preferred: patch.preferred ?? [], weak: patch.weak ?? [], falloff };
}

export function positionInPatch(hold: Hold, patch: ContactPatch, point: Vec2) {
  const { optimal, preferred, weak, falloff } = patchQuality(hold, patch);
  const from = (p: Vec2) => Math.hypot(point.x - p.x, point.y - p.y);
  const optimalDistance = optimal.length ? Math.min(...optimal.map((area) => from(nearestInGripArea(point, area))))
    : Math.min(...(patch.best?.length ? patch.best : [patch.center]).map(from));
  if (!optimal.length && !preferred.length && !weak.length && !patch.falloff) {
    const spread = Math.min(...(patch.best?.length ? patch.best : [patch.center]).map((p) =>
      Math.hypot((point.x - p.x) / patch.radius.x, (point.y - p.y) / patch.radius.y)));
    return { quality: clamp(1 - spread ** hold.positionFalloff, hold.edgeQuality, 1), optimalDistance };
  }
  const rate = (d: number, peak: number) => clamp(peak - falloff.scale * (d / falloff.distance) ** falloff.exponent, falloff.minimum, 1);
  let quality = Math.max(rate(optimalDistance, 1), ...preferred.map((area) => rate(from(nearestInGripArea(point, area)), area.quality)));
  if (optimalDistance > 1e-7) for (const area of weak) if (inGripArea(point, area)) quality = Math.min(quality, area.maximum);
  return { quality, optimalDistance };
}

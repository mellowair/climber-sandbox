import { add, clamp, clamp01, distance, dot, finitePoint, length, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Limb } from './model.ts';
import { panelContact, localPoint, wallPoint } from './holds.ts';
import type { HoldVolume } from './route-geometry.ts';
import type { SupportSnapshot } from './support-loads.ts';
import type { Support } from './loads.ts';
import { volumeContacts } from './volume-contact.ts';

export type AssistMode = 'DirectMove' | 'ChargedStaticMove';
export const SNAP = {
  stabilityRadii: [.02, .05, .08], bestRatio: .33, bestHigh: .46, chargedScale: .68, speedReference: 1.35, swingLimit: .94,
  retention: 1.24, backwardsLimit: -.24, stepInterval: 1 / 15, maxChecks: 12,
  autoStability: .45, autoSpeed: .78, autoDwell: .10, autoImprovement: .045,
};
export type AssistReading = {
  mode: AssistMode; limb: Limb; origin: Vec3; stability: number; radius: number; bestRadius: number;
  candidate: Contact | null; manual: Contact | null; correction: number; applied: number; before: number | null; after: number | null;
  kind: 'manual' | 'region' | 'best' | null;
  trigger?: '稳定自动接触' | '稳定微调' | '摇杆回中';
};
type Request = {
  mode: AssistMode; limb: Limb; origin: Vec3; direction: Vec3; speed: number; control: number; stability: number;
  volumes: readonly HoldVolume[]; manual: Contact | null; accepts: (contact: Contact) => boolean;
  retain?: string; onlyHold?: string; disabled?: boolean;
};

const finite = (value: number) => Number.isFinite(value) ? value : 0;

export function remainingStability(load: SupportSnapshot, supports: readonly Support[]): number {
  if (!supports.length) return 0;
  const peak = Math.max(0, load.core.ratio, ...supports.map(({ limb }) => load.limbs[limb].ratio));
  const residual = .95 * load.normalizedForce + .8 * load.normalizedMoment;
  return clamp01(1 - residual - .43 * clamp01(peak) ** 2 - Math.max(0, peak - 1) * .40);
}

export function snapRadii(stability: number, ability: number, speed: number, mode: AssistMode) {
  const s = clamp01(finite(stability));
  const [low, middle, high] = SNAP.stabilityRadii;
  const base = s < .5 ? low + (middle - low) * s * 2 : middle + (high - middle) * (s - .5) * 2;
  const normal = base * (.7 + .5 * clamp(finite(ability), 0, 100) / 100)
    * (1 - .7 * clamp01(finite(speed) / SNAP.speedReference))
    * (mode === 'ChargedStaticMove' ? SNAP.chargedScale : 1);
  return { radius: normal, bestRadius: normal * (SNAP.bestRatio + (SNAP.bestHigh - SNAP.bestRatio) * s ** 2) };
}

const toLocal = (volume: HoldVolume, point: Vec3) => volume.panel?.local(point) ?? point;
const nearest = (point: Vec3, center: { x: number; y: number }, radius: { x: number; y: number }) => {
  const dx = point.x - center.x, dy = point.y - center.y;
  const r = Math.max(1, Math.hypot(dx / radius.x, dy / radius.y) / .985);
  return v(center.x + dx / r, center.y + dy / r);
};

function nearby(volume: HoldVolume, point: Vec3, radius: number): boolean {
  const { worldMin: low, worldMax: high } = volume;
  return Math.hypot(Math.max(0, low.x - point.x, point.x - high.x),
    Math.max(0, low.y - point.y, point.y - high.y), Math.max(0, low.z - point.z, point.z - high.z)) <= radius;
}

export function snapContact(request: Request): AssistReading {
  const { mode, limb, origin, manual, volumes, accepts, onlyHold, retain } = request;
  const stability = clamp01(finite(request.stability));
  const radii = request.disabled ? { radius: 0, bestRadius: 0 } : snapRadii(stability, request.control, request.speed, mode);
  const { radius, bestRadius } = radii;
  const read: AssistReading = { mode, limb, origin, stability, ...radii, candidate: null, manual,
    correction: 0, applied: 0, before: null, after: null, kind: null };
  if (!finitePoint(origin)) return read;
  const heading = unit(finitePoint(request.direction) ? request.direction : v(), v());
  const allowed = (volume: HoldVolume) => volume.hold.onRoute !== false
    && (!onlyHold || onlyHold === volume.id) && (isHand(limb) ? volume.hold.hands : volume.hold.feet);
  const candidates: { sample: Contact; volume: HoldVolume; score: number; manual: boolean }[] = [];
  for (const volume of volumes) {
    if (!allowed(volume)) continue;
    const limit = volume.id === retain ? radius * SNAP.retention : radius;
    const exact = manual?.hold.id === volume.id ? manual : null;
    if (exact) candidates.push({ sample: exact, volume,
      score: retain && retain !== volume.id ? radius * .42 : 0, manual: true });
    if (limit <= 0 || exact || !nearby(volume, origin, limit)) continue;
    for (const sample of volumeContacts(volume, limb, origin, limit)) {
      const delta = sub(sample.point, origin);
      const d = length(delta);
      if (d <= limit && dot(delta, heading) >= -limit * .24)
        candidates.push({ sample, volume, score: d, manual: false });
    }
    const point = toLocal(volume, origin);
    const p = localPoint(volume.hold, point);
    const location = v(p.x, p.y);
    const patches = volume.hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot']
      ?? [{ center: v(), radius: volume.hold.effective }];
    for (const patch of patches) {
      const close = nearest(location, patch.center, patch.radius);
      for (const local of [close, add(scale(close, .87), scale(v(patch.center.x, patch.center.y), .13))]) {
        const sample = panelContact(volume, wallPoint(volume.hold, local), limb);
        if (!sample) continue;
        const delta = sub(sample.point, origin);
        const d = length(delta);
        if (d > limit) continue;
        const normal = volume.panel?.normal ?? v(0, 0, 1);
        const tangent = sub(delta, scale(normal, dot(delta, normal)));
        const facing = length(tangent) > .004 ? dot(unit(tangent), heading) : 0;
        if (facing < SNAP.backwardsLimit && volume.id !== retain) continue;
        const score = d + radius * .19 * Math.max(0, -facing) - (volume.id === retain ? radius * .48 : 0);
        candidates.push({ sample, volume, score, manual: false });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score || Number(b.manual) - Number(a.manual));
  for (const entry of candidates.slice(0, SNAP.maxChecks)) {
    const { sample, volume } = entry;
    if (!accepts(sample)) continue;
    let candidate = sample;
    let kind: AssistReading['kind'] = entry.manual ? 'manual' : 'region';
    const baseline = entry.manual ? sample.point : origin;
    const best = volume.hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot']?.flatMap(({ center, best }) => best?.length ? best : [center])
      ?? volume.hold.sweetSpots;
    if (bestRadius > 0 && !sample.volumeSurface) {
      const nearestBest = best.map((point) => panelContact(volume, wallPoint(volume.hold, point), limb))
        .filter((contact): contact is Contact => !!contact && distance(contact.point, baseline) <= bestRadius
          && distance(contact.point, sample.point) > 1e-6 && contact.quality > sample.quality + 1e-6)
        .sort((a, b) => distance(a.point, baseline) - distance(b.point, baseline))
        .find(accepts);
      if (nearestBest) { candidate = nearestBest; kind = 'best'; }
    }
    return { ...read, candidate, kind, correction: distance(candidate.point, baseline),
      before: entry.manual ? sample.quality : panelContact(volume, toLocal(volume, origin), limb)?.quality ?? null,
      after: candidate.quality };
  }
  return read;
}

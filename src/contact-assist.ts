import { add, clamp, clamp01, distance, dot, finitePoint, length, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Limb } from './model.ts';
import { panelContact, localPoint, wallPoint } from './holds.ts';
import type { HoldVolume } from './route-geometry.ts';
import type { SupportSnapshot } from './support-loads.ts';
import type { Support } from './loads.ts';
import { volumeContacts } from './volume-contact.ts';
import { nearestInGripArea, patchQuality } from './contact-regions.ts';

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
  occupied?: (holdId: string) => boolean; priority?: (contact: Contact) => number;
  retain?: string; onlyHold?: string; disabled?: boolean; allowBest?: boolean;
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

export function sharingSamples(volume: HoldVolume, limb: Limb, origin: Vec3, radius: number): Contact[] {
  if (radius <= 0) return [];
  const results: Contact[] = [];
  const record = (sample: Contact | null) => {
    if (sample && distance(sample.point, origin) <= radius && !results.some((other) => distance(other.point, sample.point) < .003)) results.push(sample);
  };
  const offsets = [.35, .64, .93].flatMap((fraction) => Array.from({ length: 12 }, (_, step) => {
    const angle = step * Math.PI / 6;
    return v(Math.cos(angle) * radius * fraction, Math.sin(angle) * radius * fraction);
  }));
  if (volume.hold.type === 'Volume') {
    for (const contact of volumeContacts(volume, limb, origin, radius)) {
      for (const { x, y } of offsets) {
        const point = add(contact.point, add(scale(contact.surfaceRight!, x), scale(contact.surfaceUp!, y)));
        const sample = volumeContacts(volume, limb, point, .005).find((next) => next.volumeSurface?.id === contact.volumeSurface?.id);
        record(sample ?? null);
      }
    }
    return results;
  }
  const { hold } = volume;
  const point = localPoint(hold, toLocal(volume, origin));
  const patches = hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot'] ?? [{ center: v(), radius: hold.effective }];
  const sampleAt = (x: number, y: number) => record(panelContact(volume, wallPoint(hold, v(x, y)), limb));
  for (const patch of patches) {
    const close = nearest(v(point.x, point.y), patch.center, patch.radius);
    sampleAt(patch.center.x, patch.center.y);
    for (const { x, y } of offsets) sampleAt(close.x + x, close.y + y);
  }
  return results;
}

export function snapContact(request: Request): AssistReading {
  const { mode, limb, origin, manual, volumes, accepts, onlyHold, retain } = request;
  const stability = clamp01(finite(request.stability));
  const radii = request.disabled ? { radius: 0, bestRadius: 0 } : snapRadii(stability, request.control, request.speed, mode);
  const { radius } = radii;
  const bestRadius = request.allowBest === false ? 0 : radii.bestRadius;
  const read: AssistReading = { mode, limb, origin, stability, ...radii, candidate: null, manual,
    correction: 0, applied: 0, before: null, after: null, kind: null };
  if (!finitePoint(origin)) return read;
  const heading = unit(finitePoint(request.direction) ? request.direction : v(), v());
  const allowed = (volume: HoldVolume) => volume.hold.onRoute !== false
    && (!onlyHold || onlyHold === volume.id) && (isHand(limb) ? volume.hold.hands : volume.hold.feet);
  const candidates: { sample: Contact; volume: HoldVolume; score: number; manual: boolean; factor: number }[] = [];
  for (const volume of volumes) {
    if (!allowed(volume)) continue;
    const patches = volume.hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot'];
    const broad = (patches ?? []).some((patch) => patchQuality(volume.hold, patch).optimal.some(({ radius }) => radius.x >= .041));
    const small = (patches ?? []).some(({ radius }) => radius.x < .048);
    const factor = broad ? 1.20 : small ? .85 : 1;
    const limit = radius * factor * (volume.id === retain ? SNAP.retention : 1);
    const exact = manual?.hold.id === volume.id ? manual : null;
    const occupied = request.occupied?.(volume.id);
    if (exact) candidates.push({ sample: exact, volume, factor,
      score: retain && retain !== volume.id ? radius * .42 : 0, manual: true });
    if (limit <= 0 || (exact && !occupied) || !nearby(volume, origin, limit)) continue;
    if (occupied) for (const sample of sharingSamples(volume, limb, origin, limit)) {
      const delta = sub(sample.point, origin);
      if (dot(delta, heading) >= limit * SNAP.backwardsLimit)
        candidates.push({ sample, volume, factor, score: length(delta), manual: false });
    }
    for (const sample of volumeContacts(volume, limb, origin, limit)) {
      const delta = sub(sample.point, origin);
      const d = length(delta);
      if (d <= limit && dot(delta, heading) >= -limit * .24)
        candidates.push({ sample, volume, factor, score: d, manual: false });
    }
    const point = toLocal(volume, origin);
    const p = localPoint(volume.hold, point);
    const location = v(p.x, p.y);
    for (const patch of patches ?? [{ center: v(), radius: volume.hold.effective }]) {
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
        candidates.push({ sample, volume, factor, score, manual: false });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score || Number(b.manual) - Number(a.manual));
  const groups = new Map<string, typeof candidates>();
  for (const entry of candidates) {
    const group = groups.get(entry.volume.id) ?? [];
    if (!group.some(({ sample }) => distance(sample.point, entry.sample.point) < .003)) group.push(entry);
    groups.set(entry.volume.id, group);
  }
  const priority = request.priority ?? (() => 0);
  let checks = 0;
  for (const group of groups.values()) {
    const ordered = group.map((entry) => ({ ...entry, priority: priority(entry.sample) }))
      .filter((entry) => entry.priority < 3 && (entry.priority !== 2 || entry.manual))
      .sort((a, b) => a.priority - b.priority || a.score - b.score);
    // Reserve checks for partial and occupied-position candidates if higher-priority paths fail IK.
    const ranked = [0, 1, 2].flatMap((rank) => ordered.filter((entry) => entry.priority === rank).slice(0, rank === 0 ? 5 : rank === 1 ? 4 : 2));
    for (const entry of ranked) {
      if (checks++ >= SNAP.maxChecks) return read;
      const { sample, volume, factor } = entry;
      if (!accepts(sample)) continue;
      let candidate = sample;
      let kind: AssistReading['kind'] = entry.manual ? 'manual' : 'region';
      const baseline = entry.manual ? sample.point : origin;
      const source = localPoint(volume.hold, toLocal(volume, baseline));
      const best = volume.hold.contactPatches?.[isHand(limb) ? 'hand' : 'foot']?.flatMap((patch) => {
        const { optimal, preferred } = patchQuality(volume.hold, patch);
        return optimal.length || preferred.length
          ? [...optimal, ...preferred].map((area) => nearestInGripArea(source, area))
          : patch.best?.length ? [...patch.best] : [patch.center];
      }) ?? volume.hold.sweetSpots;
      if (bestRadius > 0 && !sample.volumeSurface && entry.priority < 2 && sample.quality < 1 - 1e-7) {
        const nearestBest = best.map((point) => panelContact(volume, wallPoint(volume.hold, point), limb))
          .filter((contact): contact is Contact => !!contact && distance(contact.point, baseline) <= bestRadius * factor
            && distance(contact.point, sample.point) > 1e-6 && contact.quality > sample.quality + 1e-6)
          .sort((a, b) => distance(a.point, baseline) - distance(b.point, baseline))
          .find((contact) => priority(contact) <= entry.priority && accepts(contact));
        if (nearestBest) { candidate = nearestBest; kind = 'best'; }
      }
      return { ...read, radius: radius * factor, bestRadius: bestRadius * factor, candidate, kind, correction: distance(candidate.point, baseline),
        before: entry.manual ? sample.quality : panelContact(volume, toLocal(volume, origin), limb)?.quality ?? null,
        after: candidate.quality };
    }
  }
  return read;
}

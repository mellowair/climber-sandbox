import { add, clamp, clamp01, distance, dot, finitePoint, length, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Limb } from './model.ts';
import { panelContact, panelContacts, localPoint, wallPoint } from './holds.ts';
import type { HoldVolume } from './route-geometry.ts';
import type { SupportSnapshot } from './support-loads.ts';
import type { Support } from './loads.ts';
import { volumeContacts } from './volume-contact.ts';
import { contactPatchesFor, hasContactSurface } from './contact-surfaces.ts';
import { nearestInGripArea, patchQuality } from './contact-regions.ts';

export type AssistMode = 'DirectMove' | 'ChargedStaticMove';
export const SNAP = {
  stabilityRadii: [.02, .05, .08], bestRatio: .33, bestHigh: .46, chargedScale: .68, speedReference: 1.35, swingLimit: .94,
  retention: 1.24, backwardsLimit: -.24, stepInterval: 1 / 15, maxChecks: 12,
  autoStability: .45, autoDwell: .10, autoImprovement: .045, maximumControl: 150,
  nearHand: { lateral: .035, depth: .065 },
};
export type AssistReading = {
  mode: AssistMode; limb: Limb; origin: Vec3; stability: number; radius: number; bestRadius: number;
  baseRadius: number; baseBestRadius: number;
  candidate: Contact | null; manual: Contact | null; correction: number; applied: number; before: number | null; after: number | null;
  kind: 'manual' | 'region' | 'best' | null;
  targetHold: string | null; identificationRadius: number; depthRadius: number;
  lateralCorrection: number; depthCorrection: number; candidateOptions: AssistCandidate[];
  search?: { eligibleHolds: number; broadHits: number; sampledHolds: number; checks: number; budgetExhausted: boolean };
  trigger?: '稳定自动接触' | '稳定微调' | '摇杆回中' | '补回支撑' | '合法表面接触';
};
type AssistCandidate = { holdId: string; point: Vec3; alignment: number; lateral: number; depth: number;
  stage: 'position' | 'path' | 'accepted' };
type Request = {
  mode: AssistMode; limb: Limb; origin: Vec3; direction: Vec3; speed: number; control: number; stability: number; focus?: number;
  volumes: readonly HoldVolume[]; manual: Contact | null; accepts: (contact: Contact) => boolean;
  occupied?: (holdId: string) => boolean; priority?: (contact: Contact) => number;
  retain?: string; onlyHold?: string; disabled?: boolean; allowBest?: boolean;
  intentPoint?: Vec3;
  projectDirection?: (from: Vec3, to: Vec3) => number;
};

const finite = (value: number) => Number.isFinite(value) ? value : 0;

export function remainingStability(load: SupportSnapshot, supports: readonly Support[]): number {
  if (!supports.length) return 0;
  const peak = Math.max(0, load.core.ratio, ...supports.map(({ limb }) => load.limbs[limb].ratio));
  const residual = .95 * load.normalizedForce + .8 * load.normalizedMoment;
  return clamp01(1 - residual - .43 * clamp01(peak) ** 2 - Math.max(0, peak - 1) * .40);
}

export function snapRadii(stability: number, ability: number, speed: number, mode: AssistMode, focus = 60) {
  const s = clamp01(finite(stability));
  const [low, middle, high] = SNAP.stabilityRadii;
  const base = s < .5 ? low + (middle - low) * s * 2 : middle + (high - middle) * (s - .5) * 2;
  const normal = base * (.7 + .5 * clamp(finite(ability), 0, SNAP.maximumControl) / 100)
    * (1 - .7 * clamp01(finite(speed) / SNAP.speedReference))
    * (mode === 'ChargedStaticMove' ? SNAP.chargedScale : 1);
  const precise = 1 + .006 * (clamp(finite(focus), 0, SNAP.maximumControl) - 60);
  return { radius: normal, bestRadius: normal * Math.min(.62, precise * (SNAP.bestRatio + (SNAP.bestHigh - SNAP.bestRatio) * s ** 2)) };
}

const toLocal = (volume: HoldVolume, point: Vec3) => volume.panel?.local(point) ?? point;
const interior = (point: Vec2, center: Vec2, radius: Vec2) => nearestInGripArea(point,
  { center, radius: { x: radius.x * .985, y: radius.y * .985 } });

export function assistEnvelope(volume: HoldVolume, limb: Limb, baseRadius: number, baseBest: number, mode: AssistMode) {
  const { hold } = volume;
  const hand = isHand(limb);
  const patches = contactPatchesFor(hold, hand ? 'hand' : 'foot');
  const broad = patches?.some((patch) => patchQuality(hold, patch).optimal.some(({ radius }) => radius.x >= .041));
  const narrowFoot = !hand && hold.type !== 'Volume' && (patches?.some(({ radius }) => Math.min(radius.x, radius.y) < .04)
    ?? Math.min(hold.effective.x, hold.effective.y) < .04);
  const multiplier = hold.assist?.precision ? .65 : narrowFoot && mode === 'DirectMove' ? 1.32 : broad ? 1.16 : 1;
  const scale = typeof hold.assist?.radiusScale === 'number' ? clamp(finite(hold.assist.radiusScale), .2, 2) : 1;
  const depthScale = typeof hold.assist?.depthScale === 'number' ? clamp(finite(hold.assist.depthScale), .2, 2) : 1;
  const radius = baseRadius * multiplier * scale;
  const extraDepth = hold.assist?.precision ? .005 : mode === 'DirectMove' ? hand ? .045 : .066 : .014;
  const depthRadius = radius > 0 ? Math.min(.145, (radius + extraDepth * clamp01(baseRadius / .04)) * depthScale) : 0;
  return { radius, bestRadius: baseBest * multiplier * scale, depthRadius,
    identificationRadius: radius * (hold.assist?.precision ? 1.06 : 1.25) };
}

function nearby(volume: HoldVolume, point: Vec3, radius: number): boolean {
  const { worldMin: low, worldMax: high } = volume;
  return Math.hypot(Math.max(0, low.x - point.x, point.x - high.x),
    Math.max(0, low.y - point.y, point.y - high.y), Math.max(0, low.z - point.z, point.z - high.z)) <= radius;
}

export function sharingSamples(volume: HoldVolume, limb: Limb, origin: Vec3, radius: number): Contact[] {
  if (radius <= 0) return [];
  const results: Contact[] = [];
  const record = (sample: Contact | null) => {
    if (sample && distance(sample.point, origin) <= radius && !results.some((other) => other.surfaceId === sample.surfaceId && distance(other.point, sample.point) < .003)) results.push(sample);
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
  const patches = contactPatchesFor(hold, isHand(limb) ? 'hand' : 'foot') ?? [{ center: v(), radius: hold.effective }];
  const sampleAt = (x: number, y: number) => panelContacts(volume, wallPoint(hold, v(x, y)), limb).forEach(record);
  for (const patch of patches) {
    const close = interior(point, patch.center, patch.radius);
    sampleAt(patch.center.x, patch.center.y);
    for (const { x, y } of offsets) sampleAt(close.x + x, close.y + y);
  }
  return results;
}

export function snapContact(request: Request): AssistReading {
  const { mode, limb, origin, manual, volumes, accepts, onlyHold, retain } = request;
  const stability = clamp01(finite(request.stability));
  const radii = request.disabled ? { radius: 0, bestRadius: 0 }
    : snapRadii(stability, request.control, request.speed, mode, request.focus);
  const baseBest = request.allowBest === false ? 0 : radii.bestRadius;
  const read: AssistReading = { mode, limb, origin, stability, ...radii, bestRadius: baseBest, candidate: null, manual,
    correction: 0, applied: 0, before: null, after: null, kind: null, targetHold: null, candidateOptions: [],
    baseRadius: radii.radius, baseBestRadius: baseBest,
    identificationRadius: radii.radius, depthRadius: radii.radius, lateralCorrection: 0, depthCorrection: 0 };
  const search = request.intentPoint ? { eligibleHolds: 0, broadHits: 0, sampledHolds: 0, checks: 0, budgetExhausted: false } : undefined;
  if (search) read.search = search;
  if (!finitePoint(origin)) return read;
  const aim = request.intentPoint && finitePoint(request.intentPoint) ? request.intentPoint : origin;
  const heading = unit(finitePoint(request.direction) ? request.direction : v(), v());
  const allowed = (volume: HoldVolume) => volume.hold.onRoute !== false
    && (!onlyHold || onlyHold === volume.id) && hasContactSurface(volume.hold, limb);

  type Envelope = ReturnType<typeof assistEnvelope>;
  type Entry = { sample: Contact; volume: HoldVolume; envelope: Envelope; score: number;
    alignment: number; lateral: number; depth: number; kind: 'manual' | 'region' | 'best' };
  const groups: { volume: HoldVolume; envelope: Envelope; entries: Entry[]; score: number }[] = [];
  for (const volume of volumes) {
    if (!allowed(volume)) continue;
    if (search) search.eligibleHolds++;
    const { hold } = volume;
    const envelope = assistEnvelope(volume, limb, radii.radius, baseBest, mode);
    const retained = volume.id === retain ? SNAP.retention : 1;
    const correctionLimit = envelope.radius * retained;
    const identificationLimit = envelope.identificationRadius * retained;
    const depthLimit = envelope.depthRadius * retained;
    const normal = volume.panel?.normal ?? v(0, 0, 1);
    const exact = manual?.hold.id === volume.id ? manual : null;
    if (!exact && (!identificationLimit || !nearby(volume, origin, Math.hypot(identificationLimit, depthLimit)))) continue;
    if (search) search.broadHits++;
    const entries: Entry[] = [];
    const local = localPoint(hold, toLocal(volume, aim));
    const from = localPoint(hold, toLocal(volume, origin));
    const addSample = (sample: Contact | null, kind: Entry['kind']) => {
      if (!sample) return;
      const delta = sub(sample.point, origin);
      const depth = Math.abs(dot(delta, normal));
      const tangent = sub(delta, scale(normal, dot(delta, normal)));
      const lateral = length(tangent);
      const alignment = lateral > .004 ? dot(unit(tangent), heading) : 0;
      const projection = request.projectDirection?.(origin, sample.point);
      const facing = projection !== undefined && Number.isFinite(projection)
        ? alignment * .65 + clamp(projection, -1, 1) * .35 : alignment;
      if (kind !== 'manual' && (lateral > identificationLimit || depth > depthLimit ||
        facing < SNAP.backwardsLimit && lateral > .012 && volume.id !== retain)) return;
      const aimDelta = sub(sample.point, aim);
      const tangentialAim = length(sub(aimDelta, scale(normal, dot(aimDelta, normal))));
      const score = kind === 'manual' ? (retain && retain !== volume.id ? envelope.radius * .42 : 0)
        : tangentialAim + depth * .33 + envelope.radius * .25 * Math.max(0, -facing)
          - (volume.id === retain ? envelope.radius * .48 : 0);
      entries.push({ sample, volume, envelope, score, alignment: facing, lateral, depth, kind });
    };
    addSample(exact, 'manual');
    if (identificationLimit) {
      const sampleAt = (p: Vec2, kind: Entry['kind']) => panelContacts(volume, wallPoint(hold, p), limb).forEach((sample) => addSample(sample, kind));
      const patches = contactPatchesFor(hold, isHand(limb) ? 'hand' : 'foot');
      if (hold.type === 'Volume') {
        for (const sample of volumeContacts(volume, limb, aim, Math.hypot(identificationLimit, depthLimit))) addSample(sample, 'region');
      }
      for (const patch of patches ?? [{ center: v(), radius: hold.effective }]) {
        const close = interior(local, patch.center, patch.radius);
        const anchor = v(close.x, close.y);
        const center = v(patch.center.x, patch.center.y);
        sampleAt(close, 'region');
        sampleAt(interior(from, patch.center, patch.radius), 'region');
        for (const step of [.14, .35, .66, 1]) sampleAt(add(scale(anchor, 1 - step), scale(center, step)), 'region');
        for (const offset of [v(.42), v(-.42), v(0, .42), v(0, -.42)]) {
          sampleAt(interior(v(close.x + patch.radius.x * offset.x, close.y + patch.radius.y * offset.y), patch.center, patch.radius), 'region');
        }
      }
      if (request.occupied?.(volume.id)) {
        for (const sample of sharingSamples(volume, limb, origin, Math.hypot(correctionLimit, depthLimit))) addSample(sample, 'region');
      }
      if (baseBest > 0 && (!exact || exact.quality < 1 - 1e-7)) {
        const source = exact ? localPoint(hold, toLocal(volume, exact.point)) : from;
        const best = patches?.flatMap((patch) => {
          const { optimal, preferred } = patchQuality(hold, patch);
          return optimal.length || preferred.length
            ? [...optimal, ...preferred].map((area) => nearestInGripArea(source, area))
            : patch.best?.length ? [...patch.best] : [patch.center];
        }) ?? hold.sweetSpots;
        for (const point of best) {
          if (Math.hypot(point.x - source.x, point.y - source.y) > envelope.bestRadius) continue;
          const sample = panelContact(volume, wallPoint(hold, point), limb);
          if (sample && (!exact || sample.quality > exact.quality + 1e-7)) addSample(sample, 'best');
        }
      }
    }
    if (entries.length) groups.push({ volume, envelope, entries, score: Math.min(...entries.map((entry) => entry.score)) });
  }

  groups.sort((a, b) => a.score - b.score);
  if (search) search.sampledHolds = groups.length;
  const priority = request.priority ?? (() => 0);
  let checks = 0;
  const option = (entry: Entry, stage: AssistCandidate['stage']): AssistCandidate => ({
    holdId: entry.volume.id, point: entry.sample.point, alignment: entry.alignment, lateral: entry.lateral, depth: entry.depth, stage,
  });
  for (const [index, { volume, envelope, entries }] of groups.entries()) {
    if (read.targetHold === null) Object.assign(read, { ...envelope, targetHold: volume.id });
    const limit = envelope.radius * (volume.id === retain ? SNAP.retention : 1);
    const ordered = entries
      .filter(({ kind, lateral }) => kind === 'manual' || lateral <= limit)
      .map((entry) => ({ ...entry, priority: priority(entry.sample) }))
      .sort((a, b) => a.priority - b.priority || Number(b.kind === 'best') - Number(a.kind === 'best') || a.score - b.score);
    const distinct: typeof ordered = [];
    for (const entry of ordered) {
      if (!distinct.some(({ sample }) => sample.surfaceId === entry.sample.surfaceId && distance(sample.point, entry.sample.point) < .003)) distinct.push(entry);
    }
    const ranked = [0, 1, 2].flatMap((rank) => {
      const same = distinct.filter((entry) => entry.priority === rank);
      if (rank === 2) return same.filter((entry) => entry.kind === 'manual').slice(0, 1);
      const best = same.filter((entry) => entry.kind === 'best').slice(0, 2);
      const regular = same.filter((entry) => entry.kind !== 'best').slice(0, (rank === 0 ? 7 : 4) - best.length);
      return [...best, ...regular];
    });
    const budget = Math.max(1, SNAP.maxChecks - checks - (index < groups.length - 1 ? 3 : 0));
    for (const entry of ranked.slice(0, budget)) {
      if (checks >= SNAP.maxChecks) {
        if (search) search.budgetExhausted = true;
        return read;
      }
      checks++;
      if (search) search.checks = checks;
      if (!accepts(entry.sample)) {
        read.candidateOptions.push(option(entry, 'path'));
        continue;
      }
      read.candidateOptions.push(option(entry, 'accepted'));
      const candidate = entry.sample;
      const before = manual?.hold.id === volume.id ? manual.quality : panelContact(volume, toLocal(volume, origin), limb)?.quality ?? null;
      return { ...read, ...envelope, targetHold: volume.id, candidate, kind: entry.kind, correction: distance(candidate.point, origin),
        lateralCorrection: entry.lateral, depthCorrection: entry.depth, before, after: candidate.quality };
    }
    if (ranked.length === 0) {
      read.candidateOptions.push(...(distinct.length ? distinct : entries).slice(0, 3).map((entry) => option(entry, 'position')));
    }
  }
  if (search && checks >= SNAP.maxChecks) search.budgetExhausted = true;
  return read;
}

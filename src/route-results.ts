import { LIMBS, limbMap } from './model.ts';
import type { Limb, LimbMap } from './model.ts';
import type { RouteMilestone } from './route-data.ts';

export type RouteOutcome = 'Completed' | 'Failed';
export type RouteResult = Readonly<{
  routeId: string;
  attemptNumber: number;
  result: RouteOutcome;
  elapsedTime: number;
  completionTime: number | null;
  highestProgress: number;
  remainingEnergy: Readonly<LimbMap<number>>;
  energyConsumed: number;
  dynoCount: number;
  fallCount: number;
  completedAt: string;
  failureReason: string | null;
}>;

type MilestoneContact = { holdId: string; limb: Limb };
type AttemptEnd = {
  result: RouteOutcome;
  elapsed: number;
  remainingEnergy: Readonly<LimbMap<number>>;
  energyConsumed: number;
  failureReason?: string;
  completedAt?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = (value: unknown): value is number => amount(value) && Number.isSafeInteger(value);
const safeAmount = (value: number) => amount(value) ? value : 0;
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

export class AttemptRecord {
  readonly routeId: string;
  readonly attemptNumber: number;
  private readonly milestones: readonly RouteMilestone[];
  private furthest = -1;
  private dynos = 0;
  private falls = 0;
  private final: RouteResult | null = null;

  constructor(routeId: string, attemptNumber: number, milestones: readonly RouteMilestone[]) {
    this.routeId = routeId;
    this.attemptNumber = attemptNumber;
    this.milestones = milestones;
  }

  get highestProgress(): number {
    return this.final?.highestProgress ?? (this.furthest + 1) / (this.milestones.length + 1);
  }

  observe(contacts: readonly MilestoneContact[]): void {
    if (this.final) return;
    for (let index = this.milestones.length - 1; index > this.furthest; index--) {
      const stage = this.milestones[index];
      if (!contacts.some(({ holdId, limb }) => stage.holdIds.includes(holdId) && (!stage.limbs || stage.limbs.includes(limb)))) continue;
      this.furthest = index;
      break;
    }
  }

  dyno(): void { if (!this.final) this.dynos++; }
  fall(): void { if (!this.final) this.falls++; }

  finish(end: AttemptEnd): RouteResult {
    if (this.final) return this.final;
    const completed = end.result === 'Completed';
    const elapsedTime = safeAmount(end.elapsed);
    this.final = Object.freeze({
      routeId: this.routeId,
      attemptNumber: this.attemptNumber,
      result: end.result,
      elapsedTime,
      completionTime: completed ? elapsedTime : null,
      highestProgress: completed ? 1 : this.highestProgress,
      remainingEnergy: Object.freeze(limbMap((limb) => safeAmount(end.remainingEnergy[limb]))),
      energyConsumed: safeAmount(end.energyConsumed),
      dynoCount: this.dynos,
      fallCount: this.falls,
      completedAt: date(end.completedAt) ? new Date(end.completedAt).toISOString() : new Date().toISOString(),
      failureReason: completed ? null : end.failureReason?.trim() || '挑战未完成',
    });
    return this.final;
  }
}

type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
type Journal = { attempts: number; records: RouteResult[]; best: RouteResult | null };
export const ROUTE_HISTORY_KEY = 'climber.route-history.v1';
export const ROUTE_HISTORY_LIMIT = 50;

function browserStorage(): StoragePort | undefined {
  try { return typeof window !== 'undefined' ? window.localStorage : undefined; }
  catch { return undefined; }
}

function validResult(value: unknown): value is RouteResult {
  if (!isRecord(value)) return false;
  const { routeId, attemptNumber, result, elapsedTime, completionTime, highestProgress, remainingEnergy,
    energyConsumed, dynoCount, fallCount, completedAt, failureReason } = value;
  if (typeof routeId !== 'string' || !routeId.trim() || !count(attemptNumber) || attemptNumber < 1
    || !amount(elapsedTime) || !amount(highestProgress) || !amount(energyConsumed)
    || !count(dynoCount) || !count(fallCount) || !date(completedAt) || !isRecord(remainingEnergy)
    || !LIMBS.every((limb) => amount(remainingEnergy[limb]))) return false;
  return result === 'Completed' ? completionTime === elapsedTime && highestProgress === 1 && failureReason === null
    : result === 'Failed' && completionTime === null && highestProgress < 1 && typeof failureReason === 'string';
}

function fastest(best: RouteResult | null, entry: RouteResult): RouteResult | null {
  if (entry.result !== 'Completed') return best;
  if (!best) return entry;
  return entry.elapsedTime < best.elapsedTime || entry.elapsedTime === best.elapsedTime && entry.attemptNumber < best.attemptNumber
    ? entry : best;
}

function snapshot(entry: RouteResult): RouteResult {
  return Object.freeze({ ...entry, remainingEnergy: Object.freeze(limbMap((limb) => entry.remainingEnergy[limb])) });
}

export class RouteHistory {
  private readonly journals = new Map<string, Journal>();
  private readonly storage: StoragePort | undefined;

  constructor(storage = browserStorage()) {
    this.storage = storage;
    try {
      const saved: unknown = JSON.parse(this.storage?.getItem(ROUTE_HISTORY_KEY) ?? 'null');
      if (!isRecord(saved) || saved.version !== 1 || !Array.isArray(saved.routes)) return;
      for (const route of saved.routes) {
        if (!isRecord(route) || typeof route.routeId !== 'string' || !route.routeId.trim() || !Array.isArray(route.records)) continue;
        const routeId = route.routeId;
        const byAttempt = new Map<number, RouteResult>();
        for (const entry of route.records) if (validResult(entry) && entry.routeId === routeId && !byAttempt.has(entry.attemptNumber)) {
          byAttempt.set(entry.attemptNumber, snapshot(entry));
        }
        const ordered = Array.from(byAttempt.values()).sort((a, b) => b.attemptNumber - a.attemptNumber);
        const best = validResult(route.best) && route.best.routeId === routeId && route.best.result === 'Completed' ? snapshot(route.best) : null;
        const attempts = Math.max(count(route.attempts) ? route.attempts : 0, ordered[0]?.attemptNumber ?? 0, best?.attemptNumber ?? 0);
        this.journals.set(routeId, { attempts, records: ordered.slice(0, ROUTE_HISTORY_LIMIT), best: ordered.reduce(fastest, best) });
      }
    } catch { /* The current tab can still record attempts in memory. */ }
  }

  attempts(routeId: string): number { return this.journals.get(routeId)?.attempts ?? 0; }
  history(routeId: string): readonly RouteResult[] { return this.journals.get(routeId)?.records.slice() ?? []; }
  best(routeId: string): RouteResult | null { return this.journals.get(routeId)?.best ?? null; }

  begin(routeId: string): number {
    const journal = this.journal(routeId);
    journal.attempts++;
    this.save();
    return journal.attempts;
  }

  record(result: RouteResult): boolean {
    if (!validResult(result)) return false;
    const journal = this.journal(result.routeId);
    if (journal.best?.attemptNumber === result.attemptNumber || journal.records.some((entry) => entry.attemptNumber === result.attemptNumber)) return false;
    const stored = snapshot(result);
    journal.attempts = Math.max(journal.attempts, stored.attemptNumber);
    journal.records = [...journal.records, stored].sort((a, b) => b.attemptNumber - a.attemptNumber).slice(0, ROUTE_HISTORY_LIMIT);
    journal.best = fastest(journal.best, stored);
    this.save();
    return true;
  }

  private journal(routeId: string): Journal {
    let current = this.journals.get(routeId);
    if (!current) {
      current = { attempts: 0, records: [], best: null };
      this.journals.set(routeId, current);
    }
    return current;
  }

  private save(): void {
    try {
      const routes = Array.from(this.journals, ([routeId, journal]) => ({ routeId, ...journal }));
      this.storage?.setItem(ROUTE_HISTORY_KEY, JSON.stringify({ version: 1, routes }));
    } catch { /* A denied or full store does not interrupt play. */ }
  }
}

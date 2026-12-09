import { ENERGY } from './config.ts';
import { clamp, clamp01, mix } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Limb, LimbMap } from './model.ts';
import { growthFraction, GROWTH_CURVES } from './growth.ts';

export type LimbEnergy = {
  stamina: number; maxStamina: number; accumulatedFatigue: number; fatigueMultiplier: number;
  loadRatio: number; staminaChangeRate: number; instability: number;
};
export type ChallengeMode = 'PracticeMode' | 'CompetitionMode';
export const fatigueLevel = (stamina: number) => stamina < 10 ? 'critical' : stamina < 30 ? 'low' : stamina < 60 ? 'medium' : 'normal';

export const initialEnergy = (): LimbEnergy => ({
  stamina: ENERGY.max, maxStamina: ENERGY.max, accumulatedFatigue: 0, fatigueMultiplier: 1,
  loadRatio: 0, staminaChangeRate: 0, instability: 0,
});

export function loadRate(limb: Limb, ratio: number): number {
  const key = isHand(limb) ? 'hand' : 'foot';
  const rates = ENERGY.rates;
  const safe = Number.isFinite(ratio) ? Math.max(0, ratio) : 0;
  const i = rates.findIndex((row) => safe <= row.ratio);
  if (i === 0) return rates[0][key];
  const upper = rates[i < 0 ? rates.length - 1 : i];
  const lower = rates[i < 0 ? rates.length - 2 : i - 1];
  return Math.max(-ENERGY.exhaustion[key], mix(lower[key], upper[key], (safe - lower.ratio) / (upper.ratio - lower.ratio)));
}

export function staminaRate(limb: Limb, ratio: number, endurance: number, recovery: number, stamina = ENERGY.max, steadyHandDrainScale = 1): number {
  const rate = loadRate(limb, ratio);
  // Smooth the compounding drain as hands tire. Keep fresh efforts and overload rates intact.
  const sustainedLoad = 1 - clamp01((ratio - .68) / .82);
  const tired = clamp01((85 - stamina) / 25);
  const economy = 1 - (1 - steadyHandDrainScale) * (1 - clamp01((ratio - .80) / .32));
  const sustainable = rate < 0 && isHand(limb) ? (1 - .28 * sustainedLoad * tired) * economy : 1;
  return rate * sustainable * (rate < 0 ? (1.4 - clamp(endurance, 0, 100) / 150) / (1 + GROWTH_CURVES.Endurance.gain * growthFraction(endurance, 'Endurance'))
    : recoveryFactor(recovery));
}

export const recoveryFactor = (value: number): number => .4 + clamp(value, 0, 100) / 100 + GROWTH_CURVES.Recovery.gain * growthFraction(value, 'Recovery');
export const fatigueAccumulation = (value: number): number => 1 / (1 + (clamp(value, 0, 100) - 60) / 200
  + growthFraction(value, 'FatigueResistance') * GROWTH_CURVES.FatigueResistance.gain);

export function fatigueMultiplier(stamina: number): number {
  const points = ENERGY.ability;
  const i = points.findIndex((item) => stamina <= item.stamina);
  if (i === 0) return points[0].factor;
  if (i < 0) return points[points.length - 1].factor;
  const [low, high] = [points[i - 1], points[i]];
  return mix(low.factor, high.factor, (stamina - low.stamina) / (high.stamina - low.stamina));
}

export function staminaForMultiplier(factor: number): number {
  const points = ENERGY.ability;
  const i = points.findIndex((item) => factor <= item.factor);
  if (i === 0) return 0;
  if (i < 0) return ENERGY.max;
  const [low, high] = [points[i - 1], points[i]];
  return mix(low.stamina, high.stamina, (factor - low.factor) / (high.factor - low.factor));
}

export function configureEnergy(state: LimbEnergy, stamina: number, fatigue: number): void {
  if (!Number.isFinite(stamina) || !Number.isFinite(fatigue)) return;
  state.accumulatedFatigue = clamp(fatigue, 0, ENERGY.fatigueLimit);
  state.maxStamina = ENERGY.max - state.accumulatedFatigue;
  state.stamina = clamp(stamina, 0, state.maxStamina);
  state.fatigueMultiplier = fatigueMultiplier(state.stamina);
}

// Fatigue accrues from paid effort only. A new ceiling can truncate remaining stamina for free.
export function spend(state: LimbEnergy, amount: number, accumulation = 1): number {
  if (!Number.isFinite(amount)) return 0;
  const paid = clamp(amount, 0, state.stamina);
  configureEnergy(state, state.stamina - (amount < 0 ? amount : paid),
    state.accumulatedFatigue + paid * ENERGY.fatigueConversion * accumulation);
  return paid;
}

export class ChallengeSession {
  mode: ChallengeMode = 'PracticeMode';
  attempts = 0;
  remaining = ENERGY.competitionSeconds;
  groundRestSeconds = 0;
  resting = false;
  get expired() { return this.mode === 'CompetitionMode' && this.remaining <= 0; }
  reset(mode = this.mode) {
    this.mode = mode;
    this.attempts = 0;
    this.remaining = ENERGY.competitionSeconds;
    this.groundRestSeconds = 0;
    this.resting = false;
  }
  begin(): boolean {
    if (this.expired) return false;
    this.attempts++;
    this.resting = false;
    return true;
  }
  end(): void { if (this.attempts) this.resting = true; }
  advance(seconds: number, limbs: LimbMap<LimbEnergy>, recovery: LimbMap<number>): void {
    if (!Number.isFinite(seconds) || seconds <= 0 || !this.attempts) return;
    const dt = this.mode === 'CompetitionMode' ? Math.min(seconds, this.remaining) : seconds;
    if (this.mode === 'CompetitionMode') this.remaining -= dt;
    if (!this.resting || dt <= 0) return;
    this.groundRestSeconds += dt;
    for (const id of LIMBS) {
      const state = limbs[id];
      const rate = ENERGY.groundRecovery[isHand(id) ? 'hand' : 'foot'] * recoveryFactor(recovery[id]);
      const before = state.stamina;
      configureEnergy(state, before + rate * dt, state.accumulatedFatigue - ENERGY.groundFatigueRecovery * dt
        * (1 + growthFraction(recovery[id], 'Recovery') * GROWTH_CURVES.Recovery.gain));
      state.staminaChangeRate = (state.stamina - before) / dt;
    }
  }
}

export type ActionEnergyCost = 'adjust' | 'direct' | 'match' | 'swap' | 'static' | 'wideFoot' | 'dynamic' | 'catch' | 'cooperate';
type ActionCharge = { kind: ActionEnergyCost; points: number; shares: LimbMap<number> };

export class ActionEnergy {
  private pending: ActionCharge[] = [];
  totalSpent = 0;
  spent = limbMap(() => 0);
  multiplier = 1;
  last: (ActionCharge & { paid: LimbMap<number> }) | null = null;

  add(kind: ActionEnergyCost, points: number, shares: Partial<LimbMap<number>>, multiplier = this.multiplier): void {
    const weights = limbMap((id) => Math.max(0, shares[id] ?? 0));
    const total = LIMBS.reduce((sum, id) => sum + weights[id], 0);
    if (!Number.isFinite(points) || points <= 0 || !Number.isFinite(total) || total <= 0) return;
    this.pending.push({ kind, points: points * multiplier, shares: limbMap((id) => weights[id] / total) });
  }
  limb(kind: ActionEnergyCost, id: Limb, points: number, multiplier = this.multiplier): void {
    this.add(kind, points, { [id]: 1 }, multiplier);
  }
  flush(limbs: LimbMap<LimbEnergy>, accumulation?: (limb: Limb) => number): boolean {
    if (!this.pending.length) return false;
    for (const action of this.pending) {
      const paid = limbMap((id) => {
        const amount = Math.min(limbs[id].stamina, action.points * action.shares[id]);
        const actual = amount > 0 ? spend(limbs[id], amount, accumulation?.(id)) : 0;
        this.totalSpent += actual;
        this.spent[id] += actual;
        return actual;
      });
      this.last = { ...action, paid };
    }
    this.pending.length = 0;
    return true;
  }
  reset(): void { this.pending.length = 0; this.last = null; this.totalSpent = 0; this.spent = limbMap(() => 0); }
}

export function staticCost(limb: Limb, distance: number, charge?: number, adjusting = false) {
  const c = ENERGY.action;
  const scale = clamp01(distance / c.directDistance);
  if (distance < c.motionThreshold) return null;
  if (adjusting) return { kind: 'adjust' as const, points: c.adjust * clamp01(distance / c.adjustDistance) };
  if (charge === undefined) return { kind: 'direct' as const, points: mix(c.direct[0], c.direct[1], scale) };
  const wide = !isHand(limb) && distance >= c.wideFootDistance;
  const [min, max] = wide ? c.wideFoot : c.static;
  return { kind: wide ? 'wideFoot' as const : 'static' as const, points: mix(min, max, .68 * clamp01(charge) + .32 * scale) };
}

import { ENERGY } from './config.ts';
import { clamp, mix } from './math.ts';
import type { Abilities, Limb, LimbState } from './model.ts';
import { isHand } from './model.ts';
import type { LimbLoad } from './loads.ts';

export function loadRate(limb: Limb, ratio: number): number {
  const key = isHand(limb) ? 'hand' : 'foot';
  const rates = ENERGY.rates;
  if (ratio <= rates[0].ratio) return rates[0][key];
  for (let i = 1; i < rates.length; i++) {
    if (ratio > rates[i].ratio) continue;
    return mix(rates[i - 1][key], rates[i][key], (ratio - rates[i - 1].ratio) / (rates[i].ratio - rates[i - 1].ratio));
  }
  return rates[rates.length - 1][key];
}

export function staminaRate(limb: Limb, state: LimbState, load: LimbLoad, a: Abilities): number {
  const rate = loadRate(limb, load.ratio);
  const endurance = 1 + (ENERGY.abilityNeutral - a.Endurance) * ENERGY.enduranceSlope / 100;
  const recovery = 1 + (a.Recovery - ENERGY.abilityNeutral) * ENERGY.recoverySlope / 100;
  const resting = state.resting && load.ratio < ENERGY.restLoadLimit;
  const recoveryOrDrain = rate > 0 ? rate * recovery * (resting ? ENERGY.restBoost : 1) : rate * endurance;
  return recoveryOrDrain - load.muscle * ENERGY.muscleDrain * endurance;
}

export function spend(state: LimbState, amount: number): void {
  state.stamina = clamp(state.stamina - amount, 0, ENERGY.max);
}

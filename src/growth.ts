import { clamp, mix } from './math.ts';
import type { GripMode, HoldType, Limb } from './model.ts';

export const GROWTH_ATTRIBUTES = ['Strength', 'LegStrength', 'FingerStrength', 'GripStrength', 'Power',
  'Core', 'Flexibility', 'Coordination', 'Balance', 'Focus', 'Endurance', 'Recovery'] as const;
export type GrowthAttribute = typeof GROWTH_ATTRIBUTES[number];
export type AbilityRating = GrowthAttribute | 'Precision' | 'FatigueResistance';
export type AbilityAction = 'support' | 'joint' | 'direct' | 'charged-static' | 'dyno' | 'dynamic-match' | 'energy';
export type AbilityContext = { limb?: Limb; action?: AbilityAction; holdType?: HoldType; gripMode?: GripMode };
export type AbilityModifier = AbilityContext & { attribute: AbilityRating; add?: number; multiplier?: number };
export type CharacterTrait = { id: string; modifiers: readonly AbilityModifier[] };

// Each ability owns its post-100 curve. The neutral and trained baselines are shared by the existing game.
export const GROWTH_CURVES: Record<AbilityRating, { gain: number; halfGain: number }> = {
  Strength: { gain: 4, halfGain: 125 }, LegStrength: { gain: 4.5, halfGain: 145 },
  FingerStrength: { gain: 9, halfGain: 100 }, GripStrength: { gain: 4.8, halfGain: 135 },
  Power: { gain: 2.3, halfGain: 160 }, Core: { gain: 5, halfGain: 115 },
  Flexibility: { gain: .85, halfGain: 105 }, Coordination: { gain: .75, halfGain: 110 },
  Balance: { gain: .55, halfGain: 145 }, Precision: { gain: .72, halfGain: 115 },
  Endurance: { gain: .85, halfGain: 140 }, Recovery: { gain: 1.15, halfGain: 140 },
  FatigueResistance: { gain: 1, halfGain: 150 }, Focus: { gain: .62, halfGain: 130 },
};

export const validAbilityValue = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;

export function growthFraction(value: number, attribute: AbilityRating): number {
  const excess = Math.max(0, value - 100);
  return excess / (excess + GROWTH_CURVES[attribute].halfGain);
}

export function abilityScale(value: number, attribute: AbilityRating = 'Strength'): number {
  const baseline = .25 + .75 * (clamp(value, 0, 100) / 60) ** 2;
  return baseline + growthFraction(value, attribute) * GROWTH_CURVES[attribute].gain;
}

// For legacy interpolations where extrapolation all the way to raw values would invert costs or durations.
export function performanceRating(value: number, attribute: AbilityRating): number {
  return clamp(value, 0, 100) + 50 * growthFraction(value, attribute) * Math.min(1, GROWTH_CURVES[attribute].gain);
}

export function modifyAbility(value: number, attribute: AbilityRating, traits: readonly CharacterTrait[], context: AbilityContext): number {
  for (const trait of traits) for (const modifier of trait.modifiers) {
    if ((modifier.attribute !== attribute && !(modifier.attribute === 'Precision' && attribute === 'Focus'))
      || (modifier.limb !== undefined && context.limb !== modifier.limb)
      || (modifier.action !== undefined && context.action !== modifier.action)
      || (modifier.holdType !== undefined && context.holdType !== modifier.holdType)
      || (modifier.gripMode !== undefined && context.gripMode !== modifier.gripMode)) continue;
    value = clamp((value + (modifier.add ?? 0)) * (modifier.multiplier ?? 1), 0, Number.MAX_SAFE_INTEGER);
  }
  return value;
}

export function dynamicMatchWindow(minimum: number, maximum: number, coordination: number): number {
  return mix(minimum, maximum, clamp(coordination, 0, 100) / 100) * (1 + .55 * growthFraction(coordination, 'Coordination'));
}

import { clamp } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Abilities, LimbMap } from './model.ts';

export const BODY_ABILITIES = ['Core', 'Balance', 'Coordination', 'Flexibility'] as const;
export const LIMB_ABILITIES = ['Strength', 'Power', 'Endurance', 'Recovery', 'Grip'] as const;
export type BodyAbility = typeof BODY_ABILITIES[number];
export type LimbAbility = typeof LIMB_ABILITIES[number];
export type LimbAbilities = Record<Exclude<LimbAbility, 'Grip'>, number> & { Grip?: number };
export type AbilityProfile = { body: Record<BodyAbility, number>; limbs: LimbMap<LimbAbilities> };
export const ABILITY_CURVE = { neutral: 60, floor: .25, exponent: 2, handStrength: 120, handGrip: 120, legStrength: 160, core: 110 };

export function abilityScale(value: number): number {
  const { neutral, floor, exponent } = ABILITY_CURVE;
  return floor + (1 - floor) * (clamp(value, 0, 100) / neutral) ** exponent;
}

export function abilityProfile(source?: Abilities): AbilityProfile {
  const selected = (key: keyof Abilities) => source?.[key] ?? ABILITY_CURVE.neutral;
  return { body: { Core: selected('Core'), Balance: selected('Balance'), Coordination: selected('Coordination'), Flexibility: selected('Flexibility') },
    limbs: limbMap((id) => ({ Strength: selected('Strength'), Power: selected('Power'), Endurance: selected('Endurance'),
      Recovery: selected('Recovery'), ...(isHand(id) ? { Grip: selected('Grip') } : {}) })) };
}

export function validAbilityProfile(profile: AbilityProfile): boolean {
  const valid = (value: number | undefined) => value !== undefined && Number.isFinite(value) && value >= 0 && value <= 100;
  return BODY_ABILITIES.every((key) => valid(profile.body[key]))
    && LIMBS.every((id) => LIMB_ABILITIES.every((key) => key === 'Grip' && !isHand(id) || valid(profile.limbs[id][key])));
}

export const ABILITY_PRESETS = { normal: '标准人物 60', enhanced: '强化人物 80', extreme: '极限人物 100',
  strength: '高力量', grip: '高指力', core: '高核心', right: '极限右手', left: '极限左手', power: '爆发型' };
export function abilityPreset(name: keyof typeof ABILITY_PRESETS): AbilityProfile {
  const profile = abilityProfile();
  if (name === 'right') Object.assign(profile.limbs.rightHand, { Strength: 100, Grip: 100 });
  if (name === 'left') Object.assign(profile.limbs.leftHand, { Strength: 100, Grip: 100 });
  if (name === 'core') Object.assign(profile.body, { Core: 100, Balance: 85 });
  if (name === 'power') for (const id of LIMBS) profile.limbs[id].Power = 100;
  if (name === 'strength') for (const id of LIMBS) profile.limbs[id].Strength = 100;
  if (name === 'grip') for (const id of ['leftHand', 'rightHand'] as const) profile.limbs[id].Grip = 100;
  if (name === 'extreme' || name === 'enhanced') {
    const level = name === 'extreme' ? 100 : 80;
    for (const key of BODY_ABILITIES) profile.body[key] = level;
    for (const id of LIMBS) for (const key of LIMB_ABILITIES) if (key !== 'Grip' || isHand(id)) profile.limbs[id][key] = level;
  }
  return profile;
}

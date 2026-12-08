import { isHand, limbMap, LIMBS } from './model.ts';
import type { Abilities, Limb, LimbMap } from './model.ts';
import { GROWTH_ATTRIBUTES, modifyAbility, validAbilityValue } from './growth.ts';
import type { AbilityContext, AbilityRating, CharacterTrait } from './growth.ts';
export { abilityScale } from './growth.ts';

export const BODY_ABILITIES = ['Core', 'Balance', 'Coordination', 'Flexibility'] as const;
export const LIMB_ABILITIES = ['Strength', 'Power', 'Endurance', 'Recovery', 'Grip'] as const;
export const BODY_GROWTH = ['Focus'] as const;
export const LIMB_GROWTH = ['LegStrength', 'FingerStrength', 'GripStrength'] as const;
export type BodyAbility = typeof BODY_ABILITIES[number];
export type LimbAbility = typeof LIMB_ABILITIES[number];
export type LimbAbilities = Record<Exclude<LimbAbility, 'Grip'>, number> & { Grip?: number; FatigueResistance?: number } & Partial<Record<typeof LIMB_GROWTH[number], number>>;
export type AbilityProfile = { body: Record<BodyAbility, number> & { Focus?: number; Precision?: number };
  limbs: LimbMap<LimbAbilities>; traits?: readonly CharacterTrait[] };
export const ABILITY_CURVE = { neutral: 60, floor: .25, exponent: 2, handStrength: 120, handGrip: 120, legStrength: 160, core: 110 };

export function readAbility(profile: AbilityProfile, attribute: AbilityRating, context: AbilityContext = {}): number {
  const limb = context.limb ? profile.limbs[context.limb] : undefined;
  let value: number | undefined;
  switch (attribute) {
    case 'Strength': case 'Power': case 'Endurance': case 'Recovery':
      value = limb?.[attribute];
      break;
    case 'FatigueResistance': value = limb?.FatigueResistance ?? (60 + (readAbility(profile, 'Endurance', context) - 60) * .45); break;
    case 'Focus': value = profile.body.Focus ?? profile.body.Precision; break;
    case 'Precision': value = profile.body.Precision ?? profile.body.Focus; break;
    case 'LegStrength': value = limb?.LegStrength ?? limb?.Strength; break;
    case 'FingerStrength': case 'GripStrength': value = limb?.[attribute] ?? limb?.Grip; break;
    default: value = profile.body[attribute];
  }
  return modifyAbility(value ?? ABILITY_CURVE.neutral, attribute, profile.traits ?? [], context);
}

export function rigAbilities(profile: AbilityProfile, base: Abilities): Abilities {
  return { ...base, ...profile.body, Flexibility: readAbility(profile, 'Flexibility', { action: 'joint' }),
    jointFlexibility: profile.traits?.length ? limbMap((limb: Limb) => readAbility(profile, 'Flexibility', { limb, action: 'joint' })) : undefined };
}

export function abilityProfile(source?: Abilities): AbilityProfile {
  const selected = (key: Exclude<keyof Abilities, 'jointFlexibility'>) => source?.[key] ?? ABILITY_CURVE.neutral;
  return { body: { Core: selected('Core'), Balance: selected('Balance'), Coordination: selected('Coordination'), Flexibility: selected('Flexibility'),
    Focus: source?.Focus ?? source?.Precision ?? ABILITY_CURVE.neutral, ...(source?.Precision !== undefined ? { Precision: source.Precision } : {}) },
    limbs: limbMap((id) => ({ Strength: selected('Strength'), Power: selected('Power'), Endurance: selected('Endurance'),
      Recovery: selected('Recovery'), FatigueResistance: source?.FatigueResistance,
      ...(isHand(id) ? { Grip: selected('Grip'), FingerStrength: source?.FingerStrength, GripStrength: source?.GripStrength }
        : { LegStrength: source?.LegStrength }) })) };
}

export function validAbilityProfile(profile: AbilityProfile): boolean {
  const optional = (value: unknown) => value === undefined || validAbilityValue(value);
  return BODY_ABILITIES.every((key) => validAbilityValue(profile.body[key]))
    && BODY_GROWTH.every((key) => optional(profile.body[key])) && optional(profile.body.Precision)
    && LIMBS.every((id) => LIMB_ABILITIES.every((key) => key === 'Grip' || validAbilityValue(profile.limbs[id][key]))
      && optional(profile.limbs[id].Grip) && optional(profile.limbs[id].FatigueResistance) && LIMB_GROWTH.every((key) => optional(profile.limbs[id][key])))
    && (profile.traits ?? []).every(({ id, modifiers }) => id.length > 0 && modifiers.every(({ attribute, add, multiplier }) =>
      (attribute === 'Precision' || attribute === 'FatigueResistance' || GROWTH_ATTRIBUTES.includes(attribute))
      && (add === undefined || validAbilityValue(Math.abs(add))) && optional(multiplier)));
}

export const ABILITY_PRESETS = { normal: '标准人物 60', enhanced: '强化人物 80', extreme: '极限人物 100',
  strength: '高力量', grip: '高指力', core: '高核心', right: '极限右手', left: '极限左手', power: '爆发型',
  superFlex: '超常柔韧 240', superFinger: '超常指力 360', superCore: '超常核心 260', superCoordination: '超常协调 240' };
export function abilityPreset(name: keyof typeof ABILITY_PRESETS): AbilityProfile {
  const profile = abilityProfile();
  if (name === 'right') Object.assign(profile.limbs.rightHand, { Strength: 100, Grip: 100 });
  if (name === 'left') Object.assign(profile.limbs.leftHand, { Strength: 100, Grip: 100 });
  if (name === 'core') Object.assign(profile.body, { Core: 100, Balance: 85 });
  if (name === 'power') for (const id of LIMBS) profile.limbs[id].Power = 100;
  if (name === 'strength') for (const id of LIMBS) profile.limbs[id].Strength = 100;
  if (name === 'grip') for (const id of ['leftHand', 'rightHand'] as const) profile.limbs[id].Grip = 100;
  if (name === 'superFlex') profile.body.Flexibility = 240;
  if (name === 'superFinger') for (const id of ['leftHand', 'rightHand'] as const) profile.limbs[id].FingerStrength = 360;
  if (name === 'superCore') profile.body.Core = 260;
  if (name === 'superCoordination') profile.body.Coordination = 240;
  if (name === 'extreme' || name === 'enhanced') {
    const level = name === 'extreme' ? 100 : 80;
    for (const key of BODY_ABILITIES) profile.body[key] = level;
    for (const key of BODY_GROWTH) profile.body[key] = level;
    for (const id of LIMBS) for (const key of LIMB_ABILITIES) if (key !== 'Grip' || isHand(id)) profile.limbs[id][key] = level;
  }
  return profile;
}

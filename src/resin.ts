import { clamp01 } from './math.ts';
import { holdModel } from './hold-models.ts';
import type { Hold } from './model.ts';

export const RESIN = { faceRoughness: .94, sideRoughness: .98, metalness: 0, darkGrain: '#433329', lightGrain: '#fff0d2' };

export function resinSeed(hold: Readonly<Hold>): number {
  let seed = 2166136261;
  for (const letter of `${hold.model ?? hold.type}/${hold.id}`) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619);
  return seed >>> 0;
}

export function resinNoise(seed: number, index: number): number {
  let n = Math.imul(seed ^ (index + 1), 0x45d9f3b);
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function resinDepthShade(hold: Readonly<Hold>, localDepth: number): number {
  const base = hold.baseDepth ?? 0;
  const depth = hold.position.z - base;
  if (depth <= .003) return 1;
  const q = (localDepth - base) / depth;
  if (holdModel(hold)?.family === 'Pocket') return .52 + .48 * clamp01((q - .65) / .31);
  if (hold.type === 'Jug' && hold.model) return .83 + .17 * clamp01((q - .39) / .47);
  return 1;
}

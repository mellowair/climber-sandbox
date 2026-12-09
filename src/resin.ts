import { add, clamp, clamp01, cross, dot, length, mix, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { holdModel } from './hold-models.ts';
import type { Hold } from './model.ts';
import type { Surface } from './route-geometry.ts';

export const RESIN = { sideRoughness: .78, metalness: 0, darkGrain: '#362831', lightGrain: '#fff0d9' };

export function resinRoughness(hold: Readonly<Hold>): number {
  return hold.type === 'Volume' ? .83 : hold.type === 'Sloper' ? .56 : hold.type === 'Foothold' ? .75
    : hold.type === 'Crimp' || hold.type === 'Edge' ? .67 : .61;
}

/** Interpolate across cast resin, keeping the crisp creases on board facets and thin edges. */
export function resinNormals(hold: Readonly<Hold>, surfaces: readonly Surface[]) {
  const smooth = hold.type === 'Sloper' ? .94 : hold.type === 'Jug' || hold.type === 'Pocket' ? .72
    : hold.type === 'Pinch' ? .58 : 0;
  const key = (p: Vec3) => `${p.x.toFixed(7)}/${p.y.toFixed(7)}/${p.z.toFixed(7)}`;
  const adjacent = new Map<string, Vec3>();
  if (smooth) for (const face of surfaces) {
    if (face.kind !== 'top') continue;
    const [a,b,c] = face.points;
    const weighted = scale(face.normal, length(cross(sub(b,a),sub(c,a))));
    for (const p of face.points) { const id = key(p); adjacent.set(id, add(adjacent.get(id) ?? v(), weighted)); }
  }
  return (face: Surface, p: Vec3): Vec3 => {
    const vertex = face.kind === 'top' && smooth ? adjacent.get(key(p)) : undefined;
    if (!vertex) return face.normal;
    const normal = unit(vertex, face.normal);
    const weight = smooth * clamp01((dot(normal, face.normal) - .08) / .66);
    return unit(add(scale(face.normal, 1 - weight), scale(normal, weight)), face.normal);
  };
}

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
  if (holdModel(hold)?.family === 'Pocket') return .39 + .61 * clamp01((q - .68) / .28);
  if (hold.type === 'Jug' && hold.model) return .55 + .45 * clamp01((q - .41) / .42);
  return 1;
}

export function resinPixel(pigment: string, normal: Vec3, light: Vec3, halfway: Vec3, roughness: number,
  relief: number, side: boolean): string {
  const base = Number.parseInt(pigment.slice(1), 16);
  const diffuse = clamp01(dot(normal, light));
  const body = (side ? .49 + .43 * diffuse : .60 + .52 * diffuse) * relief;
  const lobe = clamp01(dot(normal, halfway)) ** mix(38, 8, roughness);
  const glint = Math.min(.44, .56 * (1 - roughness) * lobe * relief * (side ? .62 : 1));
  return `rgb(${[16,8,0].map((shift, i) => Math.round(clamp(mix(((base >> shift) & 255) * body + [4,7,9][i],
    [255,237,205][i], glint),0,255))).join(',')})`;
}

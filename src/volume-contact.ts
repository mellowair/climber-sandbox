import { add, clamp01, cross, distance, dot, length, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand } from './model.ts';
import type { Contact, Limb } from './model.ts';
import { hitSurface } from './route-geometry.ts';
import type { HoldVolume, Surface } from './route-geometry.ts';

export function volumeFaceOutline(point: Vec2, polygon: readonly Vec2[]): boolean {
  return polygon.every((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    return (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >= -1e-8;
  });
}

function edgeGap(point: Vec3, face: Surface) {
  return Math.min(...face.points.map((a, i) => {
    const edge = sub(face.points[(i + 1) % face.points.length], a);
    return dot(cross(unit(edge), sub(point, a)), face.normal);
  }));
}

const faceCache = new WeakMap<HoldVolume, ReturnType<typeof buildFaces>>();
const faceContactGap = .07;

export function volumeFaces(volume: HoldVolume) {
  if (volume.hold.type !== 'Volume') return [];
  const cached = faceCache.get(volume);
  if (cached) return cached;
  const built = buildFaces(volume);
  faceCache.set(volume, built);
  return built;
}

function buildFaces(volume: HoldVolume) {
  if (volume.hold.type !== 'Volume' || volume.hold.onRoute === false) return [];
  let front = 0, side = 0;
  const { hold, panel } = volume;
  return volume.surfaces.flatMap((geometry) => {
    if (geometry.kind === 'back') return [];
    const index = geometry.kind === 'top' ? front++ : side++;
    const id = geometry.kind === 'top' ? index === 0 ? 'front' : 'front-' + index : 'side-' + index;
    const rule = hold.volumeSurfaces?.[id];
    const normal = geometry.normal;
    const floor = dot(normal, panel?.up ?? v(0, 1));
    const feet = rule?.feet ?? (hold.step > 0 && (floor > .36 || (rule?.friction ?? hold.friction) > .12));
    const edge = rule?.hand ? Math.max(.005, rule.edgeWidth ?? .025) : 0;
    if (!feet && !edge) return [];
    const first = geometry.points[0];
    const right = unit(sub(geometry.points[1], first));
    const up = unit(cross(normal, right));
    const local = (point: Vec3) => { const delta = sub(point, first); return v(dot(delta, right), dot(delta, up), dot(delta, normal)); };
    const outline = geometry.points.map(local);
    const center = scale(geometry.points.reduce((sum, point) => add(sum, point), v()), 1 / geometry.points.length);
    return [{ id, geometry, local, center, right, up, outline, edge, feet,
      footRegion: feet ? outline : undefined, handRegion: edge ? { outline, band: edge } : undefined,
      friction: Math.max(0, Math.min(3, rule?.friction ?? hold.friction)),
      quality: clamp01(rule?.quality ?? (floor > .2 ? .93 : geometry.kind === 'top' ? .78 : .62)),
      directions: rule?.directions?.map((ray) => panel?.vector(ray) ?? ray),
      pressure: floor > .36 }];
  });
}

export function volumeContacts(volume: HoldVolume, limb: Limb, world: Vec3, gap: number): Contact[] {
  return volumeFaces(volume).flatMap((face) => {
    const { geometry, local, quality, friction, right, up, outline } = face;
    const hand = isHand(limb);
    if (hand ? !face.edge : !face.feet) return [];
    const signed = local(world).z;
    if (signed < -.004 || signed > Math.min(gap, faceContactGap)) return [];
    const point = sub(world, scale(geometry.normal, signed));
    if (!hitSurface(geometry.points, geometry.normal, point)) return [];
    const inside = edgeGap(point, geometry);
    if (hand && inside > face.edge) return [];
    const { hold, panel } = volume;
    const mode = hand ? 'grip' : face.pressure ? 'pressure' : 'friction';
    const wall = panel?.normal ?? v(0, 0, 1);
    const preferred = hand ? panel?.vector(hold.preferredDirection) ?? hold.preferredDirection :
      mode === 'friction' ? geometry.normal : unit(add(geometry.normal, scale(panel?.up ?? v(0,1), .3)));
    const position = .38 + .62 * clamp01(inside / Math.max(.025, distance(face.center, geometry.points[0]) * .25));
    return [{ hold, surfaceId: face.id, point, quality: position, normal: geometry.normal, supportNormal: geometry.normal, wallNormal: wall,
      wallUp: panel?.up, surfaceRight: right, surfaceUp: up, surfaceLocal: local(point), preferredWorldDirection: preferred,
      allowedWorldDirections: face.directions, style: hand ? 'edge' : face.pressure ? 'toe' : 'sideEdge',
      volumeSurface: { id: face.id, outline, friction, mode, quality } } satisfies Contact];
  }).sort((a,b) => length(sub(a.point, world)) - length(sub(b.point, world)));
}

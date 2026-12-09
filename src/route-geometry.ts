import { add, blend, clamp, cross, distance, dot, ease, rad, rotateZ, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import type { Hold, LandingZone, RouteData } from './model.ts';
import { LIMBS } from './model.ts';
import type { Skeleton } from './rig.ts';
import type { SegmentFrame } from './wall-segments.ts';
import { tracePanels } from './wall-segments.ts';
import { holdModel, pocketProfile, roundPocketRim, stitchRings } from './hold-models.ts';

const ellipse = Array.from({ length: 20 }, (_, i) => {
  const angle = i * Math.PI * 2 / 20;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});
const outlines: Record<Hold['shape'], readonly Vec2[]> = {
  ellipse,
  box: [v(-1, -1), v(1, -1), v(1, 1), v(-1, 1)],
  triangle: [v(-1, -1), v(1, -1), v(0, 1)],
  wedge: [v(-.5, -1), v(.5, -1), v(1, 1), v(-1, 1)],
  rail: [v(-1,-.4), v(-.78,-1), v(.75,-1), v(1,-.3), v(.87,.84), v(-.86,1)],
  facet: [v(-1,-.38), v(-.53,-1), v(.68,-.88), v(1,.16), v(.32,1), v(-.72,.79)],
  asymmetric: [v(-1,-.55), v(.42,-1), v(1,-.10), v(.74,.89), v(-.77,1)],
};

function outlineFor(hold: Readonly<Hold>): readonly Vec2[] {
  const model = holdModel(hold);
  if (model?.openings) return model.openings === 1 ? roundPocketRim : outlines.box;
  return model?.outline ?? outlines[hold.model === 'volume-peak' ? 'triangle' : hold.shape];
}

export type HoldVolume = ReturnType<typeof holdVolume>;
export type RouteLandmark = 'start' | 'finish';
export type Surface = { points: readonly Vec3[]; normal: Vec3; kind: 'top' | 'side' | 'back' };
type Triangle = readonly [Vec3, Vec3, Vec3];
const collisionSkin = .0015;
const edgeTolerance = 1e-8;

export function surface(points: readonly Vec3[], kind: Surface['kind']): Surface {
  const edge = sub(points[1], points[0]);
  let normal = cross(edge, sub(points[2], points[0]));
  for (let i = 3; i < points.length && dot(normal, normal) < 1e-18; i++) normal = cross(edge, sub(points[i], points[0]));
  return { points, normal: unit(normal), kind };
}

export function panelSurfaces(panel: SegmentFrame): Surface[] {
  const { segment: { thickness }, face } = panel;
  const back = face.map((p) => add(p, scale(panel.normal, -thickness)));
  return shell(face, back);
}

export function routePad(panel: SegmentFrame, authored?: LandingZone): LandingZone {
  if (authored) return authored;
  const half = panel.segment.width / 2 + .12;
  const front = panel.origin.z + .08;
  const back = front + Math.max(2.1, panel.segment.width * .41);
  const height = .07;
  return { minX: panel.origin.x - half, maxX: panel.origin.x + half, minZ: front, maxZ: back, height };
}

function shell(face: readonly Vec3[], base: readonly Vec3[]): Surface[] {
  return [surface(face, 'top'), surface([...base].reverse(), 'back'), ...face.map((p, i) => {
    const j = (i + 1) % face.length;
    return surface([base[i], base[j], face[j], p], 'side');
  })];
}

// Radius, height and cross-section modulation for each concentric ring, from edge to center.
const sculpt: Record<Hold['type'], readonly (readonly [number, number, number?, number?, number?])[]> = {
  Jug: [[1,.48],[.82,1,.095],[.49,.48],[.21,.40],[0,.40]],
  Crimp: [[1,.42],[.85,1],[.57,.96],[0,.90]],
  Sloper: [[1,.10],[.87,.51],[.62,.83],[.31,.97],[0,1]],
  Pinch: [[1,.29],[.82,.71],[.54,1,.09],[0,.96]],
  Pocket: [[1,.46],[.70,1],[.46,.90],[.30,.72],[0,.70]],
  Edge: [[1,.55],[.86,.98,.10],[.65,.99],[0,.86]],
  Foothold: [[1,.32],[.76,.80,.13],[.37,1],[0,.94]],
  Macro: [[1,.13],[.73,.58,.17],[.38,1,.15],[0,.83]],
  Volume: [[1,.055],[.48,.92,.12],[0,1]],
};

function profile(hold: Hold, point: (x: number, y: number, z: number) => Vec3, back: number, depth: number) {
  const model = holdModel(hold);
  if (model?.openings) return pocketProfile(hold, point, back, depth);
  const outline = outlineFor(hold);
  const rings = (model?.rings ?? sculpt[hold.type]).map(([radius, top, tilt = 0, shift = 0, height = 1]) =>
    outline.map(({ x, y }) => point(x * radius + shift, y * radius * height, back + depth * clamp(top + y * tilt, 0, 1))));
  const tiles: Triangle[] = [];
  for (let k = 0; k < rings.length - 1; k++) stitchRings(rings[k], rings[k+1], (tile) => tiles.push(tile), k === rings.length - 2);
  return { rim: rings[0], tiles };
}

export function holdVolume(hold: Hold, panel?: SegmentFrame) {
  const front = hold.position.z;
  const back = hold.baseDepth ?? 0;
  const depth = front - back;
  const point = (x: number, y: number, z: number) => {
    const offset = rotateZ(v(x * hold.size.x, y * hold.size.y), rad(hold.rotationDeg));
    return v(hold.position.x + offset.x, hold.position.y + offset.y, z);
  };
  const flatFace = outlineFor(hold).map(({ x, y }) => point(x, y, front));
  const sculpted = (hold.sculpted || hold.model) && depth > .003 ? profile(hold, point, back, depth) : null;
  const face = sculpted?.rim ?? flatFace;
  const base = face.map((point) => v(point.x, point.y, back));
  const planes = face.map((a, i) => {
    const b = face[(i + 1) % face.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const span = Math.hypot(dx, dy);
    const normal = v(-dy / span, dx / span);
    return { normal, offset: normal.x * a.x + normal.y * a.y };
  });
  const bounds = {
    minX: Math.min(...face.map((p) => p.x)), maxX: Math.max(...face.map((p) => p.x)),
    minY: Math.min(...face.map((p) => p.y)), maxY: Math.max(...face.map((p) => p.y)),
  };
  const world = (p: Vec3) => panel?.at(p) ?? p;
  const worldFace = face.map(world);
  const worldBase = base.map(world);
  const faces = shell(worldFace, worldBase);
  if (sculpted) faces.splice(0, 1, ...sculpted.tiles.map((tile) => surface(tile.map(world), 'top')));
  const solid = faces.flatMap(({ points }) => points);
  const worldMin = v(Math.min(...solid.map((p) => p.x)), Math.min(...solid.map((p) => p.y)), Math.min(...solid.map((p) => p.z)));
  const worldMax = v(Math.max(...solid.map((p) => p.x)), Math.max(...solid.map((p) => p.y)), Math.max(...solid.map((p) => p.z)));
  return { id: hold.id, hold, face: worldFace, base: worldBase, surfaces: faces, tiles: sculpted?.tiles, depth, bounds, planes, front, back, panel,
    point: panel ? panel.at(hold.position) : hold.position, worldMin, worldMax, normal: panel?.normal ?? v(0, 0, 1) };
}

const edgeDistance = (a: Vec3, b: Vec3, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

export function holdSurfaceAt(volume: HoldVolume, point: Vec2): { point: Vec3; normal: Vec3 } | null {
  const { panel, tiles } = volume;
  if (!tiles) return { point: v(point.x, point.y, volume.front), normal: volume.normal };
  for (const [a, b, c] of tiles) {
    const w = edgeDistance(b, c, point), u = edgeDistance(c, a, point), t = edgeDistance(a, b, point);
    if (Math.min(w, u, t) < -edgeTolerance) continue;
    const z = (a.z * w + b.z * u + c.z * t) / (w + u + t);
    const normal = cross(sub(b, a), sub(c, a));
    return { point: v(point.x, point.y, z), normal: unit(panel?.vector(normal) ?? normal) };
  }
  return null;
}

export function hitSurface(points: readonly Vec3[], normal: Vec3, point: Vec3): boolean {
  return points.every((a, i) => dot(cross(sub(points[(i + 1) % points.length], a), sub(point, a)), normal) >= -edgeTolerance);
}

export function pointInHoldFace(hold: Hold, local: Vec2): boolean {
  const outline = outlineFor(hold);
  const x = local.x / hold.size.x;
  const y = local.y / hold.size.y;
  return outline.every((a, i) => {
    const b = outline[(i + 1) % outline.length];
    return (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) >= -edgeTolerance;
  });
}

export function routeLandmarks(route: RouteData): Map<string, RouteLandmark> {
  const landmarks = new Map<string, RouteLandmark>();
  const start = route.startHoldIds ?? Object.values(route.initialContacts).map(({ holdId }) => holdId);
  for (const holdId of start) landmarks.set(holdId, 'start');
  for (const holdId of route.top ? [route.top.holdId] : route.finishHoldIds) landmarks.set(holdId, 'finish');
  return landmarks;
}

export function routeVertices(panels: readonly SegmentFrame[], volumes: readonly HoldVolume[], route: RouteData): Vec3[] {
  const { minX, maxX, minY, maxY } = route.bounds;
  const wall = panels.length ? panels.flatMap((panel) => {
    const { face, normal, segment } = panel;
    return [...face, ...face.map((p) => add(p, scale(normal, -segment.thickness)))];
  }) : [v(minX,minY), v(maxX,minY), v(maxX,maxY), v(minX,maxY)];
  return [...wall, ...volumes.flatMap(({ worldMin, worldMax }) =>
    [worldMin.x, worldMax.x].flatMap((x) => [worldMin.y, worldMax.y].flatMap((y) => [v(x,y,worldMin.z), v(x,y,worldMax.z)])))];
}

/** Distance required to keep every corner inside the safe horizontal and vertical frustum. */
export function fitPerspective(points: readonly Vec3[], offset: Vec3, fov: number, aspect: number) {
  const extent = (axis: keyof Vec3) => (Math.min(...points.map((p) => p[axis])) + Math.max(...points.map((p) => p[axis]))) / 2;
  const center = v(extent('x'), extent('y'), extent('z'));
  const near = unit(offset);
  const right = unit(cross(v(0,1), near), v(1));
  const up = cross(near, right);
  const tangent = Math.tan(rad(fov / 2));
  const distance = Math.max(...points.map((point) => {
    const p = sub(point, center);
    const size = Math.max(Math.abs(dot(p,right)) / (tangent * aspect * .85), Math.abs(dot(p,up)) / (tangent * .85));
    return dot(p, near) + size + .10;
  }));
  return { center, distance };
}

export type PathObstacle = { holdId: string; point: Vec3; ratio: number };

export function reachPathPoint(from: Vec3, to: Vec3, progress: number, adjusting: boolean, normal = v(0, 0, 1), lipClearance = 0,
  via?: readonly Vec3[]): Vec3 {
  if (via?.length) {
    const points = [from, ...via, to];
    const lengths = points.slice(1).map((point, i) => distance(points[i], point));
    let remaining = progress * lengths.reduce((sum, length) => sum + length, 0);
    for (const [i, length] of lengths.entries()) {
      if (remaining <= length && length > 1e-9) return blend(points[i], points[i + 1], remaining / length);
      remaining -= length;
    }
    return to;
  }
  const travel = !adjusting && lipClearance > 0 ? ease(clamp((progress - .09) / .82, 0, 1)) : progress;
  const point = blend(from, to, travel);
  if (adjusting || progress <= 0 || progress >= 1) return point;
  const rise = lipClearance > 0 ? Math.sin(Math.PI * progress) ** .92 * lipClearance
    : 4 * progress * (1 - progress) * clamp(distance(from, to) * .24, .025, .075);
  return add(point, scale(normal, rise));
}

export function reachPathObstacle(volumes: readonly HoldVolume[], from: Vec3, to: Vec3, adjusting: boolean, normal?: Vec3,
  panels: readonly SegmentFrame[] = [], lipClearance = 0, via?: readonly Vec3[]): PathObstacle | null {
  if (via?.length) {
    let previous = from;
    for (const [i, next] of [...via, to].entries()) {
      const wall = tracePanels(panels, previous, next);
      if (wall) return { holdId: wall, point: next, ratio: (i + 1) / (via.length + 1) };
      const hit = traceHoldPath(volumes, previous, next);
      if (hit) return { ...hit, ratio: (i + hit.ratio) / (via.length + 1) };
      previous = next;
    }
    return null;
  }
  const pieces = adjusting ? 1 : lipClearance ? 24 : 16;
  let previous = from;
  for (let i = 1; i <= pieces; i++) {
    const next = reachPathPoint(from, to, i / pieces, adjusting, normal, lipClearance);
    const wall = tracePanels(panels, previous, next);
    if (wall) return { holdId: wall, point: next, ratio: i / pieces };
    const hit = traceHoldPath(volumes, previous, next);
    if (hit) return { ...hit, ratio: (i - 1 + hit.ratio) / pieces };
    previous = next;
  }
  return null;
}

export function traceHoldPath(volumes: readonly HoldVolume[], from: Vec3, to: Vec3): PathObstacle | null {
  let first: PathObstacle | null = null;
  for (const volume of volumes) {
    const { worldMin, worldMax, panel } = volume;
    if (Math.max(from.x, to.x) < worldMin.x || Math.min(from.x, to.x) > worldMax.x
      || Math.max(from.y, to.y) < worldMin.y || Math.min(from.y, to.y) > worldMax.y
      || Math.max(from.z, to.z) < worldMin.z || Math.min(from.z, to.z) > worldMax.z) continue;
    const t = volumeIntersection(volume, panel ? panel.local(from) : from, panel ? panel.local(to) : to);
    if (t !== null && (first === null || t < first.ratio)) first = { holdId: volume.id, point: blend(from, to, t), ratio: t };
  }
  return first;
}

function volumeIntersection(volume: HoldVolume, from: Vec3, to: Vec3): number | null {
  const { bounds, back, depth, planes } = volume;
  const front = volume.front - collisionSkin;
  if (depth <= collisionSkin || Math.min(from.z, to.z) >= front || Math.max(from.z, to.z) <= back
    || Math.min(from.x, to.x) >= bounds.maxX || Math.max(from.x, to.x) <= bounds.minX
    || Math.min(from.y, to.y) >= bounds.maxY || Math.max(from.y, to.y) <= bounds.minY) return null;
  let enter = 0;
  let exit = 1;
  const clip = (atStart: number, atEnd: number) => {
    if (atStart <= 0 && atEnd <= 0) return false;
    if (atStart >= 0 && atEnd >= 0) return true;
    const fraction = atStart / (atStart - atEnd);
    if (atStart < 0) enter = Math.max(enter, fraction);
    else exit = Math.min(exit, fraction);
    return enter < exit - edgeTolerance;
  };
  if (!clip(from.z - back, to.z - back) || !clip(front - from.z, front - to.z)) return null;
  for (const { normal, offset } of planes) {
    const inset = volume.hold.type === 'Volume' ? collisionSkin : 0;
    if (!clip(normal.x * from.x + normal.y * from.y - offset - inset, normal.x * to.x + normal.y * to.y - offset - inset)) return null;
  }
  if (!volume.tiles) return enter;
  let hit: number | null = null;
  const baseEnter = enter, baseExit = exit;
  for (const [a, b, c] of volume.tiles) {
    enter = baseEnter; exit = baseExit;
    const edges = [[a,b],[b,c],[c,a]] as const;
    if (!edges.every(([p,q]) => clip(edgeDistance(p,q,from) + edgeTolerance, edgeDistance(p,q,to) + edgeTolerance))) continue;
    const normal = cross(sub(b,a), sub(c,a));
    const above = (p: Vec3) => -dot(sub(p,a), normal) - collisionSkin * normal.z;
    if (clip(above(from), above(to)) && (hit === null || enter < hit)) hit = enter;
  }
  return hit;
}

export function limbObstacle(volumes: readonly HoldVolume[], rig: Skeleton): string | null {
  for (const id of LIMBS) {
    const { root, joint, wrist, end } = rig.limbs[id];
    const hit = traceHoldPath(volumes, root, joint) ?? traceHoldPath(volumes, joint, wrist) ?? traceHoldPath(volumes, wrist, end);
    if (hit) return hit.holdId;
  }
  return null;
}

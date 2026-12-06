import { add, blend, scale, v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { HoldType, RouteData } from './model.ts';
import { surface } from './route-geometry.ts';
import type { routePad } from './route-geometry.ts';
import type { SegmentFrame } from './wall-segments.ts';

export const GYM_PIXELS = { width: 680, height: 270 };
export function gymRasterSize(width: number, height: number, detail = 1, pixelHeight = GYM_PIXELS.height) {
  const ratio = Math.min(detail === 1 ? 1 : 2, GYM_PIXELS.width * detail / width, pixelHeight * detail / height);
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

export const GYM_COLORS = {
  room: '#dce1d5', floor: '#b6b3a2', floorSeam: '#9fa497',
  pad: '#718886', padEdge: '#536c6a', padSeam: '#617b78', padLight: '#a4b3a5',
};

export const HOLD_COLORS: Record<HoldType, readonly [string, string, string]> = {
  Jug: ['#486a55', '#72946e', '#a5bd91'], Crimp: ['#8a493b', '#c17456', '#e49d72'],
  Sloper: ['#735362', '#a27883', '#cda6aa'], Pinch: ['#3e596b', '#66839b', '#a0b5bd'],
  Pocket: ['#624e74', '#9378a0', '#b89bc4'], Edge: ['#85572e', '#bb8a46', '#e8b977'],
  Foothold: ['#405b70', '#6289a1', '#9bb6c1'], Macro: ['#79534a', '#af7962', '#dfaf94'],
  Volume: ['#3f4f58', '#627a83', '#a1b8bd'],
};

export type GymBox = { center: Vec3; size: Vec3; color: string; light?: boolean };

/** Decoration sits behind the active bay and is never included in collision or picking. */
export function gymStructure(bounds: RouteData['bounds']): GymBox[] {
  const width = bounds.maxX - bounds.minX;
  const middle = (bounds.minX + bounds.maxX) / 2;
  const ceiling = bounds.maxY + 1.72;
  const back = -4.2;
  const items: GymBox[] = [];
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: string, light = false) => {
    items.push({ center: v(middle + x, y, z), size: v(w, h, d), color, light });
  };
  const span = width + 13.4;
  box(0, ceiling / 2, back, span, ceiling, .22, '#e1dbc6');
  box(0, .66, back + .16, span, 1.32, .1, '#87978b');
  box(0, ceiling - .17, back + .34, span, .25, .43, '#98a696');
  box(0, ceiling + .14, back + .35, span, .16, 5.9, '#d6d3bb');
  for (const x of [-.38, -.19, 0, .19, .38].map(fraction => span * fraction)) {
    box(x - 1.55, ceiling / 2, back + .24, .23, ceiling, .32, '#a5aa97');
    box(x, ceiling - 1.12, back + .16, 2.88, 1.10, .09, '#849c93');
    for (const offset of [-.94, 0, .94]) {
      box(x + offset, ceiling - 1.10, back + .24, .86, .92, .035, '#fff1d0', true);
    }
    box(x, ceiling - 1.21, back + .27, 2.65, .043, .036, '#b8bfaa');
    box(x - 1.55, ceiling - .27, back + 1.6, .18, .17, 3.20, '#8fa297');
  }
  for (const side of [-1, 1]) {
    const wing = side * (width / 2 + 2.07);
    box(wing, .085, -1.27, 4.37, .17, 3.15, '#82918a');
    if (side > 0) box(span / 2 - .2, ceiling / 2, -3.13, .30, ceiling, 2.16, '#cbccb8');
  }
  return items;
}

export type GymFacet = { face: ReturnType<typeof surface>; color: string; castsShadow?: boolean; foreground?: boolean };

const towerProfile = [
  { x: 1.78, y: 0, z: -.19, span: .83 },
  { x: 1.66, y: 1.42, z: -.02, span: .90 },
  { x: 2.00, y: 2.79, z: -.04, span: .86 },
  { x: 1.84, y: 4.01, z: .72, span: 1.13 },
  { x: 2.15, y: 4.67, z: .54, span: .94 },
];
const towerPlan = [[-1.24, .63], [1.02, .88], [1.18, -.55], [-.90, -.87]] as const;
const towerDepth = 2.60;
const stairLanding = { back: 3.93, front: 4.90, height: 1.05 };

function towerRings(edge: number) {
  return towerProfile.map(({ x, y, z, span }) => towerPlan.map(([dx, dz]) => v(edge + x + dx * span, y, towerDepth + z + dz * span)));
}

/** Keep the tower in the oblique preview fit without including the entire room shell. */
export function gymSceneryFocus(bounds: RouteData['bounds']): Vec3[] {
  return [...towerRings(bounds.maxX).flat(), v(bounds.maxX + 2.04, stairLanding.height, stairLanding.front)];
}

/** Side bays are scenery, with their own visible faces and no route contacts. */
export function gymFacets(bounds: RouteData['bounds']): GymFacet[] {
  const faces: GymFacet[] = [];
  const paint = (points: Vec3[], color: string) => faces.push({ face: surface(points, 'top'), color });
  const returnWall = bounds.minX - 5.18;
  const ceiling = bounds.maxY + 1.72;
  const leftWall = (x: number, high: number, back: number, front: number, color: string) =>
    paint([v(x,0,back), v(x,high,back), v(x,high,front), v(x,0,front)], color);
  // The room's return is visible inside the gym. The outward side stays open in the side preset.
  leftWall(returnWall, ceiling, -4.25, 5.95, '#c7c7af');
  leftWall(returnWall + .018, 1.36, -4.25, 5.95, '#87988b');
  for (const z of [-2.4, .9, 4.2]) leftWall(returnWall + .032, ceiling, z - .12, z + .12, '#a4ac96');
  for (const side of [-1, 1]) {
    const edge = side < 0 ? bounds.minX : bounds.maxX;
    const point = (across: number, y: number, z: number) => v(edge + side * across, y, z);
    const panel = (rows: Vec3[], color: string) => paint(side < 0 ? rows.reverse() : rows, color);
    const shoulder = side < 0 ? 2.66 : 1.68;
    const tip = side < 0 ? 4.18 : 2.57;
    const inner = side < 0 ? -.13 : -1.42;
    const corners = [point(-.13, .15, inner), point(4.15, .15, -2.84), point(4.15, shoulder, -2.73), point(-.13, shoulder + .27, inner - .12)];
    panel([...corners], side < 0 ? '#b3bca9' : '#b5af94');
    panel([corners[3], corners[2], point(4.15, tip, -1.82), point(-.13, tip + .3, inner + .56)], '#899e90');
    panel([point(-.13, tip + .3, inner + .56), point(4.15, tip, -1.82), point(4.15, tip + .16, -1.91), point(-.13, tip + .46, inner + .47)], '#647b70');
    const [a, b, c, d] = corners;
    const at = (x: number, y: number, z = .03) => add(blend(blend(a, b, x), blend(d, c, x), y), v(0, 0, z));
    panel([at(.06,0,.014),at(.51,0,.014),at(.30,.35,.014),at(.08,.49,.014)], '#77968a');
    panel([at(.70,.18,.015),at(1,.39,.015),at(1,.90,.015),at(.91,.81,.015)], '#c4b18e');
    for (const x of [.34, .69]) panel([at(x, 0), at(x + .006, 0), at(x + .006, 1), at(x, 1)], '#94a196');
    for (const [x, y] of [[.11,.34],[.38,.18],[.55,.39],[.68,.23],[.86,.51],[.50,.85],[.91,.81]] as const) {
      const center = at(x,y,.055);
      const slant = scale(v(side,0,-.55), .062);
      panel([add(center,scale(slant,-1)), add(center,v(0,-.045,.012)), add(center,slant), add(center,v(.018,.050,.009))], '#748c82');
    }
  }

  const rings = towerRings(bounds.maxX);
  const near = (points: Vec3[], color: string, castsShadow = true) =>
    faces.push({ face: surface(points, 'top'), color, castsShadow, foreground: true });
  const panels = [
    ['#c2a077', '#51736e', '#827c66', '#a49679'],
    ['#d5bd91', '#476660', '#8d8065', '#ac9570'],
    ['#e7d3a6', '#59736b', '#958267', '#c5ad7d'],
    ['#d2a372', '#709082', '#998668', '#cead7f'],
  ] as const;
  const towerFace = (course: number, side: number) => {
    const next = (side + 1) % towerPlan.length;
    return [rings[course][side], rings[course][next], rings[course + 1][next], rings[course + 1][side]];
  };
  panels.forEach((course, i) => course.forEach((color, side) => near(towerFace(i, side), color)));
  near(rings.at(-1)!, '#e3cb9b');

  const inlay = (course: number, side: number, pairs: readonly (readonly [number, number])[], color: string) => {
    const face = surface(towerFace(course, side), 'top');
    const [a,b,c,d] = face.points;
    near(pairs.map(([s,t]) => add(blend(blend(a,b,s), blend(d,c,s), t), scale(face.normal, .008))), color, false);
  };
  inlay(0, 0, [[.08,0],[.37,0],[.34,1],[.22,1]], '#6d8d79');
  inlay(1, 0, [[.24,0],[.35,0],[.52,1],[.39,1]], '#58766b');
  inlay(2, 0, [[.40,0],[.53,0],[.66,1],[.57,1]], '#4d7167');
  inlay(3, 0, [[.58,0],[.67,0],[.75,1],[.66,1]], '#759186');

  const addVolume = (course: number, side: number, x: number, y: number, w: number, h: number, rise: number,
    colors: readonly [string, string, string, string]) => {
    const base = surface(towerFace(course, side), 'top');
    const [a,b,c,d] = base.points;
    const at = (s: number, t: number, depth = .014) => add(blend(blend(a,b,s), blend(d,c,s), t), scale(base.normal, depth));
    const rim = [at(x-w,y-h), at(x+w,y-h*.70), at(x+w*.20,y+h)];
    const lip = [at(x-w*.24,y-h*.32,rise), at(x+w*.52,y-h*.20,rise), at(x+w*.13,y+h*.52,rise)];
    for (let i=0;i<rim.length;i++) {
      const j = (i+1) % rim.length;
      near([rim[i], rim[j], lip[j], lip[i]], colors[i]);
    }
    near(lip, colors[3]);
  };
  addVolume(0, 0, .67,.57,.24,.27,.31,['#9b7657','#b59165','#cfb385','#e4c797']);
  addVolume(1, 1, .67,.49,.22,.37,.23,['#4b5f56','#638174','#89a08a','#9dad90']);
  addVolume(2, 0, .27,.51,.19,.31,.35,['#9e7b50','#c6a36f','#dfbe8b','#ead4a8']);
  addVolume(3, 0, .83,.48,.14,.38,.23,['#8b6850','#bb8a59','#d5ae78','#e0bd87']);

  const stairX = bounds.maxX + 2.16;
  const stairRight = bounds.maxX + 3.94;
  const stairs = (x1: number, x2: number, back: number, front: number, y: number, top: string, rise: string) => {
    near([v(x1,y,front),v(x2,y,front),v(x2,y,back),v(x1,y,back)], top);
    near([v(x1,0,front),v(x2,0,front),v(x2,y,front),v(x1,y,front)], rise);
    near([v(x2,0,front),v(x2,0,back),v(x2,y,back),v(x2,y,front)], '#757c69');
    near([v(x1,0,back),v(x1,0,front),v(x1,y,front),v(x1,y,back)], '#9a9177');
  };
  stairs(stairX-.12, stairRight+.23, stairLanding.back, stairLanding.front, stairLanding.height, '#c1b99a','#8d8269');
  for (let step = 0; step < 6; step++) {
    const back = stairLanding.front + step * .30;
    stairs(stairX, stairRight, back, back + .30, .90 - step * .15, '#b4ac8e', '#7d826e');
  }
  return faces;
}

/** Mineral-blue and timber inlays on the outer panels, clear of the active line. */
export function gymPanelInlays(panel: SegmentFrame) {
  const { width, length } = panel.segment;
  if (width < 8 || panel.segment.angle >= 89) return [];
  const p = (x: number, y: number) => panel.at(v(x * width, y * length, .0015));
  return [
    { face: surface([p(-.50,0),p(-.30,0),p(-.36,1),p(-.50,1)], 'top'), color: '#829e91' },
    { face: surface([p(.33,0),p(.50,0),p(.50,1),p(.43,1)], 'top'), color: '#c6a77b' },
  ];
}

export function gymMatSeams(pad: ReturnType<typeof routePad>) {
  const lines: [Vec3, Vec3][] = [];
  const { minX, maxX, minZ, maxZ, height } = pad;
  for (let x = minX + .65; x < maxX; x += 1.05) lines.push([v(x, height, minZ), v(x, height, maxZ)]);
  for (let z = minZ + .90; z < maxZ - .12; z += .90) lines.push([v(minX, height, z), v(maxX, height, z)]);
  return lines;
}

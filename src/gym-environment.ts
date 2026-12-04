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
  room: '#d9e5e3', floor: '#c8cfcc', floorSeam: '#aebbb9',
  pad: '#819bab', padEdge: '#637c8c', padSeam: '#728d9e', padLight: '#b3c7d0',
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
  box(0, ceiling / 2, back, span, ceiling, .22, '#e7ece7');
  box(0, .66, back + .16, span, 1.32, .1, '#b9cbc8');
  box(0, ceiling - .17, back + .34, span, .25, .43, '#b0c2c3');
  box(0, ceiling + .14, back + .35, span, .16, 5.9, '#e1e7e2');
  for (const x of [-.38, -.19, 0, .19, .38].map(fraction => span * fraction)) {
    box(x - 1.55, ceiling / 2, back + .24, .23, ceiling, .32, '#bbc9c7');
    box(x, ceiling - 1.12, back + .16, 2.88, 1.10, .09, '#91adaf');
    for (const offset of [-.94, 0, .94]) {
      box(x + offset, ceiling - 1.10, back + .24, .86, .92, .035, '#f3f5e8', true);
    }
    box(x, ceiling - 1.21, back + .27, 2.65, .043, .036, '#c1d3d2');
    box(x - 1.55, ceiling - .27, back + 1.6, .18, .17, 3.20, '#b9c8c7');
    box(x, ceiling - .48, back + 2.4, 2.04, .10, .26, '#aebdbc');
    box(x, ceiling - .54, back + 2.4, 1.94, .04, .19, '#fcf5db', true);
  }
  for (const side of [-1, 1]) {
    const wing = side * (width / 2 + 2.07);
    box(wing, .085, -1.21, 4.37, .17, 3.32, '#93a9b3');
    box(side * (span / 2 - .2), ceiling / 2, -3.13, .30, ceiling, 2.16, '#dce5df');
    for (let step = 0; step < 4; step++) {
      const height = .12 * (step + 1);
      box(side * (width / 2 + 4.55), height / 2, .76 - step * .31, 1.05, height, .33, step % 2 ? '#c6d2ce' : '#bbc8c6');
    }
    box(side * (width / 2 + 4.55), .24, -.66, 1.12, .48, .88, '#d1d9d1');
  }
  return items;
}

/** Side bays are scenery, with their own visible faces and no route contacts. */
export function gymFacets(bounds: RouteData['bounds']) {
  const faces: { face: ReturnType<typeof surface>; color: string }[] = [];
  const paint = (points: Vec3[], color: string) => faces.push({ face: surface(points, 'top'), color });
  for (const side of [-1, 1]) {
    const edge = side < 0 ? bounds.minX : bounds.maxX;
    const point = (across: number, y: number, z: number) => v(edge + side * across, y, z);
    const panel = (rows: Vec3[], color: string) => paint(side < 0 ? rows.reverse() : rows, color);
    const shoulder = side < 0 ? 2.46 : 2.29;
    const tip = side < 0 ? 3.52 : 3.84;
    const corners = [point(-.13, .15, -.13), point(4.15, .15, -2.84), point(4.15, shoulder, -2.73), point(-.13, shoulder + .27, -.25)];
    panel([...corners], side < 0 ? '#c8d3cc' : '#d8d6c7');
    panel([corners[3], corners[2], point(4.15, tip, -1.82), point(-.13, tip + .3, .43)], '#b2c5c3');
    panel([point(-.13, tip + .3, .43), point(4.15, tip, -1.82), point(4.15, tip + .16, -1.91), point(-.13, tip + .46, .34)], '#a1b7b8');
    const [a, b, c, d] = corners;
    const at = (x: number, y: number, z = .03) => add(blend(blend(a, b, x), blend(d, c, x), y), v(0, 0, z));
    panel([at(.06,0,.014),at(.51,0,.014),at(.30,.35,.014),at(.08,.49,.014)], '#96afb0');
    panel([at(.70,.18,.015),at(1,.39,.015),at(1,.90,.015),at(.91,.81,.015)], '#d8c5a8');
    for (const x of [.34, .69]) panel([at(x, 0), at(x + .006, 0), at(x + .006, 1), at(x, 1)], '#aebdb7');
    for (const [x, y, w, h] of [[.25,.42,.13,.16],[.67,.70,.14,.16]] as const) {
      const l = at(x-w, y-h), r = at(x+w, y-h), top = at(x+.043, y+h), ridge = at(x, y, .33);
      panel([l,r,ridge], '#889ea0');
      panel([r,top,ridge], '#9db2af');
      panel([top,l,ridge], '#b7c8bc');
    }
    for (const [x,y] of [[.09,.25],[.38,.16],[.55,.39],[.68,.23],[.86,.51],[.50,.85],[.91,.81]] as const) {
      const center = at(x,y,.055);
      const slant = scale(v(side,0,-.55), .062);
      panel([add(center,scale(slant,-1)), add(center,v(0,-.045,.012)), add(center,slant), add(center,v(.018,.050,.009))], '#93a9a8');
    }
  }
  return faces;
}

/** Mineral-blue and timber inlays on the outer panels, clear of the active line. */
export function gymPanelInlays(panel: SegmentFrame) {
  const { width, length } = panel.segment;
  if (width < 8 || panel.segment.angle >= 89) return [];
  const p = (x: number, y: number) => panel.at(v(x * width, y * length, .0015));
  return [
    { face: surface([p(-.50,0),p(-.29,0),p(-.36,1),p(-.50,1)], 'top'), color: '#abbfbd' },
    { face: surface([p(.33,0),p(.50,0),p(.50,1),p(.43,1)], 'top'), color: '#d4b995' },
  ];
}

export function gymFloorLight(bounds: RouteData['bounds']) {
  const edge = bounds.maxX;
  return [1.4, 3.1, 4.8].map((offset) => {
    const x = edge + offset;
    return surface([v(x - 1.04, -.005, 5.25), v(x - .23, -.005, 5.25),
      v(x + .63, -.005, 2.72), v(x - .08, -.005, 2.72)], 'top');
  });
}

export function gymMatSeams(pad: ReturnType<typeof routePad>) {
  const lines: [Vec3, Vec3][] = [];
  const { minX, maxX, minZ, maxZ, height } = pad;
  for (let x = minX + .65; x < maxX; x += 1.05) lines.push([v(x, height, minZ), v(x, height, maxZ)]);
  for (let z = minZ + .90; z < maxZ - .12; z += .90) lines.push([v(minX, height, z), v(maxX, height, z)]);
  return lines;
}

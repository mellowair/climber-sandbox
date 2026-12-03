import { v } from './math.ts';
import type { Vec3 } from './math.ts';
import type { RouteData } from './model.ts';

export const GYM_COLORS = {
  room: '#c1d3d2', floor: '#a5b9b8', floorSeam: '#8ea6a6',
  pad: '#688b9d', padEdge: '#496d80', padSeam: '#557a90', padLight: '#afcbd1',
};

export type GymBox = { center: Vec3; size: Vec3; color: string; light?: boolean };

/** Decoration sits behind the active bay and is never included in collision or picking. */
export function gymStructure(bounds: RouteData['bounds']): GymBox[] {
  const width = bounds.maxX - bounds.minX;
  const middle = (bounds.minX + bounds.maxX) / 2;
  const ceiling = bounds.maxY + .85;
  const back = -2.25;
  const items: GymBox[] = [];
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, color: string, light = false) => {
    items.push({ center: v(middle + x, y, z), size: v(w, h, d), color, light });
  };
  box(0, ceiling / 2, back, width + 10.8, ceiling, .22, '#d4ded9');
  box(0, .67, back + .15, width + 10.8, 1.34, .1, '#a3bcbb');
  box(0, 2.91, back + .17, width + 10.8, .12, .15, '#acc4c1');
  box(0, ceiling - .13, back + .24, width + 10.8, .22, .38, '#94aaaa');
  const bays = [-1, 1].map((side) => side * (width / 2 + 2.12));
  for (const x of [bays[0] - 1.68, -width * .30, width * .30, bays[1] + 1.68]) {
    box(x, ceiling / 2, back + .28, .22, ceiling, .34, '#afc1be');
  }
  for (const x of [bays[0], 0, bays[1]]) {
    box(x, ceiling - .84, back + .15, 2.58, .77, .09, '#8ca6aa');
    for (const offset of [-.83, 0, .83]) {
      box(x + offset, ceiling - .84, back + .22, .75, .65, .035, '#e5eddf', true);
    }
    box(x, ceiling - .34, back + .64, 1.65, .065, .13, '#f8f5de', true);
  }
  for (const x of [bays[0] - .42, bays[1] - .98]) {
    box(x, 1.29, back + .39, 3.35, 2.58, .30, '#9eb6b7');
    box(x, .14, back + 1.02, 3.52, .19, 1.37, '#8aa6ac');
    for (const [dx, dy, color] of [[-.98, .51, '#809ca0'], [-.57, 1.15, '#a7b6a4'],
      [.92, 1.83, '#b0a69c'], [.18, 1.52, '#7e989f'], [.57, .72, '#879e99'], [-.65, 2.14, '#94a5a1']] as const) {
      box(x + dx, dy, back + .555, .17, .105, .05, color);
    }
  }
  return items;
}

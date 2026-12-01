import { v } from './math.ts';
import type { Hold, RouteData } from './model.ts';
import { GYM_ROUTE } from './test-wall.ts';

export const DYNAMIC_LABS = ['reach', 'cross', 'crimp', 'volume', 'blocked', 'retain', 'rescue'] as const;
type Lab = typeof DYNAMIC_LABS[number];
const startingIds = new Set(Object.values(GYM_ROUTE.initialContacts).map(({ holdId }) => holdId));
const start = GYM_ROUTE.holds.filter(({ id }) => startingIds.has(id));
const jug = start.find(({ id }) => id === 'J02')!;
const volume = GYM_ROUTE.holds.find(({ type }) => type === 'Volume')!;
const segment = GYM_ROUTE.segments!;
const labels: Record<Lab, string> = {
  reach: '远距离抓握', cross: '跨墙面', crimp: '扣点冲击', volume: '越过体积', blocked: '体积受阻',
  retain: '保留支撑', rescue: '下坠补抓',
};

export function dynamicLab(name: string | null): RouteData | undefined {
  if (!DYNAMIC_LABS.includes(name as Lab)) return;
  const id = name as Lab;
  const cross = id === 'cross';
  const crimp = id === 'crimp';
  const lowered = id === 'reach';
  const holds = start.map((hold) => hold.type !== 'Foothold' ? hold
    : lowered ? { ...hold, position: { ...hold.position, y: hold.position.y - .12 } }
    : id === 'retain' ? { ...hold, step: 1.35 } : hold);
  const position = cross ? v(.48, .19, .12)
    : id === 'retain' ? v(.18, 1.08, .12) : id === 'rescue' ? v(.51, .42, .17)
    : v(.48, lowered ? 1.24 : 1.08, .12);
  const target: Hold = { ...jug, id: 'D01', wallRegion: cross ? 'slope' : 'vertical', type: crimp ? 'Crimp' : 'Jug',
    position, sculpted: false, rotationDeg: 0, shape: crimp ? 'rail' : 'asymmetric',
    size: id === 'rescue' ? { x: .14, y: .095 } : { x: .16, y: .10 }, feet: false,
    grip: crimp ? .72 : jug.grip, extensions: crimp ? { impactTolerance: .23 } : {},
    contactPatches: { hand: [{ style: crimp ? 'crimp' : 'jug', center: v(),
      best: id === 'rescue' ? [v(), v(0, .060)] : undefined,
      radius: id === 'rescue' ? { x: .112, y: .072 } : { x: .105, y: .075 } }], foot: [] } };
  holds.push(target);
  if (id === 'volume' || id === 'blocked') {
    const blocked = id === 'blocked';
    holds.push({ ...volume, id: 'B01', hands: false, feet: false, onRoute: false, sculpted: false, rotationDeg: 0, shape: 'box',
      position: v(.49, .81, blocked ? .58 : .28), size: { x: blocked ? .33 : .11, y: .065 } });
  }
  return {
    ...GYM_ROUTE, label: `动态测试 · ${labels[id]}`,
    segments: cross ? segment.slice(0, 3) : [segment[0], { ...segment[1], length: 2.9 }],
    holds, finishHoldIds: [], top: undefined,
  };
}

import { rad, v } from './math.ts';
import { BODY_FIT_LAB, CONTACT_LAB, MATCH_HOLDS } from './contact-lab.ts';
import type { RouteData } from './model.ts';
import { dynamicLab } from './dynamic-lab.ts';

export const TRAINING_LABS = {
  vertical: '对照训练 · 垂直墙 0°',
  overhang: '对照训练 · 仰角墙 25°',
  technique: '专项训练 · 边踩、抵墙与高抬脚',
  match: '专项训练 · 完整并手、部分并手与换手',
  'reach-0': '可达对照 · 0°',
  'reach-30': '可达对照 · 30°',
  'reach-45': '可达对照 · 45°',
  'volume-dyno': '体块蹬伸 · 动态抓 Jug',
} as const;

export function trainingLab(id: string | null): RouteData | undefined {
  if (!id || !Object.hasOwn(TRAINING_LABS, id)) return;
  const label = TRAINING_LABS[id as keyof typeof TRAINING_LABS];
  if (id === 'volume-dyno') {
    const route = dynamicLab('reach')!;
    return { ...route, label, holds: route.holds.map((hold) => hold.id !== 'F01' ? hold : {
      ...hold, type: 'Volume', shape: 'triangle', size: { x: .21, y: .145 }, rotationDeg: 180, sculpted: false,
      friction: 1.12, step: 1, feet: true, match: true, contactPatches: { foot: [], hand: [] },
      contactCapacity: { allowMatch: true, maxFootContacts: 2, maxTotalContacts: 2 },
      volumeSurfaces: { front: { quality: .88 }, 'side-0': { quality: .99, friction: .82 } },
    }) };
  }
  const base = BODY_FIT_LAB;
  const [slab, upper] = base.segments!;
  const angle = id === 'overhang' ? 25 : id.startsWith('reach-') ? Number(id.slice(6)) : 0;
  const a = rad(angle);
  const pelvis = v(0, 1.12 * Math.cos(a) - .30 * Math.sin(a), .24 + 1.12 * Math.sin(a) + .30 * Math.cos(a));
  const route: RouteData = { ...base, label, wallAngle: angle,
    segments: [{ ...slab, label, angle }, { ...upper, label, angle }],
    initialPose: { ...base.initialPose, pelvis, pitch: id.startsWith('reach-') ? a : .30 * a } };
  if (id === 'match') return { ...route, holds: [...base.holds.slice(0, 4), ...MATCH_HOLDS] };
  if (id.startsWith('reach-')) {
    const jug = base.holds.find(({ id }) => id === 'J02')!;
    return { ...route, holds: [...base.holds,
      { ...jug, id: 'A01', position: v(.70,.925,.10), size: { x: .11, y: .055 }, sculpted: false, rotationDeg: 0,
        contactPatches: { foot: [], hand: [{ center: v(), radius: { x: .095, y: .046 }, style: 'jug' }] } },
      { ...jug, id: 'A02', position: v(-.37,1.02,.095), size: { x: .185, y: .08 }, sculpted: false, rotationDeg: 0, match: true,
        contactPatches: { foot: [], hand: [
          { center: v(-.058), radius: { x: .09,y: .07 }, best: [v(-.10)], style: 'jug' },
          { center: v(.058), radius: { x: .09,y: .07 }, best: [v(.10)], style: 'jug' },
        ] } },
    ] };
  }
  if (id !== 'technique') return route;
  const foot = base.holds.find(({ id }) => id === 'T03')!;
  const hand = CONTACT_LAB.holds.find(({ id }) => id === 'T02')!;
  const smallFoot = CONTACT_LAB.holds.find(({ id }) => id === 'T01')!;
  return { ...route, holds: [...base.holds, hand,
    { ...smallFoot, position: v(.30,.74,.098) },
    { ...foot, id: 'V02', type: 'Volume', shape: 'triangle', position: v(.67,.78,.148), size: { x:.22, y:.19 },
      rotationDeg: 180, sculpted: false, friction: .9, feet: true, match: true,
      contactPatches: { hand: [], foot: [] }, contactCapacity: { allowMatch: true, maxFootContacts: 2, maxTotalContacts: 2 } },
    { ...foot, id: 'V03', type: 'Volume', shape: 'triangle', position: v(-.76,.59,.163), size: { x:.18, y:.155 },
      rotationDeg: 90, sculpted: false, friction: .72, feet: true, match: true,
      contactPatches: { hand: [], foot: [] }, contactCapacity: { allowMatch: true, maxFootContacts: 2, maxTotalContacts: 2 } },
    { ...foot, id: 'E01', wallRegion: 'slab', position: v(-.245,.67,.090), shape: 'rail',
      size: { x: .137, y: .054 }, effective: { x: .128, y: .034 }, contactPatches: {
        hand: [], foot: [{ center: v(), radius: { x: .10,y: .023 }, style: 'sideEdge' }],
      } },
    { ...foot, id: 'H01', wallRegion: 'vertical', position: v(-.20,.14,.105),
      size: { x: .11, y: .067 }, effective: { x: .09, y: .05 } },
    { ...hand, id: 'S01', wallRegion: 'vertical', position: v(-.209,.60,.092),
      size: { x: .09, y: .063 }, effective: { x: .069, y: .044 }, match: false,
      contactCapacity: { maxHandContacts: 1, maxTotalContacts: 1, allowSwap: true },
      contactPatches: { foot: [], hand: [{ center: v(), radius: { x: .067, y: .044 }, style: 'jug' }] } }
  ] };
}

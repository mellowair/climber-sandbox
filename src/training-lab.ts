import { rad, v } from './math.ts';
import { BODY_FIT_LAB, CONTACT_LAB } from './contact-lab.ts';
import type { RouteData } from './model.ts';

export const TRAINING_LABS = {
  vertical: '对照训练 · 垂直墙 0°',
  overhang: '对照训练 · 仰角墙 25°',
  technique: '专项训练 · 边踩、抵墙与高抬脚',
} as const;

export function trainingLab(id: string | null): RouteData | undefined {
  if (!id || !Object.hasOwn(TRAINING_LABS, id)) return;
  const label = TRAINING_LABS[id as keyof typeof TRAINING_LABS];
  const base = BODY_FIT_LAB;
  const [slab, upper] = base.segments!;
  const angle = id === 'overhang' ? 25 : 0;
  const a = rad(angle);
  const pelvis = v(0, 1.12 * Math.cos(a) - .30 * Math.sin(a), .24 + 1.12 * Math.sin(a) + .30 * Math.cos(a));
  const route: RouteData = { ...base, label, wallAngle: angle,
    segments: [{ ...slab, label, angle }, { ...upper, label, angle }],
    initialPose: { ...base.initialPose, pelvis, pitch: .30 * a } };
  if (id !== 'technique') return route;
  const foot = base.holds.find(({ id }) => id === 'T03')!;
  const hand = CONTACT_LAB.holds.find(({ id }) => id === 'T02')!;
  const smallFoot = CONTACT_LAB.holds.find(({ id }) => id === 'T01')!;
  return { ...route, holds: [...base.holds, hand,
    { ...smallFoot, position: v(.30,.74,.098) },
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

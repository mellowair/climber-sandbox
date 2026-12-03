import { rad, v } from './math.ts';
import { BODY_FIT_LAB, CONTACT_LAB, MATCH_HOLDS } from './contact-lab.ts';
import type { Hold, RouteData } from './model.ts';
import { dynamicLab } from './dynamic-lab.ts';
import { abilityPreset } from './support-profile.ts';

export const TRAINING_LABS = {
  vertical: '对照训练 · 垂直墙 0°',
  overhang: '对照训练 · 仰角墙 25°',
  technique: '专项训练 · 边踩、抵墙与高抬脚',
  match: '专项训练 · 完整并手、部分并手与换手',
  'body-turn': '专项训练 · 侧身、转髋与锁定',
  avoidance: '专项训练 · 自动绕过岩点与体块',
  'reach-0': '可达对照 · 0°',
  'reach-30': '可达对照 · 30°',
  'reach-45': '可达对照 · 45°',
  'volume-dyno': '体块蹬伸 · 动态抓 Jug',
  'dyno-short': '短距 Dyno · Jug',
  'dyno-match': '远距 Dyno · 宽 Jug 空中并手',
  'dyno-single': '远距 Dyno · 单手目标',
  'dyno-hang': '45° Dyno · 单手摆荡与省力悬挂',
  'core-lock': '45° 核心训练 · 高负荷与恢复',
} as const;

export function trainingProfile(id: string | null) {
  if (id !== 'core-lock') return;
  const profile = abilityPreset('normal');
  profile.body.Core = 6;
  return profile;
}

export function trainingLab(id: string | null): RouteData | undefined {
  if (!id || !Object.hasOwn(TRAINING_LABS, id)) return;
  const label = TRAINING_LABS[id as keyof typeof TRAINING_LABS];
  if (id === 'body-turn') {
    const base = trainingLab('overhang')!;
    return { ...base, label, initialPose: { ...base.initialPose, pelvis: { ...base.initialPose.pelvis, z: base.initialPose.pelvis.z + .06 } } };
  }
  if (id === 'avoidance') {
    const base = trainingLab('vertical')!;
    const jug = base.holds.find(({ id }) => id === 'T04')!;
    const blocker = (id: string, type: Hold['type'], position: Hold['position'], size: Hold['size']): Hold => ({
      ...jug, id, type, position, size, shape: 'box', feet: false, hands: false, onRoute: false, match: false,
      contactPatches: { hand: [], foot: [] },
    });
    return { ...base, label, top: undefined, finishHoldIds: [],
      holds: [...base.holds.slice(0, 4),
        { ...jug, id: 'O01', position: v(.78,.76,.144), size: v(.102,.076), effective: v(.089,.065),
          contactPatches: { foot: [], hand: [{ center: v(), radius: v(.084,.064), style: 'jug',
            optimal: [{ center: v(), radius: v(.060,.037) }], falloff: { distance: .07, scale: .45, exponent: 2, minimum: .77 } }] } },
        { ...jug, id: 'O02', position: v(-.78,.80,.138) },
        blocker('B01', 'Edge', v(.626,.70,.22), v(.049,.043)),
        blocker('B02', 'Volume', v(-.653,.665,.246), v(.086,.056)),
      ] };
  }
  if (id === 'core-lock') {
    const route = trainingLab('reach-45')!;
    const pose = route.initialPose;
    return { ...route, label, initialPose: { ...pose, pelvis: v(pose.pelvis.x - .055, pose.pelvis.y - .08, pose.pelvis.z) } };
  }
  if (id.startsWith('dyno-')) {
    const route = dynamicLab('reach')!;
    const short = id === 'dyno-short';
    const hang = id === 'dyno-hang';
    const single = id === 'dyno-single';
    const angle = hang ? 45 : 0;
    const theta = rad(angle);
    const start = route.initialPose;
    const baseZ = route.segments![0].origin!.z;
    const { x, y, z } = start.pelvis;
    const initialPose = hang ? { ...start, pelvis: v(x, y * Math.cos(theta) - (z - baseZ) * Math.sin(theta),
      baseZ + y * Math.sin(theta) + (z - baseZ) * Math.cos(theta)), pitch: theta } : start;
    const segments = hang ? route.segments!.map((panel) => ({ ...panel, angle: panel.angle + angle,
      label: panel.id === 'vertical' ? '45° 仰角墙' : '33° 起步墙' })) : route.segments;
    return { ...route, label, wallAngle: angle, segments, initialPose, holds: route.holds.map((hold) => {
      if (hold.id !== 'D01') return hold;
      const width = single ? .105 : .29;
      const y = short ? 1.045 : hang ? 1.18 : 1.24;
      return { ...hold, position: v(hang ? .33 : id === 'dyno-match' ? .44 : .35, y, .125), size: v(width, .107), effective: v(width * .87, .088),
        match: !single, contactCapacity: { maxHandContacts: single ? 1 : 2, maxTotalContacts: single ? 1 : 2, allowMatch: !single },
        contactPatches: { foot: [], hand: [{ center: v(), radius: v(width * .86, .084), style: 'jug',
          optimal: [{ center: v(), radius: v(width * .60, .055) }],
          falloff: { distance: .10, scale: .36, exponent: 2, minimum: .78 } }] } };
    }) };
  }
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
  if (id === 'vertical' || id === 'overhang') {
    const capacity = { allowMatch: true, maxHandContacts: 2, maxTotalContacts: 2 };
    const jug = CONTACT_LAB.holds.find(({ id }) => id === 'T02')!;
    const foot = base.holds.find(({ id }) => id === 'T03')!;
    const rest = [
      { ...jug, id: 'T04', position: v(.33,.86,.135), size: v(.175,.073), effective: v(.153,.060), grip: 1.03,
        contactPatches: { hand: [{ center: v(), radius: v(.145,.054), style: 'jug' }], foot: [] }, contactCapacity: capacity },
      { ...jug, id: 'T05', position: v(-.35,.97,.142), size: v(.178,.078), effective: v(.153,.060), grip: 1.03,
        contactPatches: { hand: [{ center: v(), radius: v(.143,.055), style: 'jug' }], foot: [] }, contactCapacity: capacity },
      { ...jug, id: 'T06', position: v(.02,1.235,.155), size: v(.235,.098), effective: v(.201,.077), grip: 1.18,
        contactPatches: { hand: [{ center: v(), radius: v(.195,.070), style: 'jug',
          optimal: [{ center: v(), radius: v(.154,.042) }] }], foot: [] }, contactCapacity: capacity },
      { ...foot, id: 'T03', position: v(0,.74,.103), size: v(.157,.080), effective: v(.139,.065), step: 1.1,
        contactPatches: { hand: [], foot: [{ center: v(), radius: v(.133,.063), style: 'toe' }] } },
      { ...foot, id: 'T07', wallRegion: 'vertical', position: v(.21,.205,.116), size: v(.145,.079), effective: v(.128,.061), step: 1.07,
        contactPatches: { hand: [], foot: [{ center: v(), radius: v(.124,.057), style: 'toe' }] } },
      { ...foot, id: 'T08', wallRegion: 'vertical', position: v(-.28,.25,.117), size: v(.137,.074), effective: v(.124,.060), step: 1.05,
        contactPatches: { hand: [], foot: [{ center: v(), radius: v(.119,.055), style: 'toe' }] } },
    ] satisfies Hold[];
    return { ...route, segments: [route.segments![0], { ...route.segments![1], length: 1.50 }],
      holds: [...base.holds.slice(0, 4), ...rest], finishHoldIds: ['T06'],
      top: { holdId: 'T06', region: { center: v(), radius: v(.195,.070) }, requiredHands: 2, controlSeconds: 1 } };
  }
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
    { ...foot, id: 'E01', wallRegion: 'slab', position: v(-.245,.67,.090), shape: 'rail', assist: { precision: true },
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

import { DEFAULT_VIEW, WORLD } from './config.ts';
import { v } from './math.ts';
import { HOLD_SUPPORT } from './support-cone.ts';
import type { ContactPatch, ContactStyle, Hold, HoldType, RouteData } from './model.ts';

function hold(id: string, type: HoldType, x: number, y: number, z: number, options: Partial<Hold> = {}): Hold {
  const radius = type === 'Volume' ? { x: 0.19, y: 0.13 } : { x: 0.105, y: 0.062 };
  return {
    id, type, position: v(x, y, z), size: radius, effective: radius, shape: 'ellipse', rotationDeg: 0, wallRegion: 'test-wall',
    grip: 0.87, step: 0.82, sweetSpots: [{ x: 0, y: 0 }], positionFalloff: 2, edgeQuality: 0.16,
    preferredDirection: v(0, 1, -0.46), toleranceDeg: 128, directionFalloff: 2, friction: 0.72,
    palmPush: false, hands: type !== 'Foothold', feet: type === 'Foothold' || type === 'Volume', match: false, extensions: {},
    ...options,
  };
}

export const TEST_WALL: RouteData = {
  label: '动作测试岩墙',
  regionId: 'test-wall',
  wallAngle: WORLD.initialWallDeg,
  bounds: { minX: WORLD.minX, maxX: WORLD.maxX, minY: WORLD.minY, maxY: WORLD.maxY },
  initialPose: DEFAULT_VIEW,
  initialContacts: {
    leftHand: { holdId: 'J01', local: { x: 0, y: 0 } },
    rightHand: { holdId: 'J02', local: { x: 0, y: 0 } },
    leftFoot: { holdId: 'F01', local: { x: 0, y: 0 } },
    rightFoot: { holdId: 'F02', local: { x: 0, y: 0 } },
  },
  finishHoldIds: ['H01', 'E01'],
  holds: [
    hold('J01', 'Jug', -0.46, 1.73, 0.105, { grip: 1.03, rotationDeg: 12, preferredDirection: v(0.1, 1, -0.55), toleranceDeg: 149 }),
    hold('J02', 'Jug', 0.48, 1.70, 0.09, { grip: 0.97, rotationDeg: -13, preferredDirection: v(-0.12, 1, -0.48), toleranceDeg: 142 }),
    hold('F01', 'Foothold', -0.37, 0.40, 0.07, { step: 1.08, rotationDeg: -10, shape: 'wedge', preferredDirection: v(0, 0.9, 0.37), toleranceDeg: 122 }),
    hold('F02', 'Foothold', 0.42, 0.52, 0.061, { step: 0.96, rotationDeg: 15, shape: 'wedge', preferredDirection: v(-0.1, 1, 0.33), toleranceDeg: 117 }),
    hold('C01', 'Crimp', -0.70, 2.03, 0.07, { grip: 0.65, shape: 'box', rotationDeg: 13, toleranceDeg: 66, size: { x: 0.10, y: 0.036 }, effective: { x: 0.095, y: 0.036 } }),
    hold('C02', 'Crimp', 0.70, 2.00, 0.071, { grip: 0.77, shape: 'box', rotationDeg: -18, toleranceDeg: 88, preferredDirection: v(-0.33, 1, -0.35), positionFalloff: 1.5 }),
    hold('S01', 'Sloper', -0.89, 1.27, 0.14, { grip: 0.75, size: { x: 0.14, y: 0.105 }, effective: { x: 0.133, y: 0.10 }, preferredDirection: v(0.33, 1, -0.4), toleranceDeg: 78 }),
    hold('P01', 'Pinch', 0.95, 1.35, 0.115, { grip: 0.77, rotationDeg: 72, preferredDirection: v(-0.73, 0.6, -0.24), toleranceDeg: 100 }),
    hold('H01', 'Pocket', -0.30, 2.20, 0.083, { grip: 0.79, rotationDeg: -19, sweetSpots: [{ x: -0.022, y: 0.003 }, { x: 0.030, y: 0 }] }),
    hold('E01', 'Edge', 0.27, 2.22, 0.10, { grip: 0.71, feet: true, shape: 'box', rotationDeg: 8, toleranceDeg: 80 }),
    hold('J03', 'Jug', 0.01, 1.84, 0.14, { match: true, grip: 0.94, size: { x: 0.18, y: 0.075 }, effective: { x: 0.18, y: 0.073 }, sweetSpots: [{ x: -0.08, y: 0.012 }, { x: 0.08, y: 0.012 }], toleranceDeg: 138 }),
    hold('F03', 'Foothold', -0.63, 0.76, 0.067, { step: 0.81, rotationDeg: 7, preferredDirection: v(0.16, 1, 0.32) }),
    hold('F04', 'Foothold', 0.75, 0.71, 0.054, { step: 0.74, rotationDeg: -7, friction: 0.52, preferredDirection: v(-0.18, 1, 0.33) }),
    hold('V01', 'Volume', 0.04, 0.61, 0.13, { shape: 'wedge', rotationDeg: 8, palmPush: true, friction: 0.82, match: true, step: 0.84, grip: 0.71, preferredDirection: v(0, 1, 0.42) }),
  ],
};

export const GYM_SIZE = { width: 5.6, lengths: [1.12, 1.12, 1.21, .99, .74] } as const;

type Region = 'slab' | 'vertical' | 'slope' | 'steep' | 'roof';
const holdShapes: Record<HoldType, Hold['shape']> = {
  Jug:'asymmetric', Crimp:'rail', Sloper:'ellipse', Pinch:'asymmetric', Pocket:'ellipse',
  Edge:'rail', Foothold:'wedge', Macro:'facet', Volume:'facet',
};

function bossHold(region: Region, id: string, type: HoldType, x: number, y: number, z: number, options: Partial<Hold> = {}): Hold {
  const result = hold(id, type, x, y, z, { wallRegion: region, shape: holdShapes[type], sculpted: true, onRoute: true,
    grip: HOLD_SUPPORT[type].grip, step: HOLD_SUPPORT[type].foot, friction: HOLD_SUPPORT[type].friction, ...options });
  const patch = (style: ContactStyle, x: number, y: number, rx: number, ry: number): ContactPatch => ({
    style, center: { x: x * result.size.x, y: y * result.size.y }, radius: { x: rx * result.size.x, y: ry * result.size.y },
  });
  const hand = ({
    Jug: [patch('jug', 0, 0, .78, .56)],
    Crimp: [patch('crimp', 0, .04, .80, .46)],
    Sloper: [patch('sloper', 0, .07, .73, .64)],
    Pinch: [patch('pinch', 0, 0, .62, .78)],
    Pocket: [patch('pocket', 0, 0, .37, .43)],
    Edge: [patch('edge', 0, .10, .8, .52)],
    Foothold: [],
    Macro: [patch('sloper', 0, .08, .73, .66)],
    Volume: [patch('palm', -.27, .16, .32, .41), patch('palm', .29, .10, .33, .36)],
  } satisfies Record<HoldType, ContactPatch[]>)[type];
  const foot = type === 'Volume'
    ? [patch('toe', -.23, .13, .34, .46), patch('toe', .27, .02, .35, .42)]
    : type === 'Jug' ? [patch('toe', 0, .66, .55, .20)] : [patch('toe', 0, .07, .70, .61)];
  return { ...result, contactPatches: options.contactPatches ?? { hand: result.hands ? hand : [], foot: result.feet ? foot : [] } };
}

export const GYM_ROUTE: RouteData = {
  label: '折角｜BOSS 攀爬测试',
  camera: { yaw: 35, pitch: 6, distance: 9, mode: 'orthographic', zoomFactor: 1,
    subjectFraction: .39, response: 5.5, lowerBias: .15, safeFraction: .86 },
  wallAngle: 0,
  bounds: { minX: -GYM_SIZE.width / 2, maxX: GYM_SIZE.width / 2, minY: 0, maxY: 4.25 },
  segments: [
    { id: 'slab', label: '平衡墙', width: GYM_SIZE.width, length: GYM_SIZE.lengths[0], angle: -12, thickness: .16, origin: v(0, 0, .24) },
    { id: 'vertical', label: '垂直墙', width: GYM_SIZE.width, length: GYM_SIZE.lengths[1], angle: 0, thickness: .16, after: 'slab' },
    { id: 'slope', label: '小仰角', width: GYM_SIZE.width, length: GYM_SIZE.lengths[2], angle: 15, thickness: .16, after: 'vertical' },
    { id: 'steep', label: '大仰角', width: GYM_SIZE.width, length: GYM_SIZE.lengths[3], angle: 45, thickness: .16, after: 'slope' },
    { id: 'roof', label: '屋檐', width: GYM_SIZE.width, length: GYM_SIZE.lengths[4], angle: 90, thickness: .16, after: 'steep' },
  ],
  initialPose: { ...DEFAULT_VIEW, pelvis: v(0, 1.11, .34) },
  initialContacts: TEST_WALL.initialContacts,
  finishHoldIds: ['R03'],
  top: { holdId: 'R03', region: { center: v(-.008,.008), radius: v(.195,.056) }, requiredHands: 2, controlSeconds: 1 },
  holds: [
    bossHold('slab','F01','Foothold',-.37,.41,.082,{rotationDeg:-12,step:.98}),
    bossHold('slab','F02','Foothold',.42,.53,.071,{rotationDeg:16,step:.92}),
    bossHold('vertical','J01','Jug',-.46,.635,.165,{rotationDeg:12,grip:1.03,feet:true}),
    bossHold('vertical','J02','Jug',.48,.605,.155,{rotationDeg:-13,grip:.97,feet:true}),
    bossHold('vertical','V01','Volume',.02,.27,.155,{hands:false,feet:true,match:true,rotationDeg:9,
      size:{x:.27,y:.18},preferredDirection:v(.06,1,.44),
      support:{foot:{mode:'pressure',normal:v(.04,.96,.28)}}}),
    bossHold('vertical','C02','Crimp',.61,1.015,.084,{size:{x:.14,y:.052},effective:{x:.11,y:.038},grip:.77,rotationDeg:-16,feet:true}),
    bossHold('slope','H01','Pocket',-.38,.215,.13,{rotationDeg:-18,grip:.82,feet:true}),
    bossHold('slope','E01','Edge',.43,.34,.115,{rotationDeg:15,grip:.74,feet:true}),
    bossHold('slope','M01','Macro',-.27,.85,.17,{size:{x:.24,y:.145},rotationDeg:-18,match:true,feet:true,grip:.9}),
    bossHold('steep','P02','Pinch',-.38,.26,.115,{size:{x:.089,y:.122},rotationDeg:32,feet:true,
      grip:.80,preferredDirection:v(.83,.18,.14),extensions:{technique:'Gaston'}}),
    bossHold('steep','S02','Sloper',.34,.59,.15,{grip:.62,size:{x:.16,y:.112},rotationDeg:-19,feet:true,
      preferredDirection:v(-.20,1,-.63)}),
    bossHold('roof','R03','Jug',.10,.23,.186,{rotationDeg:7,grip:1.10,match:true,size:{x:.207,y:.092},
      preferredDirection:v(0,.24,-1),
      contactPatches:{hand:[{style:'jug',center:v(-.09,.009),radius:v(.067,.043),best:[v(-.11)],optimal:[{center:v(-.102),radius:v(.052,.027)}]},
        {style:'jug',center:v(.078,.006),radius:v(.065,.044),best:[v(.075)],optimal:[{center:v(.078),radius:v(.050,.028)}]}],foot:[]}}),
  ],
};

import { DEFAULT_VIEW, WORLD } from './config.ts';
import { v } from './math.ts';
import type { Hold, HoldType, RouteData } from './model.ts';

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

const routeFaces = ['slab', 'vertical', 'slope', 'steep', 'roof'] as const;
const varied = (region: typeof routeFaces[number], id: string, type: HoldType, x: number, y: number, z: number,
  options: Partial<Hold> = {}) => {
  const shape: Hold['shape'] = type === 'Macro' ? 'facet' : type === 'Volume' || type === 'Foothold' ? 'wedge'
    : type === 'Edge' || type === 'Crimp' ? 'rail' : type === 'Pinch' || type === 'Jug' ? 'asymmetric' : 'ellipse';
  return hold(id, type, x, y, z, { wallRegion: region, shape, onRoute: true, ...options });
};

export const GYM_ROUTE: RouteData = {
  label: '多角度综合测试墙',
  wallAngle: 0,
  bounds: { minX: -GYM_SIZE.width / 2, maxX: GYM_SIZE.width / 2, minY: 0, maxY: 4.25 },
  segments: [
    { id: 'slab', label: '平衡墙', width: GYM_SIZE.width, length: GYM_SIZE.lengths[0], angle: -12, thickness: .16, origin: v(0, 0, .24) },
    { id: 'vertical', label: '垂直墙', width: GYM_SIZE.width, length: GYM_SIZE.lengths[1], angle: 0, thickness: .16, after: 'slab' },
    { id: 'slope', label: '小仰角', width: GYM_SIZE.width, length: GYM_SIZE.lengths[2], angle: 15, thickness: .16, after: 'vertical' },
    { id: 'steep', label: '大仰角', width: GYM_SIZE.width, length: GYM_SIZE.lengths[3], angle: 45, thickness: .16, after: 'slope' },
    { id: 'roof', label: '屋檐', width: GYM_SIZE.width, length: GYM_SIZE.lengths[4], angle: 90, thickness: .16, after: 'steep' },
  ],
  initialPose: { ...DEFAULT_VIEW, pelvis: v(0, 1.03, .34) },
  initialContacts: TEST_WALL.initialContacts,
  finishHoldIds: ['R03'],
  holds: [
    varied('slab','F01','Foothold',-.37,.41,.070,{rotationDeg:-12,step:.98}),
    varied('slab','F02','Foothold',.42,.53,.061,{rotationDeg:16,step:.92}),
    varied('slab','F03','Foothold',-.65,.77,.068,{rotationDeg:17}),
    varied('slab','F04','Foothold',.74,.88,.058,{rotationDeg:-8,step:.72}),
    varied('slab','V01','Volume',.09,.61,.23,{size:{x:.30,y:.16},effective:{x:.24,y:.14},rotationDeg:9}),
    varied('slab','X01','Foothold',-1.34,.55,.08,{onRoute:false}),
    varied('slab','X02','Volume',1.55,.66,.28,{onRoute:false,size:{x:.38,y:.25}, rotationDeg:-16}),
    varied('slab','X03','Edge',2.04,.86,.1,{onRoute:false,rotationDeg:21}),
    varied('slab','X04','Jug',-2.09,.87,.13,{onRoute:false,rotationDeg:-32}),
    varied('vertical','J01','Jug',-.46,.635,.105,{rotationDeg:12,grip:1.03, feet:true}),
    varied('vertical','J02','Jug',.48,.605,.090,{rotationDeg:-13,grip:.97, feet:true}),
    varied('vertical','C01','Crimp',-.66,.95,.07,{size:{x:.108,y:.047},effective:{x:.084,y:.035},grip:.63,rotationDeg:13}),
    varied('vertical','C02','Crimp',.66,.925,.071,{size:{x:.11,y:.050},effective:{x:.085,y:.038},grip:.77,rotationDeg:-18}),
    varied('vertical','S01','Sloper',-.93,.28,.14,{size:{x:.138,y:.105},effective:{x:.106,y:.066},grip:.57,rotationDeg:37}),
    varied('vertical','P01','Pinch',.91,.38,.114,{rotationDeg:74,preferredDirection:v(-1,.18,.12),extensions:{technique:'Sidepull'}}),
    varied('vertical','J03','Jug',-.025,.78,.15,{match:true,feet:true,size:{x:.18,y:.071},effective:{x:.16,y:.06}}),
    varied('vertical','F05','Foothold',-.46,.22,.077,{rotationDeg:13}),
    varied('vertical','F06','Foothold',.36,.31,.062,{rotationDeg:-18}),
    varied('vertical','F07','Foothold',-.71,.52,.052,{rotationDeg:21,step:.75}),
    varied('vertical','F08','Foothold',.37,.82,.072,{rotationDeg:-8}),
    varied('vertical','X05','Macro',-1.66,.56,.27,{onRoute:false,size:{x:.38,y:.23},rotationDeg:-28}),
    varied('vertical','X06','Sloper',1.67,.88,.18,{onRoute:false,size:{x:.21,y:.104},rotationDeg:28}),
    varied('vertical','X07','Edge',2.25,.44,.08,{onRoute:false,rotationDeg:-28}),
    varied('vertical','X08','Pocket',-2.22,.94,.082,{onRoute:false,rotationDeg:21}),
    varied('slope','H01','Pocket',-.49,.16,.092,{rotationDeg:-18,grip:.82,effective:{x:.06,y:.045},
      sweetSpots:[{x:-.018,y:0},{x:.027,y:.006}]}),
    varied('slope','E01','Edge',.42,.22,.104,{feet:true,rotationDeg:15,grip:.74}),
    varied('slope','M01','Macro',-1.05,.55,.26,{size:{x:.32,y:.175},effective:{x:.21,y:.095},rotationDeg:-23,match:true,feet:true,grip:.9}),
    varied('slope','J07','Jug',-.43,.57,.113,{rotationDeg:-16,grip:.99}),
    varied('slope','J04','Jug',.44,.72,.125,{feet:true,rotationDeg:16}),
    varied('slope','C03','Crimp',-.61,.89,.078,{rotationDeg:-28,grip:.55,size:{x:.096,y:.052},effective:{x:.077,y:.029}}),
    varied('slope','F09','Foothold',-.47,.34,.064,{step:.81}),
    varied('slope','F10','Foothold',.38,.46,.052,{step:.72,rotationDeg:18}),
    varied('slope','F11','Foothold',.53,1.04,.066,{step:.84,rotationDeg:-8}),
    varied('slope','F14','Foothold',-.50,.70,.061,{step:.90,rotationDeg:17}),
    varied('slope','X09','Jug',-1.26,.75,.13,{onRoute:false}),
    varied('slope','X10','Volume',1.55,.57,.36,{onRoute:false,shape:'facet',size:{x:.42,y:.28},rotationDeg:41}),
    varied('slope','X11','Pinch',2.17,1.02,.132,{onRoute:false,rotationDeg:56}),
    varied('slope','X12','Crimp',-2.31,.25,.11,{onRoute:false,rotationDeg:14}),
    varied('steep','J05','Jug',-.36,.14,.112,{feet:true,rotationDeg:26,preferredDirection:v(.25,-.7,.43),extensions:{technique:'Undercling'}}),
    varied('steep','J06','Jug',.43,.34,.120,{feet:true,rotationDeg:-14}),
    varied('steep','P02','Pinch',-.42,.65,.16,{size:{x:.09,y:.119},effective:{x:.072,y:.093},rotationDeg:59,
      preferredDirection:v(.83,.18,.14),extensions:{technique:'Gaston'}}),
    varied('steep','F12','Foothold',-.41,.27,.063,{step:.83}),
    varied('steep','F13','Foothold',.35,.55,.072,{step:.9}),
    varied('steep','S02','Sloper',.54,.79,.15,{grip:.57,size:{x:.15,y:.093},effective:{x:.115,y:.060},rotationDeg:-19}),
    varied('steep','X13','Macro',-1.58,.52,.28,{onRoute:false,size:{x:.34,y:.18},rotationDeg:21}),
    varied('steep','X14','Pocket',1.68,.73,.086,{onRoute:false,rotationDeg:-7}),
    varied('steep','X15','Edge',2.18,.37,.094,{onRoute:false,rotationDeg:18}),
    varied('roof','R01','Jug',-.31,.43,.14,{feet:true,rotationDeg:-23,match:true,grip:1.05}),
    varied('roof','R02','Jug',.35,.53,.13,{feet:true,rotationDeg:21,match:true,grip:.95}),
    varied('roof','R03','Jug',.44,.12,.092,{feet:true,rotationDeg:8,grip:.86,size:{x:.083,y:.052},effective:{x:.067,y:.039}}),
    varied('roof','E02','Edge',.02,.28,.115,{rotationDeg:-12,feet:true,grip:.76}),
    varied('roof','X16','Macro',1.66,.39,.26,{onRoute:false,size:{x:.28,y:.196},rotationDeg:30}),
    varied('roof','X17','Sloper',-1.78,.49,.135,{onRoute:false,rotationDeg:-26}),
  ],
};

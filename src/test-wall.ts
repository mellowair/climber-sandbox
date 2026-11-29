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

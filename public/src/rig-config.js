import { rad } from './math.js';

export const LIMBS = ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'];
export const WORLD = { width: 336, height: 224, floor: 199 };
export const RIG = {
  pelvis: { length: 8, jointLimit: [rad(-32), rad(32)], anchor: { x: 0, y: 0 } },
  torso: { length: 20, jointLimit: [rad(-18), rad(18)], anchor: { x: 0, y: 0 } },
  head: { length: 22, jointLimit: [rad(-20), rad(20)], offset: { x: 0, y: -6 }, anchor: { x: 0, y: 0 } },
  massOffset: { x: 0, y: -11 },
};

function limb(kind, side, [first, second, tip], [neutral, spread], flex, bend) {
  const hand = kind === 'hand';
  const label = side === 'left' ? '左' : '右';
  return {
    kind, side, label: label + (hand ? '手' : '脚'),
    parent: hand ? 'torso' : 'pelvis',
    offset: { x: (side === 'left' ? -1 : 1) * (hand ? 12 : 6), y: hand ? 1 : 2 },
    lengths: [first, second, tip], tipLimit: [rad(-40), rad(40)],
    neutral: rad(neutral), spread: rad(spread), flex: flex.map(rad), bend,
    parts: ['Upper', 'Lower', 'End'].map((part) => `${side}${hand ? 'Arm' : 'Leg'}${part}`),
  };
}

export const CHAINS = {
  leftHand: limb('hand', 'left', [16, 15, 5], [-168, 140], [8, 151], 1),
  rightHand: limb('hand', 'right', [16, 15, 5], [-12, 140], [8, 151], -1),
  leftFoot: limb('foot', 'left', [15, 14, 6], [113, 120], [9, 148], -1),
  rightFoot: limb('foot', 'right', [15, 14, 6], [67, 120], [9, 148], 1),
};

export const TUNING = {
  reachSpeed: 17,
  attachSeconds: 0.24,
  startSeconds: 0.47,
  gravity: 310,
  mass: 1,
  settleGravity: 92,
  settleDrag: 9,
  settleSeconds: 0.55,
  dragDegrees: 32,
};

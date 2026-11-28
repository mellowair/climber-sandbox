import { add, clamp, polar, wrap } from './math.js';

// The wrist/ankle ends the two-bone chain. The palm/toe is the contact
// point and has a fixed offset along the distal bone's world orientation.
export function solveTwoBone(origin, target, rotation, chain, tipAngle = 0) {
  const [first, second, tip] = chain.lengths;
  const distalVector = add({ x: second, y: 0 }, polar(tip, tipAngle));
  const distal = Math.hypot(distalVector.x, distalVector.y);
  const distalBias = Math.atan2(distalVector.y, distalVector.x);
  const dx = target.x - origin.x;
  const dy = target.y - origin.y;
  const radius = Math.hypot(dx, dy);
  const reference = rotation + chain.neutral;
  const heading = radius > 1e-9 ? Math.atan2(dy, dx) : reference;
  const rawCos = (radius * radius - first * first - distal * distal) / (2 * first * distal);
  const rawFlex = Math.acos(clamp(rawCos, -1, 1));
  const flex = chain.bend * clamp(rawFlex - distalBias * chain.bend, ...chain.flex);
  const effectiveFlex = flex + distalBias;
  const rawBase = wrap(heading - Math.atan2(distal * Math.sin(effectiveFlex), first + distal * Math.cos(effectiveFlex)) - reference);
  return forwardLimb(origin, rotation, chain, clamp(rawBase, -chain.spread, chain.spread), flex, target, tipAngle);
}

export function forwardLimb(origin, rotation, chain, baseOffset, flex, target, tipAngle = 0) {
  const [first, second, tip] = chain.lengths;
  const baseAngle = rotation + chain.neutral + baseOffset;
  const distalAngle = baseAngle + flex;
  const joint = add(origin, polar(first, baseAngle));
  const wrist = add(joint, polar(second, distalAngle));
  const endAngle = distalAngle + tipAngle;
  const end = add(wrist, polar(tip, endAngle));
  const error = Math.hypot(end.x - target.x, end.y - target.y);
  return {
    origin, joint, wrist, end, baseAngle, distalAngle, endAngle, parentAngle: rotation, tipAngle,
    baseOffset, baseJoint: wrap(baseAngle - rotation), flex,
    reachable: error < 1e-6, error,
  };
}

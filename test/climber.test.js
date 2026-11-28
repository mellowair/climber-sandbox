import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClimberController } from '../public/src/climber.js';
import { distance, rad } from '../public/src/math.js';
import { CHAINS, LIMBS } from '../public/src/rig-config.js';
import { TEST_WALL } from '../public/src/test-wall.js';

const createClimber = () => new ClimberController(TEST_WALL);
const near = (actual, expected, detail) => assert.ok(Math.abs(actual - expected) < 2e-6, detail ?? `${actual} != ${expected}`);

function checkRig(climber) {
  assert.equal(Object.keys(climber.solved.bones).length, 15);
  for (const id of LIMBS) {
    const { origin, joint, wrist, end, flex } = climber.solved.limbs[id];
    const chain = CHAINS[id];
    const lengths = [distance(origin, joint), distance(joint, wrist), distance(wrist, end)];
    lengths.forEach((length, index) => near(length, chain.lengths[index]));
    assert.equal(Math.sign(flex), chain.bend);
    assert.ok(Math.abs(flex) >= chain.flex[0] - 1e-8 && Math.abs(flex) <= chain.flex[1] + 1e-8);
    if (climber.contacts.bound[id]) near(distance(end, climber.contacts.bound[id].position), 0, `${id} slipped`);
  }
}

function advance(climber, frames = 50, stable = {}) {
  for (let i = 0; i < frames; i++) {
    climber.step(1 / 60);
    checkRig(climber);
    for (const [id, point] of Object.entries(stable)) near(distance(climber.solved.limbs[id].end, point), 0, `${id} slipped`);
  }
}

test('one hand reaches while three support points remain fixed', () => {
  const climber = createClimber();
  const { rightHand, leftFoot, rightFoot } = climber.targets;
  assert.ok(climber.bindHold('leftHand', 'H03'));
  assert.equal(climber.state.action, 'LeftHandReach');
  assert.equal(climber.contacts.count, 3);
  advance(climber, 50, { rightHand, leftFoot, rightFoot });
  assert.equal(climber.contacts.bound.leftHand.holdId, 'H03');
  assert.ok(climber.bindHold('rightHand', 'H04'));
  advance(climber);
  assert.equal(climber.contacts.bound.rightHand.holdId, 'H04');
});

test('each foot can change holds with hands fixed', () => {
  const climber = createClimber();
  const { leftHand, rightHand } = climber.targets;
  for (const [limb, hold] of [['leftFoot', 'F03'], ['rightFoot', 'F04']]) {
    assert.ok(climber.bindHold(limb, hold));
    advance(climber, 45, { leftHand, rightHand });
    assert.equal(climber.contacts.bound[limb].holdId, hold);
  }
});

test('pelvis and tilt are constrained by four fixed contacts', () => {
  const climber = createClimber();
  const fixed = { ...climber.targets };
  assert.ok(climber.move({ x: 171, y: 129 }));
  assert.ok(climber.lean(8));
  assert.ok(climber.lockOff());
  assert.equal(climber.state.action, 'LockOff');
  assert.equal(climber.move({ x: 257, y: 70 }), false);
  assert.equal(climber.notice.severity, 'error');
  assert.ok(climber.pose.position.x < 200);
  advance(climber, 40, fixed);
});

test('match uses independent anchors and preserves an already matching hand', () => {
  const climber = createClimber();
  assert.ok(climber.bindHold('leftHand', 'M01'));
  advance(climber);
  const fixedLeft = climber.targets.leftHand;
  assert.ok(climber.match('M01'));
  assert.equal(climber.state.action, 'Match');
  advance(climber, 50, { leftHand: fixedLeft });
  assert.equal(climber.contacts.bound.rightHand.holdId, 'M01');
  near(distance(climber.targets.leftHand, climber.targets.rightHand), 10);
  climber.reset();
  assert.ok(climber.match('M01'));
  assert.equal(climber.contacts.count, 2);
  advance(climber);
  assert.equal(climber.contacts.count, 4);
});

test('unreachable or incompatible holds leave current contacts untouched', () => {
  const climber = createClimber();
  assert.equal(climber.bindHold('rightHand', 'H06'), false);
  assert.match(climber.notice.message, /超出/);
  assert.equal(climber.bindHold('rightHand', 'F01'), false);
  assert.equal(climber.match('H01'), false);
  assert.equal(climber.contacts.count, 4);
  checkRig(climber);
});

test('foot release settles with anchors intact and transitions to a hand-only hang', () => {
  const climber = createClimber();
  const { leftHand, rightHand, rightFoot } = climber.targets;
  const startY = climber.pose.position.y;
  assert.ok(climber.release('leftFoot'));
  advance(climber, 45, { leftHand, rightHand, rightFoot });
  assert.equal(climber.contacts.count, 3);
  assert.ok(climber.pose.position.y > startY);
  assert.ok(climber.release('rightFoot'));
  advance(climber, 40, { leftHand, rightHand });
  assert.equal(climber.state.action, 'Hang');
});

test('drop accelerates under gravity, lands in idle, and supports an animated start and reset', () => {
  const climber = createClimber();
  assert.ok(climber.drop());
  assert.equal(climber.state.action, 'Fall');
  advance(climber, 12);
  assert.ok(climber.physics.velocity.y > 0);
  advance(climber);
  assert.equal(climber.state.action, 'Idle');
  assert.ok(climber.startClimb());
  assert.equal(climber.state.action, 'StartClimb');
  advance(climber);
  assert.equal(climber.contacts.count, 4);
  climber.reset();
  assert.equal(climber.state.action, 'Reset');
  near(climber.pose.position.y, TEST_WALL.initialPose.position.y);
});

test('a free hand can track a coordinate and bind it without changing segment lengths', () => {
  const climber = createClimber();
  climber.release('rightHand');
  climber.physics.stop();
  assert.equal(climber.aim('rightHand', { x: 290, y: 20 }), false);
  advance(climber);
  const exact = { x: 194, y: 87 };
  assert.ok(climber.aim('rightHand', exact));
  advance(climber);
  near(distance(climber.solved.limbs.rightHand.end, exact), 0);
  assert.ok(climber.bindPoint('rightHand', exact));
  advance(climber);
  assert.equal(climber.contacts.bound.rightHand.holdId, null);
});

test('torso, head and end segments expose independent local rotations', () => {
  const climber = createClimber();
  const pose = { ...climber.pose, torsoAngle: rad(5), tipAngles: { leftHand: rad(20) } };
  const solved = climber.skeleton.solve(pose, climber.targets, rad(9));
  near(solved.bones.torso.localAngle, rad(5));
  near(solved.bones.head.localAngle, rad(9));
  near(solved.bones.leftArmEnd.localAngle, rad(20));
  const limb = solved.limbs.leftHand;
  near(distance(limb.wrist, limb.end), CHAINS.leftHand.lengths[2]);
  assert.ok(limb.reachable);
});

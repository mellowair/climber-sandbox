import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MASS, POSE_STAGE } from '../src/config.ts';
import { angleBetween, distance, dot, length, rad, sub, unit, v } from '../src/math.ts';
import { LIMBS, limbMap } from '../src/model.ts';
import type { Limb } from '../src/model.ts';
import { PlayControls } from '../src/play-controls.ts';
import { manualBodyRange, manualJointRange } from '../src/pose.ts';
import { checkPose, limbPole, solvePoseTick } from '../src/pose-solver.ts';
import { chainFor, frame } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { trainingLab } from '../src/training-lab.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { holdVolume } from '../src/route-geometry.ts';
import { bodyCollision, limbCollision } from '../src/body-collision.ts';

const standing = (name = 'vertical') => new Simulation(trainingLab(name)!);
const nudge = (sim: Simulation, subject: Limb | 'body', x: number, y: number, ticks = 1) => {
  for (let i = 0; i < ticks; i++) {
    sim.aimManualPosture({ subject, wall: v(x, y), screen: v(x, y) });
    sim.stepPose();
  }
  sim.aimManualPosture(null);
};
const allLengths = (sim: Simulation) => limbMap((id) => {
  const { root, joint, wrist, end } = sim.rig.limbs[id];
  return [distance(root, joint), distance(joint, wrist), distance(wrist, end)];
});

for (const wall of ['vertical', 'overhang']) {
  for (const id of LIMBS) {
    test(`live ${wall} ${id} steers the proximal joint while retaining exact anchors and bone lengths`, () => {
      const sim = standing(wall);
      const fixed = sim.anchors(), before = sim.rig, lengths = allLengths(sim);
      let previous = before;
      let applied = 0;
      for (let step = 0; step < 8; step++) {
        nudge(sim, id, 1, 0);
        if (sim.manualPostureReport?.outcome === 'applied') applied++;
        assert.deepEqual(sim.anchors(), fixed);
        for (const limb of LIMBS) {
          const current = sim.rig.limbs[limb], old = previous.limbs[limb];
          assert.ok(distance(current.end, fixed[limb]!) < POSE_STAGE.contactTolerance);
          assert.ok(angleBetween(sub(current.joint, current.root), sub(old.joint, old.root)) < rad(27));
        }
        previous = sim.rig;
      }
      const result = sim.manualPostureReport!;
      assert.ok(applied >= 4);
      assert.ok(result.trials > 0);
      assert.ok(distance(before.limbs[id].joint, sim.rig.limbs[id].joint) > .035);
      assert.ok(distance(before.limbs[id].root, sim.rig.limbs[id].root) > .002);
      assert.ok(distance(before.centerOfMass, sim.rig.centerOfMass) > .001);
      assert.ok(dot(limbPole(sim.rig.limbs[id]), sim.savedPosture.poles[id]!) > .999);
      for (const limb of LIMBS) allLengths(sim)[limb].forEach((value, i) => assert.ok(Math.abs(value - lengths[limb][i]) < POSE_STAGE.boneTolerance));
      assert.ok(sim.checkCurrentPose().feasible);
    });
  }
}

test('whole body pivots about wall-local up on both sides, then retains the actual pose at neutral', () => {
  for (const x of [-1, 1]) {
    const sim = standing('overhang');
    const initial = sim.pose;
    const pins = sim.anchors();
    const rig = sim.rig;
    const panel = sim.panelAt(initial.pelvis)!;
    nudge(sim, 'body', x, 0, 3);
    const rotated = sim.pose;
    const result = sim.manualPostureReport!;
    assert.ok(x * dot(rotated.wallRotation!, panel.up) > rad(1));
    assert.ok(Math.abs(dot(unit(rotated.wallRotation!), panel.normal)) < 1e-6);
    assert.ok(Math.abs(rotated.wallRotation!.z) > rad(.35), 'rotation axis includes the overhang');
    assert.ok(distance(frame(initial, sim.body).hipRight, frame(rotated, sim.body).hipRight) > .015);
    assert.ok(distance(rig.centerOfMass, sim.rig.centerOfMass) > .00035);
    assert.ok(LIMBS.some((id) => Math.abs(result.loadBefore![id] - result.loadAfter![id]) > 1e-4));
    assert.deepEqual(sim.anchors(), pins);
    for (let t = 0; t < 6; t++) sim.stepPose();
    assert.deepEqual(sim.pose, rotated);
    assert.ok(sim.resetAttempt());
    assert.equal(sim.pose.wallRotation, undefined);
    assert.deepEqual(sim.savedPosture.poles, {});
  }
});

test('steering a planted knee down coordinates torso and foot pivot without releasing either foot', () => {
  const sim = standing();
  const baseline = sim.rig;
  const pins = sim.anchors();
  nudge(sim, 'rightFoot', 0, -1, 8);
  const panel = sim.inputPanel('rightFoot')!;
  assert.ok(dot(sub(sim.rig.limbs.rightFoot.joint, baseline.limbs.rightFoot.joint), panel.up) < -.01);
  assert.ok(Math.abs(sim.pose.torsoTurn ?? 0) > .015);
  assert.ok(length(sim.pose.wallRotation!) > .02);
  assert.equal(sim.limbs.rightFoot.contact?.footPivot, true);
  assert.deepEqual(sim.anchors(), pins);
  assert.ok(sim.support!.limbs.rightFoot.pressure >= 0);
});

test('a freely posed flagging foot changes mass distribution while its external force remains zero', () => {
  const sim = standing();
  assert.ok(sim.release('leftFoot'));
  for (let i = 0; i < 16; i++) sim.stepPose();
  const before = sim.rig;
  const fixed = sim.anchors();
  nudge(sim, 'leftFoot', -1, 0, 6);
  assert.ok(sim.savedPosture.poles.leftFoot);
  assert.ok(distance(before.limbs.leftFoot.end, sim.rig.limbs.leftFoot.end) < POSE_STAGE.contactTolerance);
  assert.ok(distance(before.centerOfMass, sim.rig.centerOfMass) > .001);
  assert.deepEqual(sim.anchors(), fixed);
  assert.deepEqual(sim.support!.forces.leftFoot, v());
  assert.equal(sim.limbs.leftFoot.contact, null);
});

test('a contact-limited rotation stays legal and can reverse', () => {
  const sim = standing('overhang');
  const pins = sim.anchors();
  nudge(sim, 'body', -1, 0, 11);
  assert.equal(sim.manualPostureReport?.outcome, 'limited');
  const clamped = sim.pose;
  assert.ok(sim.checkCurrentPose().feasible);
  nudge(sim, 'body', 1, 0, 4);
  assert.equal(sim.manualPostureReport?.outcome, 'applied');
  assert.ok(distance(sim.pose.wallRotation!, clamped.wallRotation!) > rad(2));
  assert.deepEqual(sim.anchors(), pins);
});

test('flexibility expands the joint limits and coordination changes real rotation speed', () => {
  assert.ok(manualJointRange(150) > manualJointRange(100) && manualJointRange(100) > manualJointRange(60));
  assert.ok(manualBodyRange(150) > manualBodyRange(60));
  const standard = standing();
  const trained = standing();
  const profile = abilityPreset('normal');
  profile.body.Coordination = 150;
  profile.body.Flexibility = 150;
  assert.ok(trained.setAbilityProfile(profile));
  assert.ok(chainFor(trained.body, trained.abilities, trained.pose, 'rightFoot').baseLimit >
    chainFor(standard.body, standard.abilities, standard.pose, 'rightFoot').baseLimit);
  for (const sim of [standard, trained]) nudge(sim, 'rightHand', -1, 0);
  assert.ok(Math.abs(trained.pose.jointTurn!.rightHand!) > Math.abs(standard.pose.jointTurn!.rightHand!));
  for (const id of LIMBS) allLengths(trained)[id].forEach((value, i) => assert.ok(Math.abs(value - allLengths(standard)[id][i]) < POSE_STAGE.boneTolerance));
});

test('both knee steering sectors saturate without wrapping and reverse at standard and high flexibility', () => {
  for (const id of ['leftFoot', 'rightFoot'] as const) for (const trained of [false, true]) {
    const sim = standing(), fixed = sim.anchors(), lengths = allLengths(sim)[id];
    if (trained) assert.ok(sim.setAbilityProfile(abilityPreset('superFlex')));
    const start = limbPole(sim.rig.limbs[id]);
    let previous = start, traveled = 0;
    for (let tick = 0; tick < 92; tick++) {
      nudge(sim, id, 1, 0);
      const next = limbPole(sim.rig.limbs[id]);
      traveled += angleBetween(previous, next);
      previous = next;
    }
    assert.equal(sim.manualPostureReport?.outcome, 'limited');
    assert.ok(traveled > rad(15) && traveled < rad(trained ? 105 : 85));
    nudge(sim, id, -1, 0, 5);
    assert.equal(sim.manualPostureReport?.outcome, 'applied');
    assert.ok(angleBetween(previous, limbPole(sim.rig.limbs[id])) > rad(7));
    assert.deepEqual(sim.anchors(), fixed);
    allLengths(sim)[id].forEach((value, i) => assert.ok(Math.abs(value - lengths[i]) < POSE_STAGE.boneTolerance));
  }
});

test('control mode is exclusive, routes a neutral gate, preserves saved preference, and hands charging back to the original input', () => {
  const sim = standing();
  const input = new PlayControls(sim);
  input.select('leftHand');
  input.setMagnitude(1);
  assert.equal(input.togglePose(), true);
  assert.equal(input.waitNeutral, true);
  input.prepare(200, v(1), v(1));
  assert.equal(sim.manualPosture, null);
  input.setMagnitude(0);
  input.setMagnitude(1);
  input.prepare(250, v(1), v(1));
  assert.equal(sim.manualPosture?.subject, 'leftHand');
  assert.equal(sim.staticLimb, null);
  sim.stepPose();
  const prior = sim.savedPosture.poles.leftHand;
  assert.ok(prior);
  input.select('rightHand');
  assert.equal(input.selected, 'rightHand');
  assert.ok(input.waitNeutral);
  assert.ok(input.begin('rightHand', 23, 270));
  input.prepare(900, v(1), v(1));
  assert.equal(input.poseMode, false);
  assert.equal(sim.manualPosture, null);
  assert.ok(input.isCharging(900));
  input.clear();
  input.finish(23, true, 1800, v(0, 1));
  assert.equal(sim.actionBusy, false);
  assert.deepEqual(sim.savedPosture.poles.leftHand, prior);
  input.setMagnitude(1);
  input.prepare(1850, v(1), v(1));
  assert.equal(sim.staticLimb, 'rightHand');
  assert.equal(sim.manualPosture, null);
  input.reset();
  assert.equal(input.poseMode, false);
});

test('manual body preparation opens a 3D reach with the same bone lengths, fixed support, and target', () => {
  const sim = standing();
  const initial = sim.pose, before = sim.rig;
  const anchors = sim.anchors('leftHand');
  const goal = v(-.28, 1.535, .566);
  const context = { current: initial, previous: before, body: sim.body, abilities: sim.abilities, anchors,
    goals: { leftHand: goal }, free: limbMap((id) => before.limbs[id].end),
    mass: MASS, panels: sim.wallPanels, volumes: sim.holdVolumes, bounds: sim.wall.bounds };
  const original = checkPose(context, initial);
  assert.equal(original.feasible, false);
  assert.equal(original.goalLimit, 'JOINT_LIMIT');
  assert.equal(solvePoseTick({ ...context, requested: initial }).feasible, false);
  nudge(sim, 'body', 1, 0, 8);
  const opened = checkPose({ ...context, current: sim.pose, previous: sim.rig }, sim.pose);
  assert.equal(opened.feasible, true);
  assert.ok(distance(opened.rig.limbs.leftHand.end, goal) < POSE_STAGE.contactTolerance);
  assert.ok(opened.boneError < POSE_STAGE.boneTolerance);
  assert.deepEqual(sim.anchors('leftHand'), anchors);
});

test('manual elbow and knee geometry clear the same obstacle samples with unchanged contact anchors', () => {
  const template = trainingLab('avoidance')!.holds.find(({ type }) => type === 'Volume')!;
  for (const { id, local, collision } of [
    { id: 'rightHand', local: v(.491961, .441565, .339572), collision: 'rightHandLower' },
    { id: 'leftFoot', local: v(-.406690, .827929, .384224), collision: 'leftFootUpper' },
  ] as const) {
    const sim = standing();
    const before = sim.rig, pins = sim.anchors();
    const panel = sim.inputPanel(id)!;
    const obstacle = holdVolume({ ...template, id: 'P4-B', type: id === 'leftFoot' ? 'Volume' : 'Edge', shape: 'box',
      hands: false, feet: false, sculpted: false, rotationDeg: 0, wallRegion: panel.segment.id, baseDepth: 0,
      position: local, size: v(.026, .038) }, panel);
    const hit = limbCollision(sim.body, id, before.limbs[id], sim.wallPanels, [obstacle]);
    assert.equal(hit?.part, collision);
    assert.equal(hit.obstacle, 'P4-B');
    nudge(sim, id, 1, 0, 8);
    assert.equal(bodyCollision(sim.body, sim.rig, sim.wallPanels, [obstacle]), undefined);
    assert.deepEqual(sim.anchors(), pins);
  }
});

test('knee steering then a higher foot contact keeps the other three physical supports', () => {
  const sim = standing('technique');
  const id = 'rightFoot';
  const profile = abilityPreset('normal');
  profile.body.Flexibility = 150;
  profile.body.Core = 100;
  assert.ok(sim.setAbilityProfile(profile));
  nudge(sim, id, 1, 0, 5);
  const startY = sim.rig.limbs[id].end.y;
  const pins = sim.anchors(id);
  const hold = sim.holdVolumes.find(({ id }) => id === 'V02')!;
  assert.ok(sim.debugReach(id, hold.point, 'grip'));
  for (let i = 0; i < 35; i++) sim.stepPose();
  assert.equal(sim.limbs[id].contact?.hold.id, 'V02');
  assert.ok(sim.rig.limbs[id].end.y - startY > .20);
  assert.deepEqual(sim.anchors(id), pins);
  assert.ok(sim.checkCurrentPose().feasible);
});

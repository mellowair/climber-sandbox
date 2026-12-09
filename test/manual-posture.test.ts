import assert from 'node:assert/strict';
import { test } from 'node:test';
import { POSE_STAGE } from '../src/config.ts';
import { bodyCollision, limbCollision } from '../src/body-collision.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { LEG_POSTURE, posturePoleRange } from '../src/manual-posture.ts';
import type { Foot } from '../src/manual-posture.ts';
import { add, angleBetween, distance, dot, length, rad, scale, sub, v } from '../src/math.ts';
import { LIMBS, limbMap } from '../src/model.ts';
import type { Limb, WorldTarget } from '../src/model.ts';
import { PlayControls } from '../src/play-controls.ts';
import { manualBodyRange, manualJointRange } from '../src/pose.ts';
import { checkPose } from '../src/pose-solver.ts';
import { chainFor, solveLimb } from '../src/rig.ts';
import { holdVolume } from '../src/route-geometry.ts';
import { Simulation } from '../src/simulation.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { trainingLab } from '../src/training-lab.ts';
import { wholeBodyLab, wholeBodyLabIntent } from '../src/whole-body-lab.ts';

const standing = (name = 'vertical') => new Simulation(trainingLab(name)!);
const lengths = (sim: Simulation) => limbMap((id) => {
  const { root, joint, wrist, end } = sim.rig.limbs[id];
  return [distance(root, joint), distance(joint, wrist), distance(wrist, end)];
});
function adjust(sim: Simulation, subject: Foot, x: number, y: number, steps: number) {
  sim.aimManualPosture({ subject, wall: v(x, y), screen: v(x, y) });
  for (let i = 0; i < steps; i++) sim.stepPose();
  sim.aimManualPosture(null);
}
function direct(sim: Simulation, id: Limb, target: WorldTarget, maxSteps: number, power = .77) {
  assert.ok(sim.beginDirect(id));
  for (let i = 0; i < maxSteps && sim.limbs[id].contact?.hold.id !== target.holdId; i++) {
    const speed = Math.min(power, distance(sim.rig.limbs[id].end, target.point) * 5);
    sim.aimStatic(scale(sim.directionToTarget(id, target), speed));
    sim.stepPose();
  }
  sim.endStatic();
}

for (const left of [true, false]) test(`${left ? 'left' : 'right'} inward drop knee transfers into a hand catch and a foot placement`, () => {
  const lab = wholeBodyLab(left ? 'leg-prepare-left' : 'leg-prepare-right')!;
  const sim = new Simulation(lab.route);
  const foot = left ? 'leftFoot' : 'rightFoot', other = left ? 'rightFoot' : 'leftFoot';
  const hand = lab.intent.limb;
  const side = left ? 1 : -1;
  const initial = sim.rig, boneLengths = lengths(sim), anchors = sim.anchors();
  const panel = sim.inputPanel(foot)!;
  const target = wholeBodyLabIntent(lab, sim)!.target!;
  adjust(sim, foot, side, 0, 13);
  const prepared = sim.rig;
  assert.equal(sim.savedPosture.phase, 'PreparedPose');
  assert.ok(side * dot(sub(prepared.limbs[foot].joint, initial.limbs[foot].joint), panel.right) > .03);
  assert.ok(dot(sub(prepared.limbs[foot].joint, initial.limbs[foot].joint), panel.up) < -.09);
  assert.ok(distance(initial.pelvis, prepared.pelvis) > .015);
  assert.ok(distance(initial.centerOfMass, prepared.centerOfMass) > .015);
  assert.ok(distance(initial.limbs[hand].root, target.point) - distance(prepared.limbs[hand].root, target.point) > .045);
  assert.equal(sim.limbs[foot].contact?.footPivot, true);
  assert.deepEqual(sim.anchors(), anchors);
  for (const id of LIMBS) lengths(sim)[id].forEach((n, i) => assert.ok(Math.abs(n - boneLengths[id][i]) < POSE_STAGE.boneTolerance));
  const controls = new PlayControls(sim);
  controls.select(hand);
  controls.prepare(1, v(), v());
  for (let i = 0; i < 3; i++) sim.stepPose();
  assert.equal(sim.rig, prepared);
  assert.equal(sim.savedPosture.phase, 'PreparedPose');
  direct(sim, hand, target, 26);
  assert.equal(sim.limbs[hand].contact?.hold.id, 'A01');
  assert.equal(sim.savedPosture.reason, 'contact-created');
  assert.deepEqual(sim.savedPosture.poles, {});
  for (let i = 0; i < 15; i++) sim.stepPose();
  const step = sim.holdVolumes.find(({ id }) => id === 'F03')!;
  const point = panelContact(step, wallPoint(step.hold, v()), other)!.point;
  direct(sim, other, { holdId: 'F03', point }, 23, .63);
  for (let i = 0; i < 25; i++) sim.stepPose();
  assert.equal(sim.limbs[other].contact?.hold.id, 'F03');
  assert.equal(sim.limbs[hand].contact?.hold.id, 'A01');
  assert.equal(sim.savedPosture.active, false);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('pose mode is feet only, waits for neutral and preserves preparation when switching to an arm', () => {
  const sim = standing(), input = new PlayControls(sim);
  assert.equal(input.togglePose(), false);
  input.select('leftFoot');
  input.setMagnitude(1);
  assert.equal(input.togglePose(), true);
  input.prepare(200, v(1), v(1));
  assert.equal(sim.manualPosture, null);
  input.setMagnitude(0);
  input.setMagnitude(1);
  input.prepare(250, v(1), v(1));
  sim.stepPose();
  assert.equal(sim.savedPosture.phase, 'ManualAdjusting');
  const prior = sim.savedPosture.poles.leftFoot;
  assert.ok(prior);
  input.select('rightHand');
  assert.ok(!input.poseMode && input.waitNeutral);
  assert.equal(sim.savedPosture.phase, 'PreparedPose');
  assert.deepEqual(sim.savedPosture.poles.leftFoot, prior);
  assert.ok(input.begin('rightHand', 23, 270));
  input.prepare(900, v(1), v(1));
  assert.equal(sim.savedPosture.phase, 'Executing');
  input.finish(23, false, 950, v(1));
  assert.equal(sim.savedPosture.weight, 0);
  assert.equal(sim.savedPosture.reason, 'input-cancelled');
  input.reset();
  assert.ok(!input.poseMode && !sim.actionBusy);
});

test('failed and cancelled moves release authority without restoring the old pose or its contacts', () => {
  const sim = standing();
  adjust(sim, 'leftFoot', 1, 0, 8);
  const before = sim.rig, fixed = sim.anchors();
  const result = sim.execute({ limb: 'leftHand', direction: v(), force: .6, charge: .5, adjust: false,
    mode: 'SupportedPowerMove', target: { holdId: 'missing', point: v(-8, 8, 0) } });
  if (result) for (let i = 0; i < 90 && sim.actionBusy; i++) sim.stepPose();
  assert.equal(sim.savedPosture.weight, 0);
  assert.notEqual(sim.savedPosture.phase, 'PreparedPose');
  for (let i = 0; i < 24; i++) sim.stepPose();
  assert.equal(sim.savedPosture.active, false);
  assert.ok(distance(sim.rig.pelvis, before.pelvis) < .13);
  assert.deepEqual(sim.anchors(), fixed);
  adjust(sim, 'rightFoot', -1, 0, 4);
  sim.forceRouteFall('test-fall');
  assert.equal(sim.savedPosture.weight, 0);
  assert.ok(sim.resetAttempt());
  assert.equal(sim.manualPostureReport, null);
  assert.equal(sim.savedPosture.active, false);
});

test('horizontal steering cannot wrap the joint sector and can reverse after a limit', () => {
  for (const [foot, direction] of [['leftFoot', 1], ['rightFoot', -1]] as const) {
    const sim = standing('overhang');
    sim.aimManualPosture({ subject: foot, wall: v(direction, 0), screen: v(direction, 0) });
    let prior = sim.rig.limbs[foot];
    for (let i = 0; i < 78; i++) {
      sim.stepPose();
      const now = sim.rig.limbs[foot];
      assert.ok(angleBetween(sub(prior.joint, prior.root), sub(now.joint, now.root)) < rad(35));
      prior = now;
    }
    assert.equal(sim.manualPostureReport?.outcome, 'limited');
    assert.equal(sim.manualPostureReport?.joints?.axial, 0);
    assert.ok(sim.manualPostureReport!.trials <= LEG_POSTURE.candidates);
    adjust(sim, foot, -direction, 0, 6);
    assert.equal(sim.manualPostureReport?.outcome, 'applied');
    assert.ok(distance(prior.joint, sim.rig.limbs[foot].joint) > .01);
    assert.ok(sim.checkCurrentPose().feasible);
  }
});

test('flexibility expands root and bend ranges without changing bone lengths; high foot remains reachable', () => {
  const sim = standing('technique'), standard = chainFor(sim.body, sim.abilities, sim.pose, 'rightFoot');
  const profile = abilityPreset('normal');
  profile.body.Flexibility = 150;
  profile.body.Core = 100;
  assert.ok(sim.setAbilityProfile(profile));
  const trained = chainFor(sim.body, sim.abilities, sim.pose, 'rightFoot');
  assert.ok(trained.baseLimit > standard.baseLimit);
  assert.ok(manualJointRange(150) > manualJointRange(60) && manualBodyRange(150) > manualBodyRange(60));
  assert.ok(posturePoleRange(rad(80), 150) > posturePoleRange(rad(80), 60));
  assert.deepEqual(trained.lengths, standard.lengths);
  adjust(sim, 'rightFoot', -1, 0, 5);
  const before = sim.rig.limbs.rightFoot.end.y, fixed = sim.anchors('rightFoot');
  const high = sim.holdVolumes.find(({ id }) => id === 'V02')!;
  assert.ok(sim.debugReach('rightFoot', high.point, 'grip'));
  for (let i = 0; i < 35; i++) sim.stepPose();
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'V02');
  assert.ok(sim.rig.limbs.rightFoot.end.y - before > .20);
  assert.deepEqual(sim.anchors('rightFoot'), fixed);
});

test('manually adjusted free leg contributes mass but zero external force and temporarily owns Flagging', () => {
  const sim = standing();
  assert.ok(sim.release('leftFoot'));
  for (let i = 0; i < 16; i++) sim.stepPose();
  const before = sim.rig;
  adjust(sim, 'leftFoot', -1, -.25, 6);
  assert.ok(distance(before.centerOfMass, sim.rig.centerOfMass) > .001);
  assert.deepEqual(sim.support!.forces.leftFoot, v());
  assert.equal(sim.limbs.leftFoot.contact, null);
  assert.deepEqual(sim.savedPosture.heldFreeLegs, ['leftFoot']);
  assert.notEqual(sim.balanceLeg('leftHand')?.limb, 'leftFoot');
  assert.ok(sim.beginDirect('rightHand'));
  for (let i = 0; i < 9; i++) sim.stepPose();
  assert.equal(sim.savedPosture.weight, 0);
  assert.ok(!sim.savedPosture.heldFreeLegs.length);
  assert.ok(length(sim.support!.forces.leftFoot) === 0);
});

test('automatic elbow options clear an obstructed forearm without requiring a manual arm command', () => {
  const sim = standing();
  const id = 'rightHand';
  const anchor = sim.anchors();
  const panel = sim.inputPanel(id)!;
  const template = trainingLab('avoidance')!.holds.find(({ type }) => type === 'Volume')!;
  const obstacle = holdVolume({ ...template, id: 'elbow-blocker', type: 'Edge', shape: 'box', hands: false, feet: false,
    sculpted: false, rotationDeg: 0, wallRegion: panel.segment.id, baseDepth: 0,
    position: v(.491961, .441565, .339572), size: v(.026, .038) }, panel);
  assert.equal(limbCollision(sim.body, id, sim.rig.limbs[id], sim.wallPanels, [obstacle])?.part, 'rightHandLower');
  const result = checkPose({ current: sim.pose, previous: sim.rig, body: sim.body, abilities: sim.abilities, anchors: anchor,
    free: limbMap((limb) => sim.rig.limbs[limb].end), goals: {}, mass: sim.mass, bounds: sim.wall.bounds,
    volumes: [...sim.holdVolumes, obstacle], panels: sim.wallPanels, preference: { followBend: [id] } }, sim.pose);
  assert.ok(result.feasible);
  assert.equal(bodyCollision(sim.body, result.rig, sim.wallPanels, [obstacle]), undefined);
  assert.ok(distance(result.rig.limbs[id].end, anchor[id]!) < POSE_STAGE.contactTolerance);
  assert.ok(distance(result.rig.limbs[id].joint, sim.rig.limbs[id].joint) > .004);
});

test('the same hip-relative high fold requires advanced flexibility and coordination, with unchanged segments', () => {
  const sim = standing();
  const id = 'leftFoot', pose = sim.pose;
  const standard = chainFor(sim.body, sim.abilities, pose, id);
  const practiced = chainFor(sim.body, { ...sim.abilities, Flexibility: 150, Coordination: 150 }, pose, id);
  const tip = add(standard.anchor, v(-.13, .61, -.15));
  const bend = sub(sim.rig.limbs[id].joint, sim.rig.limbs[id].root);
  assert.equal(solveLimb(standard, tip, bend, sim.wallPanels).valid, false);
  assert.equal(solveLimb(practiced, tip, bend, sim.wallPanels).valid, true);
  assert.deepEqual(practiced.lengths, standard.lengths);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MASS, POSE_STAGE } from '../src/config.ts';
import { add, distance, rad, v } from '../src/math.ts';
import type { Vec3 } from '../src/math.ts';
import { LIMBS, limbMap } from '../src/model.ts';
import type { Limb } from '../src/model.ts';
import { blendPose, boundedPose, poseAngleDelta, poseParametersFinite } from '../src/pose.ts';
import type { Targets } from '../src/pose.ts';
import { solvePoseTick } from '../src/pose-solver.ts';
import { chainFor, frame } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { currentSupports, evaluateSupport } from '../src/support-loads.ts';
import { trainingLab } from '../src/training-lab.ts';
import { freeLegStyles, wholeBodyStaticPlans } from '../src/whole-body-pose.ts';
import { prepareWholeBodyLab, replayWholeBodyLab, wholeBodyLab, wholeBodyLabProfile } from '../src/whole-body-lab.ts';

const standing = () => new Simulation(trainingLab('vertical')!);

function poseInputs(sim: Simulation, anchors: Targets) {
  return { current: sim.pose, previous: sim.rig, body: sim.body, abilities: sim.abilities, anchors,
    free: limbMap((id) => sim.rig.limbs[id].end), mass: MASS, panels: sim.wallPanels, volumes: sim.holdVolumes, bounds: sim.wall.bounds };
}

function postureInputs(sim: Simulation, id: Limb, goal: Vec3, anchored: Targets) {
  return { pose: sim.pose, rig: sim.rig, id, goal, panel: sim.inputPanel(id), anchored, flexibility: 60, coordination: 60, balance: 60 };
}

test('pelvic rotation and local torso twist use separate hip and shoulder frames', () => {
  const sim = standing();
  const base = { ...sim.pose, turn: rad(9), headPitch: rad(8) };
  const twisted = { ...base, torsoTurn: rad(22) };
  const basis = frame(base, sim.body);
  const rotated = frame(twisted, sim.body);
  assert.deepEqual(rotated.hipRight, basis.hipRight);
  assert.deepEqual(rotated.chest, basis.chest);
  assert.ok(distance(rotated.right, basis.right) > .30);
  assert.ok(distance(rotated.head, basis.head) > .003);
  assert.ok(Math.abs(distance(rotated.chest, rotated.head) - distance(basis.chest, basis.head)) < 1e-12);
  for (const id of ['leftFoot', 'rightFoot'] as const)
    assert.deepEqual(chainFor(sim.body, sim.abilities, twisted, id).anchor, chainFor(sim.body, sim.abilities, base, id).anchor);
  for (const id of ['leftHand', 'rightHand'] as const)
    assert.ok(distance(chainFor(sim.body, sim.abilities, twisted, id).anchor, chainFor(sim.body, sim.abilities, base, id).anchor) > .05);
});

test('planted DropKnee mirrors left/right and actually lowers the corresponding knee without moving either anchor', () => {
  for (const { hand, foot, offset } of [
    { hand: 'rightHand', foot: 'rightFoot', offset: v(.035, .02, .02) },
    { hand: 'leftHand', foot: 'leftFoot', offset: v(-.055, .02, .05) },
  ] as const) {
    const sim = standing();
    const anchors = sim.anchors(hand);
    const goal = add(sim.rig.limbs[hand].end, offset);
    const plan = wholeBodyStaticPlans(postureInputs(sim, hand, goal, anchors)).find((candidate) => candidate.technique === 'drop-knee');
    assert.ok(plan);
    assert.equal(plan.pivot?.limb, foot);
    assert.ok((plan.pivot?.radians ?? 0) * Math.sign(offset.x) > 0);
    const result = solvePoseTick({ ...poseInputs(sim, anchors), goals: { [hand]: goal }, requested: plan.pose });
    assert.ok(result.feasible, result.reason ?? undefined);
    assert.ok((result.pose.kneeBias?.[foot] ?? 0) > .05);
    assert.ok(sim.rig.limbs[foot].joint.y - result.rig.limbs[foot].joint.y > .008);
    assert.ok(result.boneError < 1e-8);
    for (const id of LIMBS) {
      if (anchors[id]) assert.ok(distance(result.rig.limbs[id].end, anchors[id]) < 1e-8);
    }
  }
});

test('a cross-body hand reach still requests its own knee and hip, independent of horizontal aiming', () => {
  for (const [hand, foot, side] of [['rightHand', 'rightFoot', 1], ['leftHand', 'leftFoot', -1]] as const) {
    const sim = standing();
    const goal = add(sim.rig.limbs[hand].end, v(-.14 * side, .03, .04));
    const input = postureInputs(sim, hand, goal, sim.anchors(hand));
    const plan = wholeBodyStaticPlans({ ...input, pose: { ...input.pose, turn: rad(8) * side } }).find(({ technique }) => technique === 'drop-knee');
    assert.ok(plan);
    assert.equal(plan.pivot?.limb, foot);
    assert.ok((plan.pivot?.radians ?? 0) * side > 0);
  }
});

test('the live folded knee keeps both planted points and advances the operating shoulder using foot pressure', () => {
  const lab = wholeBodyLab('drop-knee')!;
  const sim = new Simulation(lab.route);
  const pins = sim.anchors(lab.intent.limb);
  const replay = replayWholeBodyLab(lab, sim)!;
  for (let tick = 0; tick < 42; tick++) {
    if (!replay(1 / 30)) break;
    sim.stepPose();
    const result = sim.wholeBodyStatic;
    if (!result?.kneeDrive || result.kneeDrive.reachGain <= .004) continue;
    assert.equal(result.pivot?.limb, 'rightFoot');
    assert.ok(result.kneeDrive.kneeDrop > .008 && result.kneeDrive.hipIn > 0 && result.kneeDrive.footPressure > 5);
    assert.deepEqual(sim.anchors(lab.intent.limb), pins);
    assert.equal(sim.limbs.rightFoot.contact?.footPivot, true);
    return;
  }
  assert.fail('folded knee did not advance the shoulder while preserving both footholds');
});

test('a live flag measurably reduces a gravity lever or moment error without supplying ground force', () => {
  const lab = wholeBodyLab('cross-flagging')!;
  const sim = new Simulation(lab.route);
  assert.ok(sim.setAbilityProfile(wholeBodyLabProfile(lab, null)));
  prepareWholeBodyLab(lab, sim);
  const pins = sim.anchors(lab.intent.limb);
  const initial = sim.rig.limbs.leftFoot.end;
  const replay = replayWholeBodyLab(lab, sim)!;
  let accepted = 0;
  for (let tick = 0; tick < 48; tick++) {
    if (!replay(1 / 30)) break;
    sim.stepPose();
    const result = sim.wholeBodyStatic;
    if (!result?.benefit || !result.flag) continue;
    const { leverBefore, leverAfter, momentBefore, momentAfter } = result.benefit;
    assert.ok(leverAfter < leverBefore || momentAfter < momentBefore);
    assert.equal(result.flag.limb, 'leftFoot');
    assert.deepEqual(sim.support!.forces.leftFoot, v());
    assert.deepEqual(sim.anchors(lab.intent.limb), pins);
    accepted++;
  }
  assert.ok(accepted > 2);
  assert.ok(distance(initial, sim.rig.limbs.leftFoot.end) > .10);
});

test('side and crossed flagging change center of mass while the free leg produces zero support force', () => {
  const sim = standing();
  const anchors = sim.anchors('leftFoot');
  const handGoal = add(sim.rig.limbs.rightHand.end, v(.02, .045));
  const input = postureInputs(sim, 'rightHand', handGoal, anchors);
  const proposals = freeLegStyles(input);
  assert.equal(freeLegStyles({ ...input, id: 'leftFoot' }).length, 0);
  const left = sim.rig.limbs.leftFoot.end;
  const styles = new Map(proposals.map((proposal) => [proposal.style, proposal]));
  assert.ok(styles.get('side')!.point.x < left.x);
  assert.ok(styles.get('inside')!.point.x > left.x);
  assert.ok(styles.get('back')!.point.z > left.z);
  for (const style of ['side', 'inside', 'back'] as const) {
    const proposal = styles.get(style)!;
    assert.equal(proposal.limb, 'leftFoot');
    const result = solvePoseTick({ ...poseInputs(sim, anchors), requested: sim.pose, goals: { leftFoot: proposal.point } });
    assert.ok(result.feasible, result.reason ?? undefined);
    assert.ok(distance(result.rig.centerOfMass, sim.rig.centerOfMass) > .001);
    const contacts = currentSupports(sim.limbs).filter(({ limb }) => limb !== proposal.limb);
    const support = evaluateSupport({ rig: result.rig, body: sim.body, profile: sim.profile, contacts, fatigue: limbMap(() => 1) });
    assert.deepEqual(support.limbs[proposal.limb].force, v());
    for (const { limb, contact } of contacts) assert.ok(distance(result.rig.limbs[limb].end, contact.point) < 1e-8);
  }
});

test('growing flexibility expands pose requests while continuity preserves fixed-step angle bounds', () => {
  const sim = standing();
  const requested = { ...sim.pose, turn: rad(75), torsoTurn: rad(48), kneeBias: { leftFoot: 1, rightFoot: 1 } };
  const standard = boundedPose(requested, sim.wall.bounds, 60);
  const flexible = boundedPose(requested, sim.wall.bounds, 150);
  assert.ok(flexible.turn! > standard.turn!);
  assert.ok(flexible.torsoTurn! > standard.torsoTurn!);
  assert.ok(flexible.kneeBias!.leftFoot! > standard.kneeBias!.leftFoot!);
  const midpoint = blendPose(sim.pose, flexible, .5);
  assert.ok(Math.abs(poseAngleDelta(sim.pose, midpoint) - poseAngleDelta(sim.pose, flexible) / 2) < 1e-12);
  const overshoot = solvePoseTick({ ...poseInputs(sim, sim.anchors()), requested, goals: {} });
  assert.ok(poseAngleDelta(sim.pose, overshoot.pose) <= rad(POSE_STAGE.maxAngleStep) + 1e-8);
  assert.ok(!poseParametersFinite({ ...requested, torsoTurn: Number.NaN }));
  assert.ok(!poseParametersFinite({ ...requested, kneeBias: { leftFoot: Infinity } }));
});

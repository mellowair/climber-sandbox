import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyReach, classifySupportLoss } from '../src/action-failure.ts';
import { limbCollision } from '../src/body-collision.ts';
import { createBody } from '../src/body-profile.ts';
import { CLOCK, POSE_STAGE } from '../src/config.ts';
import { panelContact } from '../src/holds.ts';
import { add, blend, distance, rad, sub, unit, v } from '../src/math.ts';
import type { Hold } from '../src/model.ts';
import { LIMBS } from '../src/model.ts';
import { RouteGameplay } from '../src/route-gameplay.ts';
import { defineRoute } from '../src/route-data.ts';
import { holdVolume, reachPathObstacle } from '../src/route-geometry.ts';
import { RouteHistory } from '../src/route-results.ts';
import { chainFor, solveLimb, withBendHint } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { currentSupports, evaluateSupport, postureEffort } from '../src/support-loads.ts';
import { rigAbilities } from '../src/support-profile.ts';
import { trainingLab } from '../src/training-lab.ts';
import { wholeBodyLab, wholeBodyLabIntent } from '../src/whole-body-lab.ts';

const dt = 1 / CLOCK.stepsPerSecond;

function blockedCharge(angled = false) {
  const lab = wholeBodyLab(angled ? 'twist-right' : 'frontal-right')!;
  const sim = new Simulation(lab.route);
  const gameplay = new RouteGameplay(sim, lab.route, new RouteHistory());
  assert.ok(gameplay.select() && gameplay.start());
  gameplay.step(dt);
  const pins = sim.anchors();
  const command = wholeBodyLabIntent(lab, sim)!;
  const hold: Hold = { ...lab.route.holds[2], id: 'BLOCK', type: 'Volume', shape: 'box',
    position: angled ? v(.48626, 1.64182, .28175) : v(.37882, 1.68855, .28764), size: v(.025, .025),
    hands: false, feet: false, onRoute: false, baseDepth: 0, contactPatches: { hand: [], foot: [] }, sculpted: false };
  const volume = holdVolume(hold, sim.wallPanels[0]);
  const start = () => {
    assert.ok(sim.execute(command));
    for (let i = 0; i < 5; i++) gameplay.step(dt);
    assert.equal(sim.actionTelemetry.phase, 'Moving');
    assert.ok(!sim.anchors().rightHand && sim.wholeBodyDrive?.releaseTime);
    // Inject a solid ahead of the accepted frame so this exercises runtime failure, bypassing preview selection only.
    sim['volumes'].push(volume);
    assert.equal(sim.checkCurrentPose().feasible, true);
    for (let i = 0; i < 30 && sim.actionTelemetry.phase !== 'Returning'; i++) gameplay.step(dt);
    assert.equal(sim.chargedResolution?.state, 'Returning');
    assert.equal(sim.actionFailure?.kind, 'BodyCollision');
    assert.equal(sim.actionFailure?.hit?.obstacle, 'BLOCK');
  };
  return { sim, gameplay, pins, start, volume };
}

test('Part 2 reports only a proven reachable endpoint as blocked by its path', () => {
  assert.equal(classifyReach('BLOCKED', undefined, true, true), 'PathBlocked');
  assert.equal(classifyReach('BLOCKED', undefined, true, false), 'SolverNotConverged');
  assert.equal(classifyReach('BLOCKED', undefined, true), 'SolverNotConverged');
  assert.equal(classifyReach('REACH_LIMIT'), 'OutOfReach');
  assert.equal(classifyReach('JOINT_LIMIT'), 'JointLimit');
  assert.equal(classifyReach('CONTACT_INVALID'), 'InvalidContact');
  assert.equal(classifyReach('PUSH_LIMIT'), 'InsufficientDrive');
  assert.equal(classifySupportLoss('muscle-overload'), 'MuscleOverload');
  assert.equal(classifySupportLoss('grip-overload'), 'ContactOverload');
  assert.equal(classifySupportLoss('tension'), 'CoreOverload');
  assert.equal(classifySupportLoss('foot-only'), 'SupportLost');
});

test('A: a blocked charge reverses through checked poses to its real original hand and foot, with spent energy retained', () => {
  const { sim, gameplay, pins, start } = blockedCharge();
  start();
  const points = sim.limbs.rightHand.stamina;
  let frames = 0;
  while (sim.actionBusy && frames++ < 50) {
    const pelvis = sim.pose.pelvis;
    gameplay.step(dt);
    assert.ok(distance(pelvis, sim.pose.pelvis) < POSE_STAGE.maxPelvisStep + .001);
    assert.ok(sim.checkCurrentPose().feasible);
    assert.deepEqual(sim.anchors().leftHand, pins.leftHand);
    assert.deepEqual(sim.anchors().rightFoot, pins.rightFoot);
  }
  assert.equal(sim.chargedResolution?.state, 'Recovered');
  assert.ok(frames > 1);
  assert.deepEqual(sim.anchors(), pins);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'J02');
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'F01');
  assert.ok(points < 100 && sim.limbs.rightHand.stamina < 100);
});

test('B: a missing return foothold ends recovery, keeping valid hand contacts and making steering available', () => {
  const { sim, gameplay, pins, start } = blockedCharge(true);
  start();
  sim['volumes'] = sim['volumes'].filter(({ id }) => id !== 'F01');
  for (let i = 0; i < 50 && sim.actionBusy; i++) gameplay.step(dt);
  assert.equal(sim.actionBusy, false);
  assert.equal(sim.chargedResolution?.state, 'Supported');
  assert.equal(sim.limbs.leftFoot.contact, null);
  assert.deepEqual(sim.anchors().leftHand, pins.leftHand);
  assert.deepEqual(sim.anchors().rightHand, pins.rightHand);
  assert.ok(sim.beginDirect('leftFoot'));
  sim.endStatic(false);
  assert.ok(sim.beginDirect('rightFoot'));
  sim.aimStatic(v(1, .10));
  for (let i = 0; i < 15 && sim.limbs.rightFoot.contact; i++) gameplay.step(dt);
  assert.equal(sim.limbs.rightFoot.contact, null);
  sim.endStatic(false);
  for (let i = 0; i < 12; i++) gameplay.step(dt);
  assert.ok(['RelaxedHang', 'Swinging'].includes(sim.bodyState));
  const tip = sim.rig.limbs.leftFoot.end;
  assert.ok(sim.beginDirect('leftFoot'));
  sim.aimStatic(v(-.80, .2));
  for (let i = 0; i < 12; i++) gameplay.step(dt);
  assert.ok(distance(sim.rig.limbs.leftFoot.end, tip) > .025);
  assert.deepEqual(sim.anchors().leftHand, pins.leftHand);
});

test('C: losing the last viable hand during return releases invalid overhang feet, lands and resets twice', () => {
  const { sim, gameplay, pins, start, volume } = blockedCharge(true);
  for (let attempt = 0; attempt < 2; attempt++) {
    start();
    const initial = sim.pose.pelvis;
    const beforeSpawn = gameplay.spawnVersion;
    const events: string[] = [];
    const unsubscribe = sim.events.subscribe(({ type }) => events.push(type));
    sim.setLimbEnergy('leftHand', 0, 75);
    gameplay.step(dt);
    assert.equal(sim.bodyState, 'Falling');
    assert.equal(sim.chargedResolution?.state, 'Falling');
    assert.deepEqual(sim.anchors(), {});
    assert.ok(sim.supportCascade.some(({ cause }) => cause === 'foot-only'));
    gameplay.step(dt);
    assert.ok(sim.dynamic!.velocity.y < 0 && sim.pose.pelvis.y < initial.y);
    sim['volumes'] = sim['volumes'].filter((item) => item !== volume);
    for (let i = 0; i < 90 && gameplay.spawnVersion === beforeSpawn; i++) gameplay.step(dt);
    unsubscribe();
    assert.equal(gameplay.spawnVersion, beforeSpawn + 1);
    assert.equal(events.filter((type) => type === 'land').length, 1);
    assert.equal(sim.chargedResolution, null);
    assert.equal(sim.supportFailure, null);
    assert.equal(sim.dynamic!.velocity.y, 0);
    assert.deepEqual(sim.anchors(), pins);
  }
});

test('remaining support uses a predictive subset with real force and unmodified fixed contacts', () => {
  const sim = new Simulation(trainingLab('vertical')!);
  const before = sim.anchors();
  const light = sim.remainingSupport('rightHand');
  assert.ok(!light.contacts.some(({ limb }) => limb === 'rightHand'));
  assert.ok(light.wrenchFeasible && light.staticEquilibriumFeasible && light.supportReserve !== null);
  assert.ok(Math.abs(light.supportReserve - 100 * (1 - light.peakLoadRatio)) < 1e-6);
  assert.deepEqual(sim.anchors(), before);
  assert.ok(sim.changeBodyWeight(95));
  const heavy = sim.remainingSupport('rightHand');
  assert.ok(heavy.peakLoadRatio > light.peakLoadRatio);
  assert.ok(Math.abs(sim.support!.gravity.y + 100 * 95 / 70) < 1e-9);
  assert.deepEqual(sim.anchors(), before);
  for (const id of LIMBS.filter((limb) => limb !== 'leftFoot')) sim.release(id);
  const empty = sim.remainingSupport('leftFoot');
  assert.equal(empty.staticEquilibriumFeasible, false);
  assert.equal(empty.supportReserve, null);
});

test('60, 100 and 150 ratings alter their own pose and support limits at matched world anchors', () => {
  const sim = new Simulation(trainingLab('body-turn')!);
  const pins = sim.anchors();
  const contact = sim.limbs.rightHand.contact!;
  const fixed = currentSupports(sim.limbs).map((entry) => entry.limb === 'rightHand'
    ? { ...entry, contact: { ...contact, style: 'crimp' as const, placement: contact.placement && {
      ...contact.placement, gripMode: 'crimp' as const, footprint: { ...contact.placement.footprint, mode: 'crimp' as const },
    } } } : entry);
  const frame = { rig: sim.rig, body: sim.body, contacts: fixed, fatigue: sim.fatigue };
  const rows = [60, 100, 150].map((level) => {
    const profile = structuredClone(sim.profile);
    profile.body.Flexibility = level;
    const flex = chainFor(sim.body, rigAbilities(profile), sim.pose, 'rightFoot').baseLimit;
    profile.body.Core = level;
    profile.limbs.rightHand.FingerStrength = level;
    profile.limbs.rightHand.Strength = level;
    const load = evaluateSupport({ ...frame, profile });
    const effort = postureEffort(sim.rig, 'rightHand', false, level, sim.body.weightKg).muscle;
    return [flex, load.core.capacity, load.limbs.rightHand.baseGrip, load.limbs.rightHand.baseStrength, -effort];
  });
  assert.ok(rows[1].every((value, i) => value > rows[0][i]), JSON.stringify(rows));
  assert.ok(rows[2].every((value, i) => value > rows[1][i]), JSON.stringify(rows));
  assert.deepEqual(sim.anchors(), pins);
  for (const [limb, change] of [['rightHand', { armSpanCm: 195 }], ['rightFoot', { legLengthCm: 108 }]] as const) {
    const effective = (body: typeof sim.body) => chainFor(body, sim.abilities, sim.pose, limb).lengths.reduce((sum, length) => sum + length, 0);
    assert.ok(effective(createBody(175, change)) > effective(sim.body));
    assert.ok(effective(createBody(192)) > effective(sim.body));
  }
});

test('a reachable foot target beyond a protruding Edge is planted through a legal stepped detour', () => {
  const lab = wholeBodyLab('frontal-right')!;
  const limb = 'rightFoot';
  const target = { ...lab.route.holds[3], id: 'Target', position: v(.20, .50, .13) };
  const block: Hold = { ...target, id: 'FootBlock', type: 'Edge', shape: 'box', position: v(.3235, .4935, .1406),
    size: v(.025, .025), hands: false, feet: false, onRoute: false, baseDepth: .0846, contactPatches: { hand: [], foot: [] } };
  const sim = new Simulation(defineRoute({ ...lab.route, holds: [...lab.route.holds, target, block], routeHoldIds: [...lab.route.routeHoldIds, target.id] }));
  const volume = sim.holdVolumes.find(({ id }) => id === target.id)!;
  const from = sim.rig.limbs[limb].end;
  const point = panelContact(volume, target.position, limb)!.point;
  const delta = sub(point, from);
  assert.equal(reachPathObstacle(sim.holdVolumes, from, point, false, undefined, sim.wallPanels)?.holdId, block.id);
  const anchors = sim.anchors(limb);
  assert.ok(sim.execute({ limb, target: { holdId: target.id, point }, direction: unit(v(delta.x, delta.y)),
    force: .53, charge: .41, adjust: false, mode: 'ChargedStaticMove' }));
  assert.equal(sim.avoidance?.obstacle, block.id);
  assert.ok((sim.avoidance?.path.length ?? 0) > 2);
  for (let i = 0; i < 50 && sim.actionBusy; i++) {
    sim.stepPose();
    assert.ok(sim.checkCurrentPose().feasible);
    assert.deepEqual(sim.anchors(limb), anchors);
  }
  assert.equal(sim.limbs[limb].contact?.hold.id, target.id);
});

test('the Volume detects the shin, and an alternate elbow bend clears a solid at the same hand endpoint', () => {
  const sim = new Simulation(trainingLab('vertical')!);
  const panel = sim.wallPanels[0];
  const prototype = sim.wall.holds[0];
  const leg = sim.rig.limbs.rightFoot;
  const center = panel.local(blend(leg.joint, leg.wrist, .52));
  const block: Hold = { ...prototype, id: 'ShinVolume', type: 'Volume', shape: 'box', sculpted: false,
    position: add(center, v(0, 0, .04)), size: v(.016, .019), baseDepth: Math.max(0, center.z - .04) };
  assert.equal(limbCollision(sim.body, 'rightFoot', leg, sim.wallPanels, [holdVolume(block, panel)])?.part, 'rightFootLower');

  const arm = sim.rig.limbs.rightHand;
  const chain = chainFor(sim.body, sim.abilities, sim.pose, 'rightHand');
  const aim = add(arm.end, v(0, -.15, .10));
  const before = sub(arm.joint, arm.root);
  const original = solveLimb(chain, aim, before, sim.wallPanels);
  const bent = solveLimb(withBendHint(chain, v(0, 1, 1)), aim, before, sim.wallPanels);
  const armPanel = sim.inputPanel('rightHand')!;
  const at = armPanel.local(original.joint);
  const elbow = holdVolume({ ...block, id: 'Elbow', position: add(at, v(0, 0, .02)), size: v(.014, .014), baseDepth: at.z - .022 }, armPanel);
  assert.ok(original.valid && bent.valid);
  assert.ok(distance(original.end, bent.end) < POSE_STAGE.contactTolerance);
  assert.ok(distance(original.joint, bent.joint) > .04);
  assert.ok(limbCollision(sim.body, 'rightHand', original, sim.wallPanels, [elbow]));
  assert.equal(limbCollision(sim.body, 'rightHand', bent, sim.wallPanels, [elbow]), undefined);
});

test('a legal Slab stance can balance on one real foot', () => {
  const wall = wholeBodyLab('frontal-right')!.route;
  const angle = -18, tilt = rad(angle);
  const sim = new Simulation(defineRoute({ ...wall, wallAngle: angle, segments: [{ ...wall.segments[0], angle }],
    holds: wall.holds.map((hold) => hold.id === 'F01' ? { ...hold, position: v(-.12, .52, hold.position.z) } : hold),
    initialPose: { pelvis: v(0, 1.04 * Math.cos(tilt) - .34 * Math.sin(tilt), .24 + 1.04 * Math.sin(tilt) + .34 * Math.cos(tilt)), pitch: tilt, lean: 0 } }));
  assert.ok(sim.release('rightFoot') && sim.release('leftHand') && sim.release('rightHand'));
  for (let i = 0; i < 30; i++) sim.stepPose();
  assert.deepEqual(Object.keys(sim.anchors()), ['leftFoot']);
  assert.equal(sim.bodyState, 'Supported');
  assert.equal(sim.remainingSupport('rightHand').footOnly?.feasible, true);
});

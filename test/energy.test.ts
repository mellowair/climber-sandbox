import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FixedClock } from '../src/clock.ts';
import { ENERGY } from '../src/config.ts';
import { ActionEnergy, configureEnergy, fatigueMultiplier, initialEnergy, loadRate, spend, staminaRate } from '../src/energy.ts';
import { bodyInstability, localInstability } from '../src/stability.ts';
import { CONTACT_LAB } from '../src/contact-lab.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { planDynamic } from '../src/dynamic-plan.ts';
import { panelContact } from '../src/holds.ts';
import { add, distance, length, rad, v } from '../src/math.ts';
import { limbMap, LIMBS } from '../src/model.ts';
import type { Limb } from '../src/model.ts';
import { solveSkeleton } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { currentSupports, evaluateSupport } from '../src/support-loads.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { defineRoute } from '../src/route-data.ts';
import { wallFrames } from '../src/wall-segments.ts';
import { wholeBodyLab } from '../src/whole-body-lab.ts';

const tick = 1 / 30;
const ticks = (sim: Simulation, count: number) => { for (let i = 0; i < count; i++) sim.step(tick); };
const close = (value: number, expected: number, error = 1e-8) => assert.ok(Math.abs(value - expected) < error, value + ' ≠ ' + expected);
function supportOnly(sim: Simulation, ...limbs: Limb[]) {
  for (const id of LIMBS) if (!limbs.includes(id)) assert.ok(sim.release(id));
}
function aim(sim: Simulation, id: Limb, holdId: string) {
  const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const contact = panelContact(volume, volume.hold.position, id)!;
  const target = { holdId, point: contact.point };
  return { limb: id, target, direction: sim.directionToTarget(id, target), adjust: false, force: 1, charge: 1 };
}

test('stage 4B — measured rates interpolate, add bounded overload cost and use independent endurance or recovery', () => {
  close(loadRate('leftHand', .225), .25);
  close(loadRate('rightFoot', .65), -.425);
  close(loadRate('rightFoot', 1), -1.2);
  close(loadRate('rightHand', 1.4), -14);
  close(loadRate('leftFoot', 10), -ENERGY.exhaustion.foot);
  close(staminaRate('rightHand', 1, 60, 60), -6);
  close(staminaRate('rightHand', 1, 60, 60, 60), -4.97560975609756);
  assert.ok(staminaRate('rightHand', 1, 100, 60) > staminaRate('rightHand', 1, 60, 60));
  close(staminaRate('rightHand', 0, 60, 100), 4.2);
  close(staminaRate('leftFoot', 0, 100, 60), 4);
});

test('the beginner economy affects only continuous hand drain and tapers out at overload', () => {
  const rate = (limb: Limb, ratio: number, scale: number) => staminaRate(limb, ratio, 60, 60, 100, scale);
  close(rate('leftHand', .8, .85), rate('leftHand', .8, 1) * .85);
  close(rate('rightHand', .96, .85), rate('rightHand', .96, 1) * .925);
  close(rate('rightHand', 1.12, .85), rate('rightHand', 1.12, 1));
  close(rate('leftHand', .1, .85), rate('leftHand', .1, 1));
  close(rate('rightFoot', .8, .85), rate('rightFoot', .8, 1));
});

test('Part 3 ordinary feet endure 12 seconds at 0°, 30° and 45° while the hands spend stamina', () => {
  const author = wholeBodyLab('twist-right')!.route;
  const local = wallFrames(author)[0].local(author.initialPose.pelvis);
  for (const angle of [0, 30, 45]) {
    const wall = { ...author, wallAngle: angle, segments: [{ ...author.segments[0], angle }] };
    const { at } = wallFrames(wall)[0];
    const sim = new Simulation(defineRoute({ ...wall, initialPose: { ...author.initialPose, pelvis: at(local), pitch: rad(angle) } }));
    for (const id of LIMBS) sim.setLimbEnergy(id, 92);
    const pins = sim.anchors();
    ticks(sim, 360);
    assert.deepEqual(sim.anchors(), pins);
    assert.ok(sim.limbs.leftHand.stamina < 85 && sim.limbs.rightHand.stamina < 90);
    assert.ok(sim.limbs.leftFoot.stamina > 92 && sim.limbs.rightFoot.stamina > 92);
    assert.ok(sim.limbs.leftFoot.loadRatio < .30 && sim.limbs.rightFoot.loadRatio < .30);
    assert.equal(sim.actionEnergy.totalSpent, 0);
  }
});

test('Part 3 weaker traction, capacity and body tension can still cause slips with fresh feet', () => {
  const route = wholeBodyLab('tension')!.route;
  const friction = new Simulation(route);
  assert.ok(friction.editHold('F02', { friction: .003, support: { foot: { mode: 'friction', normal: v(0, .25, 1), directions: [v(0, 1, .2)] } } }));
  ticks(friction, 1);
  assert.equal(friction.limbs.rightFoot.stamina, 100);
  assert.deepEqual(friction.lastSupportRelease && [friction.lastSupportRelease.limb, friction.lastSupportRelease.cause], ['rightFoot', 'direction']);

  const tension = new Simulation(route);
  const profile = structuredClone(tension.profile);
  profile.body.Core = 0;
  for (const id of ['leftHand', 'rightHand'] as const) Object.assign(profile.limbs[id], { Strength: 110, GripStrength: 110 });
  assert.ok(tension.setAbilityProfile(profile) && tension.changeBodyWeight(95));
  tension.moveBody({ ...tension.pose, pelvis: add(tension.pose.pelvis, v(0, -.04, .20)) });
  ticks(tension, 12);
  assert.ok(tension.supportCascade.some(({ cause, limb }) => cause === 'tension' && tension.limbs[limb].stamina === 100));
  assert.ok(tension.limbs.leftHand.contact && tension.limbs.rightHand.contact);

  const support = new Simulation(GYM_ROUTE);
  supportOnly(support, 'rightFoot');
  assert.ok(support.editHold(support.limbs.rightFoot.contact!.hold.id, { step: .04 }));
  let atSlip = 0;
  support.events.subscribe(({ type, limb }) => { if (type === 'foot-slip' && limb === 'rightFoot') atSlip = support.limbs[limb].stamina; });
  ticks(support, 90);
  assert.ok(atSlip > 98);
  assert.equal(support.lastSupportRelease?.cause, 'grip-overload');
});

test('stage 4B — paid effort creates fatigue without charging for the cap or counting recovered energy', () => {
  const state = initialEnergy();
  spend(state, 60);
  close(state.stamina, 40);
  close(state.accumulatedFatigue, 12);
  close(state.maxStamina, 88);
  spend(state, -200);
  close(state.stamina, 88);
  close(state.fatigueMultiplier, fatigueMultiplier(88));
  configureEnergy(state, 100, 30);
  close(state.stamina, 70);
  close(state.accumulatedFatigue, 30);
  spend(state, 300);
  close(state.accumulatedFatigue, 44);
  close(state.fatigueMultiplier, .2);
  spend(state, 300);
  close(state.accumulatedFatigue, 44);
  configureEnergy(state, 92, 100);
  close(state.maxStamina, 55);
});

test('stage 4B — one action is charged once, shared across actual weights', () => {
  const limbs = limbMap(initialEnergy);
  const costs = new ActionEnergy();
  costs.add('dynamic', 10, { rightHand: 2, leftFoot: 1, rightFoot: 2 });
  assert.ok(costs.flush(limbs));
  assert.deepEqual(costs.last?.paid, { leftHand: 0, rightHand: 4, leftFoot: 2, rightFoot: 4 });
  assert.equal(costs.flush(limbs), false);
  close(limbs.rightHand.stamina, 96);
  close(limbs.leftHand.stamina, 100);
});

test('stage 4B — standing feet carry weight and allow both relaxed hands to recover, while hanging costs more hand energy', () => {
  const standing = new Simulation(GYM_ROUTE), hanging = new Simulation(GYM_ROUTE);
  for (const sim of [standing, hanging]) for (const id of LIMBS) sim.setLimbEnergy(id, 72);
  supportOnly(standing, 'leftFoot', 'rightFoot');
  supportOnly(hanging, 'leftHand', 'rightHand');
  ticks(standing, 24); ticks(hanging, 24);
  assert.equal(standing.supportState, 'Stable');
  assert.equal(hanging.supportState, 'Stable');
  assert.ok(standing.limbs.leftHand.stamina > 72);
  assert.ok(standing.limbs.rightHand.stamina > 72);
  assert.ok(hanging.limbs.leftHand.stamina < 72);
  assert.ok(hanging.limbs.leftFoot.stamina > 72);
  assert.equal(length(standing.support!.limbs.leftHand.force), 0);
});

test('stage 4B — raised free leg has muscle demand but never provides outside support', () => {
  const sim = new Simulation(GYM_ROUTE);
  assert.ok(sim.release('leftFoot'));
  sim.setLimbEnergy('leftFoot', 20);
  const limb = sim.rig.limbs.leftFoot;
  const points = limbMap((id) => sim.rig.limbs[id].end);
  const frame = { body: sim.body, profile: sim.profile, contacts: currentSupports(sim.limbs), fatigue: sim.fatigue };
  const low = evaluateSupport({ ...frame, rig: sim.rig }).limbs.leftFoot;
  const foot = add(limb.root, v(-.41,.53,.40));
  const flag = solveSkeleton(sim.body, sim.abilities, sim.pose, { ...points, leftFoot: foot }, sim.rig, sim.mass, sim.wallPanels);
  const high = evaluateSupport({ ...frame, rig: flag }).limbs.leftFoot;
  assert.equal(length(high.force), 0);
  assert.ok(high.muscle > low.muscle + 20);
  assert.ok(staminaRate('leftFoot', high.ratio, 60, 60) < 0);
  assert.ok(staminaRate('leftFoot', low.ratio, 60, 60) > 0);
});

test('stage 4B — local overload accumulates with hysteresis and peels only the affected contact', () => {
  close(localInstability(6, 1.1, 2), 26);
  close(localInstability(26, .95, 1), 26);
  close(localInstability(26, .85, .5), 11);
  const sim = new Simulation(GYM_ROUTE);
  supportOnly(sim, 'rightFoot');
  sim.setLimbEnergy('rightFoot', 20);
  ticks(sim, 12);
  assert.ok(sim.limbs.rightFoot.contact);
  assert.ok(sim.limbs.rightFoot.instability > 6 && sim.limbs.rightFoot.instability < 90);
  assert.equal(sim.limbs.leftFoot.instability, 0);
  ticks(sim, 90);
  assert.equal(sim.limbs.rightFoot.contact, null);
  assert.equal(sim.lastSupportRelease?.limb, 'rightFoot');
  assert.match(sim.lastSupportRelease!.cause, /overload/);
  ticks(sim, 45);
  assert.equal(sim.bodyState, 'Failed');
});

test('stage 4B — an allowable single-foot stance remains pinned; global imbalance accumulates more slowly in motion', () => {
  const sim = new Simulation(GYM_ROUTE);
  supportOnly(sim, 'rightFoot');
  const old = sim.limbs.rightFoot.contact!.point;
  ticks(sim, 120);
  close(distance(old, sim.limbs.rightFoot.contact!.point), 0);
  close(sim.unstable, 0);
  const strongResidual = { ...sim.support!, normalizedForce: .7 };
  const active = bodyInstability(0, strongResidual, .1, true);
  const still = bodyInstability(0, strongResidual, .1, false);
  assert.ok(still > active && active > 0);
});

test('stage 4B — putting a free foot back on the wall redistributes load and reduces existing strain', () => {
  const sim = new Simulation(GYM_ROUTE);
  const left = sim.limbs.leftFoot.contact!, right = sim.limbs.rightFoot.contact!;
  supportOnly(sim, 'rightFoot');
  sim.setLimbEnergy('rightFoot', 20);
  ticks(sim, 12);
  assert.ok(sim.limbs.rightFoot.instability > 5);
  assert.ok(sim.debugReach('leftFoot', left.point, 'grip'));
  ticks(sim, 31);
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, left.hold.id);
  close(distance(sim.limbs.rightFoot.contact!.point, right.point), 0);
  assert.ok(sim.limbs.rightFoot.loadRatio < .9);
  close(sim.limbs.rightFoot.instability, 0);
});

test('stage 4B — static motion costs acting limb only and maximum foot charge still does not launch', () => {
  const sim = new Simulation(CONTACT_LAB);
  const pins = sim.anchors('leftFoot');
  const command = { ...aim(sim, 'leftFoot', 'T01'), mode: 'ChargedStaticMove' as const };
  assert.ok(sim.execute(command), sim.notice.text);
  ticks(sim, 30);
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'T01');
  assert.ok(['static', 'wideFoot'].includes(sim.actionEnergy.last!.kind));
  assert.ok(sim.actionEnergy.last!.paid.leftFoot > .95);
  close(sim.actionEnergy.last!.paid.rightHand, 0);
  assert.deepEqual(sim.anchors('leftFoot'), pins);
  assert.equal(sim.bodyState, 'Supported');
});

test('stage 4B — fatigue reduces launch and changes the same Crimp catch, with charge and impact billed separately', () => {
  function run(stamina: number) {
    const sim = new Simulation(dynamicLab('crimp')!);
    assert.ok(sim.setAbilityProfile(abilityPreset('right')));
    sim.setLimbEnergy('rightHand', stamina);
    const command = { ...aim(sim, 'rightHand', 'D01'), mode: 'DynamicMove' as const };
    const plan = planDynamic(sim, command);
    assert.ok(sim.execute(command), sim.notice.text);
    const bills: NonNullable<typeof sim.actionEnergy.last>[] = [];
    for (let i = 0; i < 85; i++) {
      sim.step(tick);
      const last = sim.actionEnergy.last;
      if (last && !bills.includes(last)) bills.push(last);
    }
    return { sim, bills, speed: length(plan.launch) };
  }
  const fresh = run(100), tired = run(15);
  assert.ok(fresh.speed > tired.speed * 1.05);
  assert.equal(fresh.sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.equal(tired.sim.limbs.rightHand.contact, null);
  assert.deepEqual(fresh.bills.map(({ kind }) => kind), ['dynamic', 'catch']);
  assert.ok(fresh.bills[0].paid.leftFoot > 0 && fresh.bills[0].paid.rightFoot > 0 && fresh.bills[0].paid.leftHand > 0);
});

test('stage 4B — competition keeps fatigue after landing and rests on real time; practice and session reset restore both', () => {
  const sim = new Simulation(GYM_ROUTE);
  assert.ok(sim.resetSession('CompetitionMode'));
  assert.ok(sim.beginAttempt());
  sim.setLimbEnergy('rightHand', 28, 25);
  supportOnly(sim);
  ticks(sim, 100);
  assert.equal(sim.bodyState, 'Failed');
  assert.equal(sim.session.resting, true);
  const last = sim.limbs.rightHand.stamina;
  const fatigue = sim.limbs.rightHand.accumulatedFatigue;
  const climbTime = sim.time;
  sim.advanceCompetitionTime(6);
  close(sim.time, climbTime);
  close(sim.session.remaining, 294);
  close(sim.session.groundRestSeconds, 6);
  close(sim.limbs.rightHand.stamina, last + 15);
  close(sim.limbs.rightHand.accumulatedFatigue, fatigue - .24);
  assert.ok(sim.resetAttempt());
  close(sim.limbs.rightHand.stamina, last + 15);
  close(sim.limbs.rightHand.instability, 0);
  assert.ok(sim.beginAttempt());
  assert.equal(sim.session.attempts, 2);
  ticks(sim, 20);
  const noRest = sim.limbs.rightHand.stamina;
  sim.advanceCompetitionTime(5);
  close(sim.limbs.rightHand.stamina, noRest);
  sim.advanceCompetitionTime(295);
  assert.equal(sim.session.expired, true);
  assert.equal(sim.canOperate, false);
  assert.ok(sim.resetSession('PracticeMode'));
  sim.setLimbEnergy('rightHand', 30, 15);
  assert.ok(sim.resetAttempt());
  close(sim.limbs.rightHand.stamina, 100);
  close(sim.limbs.rightHand.accumulatedFatigue, 0);
});

test('stage 4B — wall effort and instability reproduce at different render frequencies', () => {
  function run(fps: number) {
    const sim = new Simulation(GYM_ROUTE);
    const clock = new FixedClock();
    supportOnly(sim, 'rightFoot');
    sim.setLimbEnergy('rightFoot', 42);
    for (let i = 0; i < 3 * fps; i++) clock.advance(1 / fps, (seconds) => sim.step(seconds));
    return [sim.time, sim.limbs.rightFoot.stamina, sim.limbs.rightFoot.accumulatedFatigue, sim.limbs.rightFoot.instability, sim.unstable];
  }
  assert.deepEqual(run(30), run(60));
  assert.deepEqual(run(60), run(144));
});

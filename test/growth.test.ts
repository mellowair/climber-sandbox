import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_ABILITIES, DEFAULT_BODY, MASS } from '../src/config.ts';
import { contactPlacement } from '../src/contact-fit.ts';
import { planDynamic } from '../src/dynamic-plan.ts';
import { matchHandSpeed } from '../src/dynamic-match.ts';
import { snapRadii } from '../src/contact-assist.ts';
import { fatigueAccumulation, initialEnergy, spend, staminaRate } from '../src/energy.ts';
import { abilityScale, GROWTH_ATTRIBUTES } from '../src/growth.ts';
import { panelContact } from '../src/holds.ts';
import { add, angleBetween, distance, length, rad, sub, v } from '../src/math.ts';
import { isHand, limbMap, LIMBS } from '../src/model.ts';
import type { Contact, Limb, RouteData } from '../src/model.ts';
import { boundedPose } from '../src/pose.ts';
import { checkPose } from '../src/pose-solver.ts';
import { chainFor, solveSkeleton } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { strengthCapacity } from '../src/support-loads.ts';
import { abilityPreset, readAbility, rigAbilities } from '../src/support-profile.ts';

test('Focus extends the best-contact radius without changing the ordinary snap radius, and legacy ratings load', () => {
  const base = snapRadii(.72, 60, .18, 'DirectMove', 60);
  const focused = snapRadii(.72, 60, .18, 'DirectMove', 150);
  assert.equal(base.radius, focused.radius);
  assert.ok(focused.bestRadius > base.bestRadius && focused.bestRadius < focused.radius);
  const profile = abilityPreset('normal');
  delete profile.body.Focus;
  profile.body.Precision = 105;
  profile.limbs.leftHand.Endurance = 110;
  assert.equal(readAbility(profile, 'Focus'), 105);
  assert.equal(readAbility(profile, 'FatigueResistance', { limb: 'leftHand' }), 82.5);
});
import { trainingLab } from '../src/training-lab.ts';

const dyno = (sim: Simulation) => {
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const contact = panelContact(volume, volume.hold.position, 'rightHand')!;
  assert.ok(sim.execute({ limb: 'rightHand', force: 1, charge: 1, adjust: false, direction: v(0, 1),
    mode: 'DynamicMove', target: { holdId: volume.id, point: contact.point } }), sim.notice.text);
};

test('the twelve upgrade attributes retain a neutral baseline and have continuous gains above 100', () => {
  assert.equal(GROWTH_ATTRIBUTES.length, 12);
  const standard = abilityPreset('normal');
  for (const attribute of GROWTH_ATTRIBUTES) {
    const limb = attribute === 'LegStrength' ? 'rightFoot' : 'rightHand';
    assert.equal(readAbility(standard, attribute, { limb }), 60, attribute);
    assert.equal(abilityScale(60, attribute), 1, attribute);
    assert.ok(abilityScale(200, attribute) > abilityScale(100, attribute), attribute);
    assert.ok(Number.isFinite(abilityScale(Number.MAX_SAFE_INTEGER, attribute)), attribute);
  }
  assert.ok(abilityScale(360, 'FingerStrength') > abilityScale(360, 'GripStrength'));
});

test('traits match the exact action, limb, hold and grip and do not change the other foot', () => {
  const profile = abilityPreset('normal');
  profile.limbs.rightFoot.LegStrength = 220;
  profile.traits = [{ id: 'single-pocket', modifiers: [
    { attribute: 'FingerStrength', add: 200, multiplier: 1.2, limb: 'rightHand', action: 'support', holdType: 'Pocket', gripMode: 'oneFinger' },
  ] }];
  assert.ok(strengthCapacity('rightFoot', profile) > strengthCapacity('leftFoot', profile));
  const context = { limb: 'rightHand', action: 'support', holdType: 'Pocket', gripMode: 'oneFinger' } as const;
  assert.equal(readAbility(profile, 'FingerStrength', context), 312);
  assert.equal(readAbility(profile, 'FingerStrength', { ...context, gripMode: 'twoFinger' }), 60);
  assert.equal(readAbility(profile, 'FingerStrength', { ...context, action: 'dyno' }), 60);
  assert.equal(readAbility(profile, 'GripStrength', context), 60);
});

const vertical = new Simulation(trainingLab('reach-0')!);
const pose = { pelvis: v(0, 1.4, .62), lean: 0, pitch: .1 };
const free = limbMap((id) => {
  const side = id.startsWith('left') ? -1 : 1;
  return add(chainFor(DEFAULT_BODY, DEFAULT_ABILITIES, pose, id).anchor,
    isHand(id) ? v(side * .3, .35) : v(side * .26, -.48));
});
const previous = solveSkeleton(DEFAULT_BODY, DEFAULT_ABILITIES, pose, free, undefined, MASS, vertical.wallPanels);
const flex = rigAbilities(abilityPreset('superFlex'), DEFAULT_ABILITIES);
const poseAt = (limb: Limb, point: ReturnType<typeof v>, abilities = flex) => checkPose({
  current: pose, previous, body: DEFAULT_BODY, abilities, anchors: { leftHand: free.leftHand }, free, goals: { [limb]: point },
  mass: MASS, panels: vertical.wallPanels, volumes: vertical.holdVolumes, bounds: vertical.wall.bounds,
}, pose);

test('a high cross-body step clears the head only with the advanced hip range, keeping the fixed hand and all lengths', () => {
  const goal = v(-.4, 2.075, .36);
  const normal = poseAt('rightFoot', goal, DEFAULT_ABILITIES);
  const superhuman = poseAt('rightFoot', goal);
  assert.equal(normal.goalLimit, 'JOINT_LIMIT');
  assert.ok(superhuman.feasible, superhuman.reason);
  assert.ok(superhuman.rig.limbs.rightFoot.end.y > superhuman.rig.head.y + .05);
  assert.ok(superhuman.boneError < 1e-8);
  assert.ok(superhuman.contactErrors.leftHand! < 1e-8);
  assert.equal(poseAt('rightFoot', v(0, 1.8, .13)).feasible, false);
  assert.equal(poseAt('rightFoot', v(-1.1, 2.5, .36)).goalLimit, 'REACH_LIMIT');
  const intended = { ...pose, lean: rad(38), turn: rad(55) };
  assert.ok(boundedPose(intended, vertical.wall.bounds, flex.Flexibility).turn! > boundedPose(intended, vertical.wall.bounds).turn!);
});

test('wrist and ankle can take distinct signed bends to reach legal compact targets', () => {
  const goals = { rightHand: v(.143, 1.845661949350116, .656722038990716), rightFoot: v(.025, 1.38, .61) } as const;
  for (const [key, goal] of Object.entries(goals)) {
    const id = key as keyof typeof goals;
    const result = poseAt(id, goal);
    const tip = result.rig.limbs[id];
    assert.ok(result.feasible, result.reason);
    assert.ok(Math.abs(tip.terminalAngle) > rad(10));
    assert.ok(Math.abs(angleBetween(sub(tip.wrist, tip.joint), sub(tip.end, tip.wrist)) - Math.abs(tip.terminalAngle)) < 1e-8);
    assert.ok(distance(tip.end, goal) < 1e-8);
    assert.ok(result.boneError < 1e-8);
  }
});

const pocketRoute = (): RouteData => {
  const base = trainingLab('dyno-hang')!;
  return { ...base, holds: base.holds.map((hold) => hold.id !== 'D01' ? hold : {
    ...hold, type: 'Pocket', grip: .8, impactTolerance: 1.8, match: false,
    contactCapacity: { maxHandContacts: 1, maxTotalContacts: 1 },
    contactPatches: { hand: hold.contactPatches!.hand.map((patch) => ({
      ...patch, style: 'pocket', fit: { openingWidth: .024, openingDepth: .027, maxFingers: 1 },
    })), foot: [] },
  }) };
};

test('actual slot size determines engagement from one to four fingers and rejects a wider finger', () => {
  const sim = new Simulation(pocketRoute());
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const pocket = panelContact(volume, volume.hold.position, 'rightHand')!;
  assert.equal(contactPlacement('rightHand', pocket, { ...sim.body, fingerWidthCm: 2.3 }).fit, 0);
  const modes = ['oneFinger', 'twoFinger', 'threeFinger', 'fourFinger'];
  for (const [index, gripMode] of modes.entries()) {
    const fingers = index + 1 as 1 | 2 | 3 | 4;
    const sample: Contact = { ...pocket, fitGeometry: { ...pocket.fitGeometry, openingWidth: .021 * fingers, maxFingers: 4 } };
    const placement = contactPlacement('rightHand', sample, sim.body);
    assert.equal(placement.gripMode, gripMode);
    assert.equal(placement.fingers, fingers);
    assert.ok(placement.fit > 0);
  }
});

test('same 45-degree one-finger Pocket: a standard climber peels and an advanced finger profile settles into a stable hang', () => {
  for (const name of ['normal', 'superFinger'] as const) {
    const sim = new Simulation(pocketRoute());
    assert.ok(sim.setAbilityProfile(abilityPreset(name)));
    const events: string[] = [];
    sim.events.subscribe((event) => events.push(event.type));
    dyno(sim);
    let oneFinger = false;
    for (let i = 0; i < 140; i++) {
      sim.stepPose();
      oneFinger ||= sim.limbs.rightHand.contact?.placement?.gripMode === 'oneFinger';
    }
    assert.ok(oneFinger);
    if (name === 'normal') {
      assert.equal(sim.bodyState, 'Failed');
      assert.ok(events.includes('hand-slip'));
    } else {
      assert.equal(sim.bodyState, 'RelaxedHang');
      assert.equal(sim.supportState, 'Stable');
      assert.deepEqual(LIMBS.filter((id) => sim.limbs[id].contact), ['rightHand']);
      assert.equal(sim.limbs.rightHand.contact!.placement!.fingers, 1);
      assert.ok(sim.support!.limbs.rightHand.gripCapacity > 150);
    }
  }
});

test('Core changes support at matched pins; Coordination advances real MATCH access and Focus extends its input time', () => {
  const core = new Simulation(trainingLab('core-lock')!);
  const pins = core.anchors();
  const initial = core.support!.core;
  assert.ok(core.setAbilityProfile(abilityPreset('superCore')));
  assert.deepEqual(core.anchors(), pins);
  assert.ok(core.support!.core.ratio < initial.ratio / 2);
  assert.equal(core.support!.core.demand, initial.demand);
  const readWindow = (coordination: number, focus: number) => {
    const sim = new Simulation(trainingLab('dyno-match')!);
    const profile = abilityPreset('normal');
    profile.body.Coordination = coordination;
    profile.body.Focus = focus;
    assert.ok(sim.setAbilityProfile(profile));
    const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
    const target = panelContact(volume, volume.hold.position, 'rightHand')!;
    const speed = matchHandSpeed(sim, 'leftHand', target);
    dyno(sim);
    for (let i = 0; i < 60; i++) {
      sim.stepPose();
      const opportunity = sim.dynamic!.matchStatus;
      if (opportunity.available) return { time: opportunity.openedAt!, window: opportunity.duration, speed };
    }
    assert.fail('Expected a reachable dynamic MATCH');
  };
  const normal = readWindow(60, 60);
  const coordinated = readWindow(150, 60);
  const focused = readWindow(60, 150);
  assert.ok(coordinated.speed > normal.speed);
  assert.ok(coordinated.time < readWindow(20, 60).time);
  assert.equal(coordinated.window, normal.window);
  assert.ok(focused.window > normal.window + .04);
  assert.equal(focused.time, normal.time);
  assert.equal(focused.speed, normal.speed);
});

test('superhuman energy curves reduce fatigue or improve recovery without combining limb energy', () => {
  assert.ok(staminaRate('leftHand', 1, 240, 60) > staminaRate('leftHand', 1, 100, 60));
  assert.ok(staminaRate('rightFoot', 0, 60, 240) > staminaRate('rightFoot', 0, 60, 100));
  const normal = initialEnergy(), stronger = initialEnergy();
  assert.equal(spend(normal, 24), spend(stronger, 24, fatigueAccumulation(240)));
  assert.equal(normal.stamina, stronger.stamina);
  assert.ok(stronger.accumulatedFatigue < normal.accumulatedFatigue);
  assert.ok(snapRadii(.9, 130, .2, 'DirectMove').radius > snapRadii(.9, 100, .2, 'DirectMove').radius);
});

test('trained Power increases real launch output with the same target and cannot launch without support', () => {
  const sim = new Simulation(trainingLab('dyno-hang')!);
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const contact = panelContact(volume, volume.hold.position, 'rightHand')!;
  const intent = { limb: 'rightHand', force: 1, charge: 1, adjust: false, direction: v(0, 1),
    mode: 'DynamicMove', target: { holdId: volume.id, point: contact.point } } as const;
  const normal = planDynamic(sim, intent)!;
  const trained = abilityPreset('normal');
  trained.limbs.rightHand.Power = 240;
  assert.ok(sim.setAbilityProfile(trained));
  const higher = planDynamic(sim, intent)!;
  assert.equal(higher.target?.hold.id, normal.target?.hold.id);
  assert.ok(length(higher.launch) > length(normal.launch) + .25);
  assert.ok(sim.execute(intent));
  for (let i = 0; i < 5; i++) sim.stepPose();
  assert.ok(length(sim.dynamic!.stats!.launch) > length(normal.launch));
  assert.ok(sim.reset());
  for (const id of LIMBS) sim.release(id);
  assert.equal(length(planDynamic(sim, intent)!.launch), 0);
});

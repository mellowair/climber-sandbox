import assert from 'node:assert/strict';
import test from 'node:test';
import { ClimbSound } from '../src/climb-sound.ts';
import { POSE_STAGE } from '../src/config.ts';
import { captureProbes } from '../src/dynamic-plan.ts';
import { predictMatch } from '../src/dynamic-match.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { overallStamina } from '../src/gameplay-hud.ts';
import { panelContact } from '../src/holds.ts';
import { distance, length, v } from '../src/math.ts';
import { MATCH_DIAMETER, matchRandom, placeMatch } from '../src/match-layout.ts';
import { limbMap } from '../src/model.ts';
import { Simulation } from '../src/simulation.ts';
import { STRAIN_FEEDBACK, StrainFeedback } from '../src/strain-feedback.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { trainingLab, trainingProfile } from '../src/training-lab.ts';
import type { ClimbEvent } from '../src/climb-events.ts';
import type { Limb, RouteData } from '../src/model.ts';

test('ClimbSound keeps the danger recording below its original speed and clears it on pause', () => {
  const sound = new ClimbSound();
  const param = () => ({ value: 0, setTargetAtTime(value: number) { this.value = value; }, cancelScheduledValues() {} });
  let rate = param(), starts = 0, stops = 0;
  const audio = { currentTime: 0, state: 'running', createGain: () => ({ gain: param(), connect() {}, disconnect() {} }),
    createBufferSource() {
      rate = param();
      return { buffer: null, playbackRate: rate, connect(node: object) { return node; }, disconnect() {},
        start() { starts++; }, stop() { stops++; } };
    } };
  Object.assign(sound, { audio, master: {} });
  const player = sound as unknown as { breath: { buffers: Map<string, number> } };
  player.breath.buffers.set('breathing_idle', 1);
  player.breath.buffers.set('breathing_medium', 2);
  player.breath.buffers.set('breathing_heavy', 3);
  sound.updateBreathing(0, true);
  assert.equal(starts, 1);
  audio.currentTime += .06;
  sound.updateBreathing(1, true, .9);
  assert.equal(starts, 2);
  assert.equal(stops, 1);
  assert.ok(rate.value >= .72 && rate.value <= .82);
  sound.updateBreathing(1, false);
  assert.equal(stops, 2);
  assert.equal(sound.breathingStatus.voices, 0);
});

function setup(lab: string | RouteData) {
  const sim = new Simulation(typeof lab === 'string' ? trainingLab(lab)! : lab);
  const dynamic = sim.dynamic!;
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const point = panelContact(volume, volume.hold.position, 'rightHand')!.point;
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => events.push(event));
  assert.ok(sim.execute({ mode: 'DynamicMove', limb: 'rightHand', direction: v(0, 1), force: 1, charge: 1,
    adjust: false, target: { holdId: 'D01', point } }));
  return { sim, dynamic, events };
}

function checkedStep(sim: Simulation) {
  sim.stepPose();
  const report = sim.checkCurrentPose();
  assert.ok(report.feasible, report.reason ?? undefined);
  assert.ok(report.boneError <= POSE_STAGE.boneTolerance);
  assert.ok(Math.max(0, ...Object.values(report.contactErrors)) <= POSE_STAGE.contactTolerance);
}

test('vertical dyno records an impulse consistent with body mass and the launch velocity', () => {
  const sample = (weightKg: number, charge: number, trained = false) => {
    const sim = new Simulation(dynamicLab('reach')!);
    assert.ok(sim.reset({ weightKg }, abilityPreset(trained ? 'power' : 'normal')));
    const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
    const point = panelContact(volume, volume.hold.position, 'rightHand')!.point;
    assert.ok(sim.execute({ mode: 'DynamicMove', limb: 'rightHand', direction: v(0, 1), charge, force: charge, adjust: false,
      target: { holdId: volume.id, point } }));
    for (let i = 0; i < 8 && !sim.dynamic!.stats!.driveSeconds; i++) checkedStep(sim);
    const reading = sim.dynamic!.diagnostic!;
    assert.equal(volume.panel!.segment.angle, 0);
    assert.ok(length(reading.impulse) > 0);
    assert.ok(Math.abs(length(reading.impulse) - weightKg * length(reading.launch)) < 1e-6);
    assert.ok(reading.supportBefore.some(({ limb }) => limb === 'leftFoot'));
    return length(reading.launch);
  };
  const normal = sample(70, 1);
  assert.ok(sample(60, 1) > normal && sample(90, 1) < normal);
  assert.ok(sample(70, .65) < normal);
  assert.ok(sample(70, 1, true) > normal);
});

test('an accepted endpoint sweep samples a contact interval missed by both outer endpoints', () => {
  const probes = [...captureProbes(v(-.06), v(.06))];
  assert.equal(probes[0].earlier, false);
  assert.ok(Math.abs(probes[0].point.x) > .018);
  assert.ok(Math.abs(probes[1].point.x) > .018);
  assert.ok(probes.some(({ point, earlier }) => earlier && Math.abs(point.x) <= .018));
  assert.equal(probes.length, 6);
});

test('a real Jug catch after unsupported flight earns Perfect using its actual impact reaction', () => {
  const { sim, events } = setup(dynamicLab('reach')!);
  let freeFlight = false;
  for (let i = 0; i < 35 && !events.some(({ type }) => type === 'ContactPerfect'); i++) {
    freeFlight ||= sim.posture.contacts.length === 0 && sim.bodyState === 'Airborne';
    checkedStep(sim);
  }
  assert.ok(freeFlight);
  assert.deepEqual(sim.posture.contacts.map(({ limb, holdId }) => [limb, holdId]), [['rightHand', 'D01']]);
  assert.ok(events.some(({ type, holdId, quality }) => type === 'ContactPerfect' && holdId === 'D01' && quality === 1));
  assert.ok(events.some(({ type, holdId }) => type === 'impact' && holdId === 'D01'));
});

test('steering a free leg in flight changes the foot and body orientation without adding linear impulse', () => {
  const next = (steer: boolean) => {
    const { sim, dynamic } = setup('dyno-match');
    for (let i = 0; i < 24 && sim.posture.contacts.length; i++) checkedStep(sim);
    assert.equal(sim.bodyState, 'Airborne');
    assert.equal(sim.posture.contacts.length, 0);
    if (steer) dynamic.aimAir('rightFoot', v(.65, .24));
    checkedStep(sim);
    return { velocity: dynamic.velocity, foot: sim.rig.limbs.rightFoot.end, turn: sim.pose.turn ?? 0 };
  };
  const passive = next(false), controlled = next(true);
  assert.deepEqual(controlled.velocity, passive.velocity);
  assert.ok(distance(controlled.foot, passive.foot) > .01);
  assert.ok(controlled.turn > passive.turn);
});

test('a wide hold is no MATCH when the forecast cannot bring the second hand into reach', () => {
  const { sim } = setup('dyno-match');
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const target = panelContact(volume, volume.hold.position, 'rightHand')!;
  const prediction = predictMatch(sim, 'rightHand', 'leftHand', target, v(0, -6, 0), .20, false);
  assert.equal(prediction.candidate, undefined);
  assert.match(prediction.reason, /暂无可达/);
});

test('an unconfirmed marked goal is never replaced by a different hold during the sweep', () => {
  const sim = new Simulation(dynamicLab('reach')!);
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const point = panelContact(volume, volume.hold.position, 'rightHand')!.point;
  assert.ok(sim.execute({ mode: 'DynamicMove', limb: 'rightHand', direction: v(0, 1), force: 1, charge: 1, adjust: false,
    target: { holdId: 'unreachable-mark', point } }));
  for (let i = 0; i < 50 && sim.dynamic!.busy; i++) checkedStep(sim);
  assert.notEqual(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.equal(sim.dynamic!.diagnostic?.primaryCatch, undefined);
});

test('MATCH layout is reproducible by seed and fits landscape safe areas, controls and target exclusions', () => {
  for (const [width, height] of [[667, 375], [844, 390], [932, 430]]) {
    const area = { left: 54, top: 20, right: width - 54, bottom: height - 23 };
    const exclusions = [{ left: 54, top: height - 135, right: 190, bottom: height - 23 },
      { left: width - 238, top: height - 172, right: width - 54, bottom: height - 23 },
      { left: width - 222, top: 20, right: width - 54, bottom: 75 },
      { left: width / 2 - 100, top: 70, right: width / 2 + 100, bottom: height - 75 }];
    const pick = (seed: number) => placeMatch(area, exclusions, matchRandom(seed));
    const positions = Array.from({ length: 14 }, (_, index) => pick(625 + index));
    assert.deepEqual(pick(625), positions[0]);
    assert.ok(new Set(positions.map((position) => JSON.stringify(position))).size > 3);
    const radius = MATCH_DIAMETER / 2;
    for (const position of positions) {
      assert.ok(position);
      const { x, y } = position;
      assert.ok(x - radius > area.left && x + radius < area.right && y - radius > area.top && y + radius < area.bottom);
      assert.ok(exclusions.every((e) => x + radius < e.left || x - radius > e.right || y + radius < e.top || y - radius > e.bottom));
    }
    assert.equal(placeMatch(area, [area], matchRandom(5)), undefined);
  }
});

test('overall stamina weights hand depletion more than foot depletion and never spends energy', () => {
  const full = limbMap(() => ({ stamina: 100, maxStamina: 100 }));
  const hand = { ...full, leftHand: { stamina: 20, maxStamina: 80 } };
  const foot = { ...full, leftFoot: { stamina: 20, maxStamina: 80 } };
  const { sim } = setup('dyno-match');
  assert.deepEqual(overallStamina(hand), { value: 72, maximum: 93 });
  assert.deepEqual(overallStamina(foot), { value: 88, maximum: 97 });
  const before = sim.energyConsumed;
  for (let i = 0; i < 200; i++) overallStamina(sim.limbs);
  assert.equal(sim.energyConsumed, before);
});

test('stopping input clears the offered match, and retry archives diagnostics without reviving it', () => {
  const { sim, dynamic } = setup('dyno-match');
  for (let i = 0; i < 50 && !dynamic.matchStatus.available; i++) checkedStep(sim);
  assert.equal(dynamic.matchStatus.available, true);
  assert.ok(dynamic.queueMatch());
  sim.paused = true;
  sim.ceaseRouteInput();
  assert.equal(dynamic.matchStatus.pending, false);
  assert.equal(dynamic.queueMatch(), false);
  assert.ok(sim.resetAttempt());
  assert.equal(dynamic.matchStatus.visible, false);
  assert.equal(dynamic.stats, null);
  assert.ok(dynamic.previousDynos.at(-1)!.staminaSpent.leftFoot > 0);
});

test('45 degree Dyno keeps measured tangential speed and reaches a lower-load, pinned hang', () => {
  const { sim, dynamic } = setup('dyno-hang');
  assert.equal(sim.wallPanels.find(({ segment }) => segment.id === 'vertical')?.segment.angle, 45);
  const states = new Set<string>();
  let initialLoad = 0;
  for (let i = 0; i < 100; i++) {
    checkedStep(sim);
    states.add(sim.bodyState);
    if (!initialLoad && dynamic.swingStatus.capture) initialLoad = sim.support!.core.ratio;
  }
  const reading = dynamic.swingStatus.capture!;
  assert.ok(length(reading.before) > .7 && length(reading.after) > .3 && length(reading.after) <= length(reading.before));
  assert.ok(Math.abs(reading.angularAfter) > .01);
  assert.ok(length(reading.endpointVelocity) > 0 && reading.impact > 0 && reading.capacity > 0);
  assert.deepEqual(reading.supports, ['rightHand']);
  assert.ok(states.has('Swinging') && states.has('RelaxedHang'));
  assert.ok((dynamic.swingStatus.loadDelta ?? 0) < -.05 && sim.support!.core.ratio < initialLoad);
  assert.ok(distance(sim.rig.limbs.rightHand.end, reading.point) <= POSE_STAGE.contactTolerance);
  sim.setCharge({ limb: 'leftHand', direction: v(0, 1), amount: .5 });
  checkedStep(sim);
  assert.notEqual(sim.bodyState, 'RelaxedHang');
});

test('a reachable foot can be planted after a real swing and keeps the captured hand pinned', () => {
  const route = trainingLab('dyno-hang')!;
  const foot = { ...route.holds.find(({ id }) => id === 'F02')!, id: 'recovery', position: v(.30, .97, .60) };
  const { sim } = setup({ ...route, holds: [...route.holds, foot] });
  let swung = false;
  for (let i = 0; i < 95; i++) {
    checkedStep(sim);
    swung ||= sim.bodyState === 'Swinging';
  }
  assert.ok(swung);
  const hand = sim.limbs.rightHand.contact;
  assert.equal(hand?.hold.id, 'D01');
  assert.equal(sim.limbs.rightFoot.contact, null);
  const volume = sim.holdVolumes.find(({ id }) => id === foot.id)!;
  const contact = panelContact(volume, foot.position, 'rightFoot')!;
  assert.ok(sim.debugReach('rightFoot', contact.point, 'grip'), sim.notice.text);
  for (let i = 0; i < 55 && sim.actionBusy; i++) checkedStep(sim);
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, foot.id);
  assert.deepEqual(sim.limbs.rightHand.contact?.point, hand.point);
});

test('one airborne MATCH press adds a separate legal contact and retains post-match inertia', () => {
  const { sim, dynamic, events } = setup('dyno-match');
  assert.equal(dynamic.matchStatus.presentation, 'idle');
  let pressed = false;
  let moved = false;
  for (let i = 0; i < 85; i++) {
    checkedStep(sim);
    if (!pressed && dynamic.matchStatus.available && ['Airborne', 'Falling'].includes(sim.bodyState)) {
      assert.ok(dynamic.queueMatch());
      assert.equal(dynamic.matchStatus.pending, true);
      assert.equal(dynamic.matchStatus.visible, false);
      assert.equal(dynamic.queueMatch(), false);
      pressed = true;
    }
    moved ||= dynamic.matchStatus.presentation === 'moving';
  }
  assert.ok(pressed);
  const hands = ['leftHand', 'rightHand'] as const;
  const [left, right] = hands.map((hand) => sim.limbs[hand].contact!);
  assert.equal(left.hold.id, 'D01');
  assert.equal(right.hold.id, 'D01');
  assert.ok(distance(left.point, right.point) > .045);
  assert.ok(hands.every((hand) => sim.support!.limbs[hand].gripCapacity > 0));
  const capture = dynamic.swingStatus.capture!;
  assert.equal(capture.limb, 'leftHand');
  assert.ok(length(capture.after) > .1);
  assert.equal(events.filter(({ type }) => type === 'burst').length, 1);
  assert.equal(events.filter(({ type }) => type === 'HandMatch').length, 1);
  assert.equal(events.some(({ type }) => type === 'HandSwap'), false);
  assert.equal(dynamic.matchStatus.available, false);
  assert.equal(dynamic.matchStatus.pending, false);
  assert.ok(moved);
  assert.equal(dynamic.matchStatus.presentation, 'success');
});

test('no MATCH is offered without a viable target', () => {
  const sim = new Simulation(trainingLab('dyno-match')!);
  const dynamic = sim.dynamic!;
  assert.ok(sim.execute({ mode: 'DynamicMove', limb: 'rightHand', direction: v(0, -1), force: 1, charge: 1, adjust: false }));
  assert.equal(dynamic.matchStatus.available, false);
  assert.equal(dynamic.matchStatus.candidate, undefined);
  assert.equal(dynamic.queueMatch(), false);
  for (let i = 0; i < 105; i++) checkedStep(sim);
  assert.equal(dynamic.matchStatus.visible, false);
  assert.equal(dynamic.matchStatus.presentation, 'idle');
});

test('a primary catch retains the same MATCH opportunity for a short swing', () => {
  const { sim, dynamic } = setup('dyno-match');
  let opened: number | undefined;
  for (let i = 0; i < 60 && sim.limbs.rightHand.contact?.hold.id !== 'D01'; i++) checkedStep(sim);
  const primary = sim.limbs.rightHand.contact;
  assert.equal(primary?.hold.id, 'D01');
  opened = dynamic.matchStatus.openedAt;
  assert.ok(opened !== undefined && dynamic.matchStatus.remaining > .30);
  for (let i = 0; i < 5; i++) checkedStep(sim);
  assert.ok(dynamic.matchStatus.available);
  assert.ok(dynamic.queueMatch());
  assert.equal(dynamic.matchStatus.openedAt, opened);
  for (let i = 0; i < 25; i++) checkedStep(sim);
  assert.equal(sim.limbs.rightHand.contact, primary);
});

test('single-hand targets, cancelled requests and timeouts preserve the primary catch', () => {
  for (const mode of ['single', 'cancel', 'timeout'] as const) {
    const { sim, dynamic, events } = setup(mode === 'single' ? 'dyno-single' : 'dyno-match');
    let offered = false;
    for (let i = 0; i < 95; i++) {
      checkedStep(sim);
      if (!offered && dynamic.matchStatus.available) {
        offered = true;
        if (mode === 'cancel') {
          assert.ok(dynamic.queueMatch());
          dynamic.cancelMatch();
        }
      }
    }
    assert.equal(offered, mode !== 'single');
    assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
    assert.notEqual(sim.limbs.leftHand.contact?.hold.id, 'D01');
    assert.equal(events.some(({ type }) => type === 'HandMatch' || type === 'HandSwap'), false);
    assert.equal(dynamic.matchStatus.remaining, 0);
    assert.equal(dynamic.matchStatus.pending, false);
    assert.equal(events.some(({ type }) => type === 'land'), false);
  }
});

test('recovery reduces actual load and smoothly clears visual and breathing feedback', () => {
  const sim = new Simulation(trainingLab('core-lock')!);
  const strain = new StrainFeedback();
  assert.ok(sim.setAbilityProfile(trainingProfile('core-lock')!));
  const initialPins = sim.anchors();
  for (let i = 0; i < 45; i++) {
    checkedStep(sim);
    strain.step(sim, 1 / 30, true);
  }
  const high = { vignette: strain.vignette, breath: strain.breath };
  assert.ok(strain.core > STRAIN_FEEDBACK.coreMedium && high.vignette > .17 && high.breath > .25);
  assert.ok(high.vignette <= STRAIN_FEEDBACK.maxVignette);
  const profile = abilityPreset('core');
  assert.ok(sim.setAbilityProfile(profile));
  checkedStep(sim);
  strain.step(sim, 1 / 30, true);
  assert.ok(strain.vignette > high.vignette / 2);
  for (let i = 0; i < 90; i++) {
    checkedStep(sim);
    strain.step(sim, 1 / 30, true);
  }
  assert.ok(strain.vignette < high.vignette * .01 && strain.breath < high.breath);
  for (const limb of Object.keys(initialPins) as Limb[]) {
    assert.ok(distance(sim.anchors()[limb]!, initialPins[limb]!) <= POSE_STAGE.contactTolerance);
  }
});

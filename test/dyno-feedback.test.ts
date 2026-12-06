import assert from 'node:assert/strict';
import test from 'node:test';
import { ClimbSound } from '../src/climb-sound.ts';
import { POSE_STAGE } from '../src/config.ts';
import { panelContact } from '../src/holds.ts';
import { distance, length, v } from '../src/math.ts';
import { Simulation } from '../src/simulation.ts';
import { STRAIN_FEEDBACK, StrainFeedback } from '../src/strain-feedback.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { trainingLab, trainingProfile } from '../src/training-lab.ts';
import type { ClimbEvent } from '../src/climb-events.ts';
import type { Limb, RouteData } from '../src/model.ts';

test('breathing eases through medium, caps heavy below recording speed and resets on pause', () => {
  const sound = new ClimbSound();
  const param = () => ({ value: 0, setTargetAtTime(value: number) { this.value = value; }, cancelScheduledValues() {} });
  const nodes = new Map<number, { gain: ReturnType<typeof param>; rate: ReturnType<typeof param> }>();
  let stops = 0;
  const audio = { currentTime: 0, state: 'running', createGain: () => ({ gain: param(), connect() {} }),
    createBufferSource() {
      let gain: ReturnType<typeof param>;
      return { buffer: 0, playbackRate: param(),
        connect(node: { gain: ReturnType<typeof param>; connect(): void }) { gain = node.gain; return node; },
        start() { nodes.set(this.buffer, { gain, rate: this.playbackRate }); },
        stop() { stops++; } };
    } };
  const samples = [1, undefined, 3];
  Object.assign(sound, { audio, breathSamples: samples, master: {} });
  const step = (seconds: number, level: number) => {
    for (let i = 0; i < seconds * 20; i++) {
      audio.currentTime += .05;
      sound.updateBreathing(level, true);
    }
  };
  step(.5, 1);
  const heavy = nodes.get(3)!;
  assert.equal(heavy.gain.value, 0);
  samples[1] = 2;
  step(.2, 1);
  assert.equal(nodes.get(3), heavy);
  assert.ok(nodes.get(2)!.gain.value > nodes.get(1)!.gain.value);
  assert.equal(heavy.gain.value, 0);
  step(.7, 1);
  assert.ok(heavy.gain.value > 0 && heavy.gain.value < nodes.get(2)!.gain.value);
  step(4, 1);
  assert.ok(heavy.rate.value > .81 && heavy.rate.value <= .82);
  step(1.5, 0);
  assert.equal(heavy.gain.value, 0);
  assert.ok(nodes.get(1)!.gain.value > 0);
  sound.updateBreathing(1, false);
  assert.equal(stops, 3);
  step(.1, 1);
  assert.equal(nodes.get(3)!.gain.value, 0);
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
  assert.equal(dynamic.matchStatus.presentation, 'open');
  let pressed = false;
  let moved = false;
  for (let i = 0; i < 85; i++) {
    checkedStep(sim);
    if (!pressed && dynamic.matchStatus.available && ['Airborne', 'Falling'].includes(sim.bodyState)) {
      assert.ok(dynamic.queueMatch());
      assert.equal(dynamic.matchStatus.presentation, 'queued');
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

test('MATCH can be queued at release with no target and retries remain locked to one request', () => {
  const sim = new Simulation(trainingLab('dyno-match')!);
  const dynamic = sim.dynamic!;
  assert.ok(sim.execute({ mode: 'DynamicMove', limb: 'rightHand', direction: v(0, -1), force: 1, charge: 1, adjust: false }));
  assert.equal(dynamic.matchStatus.available, true);
  assert.equal(dynamic.matchStatus.candidate, undefined);
  assert.ok(dynamic.queueMatch());
  assert.equal(dynamic.matchStatus.visible, true);
  assert.equal(dynamic.queueMatch(), false);
  for (let i = 0; i < 105; i++) checkedStep(sim);
  assert.equal(dynamic.matchStatus.visible, false);
  assert.equal(dynamic.matchStatus.presentation, 'expired');
});

test('a primary catch opens a fresh MATCH window and accepts input after the old timeout', () => {
  const { sim, dynamic } = setup('dyno-match');
  assert.ok(dynamic.matchStatus.available);
  for (let i = 0; i < 60 && sim.limbs.rightHand.contact?.hold.id !== 'D01'; i++) checkedStep(sim);
  const primary = sim.limbs.rightHand.contact;
  assert.equal(primary?.hold.id, 'D01');
  assert.ok(dynamic.matchStatus.remaining >= .8 && dynamic.matchStatus.remaining <= 1);
  for (let i = 0; i < 19; i++) checkedStep(sim);
  assert.ok(dynamic.matchStatus.available);
  assert.ok(dynamic.queueMatch());
  for (let i = 0; i < 25; i++) checkedStep(sim);
  assert.equal(sim.limbs.rightHand.contact, primary);
});

test('single-hand target and cancelled air MATCH preserve the primary catch', () => {
  for (const mode of ['single', 'cancel'] as const) {
    const { sim, dynamic, events } = setup(mode === 'single' ? 'dyno-single' : 'dyno-match');
    let pressed = false;
    for (let i = 0; i < 95; i++) {
      checkedStep(sim);
      if (!pressed && dynamic.matchStatus.available) {
        assert.ok(dynamic.queueMatch());
        pressed = true;
        if (mode === 'cancel') dynamic.cancelMatch();
      }
    }
    assert.ok(pressed);
    assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
    assert.notEqual(sim.limbs.leftHand.contact?.hold.id, 'D01');
    assert.equal(events.some(({ type }) => type === 'HandMatch' || type === 'HandSwap'), false);
    assert.equal(dynamic.matchStatus.remaining, 0);
    assert.equal(dynamic.matchStatus.pending, false);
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

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContactFeedback, contactQualityGrade, contactFeedbackLabel, contactTechnique } from '../src/contact-feedback.ts';
import { ClimbEvents } from '../src/climb-events.ts';
import type { ClimbEvent } from '../src/climb-events.ts';
import { CONTACT_LAB } from '../src/contact-lab.ts';
import { contactCapacity, contactPriority } from '../src/contact-management.ts';
import { snapContact } from '../src/contact-assist.ts';
import { inspectContactSpace } from '../src/contact-space.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { trainingLab } from '../src/training-lab.ts';
import { panelContact, positionInContactRegion, wallPoint } from '../src/holds.ts';
import { add, distance, length, scale, unit, v } from '../src/math.ts';
import type { Vec3 } from '../src/math.ts';
import type { Contact, Hold, Limb } from '../src/model.ts';
import { holdVolume } from '../src/route-geometry.ts';
import { Simulation } from '../src/simulation.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';

function ticks(sim: Simulation, frames: number) { for (let i = 0; i < frames; i++) sim.stepPose(); }
function sample(sim: Simulation, id: Limb, hold: string, x = 0, y = 0): Contact {
  const volume = sim.holdVolumes.find(({ id }) => id === hold)!;
  const result = panelContact(volume, wallPoint(volume.hold, v(x, y)), id);
  assert.ok(result, 'fixture point is in an actual contact patch');
  return result;
}
function reach(sim: Simulation, id: Limb, point: Vec3) {
  assert.ok(sim.debugReach(id, point, 'grip'), sim.notice.text);
  for (let i = 0; sim.actionBusy && i < 45; i++) sim.stepPose();
  assert.equal(sim.lastReach, 'attached', sim.notice.text);
  assert.ok(distance(sim.limbs[id].contact!.point, point) < 1e-6);
}
function watch(sim: Simulation) {
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => events.push(event));
  return events;
}
function approach(sim: Simulation, id: Limb, contact: Contact) {
  assert.ok(sim.beginStatic(id));
  const panel = sim.wallPanels.find(({ segment }) => segment.id === contact.hold.wallRegion)!;
  const target = panel.local(contact.point);
  for (let i = 0; i < 90; i++) {
    const currentPanel = sim.inputPanel(id)!;
    const local = currentPanel.local(sim.rig.limbs[id].end);
    const movement = v(target.x - local.x, panel.start + target.y - currentPanel.start - local.y);
    if (sim.staticPreview()?.possibleContact?.hold.id === contact.hold.id && length(movement) < .011) return;
    sim.aimStatic(scale(unit(movement), Math.max(.20, Math.min(1, length(movement) * 7))));
    sim.stepPose();
  }
  assert.fail('Static reach did not arrive at the intended rock');
}
function override(id: string, patch: Partial<Hold>) {
  return new Simulation({ ...CONTACT_LAB, holds: CONTACT_LAB.holds.map((hold) => hold.id === id ? { ...hold, ...patch } : hold) });
}
const handPatch = [{ center: v(), radius: { x: .145, y: .058 }, style: 'jug' as const }];
const footPatch = [{ center: v(), radius: { x: .145, y: .058 }, style: 'toe' as const }];

test('training Jug, Sloper and independent grip regions support full hand matches', () => {
  for (const [holdId, offset] of [['M01', .055], ['M02', .069], ['M05', .059]] as const) {
    const sim = new Simulation(trainingLab('match')!);
    reach(sim, 'leftHand', sample(sim, 'leftHand', holdId, -offset).point);
    const first = sim.limbs.leftHand.contact!;
    const events = watch(sim);
    reach(sim, 'rightHand', sample(sim, 'rightHand', holdId, offset).point);
    assert.equal(sim.limbs.leftHand.contact, first);
    assert.equal(sim.limbs.rightHand.contact!.placement?.fingers, undefined);
    assert.ok(distance(first.point, sim.limbs.rightHand.contact!.point) > .08);
    assert.ok(sim.support!.limbs.leftHand.gripCapacity > 0 && sim.support!.limbs.rightHand.gripCapacity > 0);
    assert.equal(events.filter(({ type }) => type === 'HandMatch').length, 1);
    assert.ok(!events.some(({ type }) => type === 'HandSwap'));
  }
});

test('the narrow edge permits partial matching and stronger fingers improve measured capacity', () => {
  const capacity = (strength: 'normal' | 'grip') => {
    const sim = new Simulation(trainingLab('match')!);
    assert.ok(sim.setAbilityProfile(abilityPreset(strength)));
    reach(sim, 'leftHand', sample(sim, 'leftHand', 'M03', -.039).point);
    const rock = sim.holdVolumes.find(({ id }) => id === 'M03')!;
    const space = inspectContactSpace(rock, 'rightHand', sim.body, sim.rig.limbs.rightHand.wrist, sim.occupiedContacts('M03'));
    assert.equal(space.matches, 0);
    assert.ok(space.partialMatches > 0);
    const first = sim.limbs.leftHand.contact;
    const events = watch(sim);
    reach(sim, 'rightHand', sample(sim, 'rightHand', 'M03', .039).point);
    const next = sim.limbs.rightHand.contact!.placement!;
    assert.equal(events.filter(({ type }) => type === 'HandMatch').length, 1);
    assert.equal(sim.limbs.leftHand.contact, first);
    assert.ok(next.fingers! >= 1 && next.engagement! < 1);
    return sim.support!.limbs.rightHand.gripCapacity;
  };
  const normal = capacity('normal');
  assert.ok(normal > 0 && capacity('grip') > 2 * normal);
});

test('a single-hand Crimp swaps an occupied slot, and never swaps for capacity alone', () => {
  const sim = new Simulation(trainingLab('match')!);
  const left = sample(sim, 'leftHand', 'M04');
  reach(sim, 'leftHand', left.point);
  const events = watch(sim);
  const rock = sim.holdVolumes.find(({ id }) => id === 'M04')!;
  assert.equal(sim.contactDecision('rightHand', sample(sim, 'rightHand', 'M04'), true).kind, 'swap');
  reach(sim, 'rightHand', sample(sim, 'rightHand', 'M04').point);
  assert.deepEqual(sim.occupiedContacts(rock.id).map(({ limb }) => limb), ['rightHand']);
  assert.equal(events.filter(({ type }) => type === 'HandSwap').length, 1);

  const single = override('T02', { contactCapacity: { allowMatch: false, maxHandContacts: 1 } });
  reach(single, 'leftHand', sample(single, 'leftHand', 'T02', -.065).point);
  assert.deepEqual(single.contactDecision('rightHand', sample(single, 'rightHand', 'T02', .065), true),
    { kind: 'blocked', reason: 'capacity' });
  assert.deepEqual(single.occupiedContacts('T02').map(({ limb }) => limb), ['leftHand']);
});

test('static assist ranks a nearby legal match above the occupied perfect grip or an alternate rock', () => {
  const sim = new Simulation(trainingLab('match')!);
  const best = sample(sim, 'leftHand', 'M01');
  reach(sim, 'leftHand', best.point);
  const manual = sample(sim, 'rightHand', 'M01');
  const priority = (contact: Contact) => contactPriority(sim.contactDecision('rightHand', contact, true), contact);
  assert.equal(priority(manual), 2);
  const read = snapContact({ mode: 'DirectMove', limb: 'rightHand', origin: manual.point, direction: v(1), speed: 0,
    control: 60, stability: 1, volumes: sim.holdVolumes, manual, occupied: () => true, priority,
    accepts: (candidate) => priority(candidate) < 3 });
  assert.equal(read.candidate?.hold.id, 'M01');
  assert.equal(priority(read.candidate!), 0);
  assert.ok(read.candidate!.point.x > manual.point.x);
  assert.equal(read.candidate!.quality, 1, 'the neighboring position is inside the same broad optimal area');
  assert.ok(distance(read.candidate!.point, manual.point) <= read.radius);
});

test('vertical small foot pad separates the identification envelope from the unchanged supporting footprint', () => {
  const sim = new Simulation(trainingLab('vertical')!);
  const base = sim.holdVolumes.find(({ id }) => id === 'T07')!;
  assert.equal(base.panel?.segment.angle, 0);
  const hold: Hold = { ...base.hold, contactPatches: { hand: [], foot: [{ center: v(), radius: v(.028, .018), style: 'toe' }] } };
  const rock = holdVolume(hold, base.panel);
  const target = panelContact(rock, hold.position, 'rightFoot')!;
  const origin = add(target.point, add(scale(base.panel!.right, .064), scale(base.panel!.normal, .082)));
  const request = { mode: 'DirectMove' as const, limb: 'rightFoot' as const, origin, direction: scale(base.panel!.right, -1), speed: .33,
    control: 60, stability: 1, volumes: [rock], manual: null, accepts: (candidate: Contact) => positionInContactRegion(candidate, candidate.surfaceLocal!) };
  const ordinary = snapContact(request);
  assert.equal(ordinary.candidate?.hold.id, 'T07');
  assert.ok(ordinary.lateralCorrection < .044 && Math.abs(ordinary.depthCorrection - .082) < 1e-8);
  assert.ok(ordinary.identificationRadius > ordinary.candidate!.region!.radius.x);
  assert.deepEqual(ordinary.candidate!.region!.radius, v(.028, .018));
  assert.equal(snapContact({ ...request, accepts: () => false }).candidate, null);
  const precision = holdVolume({ ...hold, assist: { precision: true } }, base.panel);
  assert.equal(snapContact({ ...request, volumes: [precision] }).candidate, null);
});

test('static recognition tries the optimal point, then legal alternatives if the closest sample cannot be reached', () => {
  const sim = override('T02', { contactPatches: { foot: [], hand: [{ ...handPatch[0],
    optimal: [{ center: v(.04), radius: v(.006, .012) }],
    falloff: { distance: .025, scale: .58, exponent: 2, minimum: .70 } }] } });
  const rock = sim.holdVolumes.find(({ id }) => id === 'T02')!;
  const manual = sample(sim, 'rightHand', 'T02', .02);
  const request = { mode: 'DirectMove' as const, limb: 'rightHand' as const, origin: manual.point, direction: v(1), speed: 0,
    control: 60, stability: 1, volumes: [rock], manual, accepts: (_: Contact) => true };
  const best = snapContact(request);
  assert.equal(best.kind, 'best');
  assert.equal(best.after, 1);
  const ordinary = snapContact({ ...request, accepts: (candidate) => candidate.surfaceLocal!.x < .026 });
  assert.equal(ordinary.after, manual.quality);
  assert.equal(ordinary.candidateOptions[0].stage, 'path');
  const changed = snapContact({ ...request, direction: v(-1), accepts: (candidate) => candidate.surfaceLocal!.x < .018 });
  assert.equal(changed.candidate?.hold.id, 'T02');
  assert.ok(changed.candidate!.quality < .90);
});

test('a one-foot rock swaps only on release and hands never leave their original pins', () => {
  const sim = new Simulation(CONTACT_LAB);
  const events = watch(sim);
  const left = sample(sim, 'leftFoot', 'T01');
  reach(sim, 'leftFoot', left.point);
  const anchors = sim.anchors();
  let exchange: { center: Vec3; end: Vec3 } | undefined;
  sim.events.subscribe(({ type, limb, otherLimb, point }) => {
    if (type !== 'FootSwap') return;
    assert.equal(limb, 'rightFoot');
    assert.equal(otherLimb, 'leftFoot');
    assert.deepEqual(sim.occupiedContacts('T01').map((record) => record.limb), ['rightFoot']);
    assert.equal(sim.limbs.leftFoot.phase, 'Free');
    assert.equal(length(sim.support!.forces.leftFoot), 0);
    assert.ok(distance(sim.rig.limbs.rightFoot.end, point) < 1e-6);
    exchange = { center: sim.rig.centerOfMass, end: sim.rig.limbs.leftFoot.end };
  });
  approach(sim, 'rightFoot', sample(sim, 'rightFoot', 'T01', .006));
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'T01');
  assert.equal(sim.limbs.rightFoot.contact, null);
  assert.ok(!events.some(({ type }) => type === 'FootSwap'));
  sim.endStatic(false);
  assert.deepEqual(sim.limbs.leftFoot.contact?.point, left.point);
  assert.ok(!events.some(({ type }) => type === 'FootSwap'));
  approach(sim, 'rightFoot', sample(sim, 'rightFoot', 'T01', .006));
  const before = sim.rig.centerOfMass;
  sim.endStatic();
  for (let i = 0; i < 16 && !exchange; i++) sim.stepPose();
  assert.ok(exchange);
  assert.equal(events.filter(({ type }) => type === 'FootSwap').length, 1);
  assert.ok(distance(exchange.center, before) > .002);
  const awarded = events.find(({ type, limb }) => (type === 'ContactPerfect' || type === 'ContactGood') && limb === 'rightFoot');
  assert.ok(awarded);
  assert.deepEqual(awarded.point, sim.limbs.rightFoot.contact?.point);
  assert.ok(distance(awarded.point, left.point) > .002, 'the foot stays at the actual attempted placement');
  const near = exchange.end;
  ticks(sim, 5);
  assert.ok(distance(near, left.point) >= .048);
  assert.ok(distance(sim.rig.limbs.leftFoot.end, near) > .006);
  assert.ok(sim.checkCurrentPose().feasible);
  assert.deepEqual(sim.anchors().leftHand, anchors.leftHand);
  assert.deepEqual(sim.anchors().rightHand, anchors.rightHand);
});

test('two feet can match a generous patch while keeping distinct world contacts', () => {
  const sim = override('T01', {
    match: true, size: { x: .17, y: .075 }, effective: { x: .17, y: .075 },
    contactPatches: { hand: [], foot: footPatch }, contactCapacity: { maxFootContacts: 2, maxTotalContacts: 2, allowSwap: false },
  });
  const events = watch(sim);
  const left = sample(sim, 'leftFoot', 'T01', -.066);
  const right = sample(sim, 'rightFoot', 'T01', .066);
  reach(sim, 'leftFoot', left.point);
  reach(sim, 'rightFoot', right.point);
  assert.deepEqual(sim.occupiedContacts('T01').map(({ limb, mode }) => [limb, mode]), [['leftFoot', 'toe'], ['rightFoot', 'toe']]);
  assert.deepEqual(sim.limbs.leftFoot.contact?.point, left.point);
  assert.deepEqual(sim.limbs.rightFoot.contact?.point, right.point);
  assert.equal(events.filter(({ type }) => type === 'FootMatch').length, 1);
  assert.equal(sim.contactDecision('rightFoot', sample(sim, 'rightFoot', 'T01', -.066), true).kind, 'blocked');
});

test('the configured small Jug swaps hands while the two-anchor Jug permits a match', () => {
  const small = override('T02', { match: false, size: { x: .085, y: .07 }, contactCapacity: { maxHandContacts: 1 } });
  const handEvents = watch(small);
  reach(small, 'leftHand', sample(small, 'leftHand', 'T02').point);
  approach(small, 'rightHand', sample(small, 'rightHand', 'T02'));
  small.endStatic();
  ticks(small, 13);
  assert.equal(small.limbs.rightHand.contact?.hold.id, 'T02');
  assert.equal(small.limbs.leftHand.contact, null);
  assert.equal(handEvents.filter(({ type }) => type === 'HandSwap').length, 1);
  const large = new Simulation(CONTACT_LAB);
  const matchEvents = watch(large);
  const left = sample(large, 'leftHand', 'T02', -.065);
  const right = sample(large, 'rightHand', 'T02', .065);
  reach(large, 'leftHand', left.point);
  reach(large, 'rightHand', right.point);
  assert.equal(matchEvents.filter(({ type }) => type === 'HandMatch').length, 1);
  assert.deepEqual(large.occupiedContacts('T02').map((entry) => entry.contact.point), [left.point, right.point]);
  assert.equal(large.contactDecision('leftHand', sample(large, 'leftHand', 'T02', .065)).kind, 'blocked');
});

test('a large rock with a narrow effective patch prevents overlapping hands and preserves its occupant', () => {
  const sim = override('T02', {
    size: { x: .28, y: .096 }, effective: { x: .28, y: .096 },
    contactPatches: { hand: [{ ...handPatch[0], radius: { x: .025, y: .035 } }], foot: [] },
    contactCapacity: { maxHandContacts: 2, maxTotalContacts: 2, allowMatch: true, allowSwap: false },
  });
  const events = watch(sim);
  const left = sample(sim, 'leftHand', 'T02', -.014);
  reach(sim, 'leftHand', left.point);
  const right = sample(sim, 'rightHand', 'T02', .014);
  assert.equal(contactCapacity(right.hold).maxHandContacts, 2);
  assert.equal(sim.debugReach('rightHand', right.point, 'grip'), false);
  assert.match(sim.notice.text, /占用/);
  assert.deepEqual(sim.limbs.leftHand.contact?.point, left.point);
  assert.ok(!events.some(({ type }) => type === 'HandSwap' || type === 'HandMatch'));
});

test('a hand and foot can share a Volume with separate regions; a mixed conflict will not swap', () => {
  const hold = { ...CONTACT_LAB.holds.find(({ id }) => id === 'T02')!, id: 'MIX', type: 'Volume' as const, position: v(0, .12, .095),
    feet: true, contactCapacity: { maxHandContacts: 1, maxFootContacts: 1, maxTotalContacts: 2, allowMatch: true },
    size: { x: .125, y: .375 }, effective: { x: .125, y: .375 }, support: { foot: { mode: 'pressure' as const } },
    contactPatches: {
      hand: [{ ...handPatch[0], center: v(-.049, .30), radius: { x: .06, y: .068 } }],
      foot: [{ ...footPatch[0], center: v(.040, -.30), radius: { x: .06, y: .068 } }],
    },
  };
  const sim = new Simulation({ ...GYM_ROUTE, holds: [...GYM_ROUTE.holds.slice(0, 4), hold], finishHoldIds: [] });
  const foot = sample(sim, 'rightFoot', 'MIX', .04, -.30);
  reach(sim, 'rightFoot', foot.point);
  const hand = sample(sim, 'rightHand', 'MIX', -.049, .30);
  assert.equal(sim.contactDecision('rightHand', { ...hand, point: foot.point, surfaceLocal: foot.surfaceLocal }, true).kind, 'blocked');
  reach(sim, 'rightHand', hand.point);
  assert.equal(sim.occupiedContacts('MIX').length, 2);
  assert.equal(sim.support!.limbs.rightHand.cone?.mode, 'grip');
  assert.equal(sim.support!.limbs.rightFoot.cone?.mode, 'pressure');
  assert.deepEqual(sim.limbs.rightFoot.contact?.point, foot.point);
});

test('prevent a swap when the departing limb cannot clear the contact geometry', () => {
  const sim = override('T02', { match: false, contactCapacity: { maxHandContacts: 1 }, position: v(-.15, .72, .095),
    contactPatches: { hand: handPatch, foot: [] } });
  const before = sample(sim, 'leftHand', 'T02');
  reach(sim, 'leftHand', before.point);
  const events = watch(sim);
  const next = sample(sim, 'rightHand', 'T02');
  assert.equal(sim.contactDecision('rightHand', next, true).kind, 'swap');
  assert.ok(sim.debugReach('rightHand', next.point, 'grip'));
  ticks(sim, 30);
  assert.equal(sim.lastReach, 'limited');
  assert.deepEqual(sim.limbs.leftHand.contact?.point, before.point);
  assert.ok(!events.some(({ type }) => type === 'HandSwap' || type === 'ContactPerfect'));
});

test('a reachable dynamic replacement commits atomically; excess impact retains the old hand', () => {
  for (const grip of [.94, .12]) {
    const sim = override('T02', { grip, impactTolerance: grip > .5 ? 1.3 : .12, match: false,
      contactPatches: { hand: handPatch, foot: [] }, contactCapacity: { maxHandContacts: 1 } });
    const existing = sample(sim, 'leftHand', 'T02');
    reach(sim, 'leftHand', existing.point);
    const events = watch(sim);
    const target = { holdId: 'T02', point: sample(sim, 'rightHand', 'T02').point };
    assert.ok(sim.execute({ limb: 'rightHand', direction: v(-1), adjust: false, charge: .28, force: .8, dynamic: true, target }));
    ticks(sim, 21);
    assert.ok(events.some(({ type }) => type === 'impact'));
    if (grip > .5) {
      assert.ok(events.some(({ type }) => type === 'HandSwap'));
      assert.equal(sim.limbs.rightHand.contact?.hold.id, 'T02');
      assert.equal(sim.limbs.leftHand.contact, null);
    } else {
      assert.ok(!events.some(({ type }) => type === 'HandSwap' || type === 'ContactPerfect'));
      assert.deepEqual(sim.limbs.leftHand.contact?.point, existing.point);
      assert.equal(sim.limbs.rightHand.contact, null);
    }
  }
});

test('contact grades reflect actual position, and real regrip only plays once upon improvement', () => {
  const sim = new Simulation(CONTACT_LAB);
  const events = watch(sim);
  const low = sample(sim, 'leftHand', 'T02', -.124);
  reach(sim, 'leftHand', low.point);
  assert.ok(low.quality < .90);
  assert.ok(!events.some(({ type }) => type === 'ContactPerfect' || type === 'ContactGood'));
  assert.ok(sim.beginStatic('leftHand'));
  sim.aimStatic(v(.40));
  ticks(sim, 8);
  assert.ok(sim.limbs.leftHand.contact!.quality >= .95);
  assert.ok(!events.some(({ type }) => type === 'ContactPerfect'));
  sim.endStatic();
  const quality = events.find(({ type }) => type === 'ContactPerfect')!;
  assert.ok(quality && quality.limb === 'leftHand');
  assert.deepEqual(quality.point, sim.limbs.leftHand.contact?.point);
  ticks(sim, 48);
  assert.equal(events.filter(({ type }) => type === 'ContactPerfect').length, 1);
  const good = new Simulation(CONTACT_LAB);
  const goodEvents = watch(good);
  reach(good, 'leftHand', sample(good, 'leftHand', 'T02', -.106).point);
  assert.ok(goodEvents.some(({ type, quality }) => type === 'ContactGood' && !!quality && quality < .95));
});

test('feedback thresholds are inclusive, and repeated taps and tiny changes respect cooldown and hysteresis', () => {
  assert.equal(contactQualityGrade(.899999), null);
  assert.equal(contactQualityGrade(.90), 'Good');
  assert.equal(contactQualityGrade(.949999), 'Good');
  assert.equal(contactQualityGrade(.95), 'Perfect');
  assert.equal(contactFeedbackLabel('Perfect', 'leftHand'), 'PERFECT GRIP');
  assert.equal(contactFeedbackLabel('Good', 'rightFoot'), 'GOOD FOOT');
  const events = new ClimbEvents();
  let count = 0;
  events.subscribe(() => count++);
  const feedback = new ContactFeedback(events);
  const sim = new Simulation(CONTACT_LAB);
  const at = sample(sim, 'leftHand', 'T02', -.065);
  feedback.confirm('leftHand', at, 0);
  feedback.confirm('leftHand', at, .1);
  feedback.confirm('leftHand', { ...at, quality: .952 }, 1, { ...at, quality: .936 });
  feedback.confirm('leftHand', { ...at, quality: .89 }, 1.5);
  feedback.confirm('leftHand', { ...at, quality: .958 }, 2, { ...at, quality: .91 });
  assert.equal(count, 2);
  feedback.reset();
  feedback.confirm('leftHand', at, 0);
  assert.equal(count, 3);
});

test('a PERFECT placement can lose support under the independent force model', () => {
  const sim = override('T02', { grip: .25 });
  const events = watch(sim);
  const best = sample(sim, 'leftHand', 'T02', -.065);
  reach(sim, 'leftHand', best.point);
  assert.equal(best.quality, 1);
  sim.release('rightHand');
  sim.release('leftFoot');
  sim.release('rightFoot');
  ticks(sim, 95);
  assert.equal(sim.bodyState, 'Failed');
  assert.ok(events.some(({ type, limb }) => type === 'ContactPerfect' && limb === 'leftHand'));
  assert.ok(events.some(({ type, cause }) => type === 'hand-slip' && cause === 'load'));
});

test('precise Crimp contact earns Perfect for both weak and strong fingers, while only strong fingers stay on', () => {
  for (const finger of [15, 150]) {
    const sim = new Simulation(trainingLab('match')!);
    const profile = abilityPreset('normal');
    profile.limbs.leftHand.FingerStrength = finger;
    assert.ok(sim.setAbilityProfile(profile));
    const events = watch(sim);
    reach(sim, 'leftHand', sample(sim, 'leftHand', 'M04').point);
    assert.ok(events.some(({ type, holdId }) => type === 'ContactPerfect' && holdId === 'M04'));
    for (const limb of ['leftFoot', 'rightFoot', 'rightHand'] as const) assert.ok(sim.release(limb));
    ticks(sim, 95);
    assert.equal(!!sim.limbs.leftHand.contact, finger === 150);
    assert.equal(events.some(({ type, cause }) => type === 'hand-slip' && cause === 'load'), finger === 15);
  }
});

test('the same Jug patch is Perfect with two feet, one foot, two hands or one hand', () => {
  for (const remove of [[], ['rightFoot'], ['leftFoot', 'rightFoot'], ['leftFoot', 'rightFoot', 'rightHand']] as const) {
    const sim = new Simulation(CONTACT_LAB);
    const target = sample(sim, 'leftHand', 'T02', -.065);
    reach(sim, 'leftHand', target.point);
    for (const limb of remove) assert.ok(sim.release(limb));
    const result = sim.contactTechnique('leftHand')!;
    assert.ok(result.gripPerfect, JSON.stringify(result));
    assert.equal(result.positionQuality, 1);
    assert.equal(sim.occupiedContacts('T02').length, 1);
  }
});

test('Sloper can be position-perfect but not grip-perfect when the real reaction rotates', () => {
  const sim = new Simulation(trainingLab('match')!);
  const volume = sim.holdVolumes.find(({ id }) => id === 'M02')!;
  const patch = volume.hold.contactPatches!.hand[0];
  const sample = panelContact(volume, wallPoint(volume.hold, patch.best?.[0] ?? patch.center), 'leftHand')!;
  const heading = sample.preferredWorldDirection!;
  const aligned = contactTechnique('leftHand', sample, undefined, heading);
  const rotated = contactTechnique('leftHand', sample, undefined, scale(heading, -.2));
  assert.equal(aligned.gripPerfect, true);
  assert.equal(rotated.positionPerfect, true);
  assert.equal(rotated.gripPerfect, false);
  assert.equal(rotated.reason, 'force-direction');
});

test('Perfect discards strong input for 300 ms and requires neutral after a held stick', () => {
  const sim = new Simulation(CONTACT_LAB);
  const point = sample(sim, 'leftHand', 'T02', -.065);
  const feedback = new ContactFeedback(sim.events);
  feedback.confirm('leftHand', point, 0);
  feedback.confirm('leftHand', point, .18);
  assert.equal(feedback.lockStatus('leftHand', 0)?.seconds, .30);
  assert.ok(feedback.blocksMovement('leftHand', 1, .19));
  assert.ok(feedback.blocksMovement('leftHand', 0, .20));
  assert.ok(feedback.blocksMovement('leftHand', 1, .299));
  assert.ok(feedback.blocksMovement('leftHand', 1, .33));
  assert.ok(!feedback.blocksMovement('rightHand', .15, .19));
  assert.ok(!feedback.blocksMovement('leftHand', 0, .35));
  assert.ok(!feedback.blocksMovement('leftHand', 1, .35));
  feedback.depart('leftHand');
  feedback.confirm('leftHand', point, 1);
  assert.ok(feedback.blocksMovement('leftHand', .75, 1.02));
  feedback.depart('leftHand');
  assert.equal(feedback.lockStatus('leftHand', 1.03), null);
});

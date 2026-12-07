import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BODY_BUILDS, bodyFromBuild, bodyPreset, createBody } from '../src/body-profile.ts';
import { DEFAULT_BODY } from '../src/config.ts';
import { BODY_FIT_LAB, CONTACT_LAB } from '../src/contact-lab.ts';
import { contactPlacement, contactSpaceOverlaps } from '../src/contact-fit.ts';
import { inspectContactSpace } from '../src/contact-space.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { distance, v } from '../src/math.ts';
import type { Contact, ContactStyle, Limb } from '../src/model.ts';
import { Simulation } from '../src/simulation.ts';

function contact(sim: Simulation, id: Limb, rock: string, x = 0): Contact {
  const volume = sim.holdVolumes.find(({ id }) => id === rock)!;
  const sample = panelContact(volume, wallPoint(volume.hold, v(x)), id);
  assert.ok(sample);
  return sample;
}
function attach(sim: Simulation, id: Limb, sample: Contact) {
  assert.ok(sim.debugReach(id, sample.point, 'grip'), sim.notice.text);
  for (let i = 0; sim.actionBusy && i < 45; i++) sim.stepPose();
  assert.equal(sim.lastReach, 'attached', sim.notice.text);
  const attached = sim.limbs[id].contact!;
  assert.ok(distance(attached.point, sample.point) < 1e-6);
  return attached;
}

test('body builds generate shared hand geometry and allow only mass to change between attempts', () => {
  const chosen = BODY_BUILDS.tall.build;
  const base = bodyFromBuild(chosen), large = bodyFromBuild({ ...chosen, handSize: 1.3 * chosen.handSize });
  for (const key of ['handLengthCm', 'handWidthCm', 'fingerLengthCm', 'fingerWidthCm'] as const)
    assert.ok(Math.abs(large[key] / base[key] - 1.3) < 1e-12);
  assert.equal(large.shoulderWidthCm, base.shoulderWidthCm);
  assert.equal(large.hipWidthCm, base.hipWidthCm);
  const sim = new Simulation(BODY_FIT_LAB);
  const previous = sim.body;
  assert.ok(sim.changeBodyWeight(previous.weightKg + 5));
  assert.deepEqual(sim.body, { ...previous, weightKg: previous.weightKg + 5 });
  assert.ok(sim.beginAttempt());
  assert.equal(sim.changeBodyWeight(previous.weightKg), false);
  assert.ok(sim.resetAttempt());
  assert.equal(sim.body.weightKg, previous.weightKg + 5);
});

test('height creates proportional dimensions, mass stays independent and legacy profiles get defaults', () => {
  const tall = createBody(192.5, { weightKg: 75 });
  assert.ok(Math.abs(tall.handLengthCm / DEFAULT_BODY.handLengthCm - 1.10) < 1e-10);
  assert.ok(Math.abs(tall.shoulderWidthCm / DEFAULT_BODY.shoulderWidthCm - 1.10) < 1e-10);
  assert.equal(tall.weightKg, 75);
  assert.equal(createBody(175, { weightKg: 110 }).footWidthCm, DEFAULT_BODY.footWidthCm);
  const sim = new Simulation(BODY_FIT_LAB);
  assert.ok(sim.reset({ heightCm: 175, legLengthCm: 94, weightKg: 65 }));
  assert.equal(sim.body.fingerLengthCm, DEFAULT_BODY.fingerLengthCm);
  assert.equal(sim.body.weightKg, 65);
  assert.ok(!sim.reset({ fingerWidthCm: 12 }));
  assert.equal(sim.body.weightKg, 65);
});

test('shoulder, hip, palm and foot dimensions change world IK without shifting fixed anchors', () => {
  const sim = new Simulation(BODY_FIT_LAB);
  const pins = sim.anchors();
  const sizes = (sim: Simulation) => ({
    shoulders: distance(sim.rig.limbs.leftHand.root, sim.rig.limbs.rightHand.root),
    hips: distance(sim.rig.limbs.leftFoot.root, sim.rig.limbs.rightFoot.root),
    palm: distance(sim.rig.limbs.rightHand.wrist, sim.rig.limbs.rightHand.end),
    foot: distance(sim.rig.limbs.rightFoot.wrist, sim.rig.limbs.rightFoot.end),
  });
  const normal = sizes(sim);
  assert.ok(sim.reset({ ...bodyPreset('broad'), shoulderWidthCm: 40.1, hipWidthCm: 23.4 }));
  const broad = sizes(sim);
  assert.ok(Math.abs(broad.shoulders - .401) < 1e-10 && broad.shoulders > normal.shoulders);
  assert.ok(Math.abs(broad.hips - .234) < 1e-10 && broad.hips > normal.hips);
  assert.ok(broad.palm > normal.palm && broad.foot > normal.foot);
  assert.deepEqual(sim.anchors(), pins);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('identical T03 foot targets allow full compact and partial broad matches when the shoes clear', () => {
  const outcome = ['compact', 'broad'].map((name) => {
    const sim = new Simulation(BODY_FIT_LAB);
    assert.ok(sim.reset(bodyPreset(name as 'compact' | 'broad')));
    const events: string[] = [];
    sim.events.subscribe(({ type }) => events.push(type));
    const left = contact(sim, 'leftFoot', 'T03', -.027);
    const right = contact(sim, 'rightFoot', 'T03', .027);
    attach(sim, 'leftFoot', left);
    const rock = sim.holdVolumes.find(({ id }) => id === 'T03')!;
    const report = inspectContactSpace(rock, 'rightFoot', sim.body, sim.rig.limbs.rightFoot.wrist, sim.occupiedContacts('T03'));
    const next = attach(sim, 'rightFoot', right);
    assert.equal(next.quality, 1);
    assert.ok(events.includes('ContactPerfect'));
    assert.ok(report.remaining <= report.area);
    return { sim, events, report, next };
  });
  const [compact, broad] = outcome;
  assert.deepEqual(compact.sim.occupiedContacts('T03').map(({ limb }) => limb), ['leftFoot', 'rightFoot']);
  assert.deepEqual(broad.sim.occupiedContacts('T03').map(({ limb }) => limb), ['leftFoot', 'rightFoot']);
  assert.ok(compact.events.includes('FootMatch') && broad.events.includes('FootMatch'));
  assert.equal(compact.next.placement!.footMode, 'FullContact');
  assert.equal(broad.next.placement!.footMode, 'PartialContact');
  assert.ok(compact.next.placement!.footprint.x < broad.next.placement!.physicalFootprint!.x);
  assert.ok(compact.report.remaining > broad.report.remaining);
  assert.deepEqual(compact.next.point, broad.next.point);
  assert.ok(broad.sim.support!.limbs.rightFoot.gripCapacity < compact.sim.support!.limbs.rightFoot.gripCapacity);
});

test('toe approach angle changes collision at fixed points and side edge and sole have distinct dimensions', () => {
  const sim = new Simulation(BODY_FIT_LAB);
  const left = contact(sim, 'leftFoot', 'T03', -.028);
  const right = contact(sim, 'rightFoot', 'T03', .028);
  const shoe = (mode: ContactStyle, direction = v(1)) => contactPlacement('rightFoot', { ...right, style: mode }, sim.body, direction).footprint;
  const horizontal = shoe('toe');
  const vertical = shoe('toe', v(0, 1));
  assert.ok(Math.abs(horizontal.angle - vertical.angle) > 1);
  assert.ok(!contactSpaceOverlaps(left, horizontal, right, horizontal));
  assert.ok(contactSpaceOverlaps(left, vertical, right, vertical));
  const edge = shoe('sideEdge');
  const sole = shoe('sole');
  assert.ok(edge.x < horizontal.x && edge.y > horizontal.y);
  assert.ok(sole.x > horizontal.x && sole.y > edge.y);
});

test('wide Pinch distinguishes hand span and multiplies load capacity without changing perfect position quality', () => {
  const small = new Simulation(BODY_FIT_LAB);
  assert.ok(small.reset(bodyPreset('compact')));
  const unreachable = contact(small, 'leftHand', 'T04', -.065);
  assert.equal(unreachable.quality, 1);
  const anchor = small.anchors().leftHand;
  const events: string[] = [];
  small.events.subscribe(({ type }) => events.push(type));
  assert.equal(small.debugReach('leftHand', unreachable.point, 'grip'), false);
  assert.equal(small.lastContactConflict, 'geometry');
  assert.deepEqual(small.anchors().leftHand, anchor);
  assert.ok(!events.includes('ContactPerfect'));
  const normal = new Simulation(BODY_FIT_LAB);
  const broad = new Simulation(BODY_FIT_LAB);
  assert.ok(broad.reset(bodyPreset('broad')));
  for (const sim of [normal, broad]) {
    const accepted = attach(sim, 'leftHand', contact(sim, 'leftHand', 'T04', -.065));
    assert.equal(accepted.quality, 1);
    const load = sim.support!.limbs.leftHand;
    assert.equal(load.fitFactor, accepted.placement!.fit);
    assert.ok(Math.abs(load.gripCapacity - load.baseGrip * load.holdQuality * load.positionQuality * load.directionQuality * load.fatigueFactor * load.fitFactor) < 1e-7);
  }
  assert.ok(normal.support!.limbs.leftHand.fitFactor < broad.support!.limbs.leftHand.fitFactor);
});

test('Pocket opening rejects thick or short fingers independently of the aimed point', () => {
  const sim = new Simulation(BODY_FIT_LAB);
  const original = contact(sim, 'leftHand', 'T04', -.065);
  const pocket = { ...original, style: 'pocket' as const,
    hold: { ...original.hold, type: 'Pocket' as const, fitGeometry: { openingWidth: .021, openingDepth: .051 } } };
  const fit = (fingerWidthCm: number, fingerLengthCm: number) =>
    contactPlacement('leftHand', pocket, { ...DEFAULT_BODY, fingerWidthCm, fingerLengthCm });
  assert.ok(fit(1.4, 8).fit > fit(1.75, 8).fit);
  assert.equal(fit(2.3, 8).reason, 'geometry');
  assert.equal(fit(1.4, 5).reason, 'geometry');
  assert.equal(pocket.quality, 1);
});

test('fixed contact retains its orientation through body shifts until the user changes the placement', () => {
  const sim = new Simulation(BODY_FIT_LAB);
  const initial = attach(sim, 'leftFoot', contact(sim, 'leftFoot', 'T03', -.027));
  const locked = initial.placement!.footprint.angle;
  assert.ok(sim.shiftBody(v(.012, .004, .008)));
  assert.equal(sim.limbs.leftFoot.contact?.placement?.footprint.angle, locked);
  assert.deepEqual(sim.anchors().leftFoot, initial.point);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('identical close hand placements use full or partial match based on hand size', () => {
  for (const preset of ['compact', 'broad'] as const) {
    const sim = new Simulation(CONTACT_LAB);
    assert.ok(sim.reset(bodyPreset(preset)));
    const events: string[] = [];
    sim.events.subscribe(({ type }) => events.push(type));
    attach(sim, 'leftHand', contact(sim, 'leftHand', 'T02', -.029));
    const hand = attach(sim, 'rightHand', contact(sim, 'rightHand', 'T02', .029));
    const occupied = sim.occupiedContacts('T02').map(({ limb }) => limb);
    assert.deepEqual(occupied, ['leftHand', 'rightHand']);
    assert.ok(events.includes('HandMatch') && !events.includes('HandSwap'));
    assert.equal(!!hand.placement?.fingers, preset === 'broad');
  }
});

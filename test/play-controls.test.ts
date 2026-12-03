import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContactFeedback } from '../src/contact-feedback.ts';
import { SNAP, snapContact, snapRadii } from '../src/contact-assist.ts';
import { CONTACT_LAB } from '../src/contact-lab.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { add, distance, length, scale, sub, unit, v } from '../src/math.ts';
import type { Contact, Limb, WorldTarget } from '../src/model.ts';
import { FOLDED_ROUTE } from '../src/route-data.ts';
import { HAND_POWER_HINT, Simulation } from '../src/simulation.ts';
import { PlayControls } from '../src/play-controls.ts';
import { holdVolume, traceHoldPath } from '../src/route-geometry.ts';
import { trainingLab } from '../src/training-lab.ts';
import { WallProjection } from '../src/wall-projection.ts';
import { POSE_STAGE } from '../src/config.ts';

const boot = () => {
  const sim = new Simulation(CONTACT_LAB);
  return { sim, controls: new PlayControls(sim) };
};
function sample(sim: Simulation, limb: Limb, rock: string, x = 0): Contact {
  const volume = sim.holdVolumes.find(({ id }) => id === rock)!;
  const contact = panelContact(volume, wallPoint(volume.hold, v(x)), limb);
  assert.ok(contact);
  return contact;
}
function scriptReach(sim: Simulation, limb: Limb, rock: string, x = 0) {
  const point = sample(sim, limb, rock, x).point;
  assert.ok(sim.debugReach(limb, point, 'grip'), sim.notice.text);
  for (let n = 0; n < 45 && sim.actionBusy; n++) sim.stepPose();
  assert.ok(sim.limbs[limb].contact?.hold.id === rock, sim.notice.text);
}
function simulate(sim: Simulation, controls: PlayControls, frames: number, stick = v()) {
  for (let i = 0; i < frames; i++) {
    controls.setMagnitude(length(stick));
    controls.prepare(sim.time * 1000, stick, stick);
    sim.stepPose();
    controls.next();
  }
}
function charge(sim: Simulation, controls: PlayControls, limb: Limb, target: WorldTarget, time = limb.endsWith('Hand') ? 1000 : 1200) {
  const aim = sim.directionToTarget(limb, target);
  assert.ok(controls.begin(limb, 'charge', 0));
  assert.equal(controls.isCharging(80), false);
  assert.equal(controls.isCharging(250), true);
  controls.finish('charge', true, time, aim, target);
}
function directTo(sim: Simulation, controls: PlayControls, limb: Limb, target: Contact) {
  const volume = sim.holdVolumes.find(({ id }) => id === target.hold.id)!;
  const dest = volume.panel!.local(target.point);
  for (let i = 0; i < 95; i++) {
    const panel = sim.inputPanel(limb)!;
    const loc = panel.local(sim.rig.limbs[limb].end);
    const offset = v(dest.x - loc.x, volume.panel!.start + dest.y - panel.start - loc.y);
    const error = length(offset);
    if (error < .018 && sim.staticPreview()?.possibleContact?.hold.id === target.hold.id) return;
    simulate(sim, controls, 1, scale(unit(offset), Math.max(.20, Math.min(1, error * 7))));
  }
  assert.fail('did not approach the intended hold');
}

test('the Folded start releases either foot by stick alone and holds both hand pins after neutral', () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const controls = new PlayControls(sim);
  const initial = sim.anchors();
  for (const foot of ['leftFoot', 'rightFoot'] as const) {
    controls.select(foot);
    simulate(sim, controls, 1);
    assert.ok(sim.limbs[foot].contact);
    for (let step = 0; step < 12 && sim.limbs[foot].contact; step++) simulate(sim, controls, 1, v(0, -1));
    assert.equal(sim.limbs[foot].contact, null);
    simulate(sim, controls, 6);
    assert.equal(sim.limbs[foot].contact, null);
  }
  simulate(sim, controls, 60);
  assert.deepEqual(sim.anchors(), { leftHand: initial.leftHand, rightHand: initial.rightHand });
  assert.equal(sim.bodyState, 'RelaxedHang');
  assert.ok(sim.checkCurrentPose().feasible);
  assert.equal(sim.support!.forces.leftFoot.y, 0);
  assert.equal(sim.support!.forces.rightFoot.y, 0);
});

test('a vertical hand reach uses the nearby legal surface before rejecting a full-stick air target', () => {
  const result = continuousSurfaceApproach('reach-0', 'rightHand', 'A01', 0, .085);
  assert.ok(result.tick < 30);
  assert.equal(result.failures.includes('REACH_LIMIT'), false);
});

test('a vertical small foot catches with the stick held on an offset aim', () => {
  const result = continuousSurfaceApproach('technique', 'leftFoot', 'T01', .045, .045);
  assert.ok(result.tick < 36);
  assert.notEqual(result.contact.auxiliary, 'BraceContact');
});

function continuousSurfaceApproach(lab: string, limb: Limb, holdId: string, x: number, y: number) {
  const route = trainingLab(lab)!;
  const sim = new Simulation(route);
  const controls = new PlayControls(sim);
  const view = new WallProjection(0, route.camera);
  const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
  assert.equal(volume.panel!.segment.angle, 0);
  const patch = volume.hold.contactPatches![limb.endsWith('Hand') ? 'hand' : 'foot'][0];
  const aim = volume.panel!.at(wallPoint(volume.hold, v(patch.center.x + x, patch.center.y + y)));
  const pinned = sim.anchors(limb);
  const failures = [];
  const surface = (from: typeof aim, to: typeof aim) => {
    const delta = sub(view.project(to), view.project(from));
    return unit(v(delta.x, delta.y), v());
  };
  controls.select(limb);
  for (let tick = 1; tick <= 45; tick++) {
    const end = sim.rig.limbs[limb].end, panel = sim.inputPanel(limb)!;
    const screen = surface(end, aim);
    const wall = view.planeDirection(screen, panel.right, panel.up, end);
    const direction = unit(v(wall.x, wall.y));
    controls.setMagnitude(1);
    controls.prepare(tick * 1000 / 30, direction, direction, (from, to) => {
      const axis = surface(from, to);
      return axis.x * screen.x + axis.y * screen.y;
    });
    sim.stepPose();
    controls.next();
    failures.push(sim.reachDebug?.failure);
    const report = sim.checkCurrentPose();
    assert.ok(report.feasible && report.boneError <= POSE_STAGE.boneTolerance);
    assert.deepEqual(sim.anchors(limb), pinned);
    const contact = sim.limbs[limb].contact;
    if (contact?.hold.id === holdId) {
      assert.equal(sim.contactAssist?.trigger, '稳定自动接触');
      assert.ok(distance(contact.point, sim.rig.limbs[limb].end) <= POSE_STAGE.contactTolerance);
      return { contact, tick, failures };
    }
  }
  assert.fail(sim.notice.text);
}

test('tapping selects persistently and steady joystick motion confirms before neutral', () => {
  const { sim, controls } = boot();
  let confirmations = 0;
  sim.events.subscribe((event) => { if ((event.type === 'step' || event.type === 'regrip') && event.holdId === 'T01') confirmations++; });
  const old = sim.anchors();
  assert.ok(controls.begin('leftFoot', 2, 0));
  controls.finish(2, true, 80, v(1));
  assert.equal(controls.selected, 'leftFoot');
  assert.deepEqual(sim.anchors(), old);
  assert.equal(sim.actionBusy, false);
  const selected = sample(sim, 'leftFoot', 'T01');
  directTo(sim, controls, 'leftFoot', selected);
  assert.equal(sim.moveMode, 'DirectMove');
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'T01');
  assert.equal(sim.lastContactTrigger, '稳定自动接触');
  assert.equal(confirmations, 1);
  assert.equal(sim.contactAssist?.candidate?.hold.id, 'T01');
  simulate(sim, controls, 13);
  assert.equal(controls.selected, 'leftFoot');
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'T01');
  assert.equal(confirmations, 1);
  assert.deepEqual(sim.anchors().leftHand, old.leftHand);
  assert.ok((sim.contactAssist?.applied ?? 0) <= (sim.contactAssist?.radius ?? 0));
  assert.ok(sim.checkCurrentPose().feasible);
  simulate(sim, controls, 12, v(1));
  assert.equal(sim.limbs.leftFoot.contact, null, 'assist can be left freely');
  assert.ok(sim.checkCurrentPose().feasible);
});

test('button cancellation never selects or executes; a later hold can take the static path', () => {
  const { sim, controls } = boot();
  const initial = sim.anchors();
  assert.ok(controls.begin('leftFoot', 2, 0));
  controls.finish(2, false, 900, v(1));
  assert.equal(controls.selected, 'rightHand');
  assert.equal(sim.actionBusy, false);
  assert.deepEqual(sim.anchors(), initial);
  charge(sim, controls, 'rightFoot', { holdId: 'T01', point: sample(sim, 'rightFoot', 'T01').point });
  assert.equal(sim.moveMode, 'ChargedStaticMove');
  assert.equal(controls.selected, 'rightFoot');
});

test('maximum foot charge reaches a distant step with fixed other anchors and no jump impulse', () => {
  const { sim, controls } = boot();
  const before = sim.anchors();
  const point = sample(sim, 'rightFoot', 'T01').point;
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  controls.select('rightFoot');
  assert.equal(sim.execute({ limb: 'rightFoot', dynamic: true, direction: v(1), force: 1, adjust: false }), false);
  assert.equal(sim.notice.text, HAND_POWER_HINT);
  charge(sim, controls, 'rightFoot', { holdId: 'T01', point });
  for (let i = 0; i < 28; i++) {
    simulate(sim, controls, 1);
    assert.ok(sim.bodyState !== 'Airborne' && sim.bodyState !== 'DynamicExecuting');
    for (const id of ['leftFoot', 'leftHand', 'rightHand'] as const) assert.deepEqual(sim.anchors()[id], before[id]);
  }
  assert.ok(distance(sim.rig.limbs.rightFoot.end, before.rightFoot!) > .36);
  assert.deepEqual(sim.limbs.rightFoot.contact?.point, point);
  assert.ok(!events.includes('burst'));
  assert.equal(sim.bodyState, 'Supported');
});

test('successful swaps select the outgoing limb and block residual joystick input until neutral', () => {
  for (const kind of ['Foot', 'Hand'] as const) {
    const { sim, controls } = boot();
    const left = ('left' + kind) as Limb, right = ('right' + kind) as Limb;
    const rock = kind === 'Foot' ? 'T01' : 'T02';
    if (kind === 'Hand') assert.ok(sim.editHold(rock, { contactCapacity: { maxHandContacts: 1, allowMatch: false } }));
    scriptReach(sim, left, rock);
    const point = sample(sim, right, rock).point;
    controls.setMagnitude(.92);
    charge(sim, controls, right, { holdId: rock, point });
    simulate(sim, controls, 36, v(.92));
    assert.deepEqual(controls.lastSwap && [controls.lastSwap.from, controls.lastSwap.to], [right, left]);
    assert.equal(controls.selected, left);
    assert.equal(controls.waitNeutral, true);
    assert.equal(sim.limbs[right].contact?.hold.id, rock);
    assert.equal(sim.limbs[left].contact, null);
    const pinnedFree = sim.rig.limbs[left].end;
    simulate(sim, controls, 4, v(.92));
    assert.equal(sim.staticLimb, null);
    assert.ok(distance(sim.rig.limbs[left].end, pinnedFree) < 1e-7);
    simulate(sim, controls, 1);
    assert.equal(controls.waitNeutral, false);
    simulate(sim, controls, 2, v(-.7));
    assert.equal(sim.staticLimb, left);
  }
});

test('matching and failed replacement leave the selected limb unchanged', () => {
  const one = boot();
  scriptReach(one.sim, 'leftHand', 'T02', -.065);
  charge(one.sim, one.controls, 'rightHand', { holdId: 'T02', point: sample(one.sim, 'rightHand', 'T02', .065).point });
  simulate(one.sim, one.controls, 35);
  assert.equal(one.sim.occupiedContacts('T02').length, 2);
  assert.equal(one.controls.selected, 'rightHand');
  assert.equal(one.controls.lastSwap, null);
  const two = boot();
  assert.ok(two.sim.editHold('T01', { contactCapacity: { maxFootContacts: 1, allowMatch: false, allowSwap: false } }));
  scriptReach(two.sim, 'leftFoot', 'T01');
  const old = two.sim.anchors().leftFoot;
  two.controls.select('rightFoot');
  assert.equal(two.sim.debugReach('rightFoot', sample(two.sim, 'rightFoot', 'T01').point, 'grip'), false);
  assert.deepEqual(two.sim.anchors().leftFoot, old);
  assert.equal(two.controls.selected, 'rightFoot');
  assert.equal(two.controls.lastSwap, null);
});

test('assist ranges shrink with load and speed and remaining stability excludes the active limb', () => {
  const { sim } = boot();
  const strong = sim.inspectContactAssist('rightHand');
  assert.ok(strong.stability > .7);
  sim.setFatigue('rightHand', 0);
  assert.equal(sim.inspectContactAssist('rightHand').stability, strong.stability);
  sim.release('leftFoot');
  sim.release('rightFoot');
  const one = sim.inspectContactAssist('rightHand');
  assert.ok(one.radius < strong.radius * .65);
  sim.setFatigue('leftHand', .15);
  const fatigued = sim.inspectContactAssist('rightHand');
  assert.ok(fatigued.radius < one.radius);
  const slow = snapRadii(1, 60, 0, 'DirectMove');
  const fast = snapRadii(1, 60, 1.35, 'DirectMove');
  assert.ok(fast.radius < slow.radius && slow.bestRadius === SNAP.stabilityRadii[2] * SNAP.bestHigh);
  assert.ok(snapRadii(1, 60, 0, 'ChargedStaticMove').radius < slow.radius);
  assert.ok(snapRadii(Infinity, NaN, -1, 'DirectMove').radius > 0);
});

test('regional snap does not jump from the edge to best and the best radius respects speed', () => {
  const { sim } = boot();
  const volume = sim.holdVolumes.find(({ id }) => id === 'T01')!;
  const center = sample(sim, 'leftFoot', 'T01');
  const origin = add(center.point, v(.104));
  const request = { mode: 'DirectMove' as const, limb: 'leftFoot' as const, origin, direction: v(-1), speed: 0,
    control: 60, stability: 1, volumes: [volume], manual: null, accepts: () => true };
  const edge = snapContact(request);
  assert.equal(edge.kind, 'region');
  assert.ok(edge.candidate && edge.candidate.quality < .6);
  assert.ok(distance(edge.candidate.point, center.point) > edge.bestRadius);
  assert.equal(snapContact({ ...request, stability: 0 }).candidate, null);
  const manual = sample(sim, 'leftFoot', 'T01', .023);
  const low = snapContact({ ...request, origin: manual.point, manual });
  assert.equal(low.kind, 'best');
  assert.ok(low.before! < .90 && low.after === 1);
  assert.ok(low.correction <= low.bestRadius);
  const high = snapContact({ ...request, origin: manual.point, manual, speed: 1.35 });
  assert.equal(high.kind, 'manual');
  assert.equal(high.after, manual.quality);
  const feedback = new ContactFeedback(sim.events);
  const grades: string[] = [];
  sim.events.subscribe(({ type }) => grades.push(type));
  feedback.confirm('leftFoot', low.candidate!, 0);
  feedback.confirm('leftFoot', high.candidate!, 1);
  assert.deepEqual(grades, ['ContactPerfect']);
});

test('snap retains a candidate in an ambiguous overlap and releases it on clear movement away', () => {
  const { sim } = boot();
  const first = sim.holdVolumes.find(({ id }) => id === 'T01')!;
  const other = holdVolume({ ...first.hold, id: 'neighbor', position: add(first.hold.position, v(.12)) }, first.panel);
  const center = sample(sim, 'leftFoot', 'T01');
  const request = { mode: 'DirectMove' as const, limb: 'leftFoot' as const, origin: add(center.point, v(.06)),
    direction: v(1), speed: 0, control: 60, stability: 1, volumes: [other, first], manual: null, accepts: () => true };
  assert.equal(snapContact(request).candidate?.hold.id, 'neighbor');
  assert.equal(snapContact({ ...request, retain: 'T01' }).candidate?.hold.id, 'T01');
  assert.equal(snapContact({ ...request, retain: 'T01', origin: add(center.point, v(.152)) }).candidate?.hold.id, 'neighbor');
});

test('assist respects collision and never overrides a marked hold with another goal', () => {
  const { sim } = boot();
  const target = sample(sim, 'leftFoot', 'T01');
  const volume = sim.holdVolumes.find(({ id }) => id === 'T01')!;
  const inside = add(target.point, scale(volume.panel!.normal, -.025));
  const request = { mode: 'DirectMove' as const, limb: 'leftFoot' as const, origin: inside, direction: v(-1), speed: 0,
    control: 60, stability: 1, volumes: [volume], manual: target, accepts: (contact: Contact) =>
      !traceHoldPath(sim.holdVolumes, inside, contact.point) };
  assert.ok(traceHoldPath(sim.holdVolumes, inside, target.point));
  assert.equal(snapContact(request).candidate, null);
  assert.equal(snapContact({ ...request, accepts: () => true, onlyHold: 'J01' }).candidate, null);
  const first = sim.anchors();
  const long = { limb: 'leftFoot' as const, force: 1, charge: 1, adjust: false, direction: v(0,1), mode: 'ChargedStaticMove' as const,
    target: { holdId: 'T01', point: v(8,10,2) } };
  assert.equal(sim.preview(long).possibleContact, null);
  assert.deepEqual(sim.anchors(), first);
});

test('full hand charge stays ready and only release routes to the dynamic catch and drop system', () => {
  const sim = new Simulation(dynamicLab('reach')!);
  const controls = new PlayControls(sim);
  const point = sample(sim, 'rightHand', 'D01').point;
  const ran: string[] = [];
  sim.events.subscribe(({ type }) => ran.push(type));
  const target = { holdId: 'D01', point };
  const aim = sim.directionToTarget('rightHand', target);
  assert.ok(controls.begin('rightHand', 'key', 0));
  controls.prepare(1100, aim, aim);
  assert.equal(controls.mode(1100), 'ChargedStaticMove');
  controls.prepare(1200, aim, aim);
  controls.prepare(1500, aim, aim);
  assert.equal(controls.mode(1500), 'DynamicMove');
  assert.equal(sim.dynamic?.busy, false);
  assert.equal(ran.filter((event) => event === 'dynamic-ready').length, 1);
  controls.finish('key', true, 1500, aim, target);
  for (let n = 0; n < 40; n++) simulate(sim, controls, 1);
  assert.ok(ran.includes('burst') && ran.includes('foot-slip'));
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.ok(sim.checkCurrentPose().feasible);
});

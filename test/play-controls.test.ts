import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContactFeedback } from '../src/contact-feedback.ts';
import { SNAP, snapContact, snapRadii } from '../src/contact-assist.ts';
import { CONTACT_LAB } from '../src/contact-lab.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { add, distance, length, scale, sub, unit, v } from '../src/math.ts';
import type { Contact, Hold, Limb, WorldTarget } from '../src/model.ts';
import { FOLDED_ROUTE } from '../src/route-data.ts';
import { HAND_POWER_HINT, Simulation } from '../src/simulation.ts';
import { PlayControls } from '../src/play-controls.ts';
import { holdVolume, traceHoldPath } from '../src/route-geometry.ts';
import { trainingLab } from '../src/training-lab.ts';
import { WallProjection } from '../src/wall-projection.ts';
import { POSE_STAGE } from '../src/config.ts';
import { TEST_WALL } from '../src/test-wall.ts';
import { contactQualityGrade } from '../src/contact-feedback.ts';
import { wholeBodyLab } from '../src/whole-body-lab.ts';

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

test('a stale direct input owner can be reacquired and cancellation leaves the other three contacts intact', () => {
  const { sim, controls } = boot();
  const others = sim.anchors('rightHand');
  controls.select('rightHand');
  simulate(sim, controls, 1, v(.35, 0));
  assert.equal(sim.directOwner, 'rightHand');
  sim.endStatic(false);
  assert.equal(sim.directOwner, null);
  simulate(sim, controls, 1, v(-.35, 0));
  assert.equal(sim.directOwner, 'rightHand');
  simulate(sim, controls, 1);
  assert.deepEqual(sim.anchors('rightHand'), others);
  controls.select('leftFoot');
  simulate(sim, controls, 2, v(0, -1));
  assert.equal(sim.directOwner, 'leftFoot');
});

test('a JSON checkpoint revalidates the same physical anchors and accepts a fresh input', () => {
  const { sim, controls } = boot();
  sim.contactAuditEnabled = true;
  simulate(sim, controls, 4, v(.3, 0));
  simulate(sim, controls, 1);
  const snapshot = JSON.parse(JSON.stringify(sim.exportControlSnapshot()));
  const restored = new Simulation(CONTACT_LAB);
  assert.ok(restored.restoreControlFrame(snapshot.current));
  assert.deepEqual(restored.anchors(), sim.anchors());
  assert.ok(restored.checkCurrentPose().feasible);
  assert.equal(restored.directOwner, null);
  assert.ok(restored.beginDirect('leftFoot'));
  assert.ok(snapshot.input.length > 0 && snapshot.start);
  assert.equal(snapshot.inputLimb, 'rightHand');
});

test('alternating all four limbs repeatedly can recover direct ownership after rejection', () => {
  const { sim, controls } = boot();
  for (let cycle = 0; cycle < 8; cycle++) {
    for (const limb of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const) {
      controls.select(limb);
      const before = sim.anchors(limb);
      simulate(sim, controls, 1, v(.25));
      assert.equal(sim.directOwner, limb);
      sim.endStatic(false);
      simulate(sim, controls, 1, v(-.25));
      assert.equal(sim.directOwner, limb);
      simulate(sim, controls, 1);
      assert.deepEqual(sim.anchors(limb), before);
      assert.ok(sim.checkCurrentPose().feasible);
    }
  }
});

test('a real Perfect on each limb pins ordinary input through expiry until the stick returns to neutral', () => {
  for (const id of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const) {
    const { sim, controls } = boot();
    const hand = id.endsWith('Hand');
    const sign = id.startsWith('left') ? 1 : -1;
    const destination = sample(sim, id, hand ? 'T02' : 'T01', hand ? -.065 * sign : 0);
    controls.select(id);
    let award = 0;
    sim.events.subscribe((event) => { if (event.type === 'ContactPerfect' && event.limb === id) award++; });
    assert.ok(sim.debugReach(id, destination.point, 'grip'));
    for (let frame = 0; frame < 35 && award === 0; frame++) simulate(sim, controls, 1);
    assert.equal(award, 1);
    const point = sim.anchors()[id]!;
    assert.equal(sim.perfectLock(id)?.seconds, .30);
    simulate(sim, controls, 20, v(sign));
    assert.deepEqual(sim.anchors()[id], point);
    assert.equal(sim.perfectLock(id)?.seconds, 0);
    assert.equal(sim.perfectLock(id)?.needsNeutral, true);
    simulate(sim, controls, 1);
    simulate(sim, controls, hand ? 6 : 12, hand ? v(sign * .40) : v(0,-1));
    assert.ok(distance(sim.rig.limbs[id].end, point) > .004, id);
    assert.equal(award, 1);
  }
});

test('Perfect on one hand leaves the other limbs available and release removes the lock immediately', () => {
  const { sim, controls } = boot();
  assert.ok(sim.debugReach('leftHand', sample(sim, 'leftHand', 'T02', -.065).point, 'grip'));
  for (let frame = 0; frame < 40 && sim.actionBusy; frame++) simulate(sim, controls, 1);
  assert.ok(sim.perfectLock('leftHand')?.seconds);
  simulate(sim, controls, 2, v(.30));
  assert.equal(sim.directOwner, 'rightHand');
  assert.ok(sim.perfectLock('leftHand')?.seconds);
  simulate(sim, controls, 1);
  assert.ok(sim.release('leftHand'));
  assert.equal(sim.perfectLock('leftHand'), null);
});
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

test('a reachable small foothold rebuilds support from either single hand before the stick returns to neutral', () => {
  for (const hand of ['leftHand', 'rightHand'] as const) {
    const other = hand === 'leftHand' ? 'rightHand' : 'leftHand';
    const result = continuousSurfaceApproach('technique', 'leftFoot', 'T01', .045, .045, [other, 'rightFoot']);
    assert.equal(result.sim.lastDirectConfirmation?.confirmation, 'support-recovery');
    assert.ok(result.tick < 48);
    assert.ok(result.sim.support!.limbs.leftFoot.pressure > .5);
    assert.equal(result.sim.limbs[hand].contact?.hold.id, hand === 'leftHand' ? 'J01' : 'J02');
  }
});

function aimOnScreen(sim: Simulation, limb: Limb, goal: Contact['point'], speed: number) {
  const view = new WallProjection(0, sim.wall.camera);
  const end = sim.rig.limbs[limb].end, panel = sim.inputPanel(limb)!;
  const projected = (from: Contact['point'], to: Contact['point']) => {
    const delta = sub(view.project(to), view.project(from));
    return unit(v(delta.x, delta.y), v());
  };
  const screen = projected(end, goal);
  const wall = view.planeDirection(screen, panel.right, panel.up, end);
  sim.aimStatic(scale(unit(v(wall.x, wall.y), v()), speed), (from, to) => {
    const direction = projected(from, to);
    return direction.x * screen.x + direction.y * screen.y;
  });
}

test('both hand and shoe can approach the real recessed target even when its own lip blocks the direct path', () => {
  const lab = wholeBodyLab('frontal-right')!;
  for (const limb of ['rightHand', 'rightFoot'] as const) {
    const hand = limb === 'rightHand';
    const shape: Partial<Hold> = hand ? {
      type: 'Jug', hands: true, feet: false, shape: 'asymmetric', size: v(.12, .075), position: v(.41, 1.67, .19),
      contactPatches: { hand: [{ style: 'jug', center: v(), radius: v(.105, .063) }], foot: [] },
    } : {
      type: 'Foothold', hands: false, feet: true, shape: 'wedge', size: v(.12, .081), position: v(.33, .58, .19),
      contactPatches: { hand: [], foot: [{ style: 'toe', center: v(), radius: v(.094, .066) }] },
    };
    const route = { ...lab.route, holds: lab.route.holds.map((hold) => hold.id === 'A01' ? { ...hold, ...shape, sculpted: true, rotationDeg: 21 } : hold) };
    const sim = new Simulation(route);
    const rock = sim.holdVolumes.find(({ id }) => id === 'A01')!;
    const patch = rock.hold.contactPatches![hand ? 'hand' : 'foot'][0];
    const candidate = panelContact(rock, wallPoint(rock.hold, hand ? v(-.64 * patch.radius.x) : v(0, .64 * patch.radius.y)), limb)!;
    const origin = sim.rig.limbs[limb].end;
    assert.equal(traceHoldPath(sim.holdVolumes, origin, candidate.point)?.holdId, 'A01');
    const trace: NonNullable<Simulation['directContactTrace']> = { limb, origin, attempted: candidate.point, trials: [] };
    const approach = sim['directContactPath'](limb, candidate, trace, false);
    assert.ok(approach?.via.length);
    assert.ok(trace.trials.some(({ obstacle, gate }) => obstacle === 'A01' && gate === 'centerline'));
    assert.ok(trace.trials.at(-1)?.candidates);
    const pins = sim.anchors(limb);
    assert.ok(sim.beginDirect(limb));
    for (let step = 0; step < 28 && sim.limbs[limb].contact?.hold.id !== 'A01'; step++) {
      aimOnScreen(sim, limb, candidate.point, .62);
      sim.stepPose();
      assert.ok(sim.checkCurrentPose().feasible);
    }
    assert.equal(sim.limbs[limb].contact?.hold.id, 'A01', sim.notice.text);
    assert.deepEqual(sim.anchors(limb), pins);
  }
});

test('an already touched legal surface can attach below the assist threshold and later release for an independent load reason', () => {
  for (const [fixture, limb, other] of [['frontal-right', 'rightHand', 'leftHand'], ['frontal-left', 'leftHand', 'rightHand'],
    ['tension', 'rightHand', 'leftHand']] as const) {
    const sign = limb === 'rightHand' ? 1 : -1;
    const lab = wholeBodyLab(fixture)!;
    const sim = new Simulation({ ...lab.route, holds: lab.route.holds.map((hold) => hold.id === 'A01' ? {
      ...hold, size: v(.063, .043), effective: v(.06, .041), position: v(.39 * sign, 1.72, .115),
      contactPatches: { hand: [{ style: 'jug' as const, center: v(), radius: v(.058, .040) }], foot: [] },
    } : hold) });
    for (const foot of ['leftFoot', 'rightFoot'] as const) assert.ok(sim.release(foot));
    const profile = structuredClone(sim.profile);
    Object.assign(profile.limbs[other], { FingerStrength: 30, GripStrength: 30 });
    assert.ok(sim.setAbilityProfile(profile));
    sim.contactAuditEnabled = true;
    const target = sample(sim, limb, 'A01');
    const prior = sim.anchors(limb);
    assert.ok(sim.beginDirect(limb));
    for (let step = 0; step < 13 && sim.limbs[limb].contact?.hold.id !== 'A01'; step++) {
      aimOnScreen(sim, limb, target.point, .80);
      sim.stepPose();
    }
    const actual = sim.limbs[limb].contact;
    assert.equal(actual?.hold.id, 'A01');
    assert.ok(sim.contactAssist!.stability < SNAP.autoStability);
    assert.deepEqual(sim.anchors(limb), prior);
    assert.ok(distance(sim.rig.limbs[limb].end, actual.point) <= POSE_STAGE.contactTolerance);
    assert.ok(sim.support!.limbs[limb].demand > 0);
    sim.endStatic(false);
    sim.setLimbEnergy(limb, 0);
    sim.stepPose();
    assert.equal(sim.limbs[limb].contact, null);
    const log = sim.contactAudit.filter(({ limb: current, data }) => current === limb && data.target?.holdId === 'A01');
    const create = log.findIndex(({ stage }) => stage === 'created');
    const clear = log.findIndex(({ stage, reason }) => stage === 'cleared' && reason === 'exhausted');
    assert.ok(create >= 0 && clear > create);
  }
});

test('both feet on ordinary and small holds confirm automatically with actual toe load and unchanged pins', () => {
  for (const limb of ['leftFoot', 'rightFoot'] as const) for (const small of [false, true]) {
    const sign = limb === 'leftFoot' ? -1 : 1;
    const lab = wholeBodyLab(sign < 0 ? 'frontal-left' : 'frontal-right')!;
    const size = small ? v(.030, .025) : v(.12, .080);
    const route = { ...lab.route, holds: lab.route.holds.map((hold) => hold.id === 'A01' ? {
      ...hold, type: 'Foothold' as const, hands: false, feet: true, shape: 'wedge' as const, size, effective: scale(size, .88),
      position: v(.44 * sign, .71, .104), step: .89,
      contactPatches: { hand: [], foot: [{ style: 'toe' as const, center: v(), radius: scale(size, .86) }] },
    } : hold) };
    const sim = new Simulation(route);
    const target = sample(sim, limb, 'A01');
    const fixed = sim.anchors(limb);
    assert.ok(sim.beginDirect(limb));
    for (let step = 0; step < 26 && sim.limbs[limb].contact?.hold.id !== 'A01'; step++) {
      aimOnScreen(sim, limb, target.point, .85);
      sim.stepPose();
    }
    const contact = sim.limbs[limb].contact;
    assert.equal(contact?.hold.id, 'A01', sim.notice.text);
    assert.equal(sim.staticLimb, limb);
    assert.ok(sim.support!.limbs[limb].pressure > .5);
    assert.deepEqual(sim.anchors(limb), fixed);
    assert.ok(distance(sim.rig.limbs[limb].end, contact.point) <= POSE_STAGE.contactTolerance);
  }
});

test('left hand takes the original P01 Pinch on a legal vertical-wall stance with the joystick still held', () => {
  const sim = new Simulation({ ...TEST_WALL, finishHoldIds: [],
    segments: [{ id: 'test-wall', label: '0°', width: 2.84, length: 2.58, angle: 0, thickness: .16, origin: v() }],
    initialPose: { pelvis: v(.58, 1.12, .32), lean: 0, pitch: 0 },
    initialContacts: { leftHand: { holdId: 'J03', local: v(.08, .012) }, rightHand: { holdId: 'J02', local: v() },
      leftFoot: { holdId: 'F02', local: v() }, rightFoot: { holdId: 'F04', local: v() } } });
  const volume = sim.holdVolumes.find(({ id }) => id === 'P01')!;
  const target = panelContact(volume, wallPoint(volume.hold, v(-.013, .022)), 'leftHand')!;
  const controls = new PlayControls(sim);
  const pins = sim.anchors('leftHand');
  controls.select('leftHand');
  for (let i = 0; i < 75 && sim.limbs.leftHand.contact?.hold.id !== 'P01'; i++) {
    const { end } = sim.rig.limbs.leftHand;
    const delta = v(target.point.x - end.x, target.point.y - end.y);
    simulate(sim, controls, 1, scale(unit(delta), Math.min(1, Math.max(.32, length(delta) * 5))));
  }
  assert.equal(sim.staticLimb, 'leftHand');
  assert.equal(sim.limbs.leftHand.contact!.hold.id, 'P01');
  assert.deepEqual(sim.anchors('leftHand'), pins);
  assert.ok(distance(sim.directContactTrace!.finalTip!, sim.limbs.leftHand.contact!.point) < 1e-6);
});

test('ordinary and quality-rated right-hand grabs all use the same live static commit', () => {
  for (const [limit, expected] of [[.84, null], [.925, 'Good'], [1, 'Perfect']] as const) {
    const route = { ...CONTACT_LAB, holds: CONTACT_LAB.holds.map((hold) => hold.id !== 'T02' ? hold : {
      ...hold, contactPatches: { foot: [], hand: hold.contactPatches!.hand.map((patch) => ({
        ...patch, optimal: limit === 1 ? [{ center: patch.center, radius: patch.radius }]
          : [{ center: v(-.12, 0), radius: v(.01, .014) }],
        falloff: { distance: .05, scale: 0, exponent: 2, minimum: .75 },
        weak: limit < 1 ? [{ center: patch.center, radius: patch.radius, maximum: limit }] : undefined,
      })) },
    }) };
    const sim = new Simulation(route);
    const hand = 'rightHand';
    const target = sample(sim, hand, 'T02', .025);
    const controls = new PlayControls(sim);
    controls.select(hand);
    const events: string[] = [];
    sim.events.subscribe(({ type, limb, holdId }) => { if (limb === hand && holdId === 'T02') events.push(type); });
    for (let i = 0; i < 60 && sim.limbs[hand].contact?.hold.id !== 'T02'; i++) {
      const end = sim.inputPanel(hand)!.local(sim.rig.limbs[hand].end);
      const dest = sim.inputPanel(hand)!.local(target.point);
      const delta = v(dest.x - end.x, dest.y - end.y);
      simulate(sim, controls, 1, scale(unit(delta), Math.min(.88, Math.max(.25, length(delta) * 8))));
    }
    const contact = sim.limbs[hand].contact!;
    assert.equal(contact.hold.id, 'T02', sim.notice.text);
    assert.equal(contactQualityGrade(contact.quality), expected);
    assert.deepEqual(events, expected ? ['grip', 'Contact' + expected] : ['grip']);
    assert.equal(sim.staticLimb, hand);
    assert.ok(distance(contact.point, sim.rig.limbs[hand].end) < 1e-6);
  }
});

function continuousSurfaceApproach(lab: string, limb: Limb, holdId: string, x: number, y: number, released: Limb[] = []) {
  const route = trainingLab(lab)!;
  const sim = new Simulation(route);
  for (const id of released) assert.ok(sim.release(id));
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
  for (let tick = 1; tick <= 48; tick++) {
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
      assert.equal(sim.contactAssist?.trigger, released.length ? '补回支撑' : '稳定自动接触');
      assert.ok(distance(contact.point, sim.rig.limbs[limb].end) <= POSE_STAGE.contactTolerance);
      return { sim, contact, tick, failures };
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

test('full hand charge stays supported until the original pointer swipes up and release cannot launch a second move', () => {
  const sim = new Simulation(dynamicLab('reach')!);
  const controls = new PlayControls(sim);
  const point = sample(sim, 'rightHand', 'D01').point;
  const ran: string[] = [];
  sim.events.subscribe(({ type }) => ran.push(type));
  const target = { holdId: 'D01', point };
  const aim = sim.directionToTarget('rightHand', target);
  assert.ok(controls.begin('rightHand', 21, 0));
  assert.equal(controls.swipe(21, 120, v(120, 100), v(120, 50), 430, aim, target), false);
  assert.equal(controls.swipe(22, 500, v(120, 100), v(120, 50), 430, aim, target), false);
  assert.equal(controls.swipe(21, 500, v(120, 100), v(166, 62), 430, aim, target), false);
  controls.prepare(1100, aim, aim);
  assert.equal(controls.mode(1100), 'ChargedStaticMove');
  controls.prepare(1200, aim, aim);
  controls.prepare(1500, aim, aim);
  assert.equal(controls.mode(1500), 'ChargedStaticMove');
  assert.equal(sim.dynamic?.busy, false);
  assert.equal(ran.filter((event) => event === 'dynamic-ready').length, 1);
  assert.ok(controls.swipe(21, 1500, v(120, 100), v(121, 58), 430, aim, target));
  assert.equal(sim.dynamic?.busy, true);
  assert.equal(controls.swipe(21, 1520, v(120, 100), v(120, 48), 430, aim, target), false);
  controls.finish(21, true, 1530, aim, target);
  assert.equal(controls.pendingLimb, null);
  for (let n = 0; n < 40; n++) simulate(sim, controls, 1);
  assert.ok(ran.includes('burst') && ran.includes('foot-slip'));
  assert.equal(ran.filter((event) => event === 'burst').length, 1);
  assert.equal(sim.dynamic!.stats?.trigger?.kind, 'swipe');
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.ok(sim.checkCurrentPose().feasible);
});

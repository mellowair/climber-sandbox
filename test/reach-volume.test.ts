import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Simulation } from '../src/simulation.ts';
import { trainingLab } from '../src/training-lab.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { PlayControls } from '../src/play-controls.ts';
import { volumeContacts, volumeFaces } from '../src/volume-contact.ts';
import { currentSupports, supportDrive } from '../src/support-loads.ts';
import { add, blend, distance, scale, v } from '../src/math.ts';
import { checkPose } from '../src/pose-solver.ts';
import { LIMBS, limbMap } from '../src/model.ts';

const ticks = (sim: Simulation, n = 55) => { for (let i = 0; i < n; i++) sim.stepPose(); };
function intent(sim: Simulation, holdId: string, limb: 'leftHand' | 'rightHand' = 'rightHand') {
  const rock = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const target = { holdId, point: rock.point };
  return { limb, target, direction: sim.directionToTarget(limb, target), force: .82,
    mode: 'ChargedStaticMove' as const, adjust: false };
}

test('same local layout on 0, 30 and 45 degrees reaches A01 beyond the original shoulder with real body follow', () => {
  const template = trainingLab('reach-0')!;
  for (const angle of [0, 30, 45]) {
    const sim = new Simulation(trainingLab('reach-' + angle)!);
    assert.deepEqual(sim.wall.holds, template.holds);
    assert.equal(sim.wallAngle, angle);
    const command = intent(sim, 'A01');
    const before = sim.rig.limbs.rightHand;
    const pins = sim.anchors('rightHand');
    assert.ok(distance(before.root, command.target.point) > before.maxReach + .03);
    assert.ok(sim.execute(command), sim.notice.text);
    assert.equal(sim.reachDebug?.failure, null);
    assert.ok(distance(sim.reachDebug!.root, before.root) > .035);
    ticks(sim);
    assert.equal(sim.limbs.rightHand.contact?.hold.id, 'A01');
    assert.deepEqual(sim.anchors('rightHand'), pins);
    assert.ok(sim.checkCurrentPose().feasible);
  }
});

test('ordinary weak area on a large Jug is usable without a PERFECT feedback or larger reach', () => {
  const sim = new Simulation(trainingLab('reach-45')!);
  const events: string[] = [];
  sim.events.subscribe((event) => { if (event.holdId === 'A02') events.push(event.type); });
  assert.ok(sim.execute(intent(sim, 'A02', 'leftHand')));
  ticks(sim);
  assert.equal(sim.limbs.leftHand.contact?.hold.id, 'A02');
  assert.ok(sim.limbs.leftHand.contact!.quality < .40);
  assert.equal(sim.bodyState, 'Supported');
  assert.ok(events.includes('grip') && !events.includes('ContactPerfect'));
});

test('diagnostics distinguish impossible contact, constrained joint and missing support', () => {
  const sim = new Simulation(trainingLab('reach-45')!);
  const bad = intent(sim, 'F02');
  assert.equal(sim.execute(bad), false);
  assert.equal(sim.reachDebug?.failure, 'CONTACT_INVALID');
  const id = 'rightHand';
  const result = checkPose({ body: sim.body, abilities: sim.abilities, anchors: sim.anchors(id),
    current: sim.pose, previous: sim.rig, free: limbMap((limb) => sim.rig.limbs[limb].end),
    goals: { [id]: add(sim.rig.limbs[id].root, v(0,.014,.008)) }, mass: sim.mass,
    volumes: sim.holdVolumes, bounds: sim.wall.bounds, panels: sim.wallPanels }, sim.pose);
  assert.equal(result.goalLimit, 'JOINT_LIMIT');
  for (const limb of LIMBS) if (limb !== id) assert.ok(sim.release(limb));
  assert.equal(sim.execute(intent(sim, 'A01')), false);
  assert.equal(sim.reachDebug?.failure, 'SUPPORT_LIMIT');
});

test('unreachable length, a solid obstacle and insufficient muscle produce different codes', () => {
  const route = trainingLab('reach-45')!;
  route.holds.find(({ id }) => id === 'A01')!.position = v(.72,1.07,.75);
  const tooFar = new Simulation(route);
  assert.equal(tooFar.execute(intent(tooFar, 'A01')), false);
  assert.equal(tooFar.reachDebug?.failure, 'REACH_LIMIT');
  const blocked = new Simulation(dynamicLab('blocked')!);
  assert.equal(blocked.execute(intent(blocked, 'D01')), false);
  assert.equal(blocked.reachDebug?.failure, 'BLOCKED');
  const weak = new Simulation(trainingLab('reach-45')!);
  const profile = structuredClone(weak.profile);
  profile.limbs.rightHand.Strength = 0;
  assert.ok(weak.setAbilityProfile(profile));
  weak.setLimbEnergy('rightHand', 0);
  assert.equal(weak.execute(intent(weak, 'A01')), false);
  assert.equal(weak.reachDebug?.failure, 'STRENGTH_LIMIT');
});

test('triangle top and side establish contacts on the actual different surfaces', () => {
  for (const [holdId, limb, width, depth] of [['V02','rightFoot', .5,.50], ['V03','leftFoot', .05,.67]] as const) {
    const sim = new Simulation(trainingLab('technique')!);
    const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
    const surface = volumeFaces(volume).find(({ id }) => id === 'side-0')!;
    const [a,b,c,d] = surface.geometry.points;
    const point = blend(blend(a,b,width), blend(d,c,width), depth);
    assert.equal(volumeContacts(volume, 'leftHand', point, .01).length, 0);
    assert.ok(sim.debugReach(limb, add(point, scale(surface.geometry.normal,.005)), 'grip'), sim.notice.text);
    ticks(sim);
    assert.equal(sim.limbs[limb].contact?.volumeSurface?.id, 'side-0');
    assert.equal(sim.limbs[limb].contact?.placement?.footMode, holdId === 'V02' ? 'FullContact' : 'BraceContact');
    assert.ok(distance(sim.limbs[limb].contact!.point, point) < 1e-5);
    const load = sim.support!.limbs[limb];
    assert.ok(load.pressure > 0);
    assert.ok(load.frictionForce <= load.pressure * load.cone!.friction + 1e-5);
  }
});

test('native Volume pad contributes to the jump, is pushed off and yields a one-hand Jug catch', () => {
  const sim = new Simulation(trainingLab('volume-dyno')!);
  const foot = sim.limbs.leftFoot.contact!;
  assert.equal(foot.hold.type, 'Volume');
  assert.equal(foot.volumeSurface?.id, 'front');
  const command = intent(sim, 'D01');
  const drive = supportDrive(currentSupports(sim.limbs), sim.profile, 'rightHand', v(0,1), sim.fatigue, sim.rig);
  assert.ok(drive.shares.leftFoot > 0);
  let push = '';
  sim.events.subscribe((event) => { if (event.type === 'push') push = event.holdId ?? ''; });
  const controls = new PlayControls(sim);
  assert.ok(controls.begin('rightHand', 'touch', 0));
  controls.finish('touch', true, 1230, command.direction, command.target);
  ticks(sim, 48);
  assert.equal(push, foot.hold.id);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.equal(sim.posture.contacts.length, 1);
});

test('independent feet share a native Volume face using their actual footprints', () => {
  const template = trainingLab('technique')!;
  const route = { ...template, holds: template.holds.filter(({ id }) => !['V02','V03','T01','E01'].includes(id)).map((hold) =>
    hold.id !== 'T03' ? hold : { ...hold, type: 'Volume' as const, shape: 'triangle' as const, position: v(0,.74,.10),
      size: { x:.17, y:.12 }, rotationDeg: 180, contactPatches: { foot: [], hand: [] } }) };
  const sim = new Simulation(route);
  const pad = sim.holdVolumes.find(({ id }) => id === 'T03')!;
  for (const [limb, offset] of [['leftFoot',-.072],['rightFoot',.072]] as const) {
    assert.ok(sim.debugReach(limb, add(pad.point, v(offset,.025,.005)), 'grip'));
    ticks(sim);
    assert.equal(sim.limbs[limb].contact?.volumeSurface?.id, 'front');
  }
  assert.equal(sim.occupiedContacts('T03').length, 2);
  assert.ok(distance(sim.limbs.leftFoot.point, sim.limbs.rightFoot.point) > .12);
});

test('charging can be cancelled after ready; just under full sends only a static action', () => {
  const sim = new Simulation(trainingLab('reach-0')!);
  const control = new PlayControls(sim);
  const command = intent(sim, 'A01');
  assert.ok(control.begin('rightHand', 'touch', 0));
  control.prepare(1200, command.direction, command.direction);
  control.finish('touch', false, 1250, command.direction, command.target);
  control.finish('touch', true, 1255, command.direction, command.target);
  assert.equal(sim.actionBusy, false);
  assert.ok(control.begin('rightHand', 'touch', 1500));
  control.finish('touch', true, 2699, command.direction, command.target);
  assert.equal(sim.moveMode, 'ChargedStaticMove');
  assert.equal(sim.dynamic!.busy, false);
});

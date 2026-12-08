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
import { cooperativeDrive } from '../src/cooperative-drive.ts';
import { reachSectionRadius } from '../src/wall-segments.ts';
import { voiceCue } from '../src/climb-sound.ts';

const ticks = (sim: Simulation, n = 55) => { for (let i = 0; i < n; i++) sim.stepPose(); };

test('reach section uses wall normal rather than display depth at 0, 30 and 45 degrees', () => {
  for (const angle of [0, 30, 45]) {
    const sim = new Simulation(trainingLab('reach-' + angle)!);
    const panel = sim.wallPanels[0];
    const root = panel.at(v(.1, .46, .39));
    const target = panel.at(v(.25, .62, .09));
    assert.ok(Math.abs(reachSectionRadius(root, target, .65, panel) - Math.sqrt(.65 ** 2 - .30 ** 2)) < 1e-9);
  }
});

test('cooperative output requires an effective foot and reacts to coordination and strength', () => {
  const sim = new Simulation(trainingLab('reach-45')!);
  const baseline = structuredClone(sim.profile);
  const stronger = structuredClone(baseline);
  stronger.body.Coordination = 98;
  stronger.limbs.rightHand.Strength = 92;
  for (const limb of ['leftFoot', 'rightFoot'] as const) stronger.limbs[limb].Power = 96;
  const contacts = currentSupports(sim.limbs);
  const drive = (profile: typeof baseline, supports = contacts, limbs = 'rightHand' as typeof LIMBS[number], charge = .66) =>
    cooperativeDrive(limbs, v(0, 1), charge, supports, sim.rig, sim.support!, profile, sim.fatigue);
  assert.ok(drive(baseline));
  assert.ok(drive(stronger)!.output > drive(baseline)!.output);
  assert.equal(drive(stronger, contacts.filter(({ limb }) => limb.endsWith('Hand'))), null);
  assert.equal(drive(stronger, contacts, 'rightFoot', .90), null);
  assert.equal(drive(stronger, contacts, 'rightHand', 1), null);
});

test('character voice events resolve to separate replaceable files', () => {
  assert.equal(voiceCue({ type: 'effort-light', point: v() }), 'effort_light');
  assert.equal(voiceCue({ type: 'cooperative-drive', intensity: .7, point: v() }), 'effort_heavy');
  assert.equal(voiceCue({ type: 'burst', intensity: 3, point: v() }), 'dyno_effort');
  assert.equal(voiceCue({ type: 'impact', intensity: 70, point: v() }), 'catch_effort');
  assert.equal(voiceCue({ type: 'recovery', point: v() }), undefined);
  assert.equal(voiceCue({ type: 'grip', point: v() }), undefined);
});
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
  assert.ok(controls.swipe('touch', 1220, v(200, 200), v(200, 160), 430, command.direction, command.target));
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

test('charging can be cancelled after ready; a full charge without a swipe sends a supported action', () => {
  const sim = new Simulation(trainingLab('reach-0')!);
  const control = new PlayControls(sim);
  const command = intent(sim, 'A01');
  assert.ok(control.begin('rightHand', 'touch', 0));
  control.prepare(1200, command.direction, command.direction);
  control.finish('touch', false, 1250, command.direction, command.target);
  control.finish('touch', true, 1255, command.direction, command.target);
  assert.equal(sim.actionBusy, false);
  assert.ok(control.begin('rightHand', 'touch', 1500));
  control.finish('touch', true, 2900, command.direction, command.target);
  assert.equal(sim.moveMode, 'ChargedStaticMove');
  assert.equal(sim.dynamic!.busy, false);
});

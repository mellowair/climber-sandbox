import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Simulation } from '../src/simulation.ts';
import { trainingLab } from '../src/training-lab.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { bodyBlocksTarget, ClimbFade } from '../src/climb-visibility.ts';
import { soundCue, ClimbSound } from '../src/climb-sound.ts';
import { footSupportFactor } from '../src/foot-support.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { add, distance, length, rad, scale, unit, v } from '../src/math.ts';
import type { Limb } from '../src/model.ts';
import { bodyCollision, sweepBody } from '../src/body-collision.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { tracePanels, wallFrames } from '../src/wall-segments.ts';
import { snapContact } from '../src/contact-assist.ts';
import { holdVolume, traceHoldPath } from '../src/route-geometry.ts';
import { avoidancePaths, pathLength } from '../src/static-avoidance.ts';

const make = () => new Simulation(trainingLab('technique')!);

test('losing both hands cascades ordinary overhang feet immediately and leaves sound standing stances pinned', () => {
  for (const route of ['vertical', 'overhang', 'reach-30', 'reach-45']) {
    const sim = new Simulation(trainingLab(route)!);
    const before = sim.time;
    assert.ok(sim.release('leftHand'));
    assert.ok(sim.release('rightHand'));
    assert.equal(sim.time, before);
    assert.equal(sim.footSupportCheck?.feasible, route === 'vertical');
    assert.deepEqual(Object.keys(sim.anchors()), route === 'vertical' ? ['leftFoot', 'rightFoot'] : []);
    assert.equal(sim.bodyState, route === 'vertical' ? 'Supported' : 'Falling');
    if (route !== 'vertical') {
      assert.deepEqual(sim.supportCascade.map(({ cause }) => cause), ['manual','manual','foot-only','foot-only']);
      assert.equal(sim.dynamic!.velocity.y, 0);
      assert.equal(sim.support!.externalMagnitude, 0);
      sim.stepPose();
      assert.ok(sim.dynamic!.velocity.y < 0);
    }
  }
});

test('side-facing pressure on a 45° route cannot pin feet when the last hand slips', () => {
  const sim = new Simulation(trainingLab('reach-45')!);
  const normal = unit(v(-1, .20, .26));
  for (const id of ['leftFoot', 'rightFoot'] as const) {
    const contact = sim.limbs[id].contact!;
    sim.limbs[id].contact = { ...contact, normal, supportNormal: normal, volumeSurface: { id: 'side-bearing', outline: [], mode: 'friction', friction: .28, quality: .8 } };
  }
  assert.ok(sim.release('leftHand'));
  assert.ok(sim.release('rightHand'));
  assert.deepEqual(sim.anchors(), {});
  assert.equal(sim.bodyState, 'Falling');
  assert.ok(sim.footSupportCheck!.lift < .25 && sim.footSupportCheck!.force > .75);
  assert.deepEqual(sim.supportCascade.map(({ cause }) => cause), ['manual', 'manual', 'foot-only', 'foot-only']);
  for (let step = 0; step < 14; step++) {
    sim.stepPose();
    assert.deepEqual(sim.anchors(), {});
  }
});

test('ordinary feet whose surfaces face down on a roof cannot produce a hanging anchor', () => {
  const sim = new Simulation(trainingLab('reach-45')!);
  for (const id of ['leftFoot', 'rightFoot'] as const) {
    const contact = sim.limbs[id].contact!;
    const normal = v(0, -1);
    sim.limbs[id].contact = { ...contact, normal, wallNormal: normal, supportNormal: normal };
  }
  for (const id of ['leftHand', 'rightHand'] as const) assert.ok(sim.release(id));
  assert.deepEqual(sim.anchors(), {});
  assert.equal(sim.bodyState, 'Falling');
  assert.equal(sim.support!.externalMagnitude, 0);
});

test('a zero-stamina hand remains attached when current fatigued capacity still carries its load', () => {
  const sim = new Simulation(GYM_ROUTE);
  sim.setLimbEnergy('leftHand', 0, 70);
  sim.setLimbEnergy('rightHand', 0, 70);
  sim.stepPose();
  for (const id of ['leftHand', 'rightHand'] as const) {
    assert.ok(sim.limbs[id].contact);
    assert.ok(sim.support!.limbs[id].ratio < 1);
  }
});

test('exhausted hands peel in one tick, clear occupancy, and leave only real foot support', () => {
  for (const route of ['vertical', 'overhang', 'reach-45']) {
    const sim = new Simulation(trainingLab(route)!);
    const slips: string[] = [];
    sim.events.subscribe(({ type, limb, holdId }) => {
      if (type !== 'hand-slip') return;
      assert.equal(sim.limbs[limb!].contact, null);
      assert.equal(sim.limbs[limb!].phase, 'Free');
      assert.ok(sim.occupiedContacts(holdId).every(({ limb: occupant }) => occupant !== limb));
      slips.push(limb!);
    });
    sim.setLimbEnergy('leftHand', 0, 70);
    sim.setLimbEnergy('rightHand', 0, 70);
    sim.stepPose();
    assert.deepEqual(slips, ['leftHand', 'rightHand']);
    assert.equal(sim.time, 1 / 30);
    assert.deepEqual(Object.keys(sim.anchors()), route === 'vertical' ? ['leftFoot', 'rightFoot'] : []);
    assert.equal(sim.bodyState, route === 'vertical' ? 'Supported' : 'Falling');
    if (route !== 'vertical') assert.equal(sim.support!.externalMagnitude, 0);
  }
});

test('one-hand release redistributes support and last contact preserves actual velocity before gravity', () => {
  const sim = new Simulation(trainingLab('vertical')!);
  const other = sim.anchors().rightHand;
  assert.ok(sim.release('leftHand'));
  sim.stepPose();
  assert.equal(sim.anchors().leftHand, undefined);
  assert.deepEqual(sim.anchors().rightHand, other);
  assert.equal(length(sim.support!.forces.leftHand), 0);
  assert.ok(sim.release('leftFoot') && sim.release('rightFoot'));
  const velocity = v(.27, -.18, .11);
  sim.velocity = velocity;
  sim.angularVelocity = .48;
  sim.yawVelocity = -.37;
  assert.ok(sim.release('rightHand'));
  assert.deepEqual(sim.dynamic!.velocity, velocity);
  assert.equal(sim.dynamic!.angularVelocity, .48);
  assert.equal(sim.dynamic!.swingYaw, -.37);
  sim.stepPose();
  assert.ok(sim.dynamic!.velocity.y < velocity.y);
});

test('fatigued feet on an overhang peel when the core cannot maintain tension', () => {
  for (const core of [0,100]) {
    const sim = new Simulation(trainingLab('body-turn')!);
    const profile = abilityPreset('extreme');
    profile.body.Core = core;
    assert.ok(sim.setAbilityProfile(profile));
    for (const foot of ['leftFoot', 'rightFoot'] as const) sim.setLimbEnergy(foot, 8, 35);
    const y = sim.pose.pelvis.y;
    for (let i = 0; i < 28; i++) sim.stepPose();
    assert.equal(sim.supportCascade.some(({ cause }) => cause === 'tension'), core === 0);
    assert.ok(sim.limbs.leftHand.contact && sim.limbs.rightHand.contact);
    if (core === 0) assert.ok(sim.pose.pelvis.y < y);
    else assert.ok(sim.limbs.leftFoot.contact && sim.limbs.rightFoot.contact);
  }
});

test('static charge routes the intended hand around an ordinary rock or Volume and charges only the routed surplus', () => {
  for (const [limb, target, blocker] of [['rightHand','O01','B01'], ['leftHand','O02','B02']] as const) {
    const sim = new Simulation(trainingLab('avoidance')!);
    const volume = sim.holdVolumes.find(({ id }) => id === target)!;
    const point = panelContact(volume, volume.hold.position, limb)!.point;
    const anchors = sim.anchors(limb);
    assert.ok(sim.execute({ limb, direction: v(1), force: .70, charge: .70, adjust: false,
      mode: 'ChargedStaticMove', target: { holdId: target, point } }), sim.notice.text);
    const report = sim.avoidance!;
    assert.equal(report.obstacle, blocker);
    assert.ok(pathLength(report.path) > pathLength(report.original));
    for (let i = 0; i < 50 && sim.actionBusy; i++) {
      sim.stepPose();
      assert.deepEqual(sim.anchors(limb), anchors);
      assert.ok(sim.checkCurrentPose().feasible);
    }
    assert.equal(sim.limbs[limb].contact?.hold.id, target);
    assert.ok(report.extra > .1);
  }
});

test('holding the joystick routes around the obstacle without selecting another target', () => {
  const sim = new Simulation(trainingLab('avoidance')!);
  const rock = sim.holdVolumes.find(({ id }) => id === 'O01')!;
  assert.ok(sim.beginDirect('rightHand'));
  const anchors = sim.anchors('rightHand');
  let bypass = false;
  for (let i = 0; i < 100 && sim.staticLimb; i++) {
    if (sim.limbs.rightHand.contact?.hold.id === 'O01') { sim.endStatic(); break; }
    const here = rock.panel!.local(sim.rig.limbs.rightHand.end);
    const delta = v(rock.hold.position.x - here.x, rock.hold.position.y - here.y);
    if (length(delta) < .04) { sim.endStatic(); break; }
    sim.aimStatic(scale(unit(delta), Math.min(1, .3 + length(delta) * 4)));
    sim.stepPose();
    bypass ||= !!sim.avoidance?.path.length;
    assert.ok(sim.checkCurrentPose().feasible);
    assert.deepEqual(sim.anchors('rightHand'), anchors);
  }
  for (let i = 0; i < 12; i++) sim.stepPose();
  assert.ok(bypass && sim.avoidance!.extra > 0);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'O01');
});

test('a physical side detour has a finite flexibility budget and can remain impossible', () => {
  const source = trainingLab('avoidance')!.holds.find(({ id }) => id === 'B01')!;
  const from = v(-.26, 1.5, .17), to = v(.26, 1.5, .17);
  const determine = (width: number, flexibility: number) => {
    const rock = holdVolume({ ...source, position: v(0, 1.5, .67), size: v(.09, width) });
    const hit = traceHoldPath([rock], from, to)!;
    return avoidancePaths(from, to, hit, [rock], [], undefined, .042, flexibility);
  };
  assert.equal(determine(.272, 0).length, 0);
  assert.ok(determine(.272, 100).length > 0);
  assert.equal(determine(.40, 100).length, 0);
});

test('turning shifts both shoulder and hip in depth while 60, 80 and 100 retain identical pins', () => {
  const sample = (preset: 'normal' | 'enhanced' | 'extreme') => {
    const sim = new Simulation(trainingLab('body-turn')!);
    assert.ok(sim.setAbilityProfile(abilityPreset(preset)));
    const pins = sim.anchors(), old = sim.rig;
    assert.ok(sim.shiftBody(v(), 0, 0, rad(15)), sim.notice.text);
    assert.deepEqual(sim.anchors(), pins);
    assert.ok(Math.abs(sim.rig.limbs.rightHand.root.z - old.limbs.rightHand.root.z) > .036);
    assert.ok(Math.abs(sim.rig.limbs.rightFoot.root.z - old.limbs.rightFoot.root.z) > .020);
    assert.ok(sim.checkCurrentPose().feasible);
    return { pins, grip: sim.support!.limbs.rightHand.gripCapacity, core: sim.support!.core.ratio };
  };
  const [normal, enhanced, extreme] = ['normal','enhanced','extreme'].map((key) => sample(key as 'normal' | 'enhanced' | 'extreme'));
  assert.deepEqual(normal.pins, enhanced.pins);
  assert.deepEqual(normal.pins, extreme.pins);
  assert.ok(normal.grip < enhanced.grip && enhanced.grip < extreme.grip);
  assert.ok(normal.core > enhanced.core && enhanced.core > extreme.core);
});

test('the roof edge stops a head sphere outside the old centerline and catches a full-body sweep', () => {
  const sim = new Simulation(GYM_ROUTE);
  const [roof] = wallFrames({ ...GYM_ROUTE, segments: [{ ...GYM_ROUTE.segments!.at(-1)!, after: undefined, origin: v(0, 4, 1) }], holds: [] });
  const edge = roof.at(v(0, roof.segment.length + .034, .104));
  assert.equal(tracePanels([roof], edge, edge, .083), undefined);
  const near = bodyCollision(sim.body, { ...sim.rig, head: edge }, [roof], []);
  assert.equal(near?.part, 'head');
  assert.equal(near?.obstacle, 'roof');
  assert.ok(near.depth > .017 && near.normal.y < -.6);
  const from = { ...sim.rig, head: roof.at(v(0, .4, .2)) };
  const to = { ...sim.rig, head: roof.at(v(0, .4, -.32)) };
  assert.equal(bodyCollision(sim.body, from, [roof], []), undefined);
  assert.equal(bodyCollision(sim.body, to, [roof], []), undefined);
  assert.equal(sweepBody(sim.body, from, to, [roof], [])?.part, 'head');
});

test('the authored training rail allows TOP on two ordinary grips without foot supports', () => {
  const base = trainingLab('vertical')!;
  const jug = base.holds.find(({ id }) => id === 'T06')!;
  const sim = new Simulation({ ...base, holds: [...base.holds.slice(0, 2), { ...jug, position: v(0,.75,.19), grip: 1.3,
    contactPatches: { foot: [], hand: [{ ...jug.contactPatches!.hand[0], optimal: [{ center: v(), radius: v(.058,.042) }],
      falloff: { distance: .14, scale: .4, exponent: 2, minimum: .2 } }] } }],
    initialContacts: { ...base.initialContacts, leftHand: { holdId: 'T06', local: v(-.125) }, rightHand: { holdId: 'T06', local: v(.125) } } });
  assert.ok(sim.limbs.leftHand.contact!.quality < .95);
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  assert.ok(sim.release('leftFoot') && sim.release('rightFoot'));
  for (let i = 0; i < 15; i++) sim.stepPose();
  assert.ok(sim.topTime > 0 && sim.topTime < 1 && !sim.completed);
  assert.ok(sim.release('rightHand'));
  sim.stepPose();
  assert.equal(sim.topTime, 0);
  for (let i = 0; i < 30; i++) sim.stepPose();
  assert.ok(!sim.completed && !events.includes('finish'));
  assert.ok(sim.resetAttempt() && sim.release('leftFoot') && sim.release('rightFoot'));
  for (let i = 0; i < 45; i++) sim.stepPose();
  assert.equal(sim.completion?.holdId, 'T06');
  assert.deepEqual(Object.keys(sim.anchors()), ['leftHand', 'rightHand']);
  const snapshot = sim.completion;
  for (let i = 0; i < 45; i++) sim.stepPose();
  assert.equal(sim.time, snapshot.time);
  assert.equal(sim.canOperate, false);
  assert.deepEqual(snapshot.stamina, Object.fromEntries(Object.entries(sim.limbs).map(([id, limb]) => [id, limb.stamina])));
  assert.equal(events.filter((type) => type === 'finish').length, 1);
  assert.ok(soundCue({ type: 'finish', point: v() }));
  assert.ok(sim.resetAttempt());
  assert.equal(sim.completion, null);
  assert.equal(sim.topTime, 0);
});

test('wide holds have actual optimal areas, while a precision Crimp still rewards centered placement', () => {
  const route = new Simulation(trainingLab('overhang')!);
  const big = route.holdVolumes.find(({ id }) => id === 'T06')!;
  const foot = route.holdVolumes.find(({ id }) => id === 'T03')!;
  const sample = panelContact(big, wallPoint(big.hold, v(.105,.012)), 'rightHand')!;
  assert.equal(sample.quality, 1);
  assert.equal(sample.optimalDistance, 0);
  const reading = snapContact({ mode: 'DirectMove', limb: 'rightHand', origin: sample.point, direction: v(1), speed: .1,
    stability: .9, control: 60, volumes: [big], manual: sample, accepts: () => true });
  assert.deepEqual(reading.candidate?.point, sample.point);
  assert.equal(reading.correction, 0);
  assert.equal(panelContact(foot, wallPoint(foot.hold, v(.080,.016)), 'leftFoot')?.quality, 1);
  assert.equal(panelContact(big, wallPoint(big.hold, v(.218)), 'rightHand'), null);
  const match = new Simulation(trainingLab('match')!);
  const small = match.holdVolumes.find(({ id }) => id === 'M04')!;
  const edge = panelContact(small, wallPoint(small.hold, v(.031)), 'rightHand')!;
  assert.ok(edge.quality < .65 && edge.optimalDistance! > .02);
  assert.ok(reading.radius > snapContact({ mode: 'DirectMove', limb: 'rightHand', origin: edge.point, direction: v(1), speed: .1,
    stability: .9, control: 60, volumes: [small], manual: edge, accepts: () => true }).radius);
});

test('preferred and weak zones are quality layers and resizing moves them with the visible solid', () => {
  const sim = new Simulation(trainingLab('overhang')!);
  const original = sim.holdVolumes.find(({ id }) => id === 'T06')!;
  const patch = original.hold.contactPatches!.hand[0];
  const optimal = patch.optimal![0];
  const next = { ...patch, optimal: [{ ...optimal, radius: v(.095,.032) }],
    preferred: [{ center: v(.135,.025), radius: v(.017,.012), quality: .84 }],
    weak: [{ center: v(-.166), radius: v(.018,.014), maximum: .40 }],
    falloff: { distance: .049, scale: .42, exponent: 2, minimum: .18 } };
  assert.ok(sim.editHold('T06', { contactPatches: { hand: [next], foot: [] } }));
  const get = () => sim.holdVolumes.find(({ id }) => id === 'T06')!;
  const quality = (x: number, y = 0) => panelContact(get(), wallPoint(get().hold, v(x,y)), 'rightHand')?.quality;
  assert.equal(quality(.135,.025), .84);
  assert.ok(quality(-.166)! <= .40);
  assert.equal(quality(.218), undefined);
  const before = get();
  const size = { x: before.hold.size.x * 1.1, y: before.hold.size.y };
  const effective = { x: before.hold.effective.x * 1.1, y: before.hold.effective.y };
  assert.ok(sim.editHold('T06', { size, effective }));
  const rebuilt = get();
  assert.ok(Math.abs((rebuilt.worldMax.x - rebuilt.worldMin.x) - (original.worldMax.x - original.worldMin.x) * 1.1) < 1e-8);
  assert.equal(rebuilt.hold.contactPatches!.hand[0].radius.x, next.radius.x * 1.1);
  assert.equal(quality(.135 * 1.1,.025), .84);
});
function reach(sim: Simulation, limb: Limb, holdId: string, x = 0, y = 0) {
  const hold = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const point = hold.panel!.at(wallPoint(hold.hold, v(x, y)));
  assert.ok(sim.debugReach(limb, point, 'grip'), sim.notice.text);
  for (let i = 0; i < 36; i++) sim.stepPose();
  assert.equal(sim.limbs[limb].contact?.hold.id, holdId);
  return sim.limbs[limb].contact!;
}

test('a full and a partial foot coexist on the same hold, with separate fixed world positions', () => {
  const sim = make();
  const first = reach(sim, 'leftFoot', 'T03', -.052);
  const second = reach(sim, 'rightFoot', 'T03', .063);
  assert.equal(sim.limbs.leftFoot.contact?.placement?.footMode, 'FullContact');
  assert.equal(second.placement?.footMode, 'PartialContact');
  assert.ok(second.placement!.coverage! > 0 && second.placement!.coverage! < .75);
  assert.equal(distance(first.point, sim.limbs.leftFoot.contact!.point), 0);
  assert.equal(sim.occupiedContacts('T03').length, 2);
  assert.ok(distance(first.point, second.point) > .09);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('the same edge allows full, partial and brace contacts with progressively less support', () => {
  const supportAt = (x: number, y = 0) => {
    const sim = make();
    const placement = reach(sim, 'leftFoot', 'E01', x, y).placement!;
    return { mode: placement.footMode, support: sim.support!.limbs.leftFoot, pose: sim.checkCurrentPose() };
  };
  const full = supportAt(0);
  const partial = supportAt(.087);
  const brace = supportAt(.123, .03);
  assert.deepEqual([full.mode, partial.mode, brace.mode], ['FullContact', 'PartialContact', 'BraceContact']);
  assert.ok(full.support.gripCapacity > partial.support.gripCapacity && partial.support.gripCapacity > brace.support.gripCapacity);
  assert.ok(brace.support.gripCapacity > 0 && brace.pose.feasible);
});

test('bare wall support supplies bounded pressure and friction, and vanishes when released', () => {
  const sim = make();
  const panel = sim.wallPanels[0], p = panel.at(v(-.42,.66,.015));
  assert.ok(sim.debugReach('leftFoot', p, 'grip'), sim.notice.text);
  for (let i = 0; i < 45; i++) sim.stepPose();
  const contact = sim.limbs.leftFoot.contact!;
  const item = sim.support!.limbs.leftFoot;
  assert.equal(contact.placement?.footMode, 'WallSmear');
  assert.ok(item.pressure > 0 && item.frictionForce > 0 && item.frictionForce <= item.cone!.friction * item.pressure + 1e-7);
  assert.equal(footSupportFactor(contact, add(contact.point, panel.up)), 0);
  assert.ok(sim.release('leftFoot'));
  assert.deepEqual(sim.support!.forces.leftFoot, v());
});

test('the 0 and 25 degree labs share rock geometry and starting contacts, with different loads', () => {
  const vertical = new Simulation(trainingLab('vertical')!);
  const overhang = new Simulation(trainingLab('overhang')!);
  assert.equal(vertical.wallAngle, 0);
  assert.equal(overhang.wallAngle, 25);
  assert.deepEqual(vertical.wall.holds, overhang.wall.holds);
  assert.deepEqual(vertical.wall.initialContacts, overhang.wall.initialContacts);
  assert.deepEqual(vertical.profile, overhang.profile);
  assert.deepEqual(vertical.support!.gravity, overhang.support!.gravity);
  assert.ok(vertical.checkCurrentPose().feasible && overhang.checkCurrentPose().feasible);
  assert.ok(overhang.support!.core.ratio > vertical.support!.core.ratio + .01);
  assert.notDeepEqual(vertical.support!.forces.leftFoot, overhang.support!.forces.leftFoot);
  const standard = vertical.support!.limbs.rightHand.muscleCapacity;
  assert.ok(vertical.setAbilityProfile(abilityPreset('strength')));
  assert.ok(vertical.support!.limbs.rightHand.muscleCapacity > standard * 2);
  assert.ok(vertical.setAbilityProfile(abilityPreset('grip')));
  assert.ok(vertical.support!.limbs.rightHand.baseGrip > vertical.support!.limbs.rightHand.baseStrength * 2);
});

test('occlusion fades only the depth-verified part, and that part recovers over 100 ms', () => {
  assert.ok(bodyBlocksTarget(.4, .1, .1));
  assert.ok(!bodyBlocksTarget(.1, .4, .2));
  assert.ok(!bodyBlocksTarget(.4, .1, .29));
  const fade = new ClimbFade({ opacity: .35 });
  fade.update('torso', true, true, 0);
  assert.equal(fade.update('head', true, false, 100), 1);
  assert.equal(fade.update('torso', true, true, 100), .35);
  fade.update('torso', true, false, 100);
  assert.ok(fade.update('torso', true, false, 150) > .35);
  assert.equal(fade.update('torso', true, false, 200), 1);
});

test('sound prioritizes real impact or perfect feedback and coalesces a single contact per limb', async () => {
  const event = { limb: 'rightHand', holdId: 'G', point: v() } as const;
  const audio = new ClimbSound({ actionAudio: true });
  audio.play({ ...event, type: 'grip' });
  audio.play({ ...event, type: 'ContactPerfect' });
  await Promise.resolve();
  assert.match(audio.latest, /^perfect_grip/);
  assert.ok(soundCue({ ...event, type: 'impact', intensity: 610 })!.level > soundCue({ ...event, type: 'impact', intensity: 25 })!.level);
  assert.equal(soundCue({ ...event, type: 'foot-friction' })!.sample, 'foot_friction');
});

test('the game audio defaults to recorded breathing without dispatching any temporary action cue', async () => {
  const audio = new ClimbSound();
  for (const type of ['grip', 'step', 'ContactPerfect', 'HandMatch', 'burst', 'impact', 'finish'] as const) {
    audio.play({ type, limb: 'rightHand', holdId: 'G', point: v(), intensity: 620 });
  }
  await Promise.resolve();
  assert.equal(audio.latest, '—');
});

test('the recorded tap plays for each perfect hand event and skips feet, ordinary contacts and mute', () => {
  const audio = new ClimbSound();
  const buffer = {};
  let starts = 0;
  Object.assign(audio, { perfectHandTap: buffer, master: {}, audio: {
    state: 'running', createGain: () => ({ gain: { value: 0 }, connect() {}, disconnect() {} }),
    createBufferSource: () => ({ buffer: null, connect(node: object) { return node; }, disconnect() {},
      start() { assert.equal(this.buffer, buffer); starts++; } }),
  } });
  const point = v();
  audio.play({ type: 'ContactGood', limb: 'leftHand', point });
  audio.play({ type: 'grip', limb: 'rightHand', point });
  audio.play({ type: 'ContactPerfect', limb: 'rightFoot', point });
  assert.equal(starts, 0);
  for (const limb of ['leftHand', 'rightHand'] as const) audio.play({ type: 'ContactPerfect', limb, point });
  assert.equal(starts, 2);
  audio.muted = true;
  audio.play({ type: 'ContactPerfect', limb: 'leftHand', point });
  assert.equal(starts, 2);
});

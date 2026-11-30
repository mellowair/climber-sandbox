import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Simulation } from '../src/simulation.ts';
import { trainingLab } from '../src/training-lab.ts';
import { wallPoint } from '../src/holds.ts';
import { bodyBlocksTarget, ClimbFade } from '../src/climb-visibility.ts';
import { soundCue, ClimbSound } from '../src/climb-sound.ts';
import { footSupportFactor } from '../src/foot-support.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { add, distance, v } from '../src/math.ts';
import type { Limb } from '../src/model.ts';

const make = () => new Simulation(trainingLab('technique')!);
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
  const audio = new ClimbSound();
  audio.play({ ...event, type: 'grip' });
  audio.play({ ...event, type: 'ContactPerfect' });
  await Promise.resolve();
  assert.match(audio.latest, /^perfect_grip/);
  assert.ok(soundCue({ ...event, type: 'impact', intensity: 610 })!.level > soundCue({ ...event, type: 'impact', intensity: 25 })!.level);
  assert.equal(soundCue({ ...event, type: 'foot-friction' })!.sample, 'foot_friction');
});

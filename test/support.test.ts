import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, cross, distance, dot, length, scale, sub, unit, v } from '../src/math.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { limbMap, LIMBS } from '../src/model.ts';
import type { Contact, Limb, LimbMap } from '../src/model.ts';
import { Simulation } from '../src/simulation.ts';
import { supportCone } from '../src/support-cone.ts';
import { assessSupport, evaluateSupport, worldGravity } from '../src/support-loads.ts';
import { abilityPreset, abilityProfile, abilityScale } from '../src/support-profile.ts';
import type { AbilityProfile } from '../src/support-profile.ts';
import type { Support } from '../src/loads.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import { planDynamic } from '../src/dynamic-plan.ts';

const fatigue = limbMap(() => 1);
const gym = new Simulation(GYM_ROUTE);
const standard = abilityProfile();
const anchor = (limb: Limb, contact: Contact): Support => ({ limb, contact, strength: 1 });
const contacts = () => LIMBS.map((id) => anchor(id, gym.limbs[id].contact!));
const state = (load: ReturnType<typeof evaluateSupport>, holds: Support[]) => assessSupport(load, holds, 60).state;
const fit = (holds: Support[], profile = standard, center = gym.rig.centerOfMass, weightKg = 70, capacity: LimbMap<number> = fatigue) =>
  evaluateSupport({ rig: { ...gym.rig, centerOfMass: center }, body: { ...gym.body, weightKg }, contacts: holds, profile, fatigue: capacity });
const ticks = (sim: Simulation, count: number) => { for (let i = 0; i < count; i++) sim.stepPose(); };

function singleHand(limb: 'leftHand' | 'rightHand', type: 'Jug' | 'Sloper' | 'Crimp', grip: number): Support {
  const hold = { ...gym.limbs[limb].contact!.hold, type, grip, preferredDirection: v(0, 1, -.08), toleranceDeg: 100 };
  return anchor(limb, { hold, point: v(0, 2.4, .2), quality: 1, preferredWorldDirection: hold.preferredDirection,
    style: type === 'Sloper' ? 'sloper' : type === 'Crimp' ? 'crimp' : 'jug', wallNormal: v(0, 0, 1), normal: v(0, 0, 1) });
}

test('support profiles have independent limbs, a nonlinear neutral curve and no foot Grip', () => {
  assert.equal(abilityScale(0), .25);
  assert.equal(abilityScale(60), 1);
  assert.ok(abilityScale(100) > 2.3);
  const preset = abilityPreset('right');
  assert.equal(preset.limbs.rightHand.Grip, 100);
  assert.equal(preset.limbs.leftHand.Grip, 60);
  assert.equal(preset.limbs.leftFoot.Grip, undefined);
  assert.equal(abilityPreset('left').limbs.leftHand.Strength, 100);
  const sim = new Simulation(GYM_ROUTE);
  assert.equal(sim.setAbilityProfile(preset), true);
  assert.equal(sim.support!.limbs.leftHand.baseStrength, 120);
  assert.equal(sim.support!.limbs.rightHand.baseStrength, 280);
  assert.equal(sim.reset(), true);
  assert.deepEqual(sim.profile, preset);
  preset.limbs.rightHand.Grip = Infinity;
  assert.equal(sim.setAbilityProfile(preset), false);
});

test('two Jug contacts balance a normal hanging climber; weak Crimp exceeds hard limits', () => {
  const center = v(0, 1.65, .2);
  const left = singleHand('leftHand', 'Jug', .98);
  const right = singleHand('rightHand', 'Jug', .98);
  left.contact = { ...left.contact, point: v(-.25, 2.4, .2) };
  right.contact = { ...right.contact, point: v(.25, 2.4, .2) };
  const holds = [left, right];
  const load = fit(holds, standard, center);
  assert.equal(state(load, holds), 'Stable');
  assert.ok(load.normalizedForce < .05);
  assert.ok(load.limbs.leftHand.demand > 25 && load.limbs.rightHand.demand > 25);
  const weak = [singleHand('rightHand', 'Crimp', .25)];
  assert.equal(state(fit(weak, standard, center), weak), 'Unstable');
});

test('a strong right hand can hold an aligned Sloper while the normal or upgraded left hand cannot', () => {
  const right = [singleHand('rightHand', 'Sloper', .47)];
  const left = [singleHand('leftHand', 'Sloper', .47)];
  const center = v(0, 1.65, .2);
  assert.notEqual(state(fit(right, standard, center), right), 'Stable');
  assert.equal(state(fit(right, abilityPreset('right'), center), right), 'Stable');
  assert.equal(state(fit(left, abilityPreset('right'), center), left), state(fit(left, standard, center), left));
  assert.equal(state(fit(left, abilityPreset('left'), center), left), 'Stable');
});

test('independent Grip and Strength upgrades can leave the other as a bottleneck', () => {
  const holds = [singleHand('rightHand', 'Sloper', .47)];
  const center = v(0, 1.65, .2);
  const profile = abilityProfile();
  profile.limbs.rightHand.Strength = 100;
  const strong = fit(holds, profile, center, 105).limbs.rightHand;
  assert.ok(strong.gripRatio > strong.muscleRatio && strong.gripCapacity < strong.muscleCapacity);
  profile.limbs.rightHand.Strength = 60;
  profile.limbs.rightHand.Grip = 100;
  const grip = fit(holds, profile, center, 105).limbs.rightHand;
  assert.ok(grip.muscleRatio > grip.gripRatio && grip.muscleRatio > 1);
  const none = fit(holds, profile, center, 105, limbMap(() => 0)).limbs.rightHand;
  assert.equal(none.capacity, 0);
  assert.ok(Number.isFinite(none.ratio));
});

test('ordinary foot and friction support obey positive normal and Coulomb constraints in world space', () => {
  const foot = gym.limbs.leftFoot.contact!;
  const normal = unit(v(0, -.80, .60));
  const up = unit(v(0, .60, .80));
  const hold = { ...foot.hold, support: { foot: { mode: 'friction' as const, friction: .50 } } };
  const contact: Contact = { ...foot, hold, wallNormal: normal, normal, wallUp: up, supportNormal: undefined };
  const cone = supportCone('leftFoot', contact);
  for (const ray of cone.rays) {
    const pressure = dot(normal, ray);
    assert.ok(pressure > 0);
    assert.ok(length(sub(ray, scale(normal, pressure))) <= cone.friction * pressure + 1e-8);
    assert.ok(dot(cone.wall, ray) >= -1e-8);
  }
  const impossible = { ...contact, allowedWorldDirections: [scale(normal, -1), v(1), v(0, 1)] };
  assert.deepEqual(supportCone('leftFoot', impossible).rays, []);
  const overhang = [anchor('leftFoot', contact), anchor('rightFoot', { ...contact, point: add(contact.point, v(.27)) })];
  const load = fit(overhang, abilityPreset('right'), add(contact.point, v(.13, .65)));
  assert.equal(state(load, overhang), 'Unstable');
  for (const item of overhang) assert.ok(dot(load.forces[item.limb], normal) >= -1e-8);
  const slabNormal = unit(v(0, .50, .87));
  const slab = [{ ...overhang[0], contact: { ...foot, hold, normal: slabNormal, wallNormal: slabNormal, supportNormal: v(0,1) } }];
  assert.equal(state(fit(slab, standard, add(foot.point, v(0, .65))), slab), 'Stable');
});

test('the numerical step keeps balanced real contacts and releases unsupported toes to ground', () => {
  const slab = new Simulation(GYM_ROUTE);
  for (const id of LIMBS) if (id !== 'rightFoot') assert.ok(slab.release(id));
  const point = slab.limbs.rightFoot.contact!.point;
  ticks(slab, 96);
  assert.equal(slab.supportState, 'Stable');
  assert.equal(distance(slab.limbs.rightFoot.contact!.point, point), 0);
  const weak = new Simulation(GYM_ROUTE);
  const events: string[] = [];
  weak.events.subscribe(({ type }) => events.push(type));
  weak.setFatigue('leftFoot', 0);
  weak.setFatigue('rightFoot', 0);
  weak.release('leftHand');
  weak.release('rightHand');
  ticks(weak, 100);
  assert.equal(weak.bodyState, 'Failed');
  assert.ok(weak.lastSupportRelease?.reason);
  assert.equal(events.filter((type) => type === 'foot-slip').length, 2);
  assert.equal(events.filter((type) => type === 'land').length, 1);
  assert.ok(weak.reset());
  assert.deepEqual(weak.fatigue, fatigue);
  assert.equal(weak.posture.contacts.length, 4);
});

test('sealed static contact still gets released when its authored force cone cannot support the body', () => {
  const sim = new Simulation(GYM_ROUTE);
  const id = 'rightFoot';
  const hold = sim.limbs[id].contact!.hold;
  assert.ok(sim.editHold(hold.id, { support: { foot: { mode: 'friction', directions: [v(0,0,-1)] } } }));
  for (const limb of LIMBS) if (limb !== id) sim.release(limb);
  ticks(sim, 85);
  assert.equal(sim.lastSupportRelease?.limb, id);
  assert.equal(sim.bodyState, 'Failed');
});

test('wall-angle data rotate individual bases while global gravity stays vertical', () => {
  const foot = gym.limbs.rightFoot.contact!;
  const hand = gym.limbs.rightHand.contact!;
  assert.notEqual(foot.hold.wallRegion, hand.hold.wallRegion);
  assert.ok(distance(supportCone('rightFoot', foot).wall, supportCone('rightHand', hand).wall) > .1);
  assert.deepEqual(worldGravity(70), v(0, -100));
  assert.deepEqual(worldGravity(105), v(0, -150));
  const anchors = contacts();
  const load = fit(anchors);
  const torque = anchors.reduce((acc, { limb, contact }) => add(acc, cross(sub(contact.point, gym.rig.centerOfMass), load.forces[limb])), v());
  assert.ok(distance(torque, load.residualMoment) < 1e-8);
  const weighted = fit(anchors, standard, gym.rig.centerOfMass, 105);
  assert.ok(weighted.externalMagnitude > load.externalMagnitude * 1.4);
  assert.deepEqual(fit(anchors), load);
});

test('a changed stance and a free leg change the load distribution, with zero force from the free limb', () => {
  const sim = new Simulation(GYM_ROUTE);
  sim.release('leftFoot');
  const original = sim.support!;
  const center = sim.rig.centerOfMass;
  assert.ok(sim.debugReach('leftFoot', add(sim.rig.limbs.leftFoot.end, v(.18, .04, .15)), 'free'));
  ticks(sim, 17);
  const result = sim.support!;
  assert.ok(distance(sim.rig.centerOfMass, center) > .006);
  assert.equal(length(result.forces.leftFoot), 0);
  assert.ok(result.limbs.leftFoot.muscle > 0);
  assert.ok(distance(result.forces.rightHand, original.forces.rightHand) > .1);
  const core = abilityPreset('core');
  const load = fit(contacts(), core);
  assert.ok(load.core.capacity > fit(contacts()).core.capacity * 2);
  assert.deepEqual(load.forces, fit(contacts()).forces);
});

test('contact quality uses actual patch offsets and multiple optima when computing capacity', () => {
  const vol = gym.holdVolumes.find(({ id }) => id === 'J02')!;
  const [patch] = vol.hold.contactPatches!.hand;
  const better = panelContact(vol, wallPoint(vol.hold, patch.center), 'rightHand')!;
  const edge = panelContact(vol, wallPoint(vol.hold, { x: patch.center.x, y: patch.center.y + .85 * patch.radius.y }), 'rightHand')!;
  assert.ok(edge.quality < better.quality);
  const stance = (contact: Contact) => fit([anchor('rightHand', contact)], standard, sub(contact.point, v(0,.55))).limbs.rightHand;
  assert.ok(stance(better).gripCapacity > stance(edge).gripCapacity);
  assert.equal(panelContact(vol, wallPoint(vol.hold, { x: patch.center.x, y: patch.center.y + 1.3 * patch.radius.y }), 'rightHand'), null);
  const rescue = new Simulation(dynamicLab('rescue')!);
  const catchHold = rescue.holdVolumes.find(({ id }) => id === 'D01')!;
  assert.equal(panelContact(catchHold, wallPoint(catchHold.hold, v(0,.06)), 'rightHand')?.quality, 1);
});

test('power uses the operating limb and actual support cones; collision cannot be bypassed by a high profile', () => {
  const sim = new Simulation(dynamicLab('blocked')!);
  const vol = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const target = { holdId: vol.id, point: panelContact(vol, vol.hold.position, 'rightHand')!.point };
  const intent = { limb: 'rightHand' as const, target, direction: v(0,1), adjust: false, dynamic: true, charge: .4, force: .8 };
  const base = planDynamic(sim, intent);
  const profile: AbilityProfile = abilityProfile();
  profile.limbs.rightHand.Power = 100;
  assert.ok(sim.setAbilityProfile(profile));
  const enhanced = planDynamic(sim, intent);
  assert.ok(length(enhanced.launch) > length(base.launch) * 1.15);
  assert.equal(enhanced.obstacle?.holdId, 'B01');
  assert.ok(sim.execute(intent));
  ticks(sim, 47);
  assert.notEqual(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.ok(sim.checkCurrentPose().feasible);
});



test('the same maximum Crimp attempt holds with the upgraded operating hand only', () => {
  const run = (profile: ReturnType<typeof abilityPreset>) => {
    const sim = new Simulation(dynamicLab('crimp')!);
    assert.ok(sim.reset(sim.body, profile));
    const vol = sim.holdVolumes.find(({ id }) => id === 'D01')!;
    const events: string[] = [];
    sim.events.subscribe(({ type, cause }) => events.push(type + ':' + cause));
    const target = { holdId: vol.id, point: panelContact(vol, vol.hold.position, 'rightHand')!.point };
    assert.ok(sim.execute({ limb: 'rightHand', direction: v(0, 1), adjust: false, dynamic: true, charge: 1, force: 1, target }));
    ticks(sim, 65);
    return { sim, events };
  };
  for (const name of ['normal', 'left'] as const) {
    const { sim, events } = run(abilityPreset(name));
    assert.ok(events.includes('hand-slip:impact'));
    assert.equal(sim.bodyState, 'Failed');
  }
  const { sim, events } = run(abilityPreset('right'));
  assert.equal(sim.supportState, 'Stable');
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'D01');
  assert.ok(!events.includes('hand-slip:impact'));
});
test('a weak moving limb stops at its sustainable static pose and can return', () => {
  const move = (strength: number) => {
    const sim = new Simulation(GYM_ROUTE);
    const profile = abilityProfile();
    profile.limbs.rightHand.Strength = strength;
    assert.ok(sim.setAbilityProfile(profile));
    assert.ok(sim.release('rightHand'));
    sim.setFatigue('rightHand', .24);
    const pins = sim.anchors();
    const origin = sim.rig.limbs.rightHand.end;
    assert.ok(sim.beginStatic('rightHand'));
    sim.aimStatic(v(.53, .85));
    ticks(sim, 14);
    assert.deepEqual(sim.anchors(), pins);
    assert.ok(sim.checkCurrentPose().feasible);
    return { sim, travel: distance(origin, sim.rig.limbs.rightHand.end) };
  };
  const weak = move(0);
  const normal = move(60);
  assert.ok(weak.travel < normal.travel * .4);
  assert.match(weak.sim.notice.text, /力量不足/);
  const height = weak.sim.rig.limbs.rightHand.end.y;
  weak.sim.aimStatic(v(-.53, -.85));
  ticks(weak.sim, 4);
  assert.ok(weak.sim.rig.limbs.rightHand.end.y < height - .05);
});

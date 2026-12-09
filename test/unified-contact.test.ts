import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONTACT_LAB } from '../src/contact-lab.ts';
import { HOLD_MODELS, holdName, pocketBores } from '../src/hold-models.ts';
import type { HoldModel } from '../src/hold-models.ts';
import { CONTACT_FIT, contactEntryAllowed, contactPlacement } from '../src/contact-fit.ts';
import { decideContact } from '../src/contact-management.ts';
import { contactPatchesFor, hasContactSurface } from '../src/contact-surfaces.ts';
import { contactOutlines, contactsAtWorld, panelContact, panelContacts, wallPoint } from '../src/holds.ts';
import { distance, dot, scale, sub, v } from '../src/math.ts';
import type { Hold } from '../src/model.ts';
import { holdSurfaceAt, holdVolume, traceHoldPath } from '../src/route-geometry.ts';
import { FOLDED_ROUTE } from '../src/route-data.ts';
import { resinDepthShade, resinPixel } from '../src/resin.ts';
import { Simulation } from '../src/simulation.ts';
import { supportCone } from '../src/support-cone.ts';
import { currentSupports, evaluateSupport } from '../src/support-loads.ts';
import { abilityPreset } from '../src/support-profile.ts';
import { sharedHoldStance, smallFootholdCatch } from './contact-scenarios.ts';

test('routed resin keeps pigment in side shade, catches light on the rim and labels real directional holds', () => {
  const blue = '#318db7', orange = '#c9603b', front = v(0,0,1), side = v(0,1);
  const rgb = (color: string) => color.slice(4,-1).split(',').map(Number);
  const [r,g,b] = rgb(resinPixel(blue,side,front,front,.61,1,true));
  assert.ok(b > g && g > r && r > 15);
  const warm = rgb(resinPixel(orange,side,front,front,.61,1,true));
  assert.ok(warm[0] > warm[1] && warm[1] > warm[2] && warm[2] > 15);
  const glint = rgb(resinPixel(blue,front,front,front,.61,1,false));
  assert.ok(glint[0] > 80 && glint[2] > b * 2);
  const pocket = FOLDED_ROUTE.holds.find(({ id }) => id === 'H01')!;
  assert.ok(resinDepthShade(pocket,pocket.position.z * .70) < .50);
  assert.equal(holdName(pocket), '指洞点');
  assert.equal(holdName(FOLDED_ROUTE.holds.find(({ id }) => id === 'P02')!), '捏点 · 外推');
});

test('every hold model renders and blocks using the same front surface, including each recessed finger bore', () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const familyId: Record<string, string> = { Jug: 'J01', Crimp: 'C02', Sloper: 'S02', Pinch: 'P02', Pocket: 'H01',
    Rail: 'E01', Micro: 'F01', Macro: 'M01', Volume: 'V01' };
  const signatures = new Map<string, Set<string>>();
  for (const [name, spec] of Object.entries(HOLD_MODELS)) {
    const source = sim.holdVolumes.find(({ id }) => id === familyId[spec.family])!;
    const hold = { ...source.hold, model: name as HoldModel };
    const volume = holdVolume(hold, source.panel);
    const shapes = signatures.get(spec.family) ?? new Set();
    shapes.add(JSON.stringify(volume.tiles));
    signatures.set(spec.family, shapes);
    const bores = pocketBores(hold);
    const points = bores.length ? bores.map(({ center }) => v(center.x * hold.size.x, center.y * hold.size.y)) : [v()];
    for (const point of points) {
      const sample = holdSurfaceAt(volume, wallPoint(hold, point))!;
      assert.ok(sample, name);
      const world = source.panel!.at(sample.point);
      const normal = source.panel!.normal;
      const hit = traceHoldPath([volume], sub(world, scale(normal,-.055)), sub(world, scale(normal,.025)));
      assert.ok(hit && distance(hit.point, world) < .003, name);
      if (bores.length) {
        const grip = panelContact(volume, wallPoint(hold, point), 'rightHand')!;
        assert.equal(grip.quality, 1);
        assert.equal(distance(grip.point, world), 0);
        assert.ok(grip.fitGeometry?.openingWidth && grip.fitGeometry?.openingDepth);
        assert.ok(sample.point.z < hold.position.z - .025);
      }
    }
    if (bores.length) {
      assert.equal(contactOutlines(volume, 'rightHand', true).length, bores.length);
      assert.equal(contactOutlines(volume, 'rightFoot', true).length, 1);
    }
  }
  for (const [family, shapes] of signatures) assert.ok(shapes.size >= 2, family);
});

test('inferred upper lip and tread are real legal regions independent of recommended limb', () => {
  const sim = new Simulation(CONTACT_LAB);
  const edge = sim.holdVolumes.find(({ id }) => id === 'T01')!;
  const jug = sim.holdVolumes.find(({ id }) => id === 'T02')!;
  for (const [limb, volume, kind, style] of [
    ['rightHand', edge, 'hand', 'edge'], ['rightFoot', jug, 'foot', 'toe'],
  ] as const) {
    assert.equal(kind === 'hand' ? volume.hold.hands : volume.hold.feet, false);
    assert.ok(hasContactSurface(volume.hold, limb));
    const patch = contactPatchesFor(volume.hold, kind)![0];
    const point = wallPoint(volume.hold, patch.center);
    const world = volume.panel!.at(point);
    const actual = contactsAtWorld([volume], limb, world, .01)[0];
    assert.equal(actual.style, style);
    assert.equal(actual.surfaceId, patch.id);
    assert.ok(contactPlacement(limb, actual, sim.body).fit > 0);
    assert.ok(distance(actual.point, volume.point) > .01);
    assert.equal(panelContact(volume, wallPoint(volume.hold, v(0, -volume.hold.size.y * .6)), limb), null);
  }
  const smooth = holdVolume({ ...edge.hold, shape: 'ellipse' }, edge.panel);
  assert.equal(hasContactSurface(smooth.hold, 'rightHand'), false);
  assert.equal(panelContact(smooth, smooth.hold.position, 'rightHand'), null);
});

test('distinct surfaces transform authored force and finger-entry axes in the same 3D frame', () => {
  const sim = new Simulation(CONTACT_LAB);
  const stand = sim.holdVolumes.find(({ id }) => id === 'T02')!;
  const hold: Hold = { ...stand.hold, rotationDeg: 90, contactPatches: { foot: [], hand: [
    { id: 'side', style: 'openHand', center: v(-.055), radius: v(.075, .045),
      support: { preferred: v(1), directions: [v(1)] } },
    { id: 'under', style: 'pocket', center: v(.055), radius: v(.075, .045),
      support: { preferred: v(0, -1), directions: [v(0, -1)] }, entry: { direction: v(0, 0, -1), angleDeg: 28 } },
  ] } };
  const volume = holdVolume(hold, stand.panel);
  const both = panelContacts(volume, wallPoint(hold, v()), 'rightHand');
  assert.deepEqual(both.map(({ surfaceId }) => surfaceId).sort(), ['side', 'under']);
  const side = both.find((part) => part.surfaceId === 'side')!, under = both.find((part) => part.surfaceId === 'under')!;
  const a = supportCone('rightHand', side), b = supportCone('rightHand', under);
  assert.ok(dot(a.rays[0], stand.panel!.up) > .999);
  assert.ok(dot(b.rays[0], stand.panel!.right) > .999);
  assert.ok(Math.abs(dot(a.rays[0], b.rays[0])) < 1e-6);
  assert.equal(contactEntryAllowed(under, scale(stand.panel!.normal, -1)), true);
  assert.equal(contactEntryAllowed(under, stand.panel!.right), false);
});

test('same one-finger foothold attaches on 45 degrees; finger capacity and arm capacity separately determine the hang', () => {
  for (const name of ['normal', 'superFinger', 'weakArm'] as const) {
    const sim = new Simulation(smallFootholdCatch());
    const profile = abilityPreset(name === 'normal' ? 'normal' : 'superFinger');
    if (name === 'weakArm') profile.limbs.rightHand.Strength = 12;
    assert.ok(sim.setAbilityProfile(profile));
    sim.contactAuditEnabled = true;
    const tile = sim.holdVolumes.find(({ id }) => id === 'D01')!;
    const contact = panelContact(tile, tile.hold.position, 'rightHand')!;
    assert.equal(contact.hold.hands, false);
    assert.ok(sim.execute({ limb: 'rightHand', force: 1, charge: 1, adjust: false, direction: v(0, 1),
      mode: 'DynamicMove', target: { holdId: tile.id, point: contact.point } }), sim.notice.text);
    let caught = false;
    for (let i = 0; i < 140; i++) {
      sim.stepPose();
      const pin = sim.limbs.rightHand.contact;
      if (pin?.hold.id !== tile.id) continue;
      caught = true;
      assert.equal(pin.placement?.fingers, 1);
      assert.equal(pin.placement?.engagement, .25);
    }
    assert.ok(caught);
    assert.ok(sim.contactAudit.some(({ limb, stage }) => limb === 'rightHand' && stage === 'created'));
    assert.equal(sim.bodyState, name === 'superFinger' ? 'RelaxedHang' : 'Failed');
    if (name === 'superFinger') assert.ok(sim.support!.limbs.rightHand.gripCapacity > 100);
    else assert.ok(sim.contactAudit.some(({ data, stage }) => data.target?.holdId === tile.id && stage === 'cleared'));
  }
});

test('detaching, reattaching and checking overlap on a real mixed-use hold preserves independent anchors', () => {
  const sim = new Simulation(sharedHoldStance());
  const pins = sim.anchors('leftFoot');
  const foot = sim.limbs.leftFoot.contact!;
  const hand = sim.limbs.leftHand.contact!;
  assert.deepEqual(sim.occupiedContacts('Shared').map(({ limb }) => limb), ['leftHand', 'leftFoot']);
  assert.ok(distance(foot.point, hand.point) > .5);
  assert.equal(foot.surfaceId, 'low-step');
  assert.equal(hand.surfaceId, 'top-grip');
  assert.equal(foot.hold.feet, false);
  assert.equal(decideContact('rightFoot', { ...foot, point: hand.point, surfaceLocal: hand.surfaceLocal },
    sim.occupiedContacts('Shared'), true).kind, 'blocked');
  assert.ok(sim.release('leftFoot'));
  assert.deepEqual(sim.occupiedContacts('Shared').map(({ limb }) => limb), ['leftHand']);
  const wrongApproach = sub(sim.rig.limbs.leftFoot.wrist, foot.point);
  assert.equal(sim.fitContact('leftFoot', { ...foot, entry: { direction: wrongApproach, angleDeg: 20 } }), null);
  assert.equal(sim.lastContactConflict, 'direction');
  assert.deepEqual(sim.anchors('leftFoot'), pins);
  const fit = sim.fitContact('leftFoot', foot);
  assert.ok(fit && sim.commitContact(fit));
  assert.deepEqual(sim.anchors('leftFoot'), pins);
  assert.equal(sim.occupiedContacts('Shared').length, 2);
  assert.ok(sim.support!.limbs.leftFoot.cone?.rays.every((ray) => dot(ray, foot.wallNormal!) >= -1e-8));
  assert.ok(sim.checkCurrentPose().feasible);
});

test('the same Jug awards Perfect to hand and shoe on separate legal surfaces', () => {
  const sim = new Simulation(sharedHoldStance());
  const awarded: string[] = [];
  sim.events.subscribe(({ type, limb, holdId }) => { if (type === 'ContactPerfect' && holdId === 'Shared' && limb) awarded.push(limb); });
  for (const limb of ['leftHand','leftFoot'] as const) {
    const fit = sim.fitContact(limb, sim.limbs[limb].contact!);
    assert.ok(fit && sim.commitContact(fit));
  }
  assert.deepEqual(awarded, ['leftHand','leftFoot']);
  assert.notDeepEqual(sim.perfectLock('leftHand')?.point, sim.perfectLock('leftFoot')?.point);
  assert.equal(sim.perfectLock('leftHand')?.seconds, sim.perfectLock('leftFoot')?.seconds);
});

test('a Sloper responds to grip independently of finger strength and reads each engagement factor once', () => {
  const sim = new Simulation(CONTACT_LAB);
  const sample = sim.limbs.rightHand.contact!;
  const sloper = { ...sample, style: 'sloper' as const, hold: { ...sample.hold, type: 'Sloper' as const } };
  const placed = { ...sloper, placement: contactPlacement('rightHand', sloper, sim.body) };
  assert.ok(placed.placement.fit > 0);
  const contacts = currentSupports(sim.limbs).map((part) => part.limb === 'rightHand' ? { ...part, contact: placed } : part);
  const loadWith = (grip: number, finger: number) => {
    const profile = abilityPreset('normal');
    Object.assign(profile.limbs.rightHand, { GripStrength: grip, FingerStrength: finger });
    return evaluateSupport({rig: sim.rig, body: sim.body, profile, fatigue: sim.fatigue, contacts}).limbs.rightHand;
  };
  const normal = loadWith(60, 60), fingers = loadWith(60, 150), grip = loadWith(150, 60);
  assert.equal(fingers.baseGrip, normal.baseGrip);
  assert.ok(grip.baseGrip > normal.baseGrip * 2);
  assert.ok(grip.gripCapacity > normal.gripCapacity);
  assert.equal(grip.engagement, 1);
  assert.deepEqual(CONTACT_FIT.fingerEngagement.slice(1), [.25, .48, .76, 1]);
});

test('live IK plants an inferred handhold tread and keeps the other three actual supports', () => {
  const sim = new Simulation({ ...CONTACT_LAB, holds: CONTACT_LAB.holds.map((hold) => hold.id !== 'T02' ? hold : {
    ...hold, wallRegion: 'slab', position: v(.29, .71, .102), rotationDeg: 0,
  }) });
  const otherPins = sim.anchors('rightFoot');
  const jug = sim.holdVolumes.find(({ id }) => id === 'T02')!;
  const tread = contactPatchesFor(jug.hold, 'foot')![0];
  const target = panelContact(jug, wallPoint(jug.hold, tread.center), 'rightFoot')!;
  assert.ok(sim.debugReach('rightFoot', target.point, 'grip'));
  for (let i = 0; sim.actionBusy && i < 55; i++) sim.stepPose();
  assert.equal(sim.limbs.rightFoot.contact?.surfaceId, 'upper-tread');
  assert.equal(sim.limbs.rightFoot.contact?.hold.feet, false);
  assert.deepEqual(sim.anchors('rightFoot'), otherPins);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('changing a hold shape updates auto-derived contact surfaces instead of retaining an obsolete edge', () => {
  const sim = new Simulation(CONTACT_LAB);
  const before = sim.wall.holds.find(({ id }) => id === 'T01')!;
  assert.ok(hasContactSurface(before, 'rightHand'));
  assert.ok(sim.editHold(before.id, { shape: 'ellipse' }));
  assert.equal(hasContactSurface(before, 'rightHand'), false);
  assert.equal(hasContactSurface(before, 'rightFoot'), true);
});

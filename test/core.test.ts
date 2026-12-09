import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Group, PerspectiveCamera, Vector3 } from 'three';
import { ActionPlan } from '../src/action-plan.ts';
import { Camera } from '../src/camera.ts';
import { ClimbDepth, ClimbFade, LimbVisualMotion, pickVisibleHold, visibleFaces } from '../src/climb-visibility.ts';
import { FixedClock } from '../src/clock.ts';
import { CLIMB_INPUT, LOAD, MASS, MOVE, POSE_STAGE, WORLD } from '../src/config.ts';
import { dynamicLab } from '../src/dynamic-lab.ts';
import type { ClimbEvent } from '../src/climb-events.ts';
import { LimbGestures } from '../src/limb-gestures.ts';
import { loadRate, staminaRate } from '../src/energy.ts';
import { contactsAtWorld, panelContact, positionQuality, wallPoint } from '../src/holds.ts';
import { directionQuality, solveWrench, wallGravity } from '../src/loads.ts';
import { add, blend, distance, dot, length, rad, scale, sub, unit, v } from '../src/math.ts';
import type { Vec2, Vec3 } from '../src/math.ts';
import { LIMBS, limbMap } from '../src/model.ts';
import type { Limb, LimbPhase } from '../src/model.ts';
import { chainFor, solveLimb } from '../src/rig.ts';
import { Simulation } from '../src/simulation.ts';
import { GYM_ROUTE, TEST_WALL } from '../src/test-wall.ts';
import { trainingLab } from '../src/training-lab.ts';
import { tracePanels, wallFrames } from '../src/wall-segments.ts';
import { gravityDirection, wallSide } from '../src/wall-geometry.ts';
import { fitPerspective, holdSurfaceAt, holdVolume, panelSurfaces, routeLandmarks, routeVertices, traceHoldPath } from '../src/route-geometry.ts';
import { applyRouteAngle, holdMeshGeometry } from '../src/route-preview.ts';
import { WallProjection } from '../src/wall-projection.ts';
import type { WallView } from '../src/wall-projection.ts';
import { actionTier } from '../src/climb-motion.ts';

const near = (a: number, b: number, epsilon = 1e-5) => assert.ok(Math.abs(a - b) <= epsilon, `${a} must equal ${b} ± ${epsilon}`);
const nearPoint = (a: Vec3, b: Vec3, epsilon = 1e-5) => near(distance(a, b), 0, epsilon);

const make = () => new Simulation(TEST_WALL);
const advance = (sim: Simulation, seconds: number) => {
  for (let i = 0; i < Math.round(seconds * 30); i++) sim.step(1 / 30);
};

function aimAt(sim: Simulation, limb: Limb, point: Vec3, adjust = false) {
  const from = sim.rig.limbs[limb].end;
  const size = chainFor(sim.body, sim.abilities, sim.pose, limb).lengths.reduce((sum, n) => sum + n, 0);
  const delta = v(point.x - from.x, point.y - from.y);
  return { limb, direction: unit(delta), force: Math.min(1, length(delta) / (adjust ? MOVE.adjustmentTravel : size * MOVE.normalTravel)), adjust };
}

test('stage A: every limb has an independent, fixed-length 3D chain with a 2D projection', () => {
  const sim = make();
  assert.equal(Object.keys(sim.rig.bones).length, 15);
  for (const id of LIMBS) {
    const old = sim.rig.limbs[id];
    const chain = chainFor(sim.body, sim.abilities, sim.pose, id);
    const impossible = solveLimb(chain, v(20, 4, 1));
    const behindWall = solveLimb(chain, v(chain.anchor.x, chain.anchor.y, -0.25));
    for (const item of [old, impossible, behindWall]) {
      [distance(item.root, item.joint), distance(item.joint, item.wrist), distance(item.wrist, item.end)].forEach((n, i) => near(n, chain.lengths[i]));
      assert.ok(item.flex >= chain.minFlex - 1e-7 && item.flex <= chain.maxFlex + 1e-7);
      assert.ok(Math.min(item.joint.z, item.wrist.z, item.end.z) >= 0);
    }
    assert.equal(impossible.valid, false);
    assert.equal(behindWall.valid, false);
    nearPoint(old.end, sim.limbs[id].contact!.point);
  }
});

test('stage A: move each limb to a test hold without sliding other contacts', () => {
  const pairs = [['leftHand', 'C01'], ['rightHand', 'C02'], ['leftFoot', 'F03'], ['rightFoot', 'F04']] as const;
  for (const [id, holdId] of pairs) {
    const sim = make();
    const stable = LIMBS.filter((name) => name !== id).map((name) => ({ name, point: sim.limbs[name].contact!.point }));
    const target = sim.wall.holds.find((hold) => hold.id === holdId)!.position;
    const intent = aimAt(sim, id, target);
    const preview = sim.preview(intent);
    assert.equal(preview.possibleContact?.hold.id, holdId);
    assert.ok(sim.execute(intent), sim.notice.text);
    for (let i = 0; i < 14; i++) {
      sim.step(1 / 30);
      for (const { name, point } of stable) nearPoint(sim.rig.limbs[name].end, point);
    }
    assert.equal(sim.limbs[id].contact?.hold.id, holdId);
    nearPoint(sim.rig.limbs[id].end, sim.limbs[id].contact!.point);
  }
});

test('stage A: low power misses a farther hold while the remaining contacts stay in place', () => {
  const sim = make();
  const point = sim.wall.holds.find((hold) => hold.id === 'C02')!.position;
  const high = aimAt(sim, 'rightHand', point);
  const low = { ...high, force: 0.16 };
  const far = { ...high, force: 1, direction: v(Math.sqrt(3) / 2, 0.5) };
  assert.notEqual(sim.preview(low).possibleContact?.hold.id, 'C02');
  assert.equal(sim.preview(far).pose, null);
  assert.equal(sim.execute(far), false);
  assert.ok(sim.execute(low));
  advance(sim, 0.6);
  assert.equal(sim.phase, 'Climbing');
  assert.notEqual(sim.limbs.rightHand.contact?.hold.id, 'C02');
  assert.ok(length(sub(sim.rig.limbs.rightHand.end, point)) > 0.1);
});

test('stage B: mass-weight the full rig, and let a cross-body free leg move the center and torque', () => {
  const sim = make();
  const { pelvis, chest, head, limbs } = sim.rig;
  let expected = add(scale(head, MASS.head), scale(blend(pelvis, chest, 0.49), MASS.torso));
  for (const id of LIMBS) {
    const { root, joint, wrist, end } = limbs[id];
    const centroid = add(add(scale(blend(root, joint, .48), MASS.upper), scale(blend(joint, wrist, .47), MASS.lower)), scale(blend(wrist, end, .5), MASS.end));
    expected = add(expected, scale(centroid, id.endsWith('Hand') ? MASS.arm : MASS.leg));
  }
  nearPoint(sim.rig.centerOfMass, expected);
  assert.ok(distance(sim.rig.centerOfMass, sim.pose.pelvis) > 0.07);
  sim.setWallAngle(-12);
  sim.release('leftFoot');
  advance(sim, 0.3);
  const before = sim.rig.centerOfMass;
  const moment = sim.loads.residualMoment;
  assert.ok(sim.execute(aimAt(sim, 'leftFoot', v(.4,.86))), sim.notice.text);
  advance(sim, 0.7);
  assert.equal(sim.limbs.leftFoot.phase, 'Free');
  nearPoint(sim.loads.forces.leftFoot, v());
  assert.ok(sim.rig.centerOfMass.x - before.x > .05);
  assert.ok(distance(sim.loads.residualMoment, moment) > .2);
});

test('stage B: a foot change moves the pelvis and center and changes hand force', () => {
  const sim = make();
  const center = sim.rig.centerOfMass;
  const pelvis = sim.pose.pelvis;
  const hand = sim.loads.forces.rightHand;
  assert.ok(sim.execute(aimAt(sim, 'rightFoot', sim.wall.holds.find((hold) => hold.id === 'F04')!.position)));
  advance(sim, 0.65);
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F04');
  assert.ok(distance(sim.pose.pelvis, pelvis) > .015);
  assert.ok(distance(sim.rig.centerOfMass, center) > .015);
  assert.ok(distance(sim.loads.forces.rightHand, hand) > 1);
});

test('stage B: manual depth affects reach, force direction and tension without moving anchors', () => {
  const sim = make();
  sim.setWallAngle(25);
  advance(sim, .3);
  const fixed = sim.anchors();
  const before = sim.loads;
  const range = sim.preview(aimAt(sim, 'rightHand', sim.wall.holds.find((hold) => hold.id === 'C02')!.position)).projectedRange;
  assert.ok(sim.setDepth(.39));
  advance(sim, .3);
  near(sim.pose.pelvis.z, .39);
  LIMBS.forEach((id) => nearPoint(sim.rig.limbs[id].end, fixed[id]!));
  assert.notEqual(sim.preview(aimAt(sim, 'rightHand', sim.wall.holds.find((hold) => hold.id === 'C02')!.position)).projectedRange.toFixed(3), range.toFixed(3));
  assert.ok(distance(before.limbs.rightHand.actualDirection!, sim.loads.limbs.rightHand.actualDirection!) > .003);
  assert.ok(Math.abs(before.momentError - sim.loads.momentError) > .2);
  assert.ok(sim.loads.tension > before.tension);
});

test('stage C: angle and body weight calculate the requested 3D gravity vector', () => {
  nearPoint(wallGravity(70, 0), v(0, -100, 0));
  nearPoint(wallGravity(70, 90), v(0, 0, 100));
  nearPoint(wallGravity(105, -30), v(0, -150 * Math.cos(rad(30)), -75));
  const sim = make();
  sim.setWallAngle(27.5);
  assert.equal(sim.wallAngle, 27.5);
  near(sim.loads.gravity.z, 100 * Math.sin(rad(27.5)));
});

test('stage C: separate contact boundaries, multiple optimal regions and directional quality', () => {
  const sim = make();
  const hold = sim.wall.holds.find((item) => item.id === 'J03')!;
  for (const spot of hold.sweetSpots) near(positionQuality(hold, wallPoint(hold, spot))!, 1);
  const edge = positionQuality(hold, wallPoint(hold, { x: hold.effective.x, y: 0 }));
  assert.ok(edge !== null && edge > 0 && edge < 1);
  assert.equal(positionQuality(hold, wallPoint(hold, { x: hold.effective.x * 1.1, y: 0 })), null);
  const directional = { hold: { ...hold, preferredDirection: v(1), toleranceDeg: 90 }, point: hold.position, quality: 1 };
  near(directionQuality(directional, v(1)), 1);
  near(directionQuality(directional, v(1, 1)), .75);
  near(directionQuality(directional, v(-1)), 0);
});

test('stage C: deterministic constrained force, supports with no tension, and real residuals', () => {
  const sim = make();
  const g = wallGravity(70, 90);
  const foot = [{ limb: 'leftFoot' as const, contact: sim.limbs.leftFoot.contact!, strength: 1 }];
  const one = solveWrench(g, sim.rig.centerOfMass, foot, 1);
  assert.deepEqual(one, solveWrench(g, sim.rig.centerOfMass, foot, 1));
  assert.ok(one.forces.leftFoot.z >= 0);
  assert.ok(one.forceError > 90);
  nearPoint(one.forces.leftHand, v());
  const offset = solveWrench(wallGravity(70, 0), v(1, 1, .7), foot, 1);
  assert.ok(offset.momentError > 5);
  sim.setWallAngle(60);
  advance(sim, .3);
  assert.ok(sim.loads.externalMagnitude > length(sim.loads.gravity) * 1.15);
  assert.ok(Math.abs(sim.loads.limbs.leftHand.demand - sim.loads.limbs.leftFoot.demand) > 5);
});

test('stage C: direction edits change capacity, while zero capacity permits demand and a finite overload', () => {
  const sim = make();
  const p = sim.limbs.rightHand.contact!.point;
  const capacity = sim.loads.limbs.rightHand.capacity;
  assert.ok(sim.editHold('J02', { preferredDirection: v(0,-1,0), toleranceDeg: 55 }));
  const load = sim.loads.limbs.rightHand;
  nearPoint(sim.rig.limbs.rightHand.end, p);
  assert.ok(load.angleErrorDeg! > 90);
  assert.ok(load.capacity < capacity);
  near(load.capacity, 0);
  assert.ok(load.demand > 0);
  assert.equal(load.ratio, LOAD.ratioCeiling);
});

test('stage C: two hands can Match with separate, player-selected points', () => {
  const sim = make();
  const hold = sim.wall.holds.find((item) => item.id === 'J03')!;
  for (const [id, spot] of [['leftHand', hold.sweetSpots[0]], ['rightHand', hold.sweetSpots[1]]] as const) {
    assert.ok(sim.execute(aimAt(sim, id, wallPoint(hold, spot))), sim.notice.text);
    advance(sim, 0.6);
    assert.equal(sim.limbs[id].contact?.hold.id, hold.id);
  }
  assert.ok(distance(sim.limbs.leftHand.contact!.point, sim.limbs.rightHand.contact!.point) >= MOVE.minSeparation);
  const occupied = sim.limbs.leftHand.contact!.point;
  assert.equal(sim.findContact('rightHand', occupied, false), null);
});

test('stage C: piecewise stamina curve is continuous and fixed ticks are independent of render FPS', () => {
  near(loadRate('rightHand', .80), -3);
  near(loadRate('rightFoot', 1), -1.2);
  near(loadRate('rightHand', 1.2), -10);
  near(loadRate('rightFoot', .65), -.425);
  near(loadRate('leftHand', .3 - 1e-10), loadRate('leftHand', .3 + 1e-10));
  const simulate = (fps: number) => {
    const sim = make();
    const clock = new FixedClock();
    for (let i = 0; i < fps * 5; i++) clock.advance(1 / fps, (dt) => sim.step(dt));
    return sim;
  };
  const a = simulate(24);
  const b = simulate(120);
  near(a.time, 5);
  near(a.time, b.time);
  for (const id of LIMBS) near(a.limbs[id].stamina, b.limbs[id].stamina);
  let ticks = 0;
  const clock = new FixedClock();
  clock.advance(.025, () => ticks++);
  clock.clear();
  clock.advance(.025, () => ticks++);
  assert.equal(ticks, 0);
  clock.advance(300, () => ticks++);
  assert.ok(ticks < 10);
});

test('stage D: low-load rest recovers while a hard free-leg extension uses energy', () => {
  const sim = make();
  sim.setWallAngle(-25);
  sim.limbs.leftHand.stamina = 70;
  assert.ok(sim.editHold('J01', { grip: 1.4 }));
  sim.toggleRest('leftHand');
  advance(sim, 1.7);
  assert.equal(sim.limbs.leftHand.contact?.hold.id, 'J01');
  assert.ok(sim.limbs.leftHand.stamina > 72);
  const flag = make();
  flag.setWallAngle(-12);
  flag.release('leftFoot');
  assert.ok(flag.execute(aimAt(flag, 'leftFoot', v(.74,.1))), flag.notice.text);
  advance(flag, .6);
  assert.equal(flag.limbs.leftFoot.phase, 'Free');
  assert.ok(staminaRate('leftFoot', flag.loads.limbs.leftFoot.ratio, flag.abilities.Endurance, flag.abilities.Recovery) < 0);
});

test('stage D: an adjustment preserves the hold, spends stamina and transiently lowers support', () => {
  const sim = make();
  const hold = sim.wall.holds.find((item) => item.id === 'C02')!;
  assert.ok(sim.execute(aimAt(sim, 'rightHand', wallPoint(hold, { x: -.07, y: 0 }))));
  advance(sim, 0.5);
  const old = sim.limbs.rightHand.contact!;
  const cap = sim.loads.limbs.rightHand.capacity;
  const energy = sim.limbs.rightHand.stamina;
  assert.equal(old.hold.id, 'C02');
  assert.ok(sim.execute(aimAt(sim, 'rightHand', hold.position, true)), sim.notice.text);
  sim.step(1 / 30);
  assert.equal(sim.limbs.rightHand.phase, 'Adjusting');
  assert.ok(sim.loads.limbs.rightHand.capacity < cap);
  assert.ok(sim.limbs.rightHand.stamina < energy);
  advance(sim, .32);
  const next = sim.limbs.rightHand.contact!;
  assert.equal(next.hold.id, old.hold.id);
  assert.ok(next.quality > old.quality);
  nearPoint(next.point, hold.position);
});

test('stage D: overload accumulates predictably, slips a foot, redistributes force, then supports a fall and reset', () => {
  const sim = make();
  assert.ok(sim.editHold('F01', { step: 0 }));
  const initialForce = sim.loads.limbs.rightFoot.force;
  sim.step(1 / 30);
  near(sim.limbs.leftFoot.strain, (LOAD.ratioCeiling - 1) * 100 / 30);
  for (let i = 0; i < 10 && sim.limbs.leftFoot.contact; i++) sim.step(1 / 30);
  assert.equal(sim.limbs.leftFoot.phase, 'Slipping');
  assert.equal(sim.limbs.leftFoot.contact, null);
  nearPoint(sim.loads.forces.leftFoot, v());
  assert.ok(distance(initialForce, sim.loads.limbs.rightFoot.force) > 2);
  for (const id of LIMBS) if (sim.limbs[id].contact) sim.release(id);
  assert.equal(sim.phase, 'Falling');
  advance(sim, 1.5);
  assert.equal(sim.phase, 'Ground');
  assert.ok(sim.airTime > 0);
  assert.ok(sim.reset());
  assert.equal(sim.phase, 'Climbing');
  for (const id of LIMBS) assert.equal(sim.limbs[id].stamina, 100);
});

test('stage D: two footholds can hold on a slab, but an unbalanced roof falls deterministically', () => {
  const slab = make();
  slab.setWallAngle(-15);
  slab.release('leftHand');
  slab.release('rightHand');
  advance(slab, 4);
  assert.equal(slab.phase, 'Climbing');
  assert.ok(slab.loads.normalizedForce < .08);
  const roof = make();
  const again = make();
  for (const sim of [roof, again]) {
    sim.setWallAngle(90);
    sim.release('leftHand');
    sim.release('rightHand');
    advance(sim, .5);
    assert.notEqual(sim.phase, 'Climbing');
  }
  nearPoint(roof.pose.pelvis, again.pose.pelvis);
  near(roof.airTime, again.airTime);
});

test('landscape: overview frames every hold and pointer projection round trips across aspect ratios', () => {
  const camera = new Camera(WORLD);
  const hold = TEST_WALL.holds.find((item) => item.id === 'C02')!.position;
  for (const [width, height] of [[1280, 720], [896, 366], [568, 320], [470, 340]]) {
    camera.resize(width, height);
    for (const item of TEST_WALL.holds) {
      const projected = camera.project(item.position);
      assert.ok(projected.x > 0 && projected.x < width && projected.y > 0 && projected.y < height);
    }
    const result = camera.unproject(camera.project(hold));
    near(result.x, hold.x);
    near(result.y, hold.y);
  }
  const start = camera.center.x;
  camera.follow();
  camera.update(1 / 60, v(.5, 1.8));
  assert.ok(camera.center.x > start && camera.center.x < .5 && camera.zoom > 1);
  camera.update(2, v(.5, 1.8));
  assert.ok(camera.center.x > start + .1);
  const subject = { minX: -.58, maxX: .78, minY: .24, maxY: 2.29 };
  camera.update(0, v(.12, 1.55), true, subject);
  const foot = camera.project({ x: subject.minX, y: subject.minY });
  const hand = camera.project({ x: subject.maxX, y: subject.maxY });
  assert.ok(foot.x > 0 && foot.y < camera.height && hand.x < camera.width && hand.y > 0);
  camera.overview();
  camera.update(1, v(.5, 2), true);
  near(camera.zoom, 1);
  const pivot = { x: camera.width * .53, y: camera.height * .44 };
  const pivotWorld = camera.unproject(pivot);
  camera.zoomAt(pivot, 1.2);
  camera.update(0, v(), true);
  near(camera.unproject(pivot).x, pivotWorld.x);
  near(camera.unproject(pivot).y, pivotWorld.y);
});

test('landscape: following and resizing a view does not change fixed-step positions, contact, load or energy', () => {
  const baseline = make();
  const sim = make();
  const camera = new Camera(WORLD);
  camera.follow();
  const target = TEST_WALL.holds.find((hold) => hold.id === 'C02')!.position;
  assert.ok(baseline.execute(aimAt(baseline, 'rightHand', target)));
  assert.ok(sim.execute(aimAt(sim, 'rightHand', target)));
  for (let i = 0; i < 60; i++) {
    const [width, height] = i % 3 === 0 ? [390, 844] : i % 3 === 1 ? [844, 390] : [1440, 900];
    camera.resize(width, height);
    sim.step(1 / 30);
    camera.update(1 / 60, sim.rig.centerOfMass);
    baseline.step(1 / 30);
  }
  assert.deepEqual(sim.pose, baseline.pose);
  assert.deepEqual(sim.rig.centerOfMass, baseline.rig.centerOfMass);
  assert.deepEqual(sim.loads.forces, baseline.loads.forces);
  assert.deepEqual(sim.limbs, baseline.limbs);
});

test('landscape: synchronous pair reserves support, moves in one tick, and refuses a colliding pair', () => {
  const sim = make();
  const left = TEST_WALL.holds.find((hold) => hold.id === 'F03')!.position;
  const right = TEST_WALL.holds.find((hold) => hold.id === 'F04')!.position;
  const entries = [aimAt(sim, 'leftFoot', left), aimAt(sim, 'rightFoot', right)];
  const hands = [sim.limbs.leftHand.contact!.point, sim.limbs.rightHand.contact!.point];
  assert.ok(sim.executeTogether(entries), sim.notice.text);
  assert.equal(sim.limbs.leftFoot.phase, 'Moving');
  assert.equal(sim.limbs.rightFoot.phase, 'Moving');
  for (let i = 0; i < 24; i++) {
    sim.step(1 / 30);
    nearPoint(sim.rig.limbs.leftHand.end, hands[0]);
    nearPoint(sim.rig.limbs.rightHand.end, hands[1]);
  }
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'F03');
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F04');
  const blocked = make();
  const shared = TEST_WALL.holds.find((hold) => hold.id === 'J03')!.position;
  const collision = [aimAt(blocked, 'leftHand', shared), aimAt(blocked, 'rightHand', shared)];
  assert.equal(blocked.executeTogether(collision), false);
  assert.equal(blocked.limbs.leftHand.stamina, 100);
  assert.equal(blocked.limbs.rightHand.contact?.hold.id, 'J02');
  blocked.release('leftFoot');
  blocked.release('rightFoot');
  assert.equal(blocked.executeTogether(collision), false);
  assert.match(blocked.notice.text, /保留支撑/);
});

test('landscape: sequence starts the second recorded intent after the first comes to rest', () => {
  const sim = make();
  const plan = new ActionPlan();
  plan.setMode('sequence');
  const left = TEST_WALL.holds.find((hold) => hold.id === 'F03')!.position;
  const right = TEST_WALL.holds.find((hold) => hold.id === 'F04')!.position;
  const first = aimAt(sim, 'leftFoot', left);
  const second = aimAt(sim, 'rightFoot', right);
  assert.ok(plan.record(sim, first));
  assert.ok(plan.record(sim, second));
  assert.ok(plan.execute(sim, second));
  assert.equal(sim.limbs.leftFoot.phase, 'Moving');
  assert.equal(sim.limbs.rightFoot.phase, 'Attached');
  let reachedSecond = false;
  for (let i = 0; i < 36; i++) {
    sim.step(1 / 30);
    plan.step(sim);
    if (sim.limbs.rightFoot.phase === 'Moving') {
      reachedSecond = true;
      assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'F03');
    }
  }
  assert.ok(reachedSecond);
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F04');
});

function chargeFor(sim: Simulation, limb: Limb, target: Vec3): number {
  const force = aimAt(sim, limb, target).force;
  const reach = chainFor(sim.body, sim.abilities, sim.pose, limb).lengths.reduce((a, b) => a + b, 0) * MOVE.normalTravel;
  const base = CLIMB_INPUT.tapMaxTravel / reach;
  return 1000 * (CLIMB_INPUT.tapSeconds + (force - base) / (1 - base) * (CLIMB_INPUT.chargeSeconds - CLIMB_INPUT.tapSeconds));
}

test('five controls: hold preview tracks direction and duration and release captures one action', () => {
  const sim = make();
  const input = new LimbGestures();
  const id = 'rightHand';
  const hold = TEST_WALL.holds.find((item) => item.id === 'C02')!;
  const intent = aimAt(sim, id, hold.position);
  assert.ok(input.begin(id, 17, 100));
  assert.equal(input.begin('leftFoot', 18, 105), false);
  assert.ok(input.progress(400) > 0);
  near(input.progress(1300), 1);
  const early = input.preview(sim, v(-1, 0), 170)!;
  const duration = chargeFor(sim, id, hold.position);
  const late = input.preview(sim, intent.direction, 100 + duration)!;
  assert.ok(late.distance > early.distance + .2);
  assert.ok(early.target.x < early.origin.x && late.target.x > late.origin.x);
  assert.equal(late.possibleContact?.hold.id, 'C02');
  assert.equal(input.finish(sim, 18, intent.direction, 100 + duration), false);
  assert.ok(input.finish(sim, 17, intent.direction, 100 + duration));
  assert.equal(sim.motion!.transition, CLIMB_INPUT.transitionSeconds);
  assert.equal(input.finish(sim, 17, intent.direction, 110 + duration), false);
  advance(sim, .7);
  assert.equal(sim.limbs[id].contact?.hold.id, 'C02');
  nearPoint(sim.limbs[id].contact!.point, hold.position);
});

test('five controls: repeat short taps on one limb keep its hold and the other anchors', () => {
  const sim = make();
  const input = new LimbGestures();
  const id = 'rightHand';
  const before = sim.limbs[id].contact!.point;
  const pinned = sim.anchors(id);
  assert.ok(input.begin(id, 'Digit2', 0));
  assert.ok(input.finish(sim, 'Digit2', v(1), 55));
  assert.equal(sim.limbs[id].phase, 'Adjusting');
  sim.step(1 / 30);
  assert.ok(input.begin(id, 'Digit2', 140));
  assert.ok(input.finish(sim, 'Digit2', v(-1), 195));
  assert.equal(input.pendingLimb, id);
  let startedTwice = false;
  for (let i = 0; i < 28; i++) {
    sim.step(1 / 30);
    input.step(sim);
    if (!input.pendingLimb && sim.motion) startedTwice = true;
    assert.equal(sim.limbs[id].contact?.hold.id, 'J02');
    for (const other of LIMBS) if (other !== id) nearPoint(sim.rig.limbs[other].end, pinned[other]!);
  }
  assert.ok(startedTwice);
  nearPoint(sim.limbs[id].contact!.point, before);
});

test('five controls: a buffered move starts on the first available tick and consumes only the latest input', () => {
  const sim = make();
  const input = new LimbGestures();
  const hold = TEST_WALL.holds.find((item) => item.id === 'C02')!;
  const intent = aimAt(sim, 'rightHand', hold.position);
  const finishAt = chargeFor(sim, 'rightHand', hold.position);
  input.begin('rightHand', 1, 0);
  assert.ok(input.finish(sim, 1, intent.direction, finishAt));
  const first = sim.motion;
  const leftFoot = sim.limbs.leftFoot.contact!.point;
  input.begin('leftFoot', 2, finishAt + 20);
  assert.ok(input.finish(sim, 2, v(1), finishAt + 65));
  input.begin('rightFoot', 3, finishAt + 100);
  const captured = { x: -1, y: 0 };
  assert.ok(input.finish(sim, 3, captured, finishAt + 145));
  captured.x = 1;
  assert.equal(input.pendingLimb, 'rightFoot');
  for (let i = 0; i < 20 && sim.motion === first; i++) {
    sim.step(1 / 30);
    input.step(sim);
  }
  assert.equal(sim.motion?.elapsed, 0);
  assert.equal(sim.motion?.trajectories[0].id, 'rightFoot');
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'C02');
  assert.equal(input.pendingLimb, null);
  advance(sim, .7);
  for (let i = 0; i < 3; i++) input.step(sim);
  assert.equal(sim.motion, null);
  nearPoint(sim.limbs.leftFoot.contact!.point, leftFoot);
  assert.ok(sim.limbs.rightFoot.contact!.point.x < .42);
});

test('five controls: cancel, expire, or reject once and accept the next deliberate press', () => {
  const sim = make();
  const input = new LimbGestures();
  input.begin('rightHand', 5, 0);
  input.cancel(5);
  assert.equal(input.finish(sim, 5, v(1), 500), false);
  assert.equal(sim.motion, null);
  input.begin('rightHand', 6, 600);
  assert.equal(input.finish(sim, 6, v(Math.sqrt(3) / 2, .5), 2000), false);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'J02');
  input.begin('rightHand', 7, 2050);
  assert.ok(input.finish(sim, 7, v(1), 2100));
  input.begin('leftFoot', 8, 2150);
  assert.ok(input.finish(sim, 8, v(1), 2200));
  sim.time += CLIMB_INPUT.bufferSeconds + .01;
  input.step(sim);
  assert.equal(input.pendingLimb, null);
  input.begin('rightFoot', 9, 2220);
  input.clear();
  assert.equal(input.finish(sim, 9, v(1), 2400), false);
  advance(sim, .4);
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'F01');
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F02');
});

test('V0.2 B1: follow a reach in fixed steps while every other contact remains pinned', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const fixed = sim.anchors('rightHand');
  const initial = sim.pose;
  const intent = aimAt(sim, 'rightHand', sim.wall.holds.find((hold) => hold.id === 'C02')!.position);
  assert.ok(sim.preview(intent).pose);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'J02');
  assert.ok(sim.execute(intent, CLIMB_INPUT.transitionSeconds), sim.notice.text);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'J02');
  const stages = new Set();
  for (let i = 0; i < 24; i++) {
    stages.add(sim.motion?.stage);
    sim.step(1 / 30);
    const check = sim.checkCurrentPose();
    assert.ok(check.feasible, check.reason ?? undefined);
    assert.ok(check.boneError <= POSE_STAGE.boneTolerance);
    assert.ok(check.jointError <= POSE_STAGE.jointTolerance);
    for (const id of LIMBS) if (fixed[id]) nearPoint(sim.rig.limbs[id].end, fixed[id], POSE_STAGE.contactTolerance);
  }
  assert.deepEqual([...stages], ['Preparing', 'Detaching', 'Moving', 'Following', 'Contact', 'Settling', undefined]);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'C02', sim.notice.text);
  assert.ok(sim.pose.pelvis.y > initial.pelvis.y + .02);
  assert.ok(sim.pose.pelvis.x > initial.pelvis.x + .015);
  assert.notEqual(sim.pose.lean, initial.lean);
  assert.deepEqual(LIMBS.map((id) => sim.limbs[id].stamina), [100, 100, 100, 100]);
});

test('V0.2 B1: high foot and impossible targets preserve lengths and fixed contacts', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const fixed = sim.anchors('leftFoot');
  const target = sim.wall.holds.find((hold) => hold.id === 'F03')!.position;
  assert.ok(sim.execute(aimAt(sim, 'leftFoot', target)));
  advance(sim, .8);
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'F03', sim.notice.text);
  assert.equal(sim.debugReach('leftFoot', v(20, 18, .1), 'grip'), false);
  assert.equal(sim.lastReach, 'miss');
  assert.ok(sim.poseReport?.reason);
  for (const id of LIMBS) if (fixed[id]) nearPoint(sim.rig.limbs[id].end, fixed[id], POSE_STAGE.contactTolerance);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('V0.2 B2: intentional free-leg changes move the weighted center in both directions', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  assert.ok(sim.release('leftFoot'));
  assert.ok(sim.release('rightFoot'));
  const fixed = sim.anchors();
  const before = sim.rig.centerOfMass;
  assert.ok(sim.debugReach('rightFoot', v(-.28, .60, .19), 'free'), sim.notice.text);
  advance(sim, .8);
  assert.equal(sim.lastReach, 'free', sim.notice.text);
  const crossed = sim.rig.centerOfMass;
  assert.ok(crossed.x < before.x - .02);
  assert.ok(sim.debugReach('rightFoot', v(.47, .60, .19), 'free'), sim.notice.text);
  advance(sim, .8);
  assert.equal(sim.lastReach, 'free', sim.notice.text);
  assert.ok(sim.rig.centerOfMass.x > crossed.x + .025);
  assert.ok(sim.checkCurrentPose().feasible);
  for (const id of LIMBS) if (fixed[id]) nearPoint(sim.rig.limbs[id].end, fixed[id]);
  assert.ok(sim.debugReach('rightFoot', v(.42, .62, .19), 'grip'));
  advance(sim, .8);
  assert.equal(sim.lastReach, 'miss');
});

test('V0.2 B2: all 15 mass centers normalize custom weights and respond to redistribution', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  assert.equal(sim.rig.massPoints.length, 15);
  const before = sim.rig.centerOfMass;
  assert.ok(sim.setMass({ ...MASS, head: 1, torso: 5, arm: .5, leg: 1.5 }));
  nearPoint(sim.rig.centerOfMass, before);
  assert.ok(sim.setMass({ ...MASS, head: 2, torso: 0, arm: 0, leg: 0 }));
  nearPoint(sim.rig.centerOfMass, sim.rig.head);
  assert.equal(sim.setMass({ ...MASS, head: NaN }), false);
  nearPoint(sim.rig.centerOfMass, sim.rig.head);
});

test('V0.2 B2: geometry accepts all initial pin subsets with no load-based detachment', () => {
  for (let mask = 0; mask < 1 << LIMBS.length; mask++) {
    const sim = new Simulation(TEST_WALL, { geometryOnly: true });
    for (const [i, id] of LIMBS.entries()) if (!(mask & (1 << i))) assert.ok(sim.release(id));
    const anchors = sim.anchors();
    advance(sim, 2);
    assert.deepEqual(sim.anchors(), anchors);
    assert.equal(sim.phase, 'Climbing');
    assert.ok(sim.checkCurrentPose().feasible);
  }
});

test('V0.2 B3: local gravity is unit length and rotates continuously into vertical on the side view', () => {
  for (let angle = -45; angle <= 90; angle += .5) {
    const g = gravityDirection(angle);
    near(length(g), 1, 1e-12);
    near(g.y, -Math.cos(rad(angle)), 1e-12);
    near(g.z, Math.sin(rad(angle)), 1e-12);
    const side = wallSide(g, angle);
    near(side.x, 0, 1e-12);
    near(side.y, -1, 1e-12);
    nearPoint(g, gravityDirection(angle + .00001), 1e-6);
  }
  near(distance(v(1, 2, 3), v(4, 6, 15)), 13);
});

test('V0.2 B3: manual depth changes world reach and body depth without shifting holds', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const anchors = sim.anchors();
  const right = sim.rig.limbs.rightHand;
  const before = sim.rig.centerOfMass.z;
  assert.ok(sim.setDepth(sim.pose.pelvis.z + .045), sim.notice.text);
  assert.ok(sim.rig.limbs.rightHand.reach > right.reach);
  assert.ok(sim.rig.centerOfMass.z > before + .02);
  sim.setWallAngle(90);
  nearPoint(gravityDirection(sim.wallAngle), v(0, 0, 1));
  for (const id of LIMBS) nearPoint(sim.rig.limbs[id].end, anchors[id]!);
});

test('V0.2 B4: buffered hand-to-foot movement flows from the actual pose at every screen size', () => {
  const play = (resize: boolean) => {
    const sim = new Simulation(TEST_WALL, { geometryOnly: true });
    const input = new LimbGestures();
    const cam = new Camera(WORLD);
    cam.follow();
    const hand = TEST_WALL.holds.find((hold) => hold.id === 'C02')!.position;
    const foot = TEST_WALL.holds.find((hold) => hold.id === 'F04')!.position;
    const finish = chargeFor(sim, 'rightHand', hand);
    input.begin('rightHand', 1, 0);
    assert.ok(input.finish(sim, 1, aimAt(sim, 'rightHand', hand).direction, finish));
    input.begin('rightFoot', 2, finish + 20);
    assert.ok(input.finish(sim, 2, aimAt(sim, 'rightFoot', foot).direction, finish + 20 + chargeFor(sim, 'rightFoot', foot)));
    const hands = sim.anchors();
    let footPhase = false;
    for (let i = 0; i < 45; i++) {
      const previous = sim.pose;
      sim.step(1 / 30);
      const nextFoot = sim.motion?.trajectories[0].id === 'rightFoot';
      if (nextFoot && !footPhase) assert.deepEqual(sim.motion?.start, sim.pose);
      footPhase ||= nextFoot;
      input.step(sim);
      const { width, height } = [{ width: 568, height: 320 }, { width: 932, height: 430 }, { width: 1440, height: 900 }][i % 3];
      if (resize) cam.resize(width, height);
      cam.update(1 / 60, sim.rig.centerOfMass);
      assert.ok(distance(sim.pose.pelvis, previous.pelvis) <= POSE_STAGE.maxPelvisStep + 1e-7);
      nearPoint(sim.rig.limbs.leftHand.end, hands.leftHand!);
      nearPoint(sim.rig.limbs.leftFoot.end, hands.leftFoot!);
    }
    assert.ok(footPhase);
    assert.equal(input.pendingLimb, null);
    assert.equal(sim.motion, null);
    assert.equal(sim.limbs.rightHand.contact?.hold.id, 'C02', sim.notice.text);
    assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F04', sim.notice.text);
    return sim.posture;
  };
  assert.deepEqual(play(true), play(false));
});

test('V0.2 B4: posture metrics expose contact pairs and true COM derivatives, with safe pause and constraint recovery', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const initial = sim.posture;
  const initialTime = sim.time;
  sim.paused = true;
  assert.ok(sim.shiftBody(v(.028, 0), rad(3), rad(-3)), sim.notice.text);
  sim.step(1 / 30);
  assert.equal(sim.time, initialTime);
  sim.stepPose();
  assert.equal(sim.paused, true);
  near(sim.time - initialTime, 1 / 30);
  const current = sim.posture;
  nearPoint(current.centerVelocity, scale(sub(current.center, initial.center), 30));
  assert.equal(current.axes.length, 6);
  for (const axis of current.axes) {
    near(length(axis.direction), 1);
    near(length(sub(axis.points[0], axis.points[1])), axis.meters);
    near(axis.direction.x * axis.centerArm.x + axis.direction.y * axis.centerArm.y + axis.direction.z * axis.centerArm.z, 0);
  }
  assert.deepEqual(sim.anchors(), Object.fromEntries(initial.contacts.map((item) => [item.limb, item.point])));
  const accepted = sim.pose;
  assert.equal(sim.shiftBody(v(Infinity)), false);
  assert.equal(sim.poseReport?.reason, 'invalid-input');
  assert.deepEqual(sim.pose, accepted);
  sim.setWallAngle(NaN);
  assert.equal(sim.wallAngle, 0);
  assert.ok(sim.release('rightFoot'));
  assert.ok(sim.posture.limbs.rightFoot.free);
  assert.equal(sim.posture.axes.length, 3);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('V0.2 B4: out-of-reach grip recovery keeps the original hand, and invalid steps do not advance time', () => {
  const outer = { ...TEST_WALL.holds[0], id: 'outer', position: v(1.38, 2.52, .07) };
  const sim = new Simulation({ ...TEST_WALL, holds: [...TEST_WALL.holds, outer] }, { geometryOnly: true });
  assert.equal(sim.debugReach('rightHand', outer.position, 'grip'), false);
  assert.equal(sim.lastReach, 'limited');
  assert.equal(sim.poseReport?.reason, 'target-reach');
  assert.ok(sim.poseReport!.candidates <= POSE_STAGE.maxCandidates);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'J02');
  assert.equal(sim.debugReach('rightHand', v(Infinity), 'free'), false);
  const extreme = solveLimb(chainFor(sim.body, sim.abilities, sim.pose, 'rightHand'), v(1e308, 1e308, 1e308));
  assert.equal(extreme.valid, false);
  assert.ok(Number.isFinite(extreme.error));
  sim.step(NaN);
  sim.step(-.5);
  assert.equal(sim.time, 0);
  sim.step(30);
  near(sim.time, 1 / 30);
});

test('3D preview meshes use the same world vertices, thickness, rotation and start contacts as 2D', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  for (const volume of sim.holdVolumes) {
    const { hold, face, base, depth, bounds } = volume;
    const geometry = holdMeshGeometry(volume);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    nearPoint(box.min, v(bounds.minX, bounds.minY, hold.baseDepth ?? 0), 1e-6);
    nearPoint(box.max, v(bounds.maxX, bounds.maxY, hold.position.z), 1e-6);
    near(box.max.z - box.min.z, depth, 1e-6);
    const vertices = geometry.getAttribute('position');
    const unused = [...face, ...base];
    for (let i = 0; i < vertices.count; i++) {
      const point = v(vertices.getX(i), vertices.getY(i), vertices.getZ(i));
      assert.ok([...face, ...base].some((vertex) => distance(point, vertex) < 1e-6), hold.id);
      const index = unused.findIndex((vertex) => distance(point, vertex) < 1e-6);
      if (index >= 0) unused.splice(index, 1);
    }
    assert.deepEqual(unused, []);
    geometry.dispose();
  }
  const landmarks = routeLandmarks(sim.wall);
  assert.deepEqual([...landmarks.values()].sort(), ['finish', 'finish', 'start', 'start', 'start', 'start']);
  for (const id of LIMBS) {
    const { hold, point } = sim.limbs[id].contact!;
    assert.equal(landmarks.get(hold.id), 'start');
    assert.equal(point.z, sim.holdVolumes.find((volume) => volume.id === hold.id)!.face[0].z);
  }
});

test('route angle, hold edits and their render and physics geometry refer to the same route state', () => {
  const sim = new Simulation({ ...TEST_WALL, wallAngle: 17 }, { geometryOnly: true });
  assert.equal(sim.wallAngle, 17);
  const group = new Group();
  for (const angle of [-45, 0, 37, 90]) {
    sim.setWallAngle(angle);
    assert.equal(sim.wall.wallAngle, angle);
    applyRouteAngle(group, sim.wall.wallAngle);
    const hold = sim.wall.holds.find((item) => item.id === 'C02')!.position;
    const side = wallSide(hold, sim.wallAngle);
    const world = group.localToWorld(new Vector3(hold.x, hold.y, hold.z));
    nearPoint(world, v(hold.x, side.y, side.x), 1e-10);
    nearPoint(sim.posture.gravity, gravityDirection(angle), 1e-10);
  }
  const footprint = sim.holdVolumes.find((item) => item.id === 'C02')!;
  const moved = v(footprint.hold.position.x + .02, footprint.hold.position.y, footprint.hold.position.z + .03);
  assert.ok(sim.editHold('C02', { position: moved, baseDepth: .01, size: { x: .11, y: .077 }, rotationDeg: 29 }));
  const edited = sim.holdVolumes.find((item) => item.id === 'C02')!;
  near(edited.depth, .091);
  assert.deepEqual(edited.hold.position, moved);
  assert.equal(edited.hold, sim.wall.holds.find((hold) => hold.id === 'C02'));
  assert.notDeepEqual(edited.face, footprint.face);
  const intent = aimAt(sim, 'rightHand', moved);
  const contact = sim.preview(intent).possibleContact;
  nearPoint(contact!.point, moved);
  assert.notDeepEqual(TEST_WALL.holds.find((hold) => hold.id === 'C02')!.position, moved);
});

test('a shared solid blocks the actual reach path and warns in 2D without detaching supports', () => {
  const blocker = { ...TEST_WALL.holds.find((hold) => hold.id === 'V01')!, id: 'Block',
    position: v(.59, 1.85, .23), shape: 'box' as const, rotationDeg: 18, size: { x: .035, y: .05 }, hands: false, feet: false };
  const sim = new Simulation({ ...TEST_WALL, holds: [...TEST_WALL.holds, blocker] }, { geometryOnly: true });
  const contact = sim.anchors();
  const intent = aimAt(sim, 'rightHand', sim.wall.holds.find((hold) => hold.id === 'C02')!.position);
  const plan = sim.preview(intent);
  assert.equal(plan.possibleContact?.hold.id, 'C02');
  assert.equal(plan.obstacle?.holdId, 'Block');
  assert.equal(plan.pose, null);
  assert.equal(sim.execute(intent), false);
  assert.match(sim.notice.text, /Block/);
  assert.deepEqual(sim.anchors(), contact);
  assert.equal(sim.motion, null);

  const solid = holdVolume(blocker);
  assert.equal(traceHoldPath([solid], v(.42, 1.85, .24), v(.75, 1.85, .24)), null);
  assert.equal(traceHoldPath([solid], v(.42, 1.85, .19), v(.75, 1.85, .19))?.holdId, 'Block');
  assert.equal(traceHoldPath([solid], v(.42, 1.85, .23), v(.75, 1.85, .23)), null);
});

test('slanted Canvas projection distinguishes depth and inverts joystick and exact contact coordinates', () => {
  const origin = v(.48, 1.7, .09);
  const contact = v(.7, 2.0, .071);
  for (const angle of [-35, 0, 45, 78]) {
    for (const view of [{ yaw: 15, pitch: 10 }, { yaw: -27, pitch: 22 }]) {
      const lens = new WallProjection(angle, view);
      nearPoint(lens.atDepth(lens.project(contact), contact.z), contact, 1e-10);
      const shown = unit(v(.43, .8));
      const plane = unit(lens.atDepth(shown));
      const direction = lens.project(plane);
      nearPoint(unit(v(direction.x, direction.y)), shown, 1e-10);
      assert.ok(distance(lens.project(origin), lens.project({ ...origin, z: .2 })) > .1);
      assert.ok(Math.hypot(lens.project(origin).x - lens.project({ ...origin, z: .2 }).x,
        lens.project(origin).y - lens.project({ ...origin, z: .2 }).y) > .03);
    }
  }
  const vertical = new WallProjection(0);
  const slab = new WallProjection(-25);
  const overhang = new WallProjection(45);
  assert.notDeepEqual(slab.project(v(0, 2.4)), vertical.project(v(0, 2.4)));
  assert.notDeepEqual(overhang.project(v(0, 2.4)), vertical.project(v(0, 2.4)));
});

test('tracking camera uses target body size, dead zone, smooth lead, burst framing and snap recovery', () => {
  const camera = new Camera({ minX: -2, maxX: 2, minY: 0, maxY: 6 });
  camera.resize(970, 540);
  camera.follow();
  const tracking = { referenceHeight: 1.35, velocity: v(), heading: v(), burst: 0 };
  const target = v(.15, 1.23);
  camera.update(0, target, true, undefined, tracking);
  near(camera.scale * tracking.referenceHeight / camera.height, .42, 1e-10);
  assert.ok(camera.project(target).y > camera.height * .56);
  const initialCenter = { ...camera.center };
  camera.update(.2, v(.17, 1.24), false, undefined, tracking);
  assert.deepEqual(camera.center, initialCenter);
  camera.update(1 / 60, v(.9, 2.4), false, undefined, { ...tracking, velocity: v(.7, 1), heading: v(0,1) });
  assert.ok(camera.center.x > initialCenter.x && camera.center.x < .9);
  assert.ok(camera.center.y > initialCenter.y && camera.center.y < 2.4);
  const normal = camera.zoom;
  camera.update(.25, v(.9, 2.4), false, undefined, { ...tracking, burst: 1 });
  assert.ok(camera.zoom < normal);
  camera.update(0, target, true, undefined, tracking);
  near(camera.zoom, normal);
  assert.deepEqual(camera.center, initialCenter);
});

test('holding a burst preserves all four pins, lowers the body and returns when canceled', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const anchors = sim.anchors();
  const initial = sim.pose;
  sim.setCharge({ limb: 'rightHand', direction: v(0, 1), amount: 1 });
  for (let i = 0; i < 10; i++) {
    sim.stepPose();
    assert.deepEqual(sim.anchors(), anchors);
    assert.ok(sim.checkCurrentPose().feasible);
  }
  assert.ok(initial.pelvis.y - sim.pose.pelvis.y > .04);
  assert.equal(sim.actionTelemetry.phase, 'Charge');
  sim.setCharge(null);
  advance(sim, .6);
  nearPoint(initial.pelvis, sim.pose.pelvis, .0012);
  assert.deepEqual(sim.anchors(), anchors);
});

test('burst uses distinct hand and foot paths while normal and precision actions preserve basic timing', () => {
  assert.deepEqual([.12, .26, .6, .84, .85, 1].map(actionTier), ['precision', 'normal', 'wide', 'wide', 'burst', 'burst']);
  const run = (limb: Limb, holdId: string, charge: number) => {
    const sim = new Simulation(TEST_WALL, { geometryOnly: true });
    const pin = sim.anchors(limb);
    const initial = sim.pose;
    const target = sim.wall.holds.find((item) => item.id === holdId)!.position;
    const intent = aimAt(sim, limb, target);
    assert.ok(sim.execute({ ...intent, charge }, CLIMB_INPUT.transitionSeconds), sim.notice.text);
    let minY = initial.pelvis.y;
    for (let i = 0; i < 60 && sim.motion; i++) {
      sim.stepPose();
      minY = Math.min(minY, sim.pose.pelvis.y);
      assert.ok(sim.checkCurrentPose().feasible);
      for (const id of LIMBS) if (pin[id]) nearPoint(sim.rig.limbs[id].end, pin[id]!);
    }
    assert.equal(sim.motion, null);
    assert.equal(sim.limbs[limb].contact?.hold.id, holdId, sim.notice.text);
    return { dip: initial.pelvis.y - minY, stats: sim.actionTelemetry, elapsed: sim.time };
  };
  const normal = run('rightHand', 'C02', .55);
  const hand = run('rightHand', 'C02', 1);
  const foot = run('rightFoot', 'F04', 1);
  assert.equal(hand.stats.drive, 'hand');
  assert.equal(foot.stats.drive, 'foot');
  assert.equal(hand.stats.tier, 'burst');
  assert.ok(hand.dip > normal.dip + .02 && foot.dip > .02);
  assert.ok(hand.stats.peakSpeed > .45 && foot.stats.peakSpeed > .5);
  assert.notDeepEqual(hand.stats.launchVelocity, foot.stats.launchVelocity);
  assert.ok(hand.stats.trace.length > 10 && foot.stats.trace.length > 10);
});

test('maximum charge can finish with a free hand, and maintains both other foot contacts', () => {
  const sim = new Simulation(TEST_WALL, { geometryOnly: true });
  const origin = sim.pose.pelvis.y;
  assert.ok(sim.execute({ limb: 'rightHand', direction: v(0, 1), force: 1, charge: 1, adjust: false }), sim.notice.text);
  let height = origin;
  for (let i = 0; i < 45 && sim.motion; i++) {
    sim.stepPose();
    height = Math.max(height, sim.pose.pelvis.y);
    assert.deepEqual(sim.actionTelemetry.supportingFeet, ['leftFoot','rightFoot']);
  }
  assert.equal(sim.lastReach, 'free');
  assert.ok(height - origin > .10);
  assert.ok(length(sim.actionTelemetry.launchVelocity) > .45);
  assert.equal(sim.phase, 'Climbing');
});

test('combined wall joins on both edges and shares exact metre geometry with Three.js', () => {
  const sim = new Simulation(GYM_ROUTE);
  assert.ok(sim.geometryOnly);
  assert.deepEqual(sim.wallPanels.map(({ segment }) => segment.angle), [-12, 0, 15, 45, 90]);
  assert.equal(sim.wall.holds.length, 12);
  assert.equal(new Set(sim.wall.holds.map((hold) => hold.type)).size, 9);
  near(sim.wallPanels[0].segment.width, 5.6);
  assert.ok(sim.wallPanels.at(-1)!.finish.y >= 4 && sim.wallPanels.at(-1)!.finish.y <= 4.5);
  for (const [i, panel] of sim.wallPanels.entries()) {
    if (i) {
      nearPoint(panel.face[0], sim.wallPanels[i - 1].face[3], 1e-10);
      nearPoint(panel.face[1], sim.wallPanels[i - 1].face[2], 1e-10);
    }
    const local = v(.13, panel.segment.length * .55, .22);
    nearPoint(panel.local(panel.at(local)), local);
    near(length(panel.normal), 1);
    near(dot(panel.up, panel.normal), 0);
    const [front, back] = panelSurfaces(panel);
    assert.equal(front.points, panel.face);
    for (const point of back.points) near(panel.local(point).z, -panel.segment.thickness);
  }
  const roof = sim.wallPanels.at(-1)!;
  nearPoint(roof.normal, v(0, -1, 0));
  const volume = sim.holdVolumes.find((item) => item.id === 'R03')!;
  const mesh = holdMeshGeometry(volume);
  const position = mesh.getAttribute('position');
  const vertices = volume.surfaces.flatMap(({ points }) => points);
  for (let i = 0; i < position.count; i++) {
    assert.ok(vertices.some((p) => distance(p, v(position.getX(i), position.getY(i), position.getZ(i))) < 1e-6));
  }
  assert.equal(tracePanels(sim.wallPanels, roof.at(v(0, .4, .2)), roof.at(v(0, .4, -.1))), 'roof');
  assert.deepEqual(sim.posture.gravity, v(0,-1,0));
  assert.deepEqual(new Set(sim.posture.contacts.map((contact) => contact.regionId)), new Set(['slab','vertical']));
  for (const contact of sim.posture.contacts) assert.ok(contact.error <= POSE_STAGE.contactTolerance);
  assert.equal(sim.wall.holds.filter((hold) => hold.onRoute !== false).length, 12);
  mesh.dispose();
});

test('every world boundary is inside the perspective frustum in frontal, side and oblique views', () => {
  const sim = new Simulation(GYM_ROUTE);
  const corners = routeVertices(sim.wallPanels, sim.holdVolumes, sim.wall);
  for (const aspect of [.72, 1.2, 1.8, 2.6]) for (const offset of [v(0,-.12,1), v(1,-.25,.19), v(.55,-.31,1)]) {
    const fit = fitPerspective(corners, offset, 37, aspect);
    const camera = new PerspectiveCamera(37, aspect, .03, 65);
    const origin = add(fit.center, scale(unit(offset), fit.distance));
    camera.position.set(origin.x, origin.y, origin.z);
    camera.lookAt(fit.center.x, fit.center.y, fit.center.z);
    camera.updateMatrixWorld();
    for (const { x, y, z } of corners) {
      const ndc = new Vector3(x,y,z).project(camera);
      assert.ok(Math.abs(ndc.x) < .85 && Math.abs(ndc.y) < .85 && Math.abs(ndc.z) < 1);
    }
  }
});

test('sculpted grip and toe patches land on the same collision surface with distinct depressions', () => {
  const sim = new Simulation(GYM_ROUTE);
  for (const id of ['J02','H01']) {
    const volume = sim.holdVolumes.find((item) => item.id === id)!;
    const { hold, panel, front } = volume;
    const p = wallPoint(hold, { x: .009, y: .003 });
    const at = holdSurfaceAt(volume, p)!;
    assert.ok(at.point.z < front - .02);
    const probe = panel!.at(v(p.x,p.y,at.point.z + .012));
    const grip = contactsAtWorld([volume], 'rightHand', probe, .05)[0];
    assert.ok(grip && grip.style === (id === 'J02' ? 'jug' : 'pocket'));
    nearPoint(grip.point, panel!.at(at.point));
    assert.ok(distance(grip.point, panelContact(volume, hold.position, 'rightHand')!.point) > .005);
    assert.equal(traceHoldPath([volume], probe, panel!.at(v(p.x,p.y,at.point.z + .003))), null);
    assert.equal(traceHoldPath([volume], probe, panel!.at(v(p.x,p.y,at.point.z - .012)))?.holdId, id);
  }
  const jug = sim.holdVolumes.find((item) => item.id === 'J02')!;
  assert.equal(panelContact(jug, jug.hold.position, 'rightFoot'), null);
  const toe = wallPoint(jug.hold, jug.hold.contactPatches!.foot[0].center);
  assert.equal(panelContact(jug, toe, 'rightFoot')?.style, 'toe');
  assert.equal(panelContact(jug, toe, 'rightHand'), null);
});

function steerStatic(sim: Simulation, limb: Limb, holdId: string, onStep = () => {}, spot?: Vec2) {
  const volume = sim.holdVolumes.find((hold) => hold.id === holdId)!;
  const patch = volume.hold.contactPatches![limb.endsWith('Hand') ? 'hand' : 'foot'][0];
  const target = wallPoint(volume.hold, spot ?? patch.center);
  for (let i = 0; i < 90; i++) {
    const current = sim.rig.limbs[limb].end;
    const panel = sim.inputPanel(limb)!;
    const local = panel.local(current);
    const delta = v(target.x - local.x, volume.panel!.start + target.y - panel.start - local.y);
    const error = length(delta);
    if (sim.staticPreview()?.possibleContact?.hold.id === holdId && error < .021) return;
    sim.aimStatic(scale(unit(delta, v()), Math.max(.20, Math.min(1, error * 7))));
    sim.stepPose();
    onStep();
  }
  if (sim.staticPreview()?.possibleContact?.hold.id === holdId) return;
  assert.fail(`Static reach stalled at ${holdId} · ${sim.poseReport?.reason} ${sim.poseReport?.obstacleId ?? ''}`);
}

test('the 25° training wall is climbable on the standard profile with broad hand and foot patches', () => {
  const sim = new Simulation(trainingLab('overhang')!);
  const moves = [['rightHand','T04',0],['leftHand','T05',0],['leftFoot','T03',-.055],['rightFoot','T07',0],
    ['leftFoot','T08',0],['leftHand','T06',-.095],['rightHand','T06',.095]] as const;
  for (const [limb, hold, x] of moves) {
    assert.ok(sim.beginStatic(limb));
    const check = () => assert.ok(sim.checkCurrentPose().feasible);
    steerStatic(sim, limb, hold, check, v(x));
    sim.endStatic();
    for (let tick = 0; tick < 15 && sim.staticLimb; tick++) { sim.stepPose(); check(); }
    assert.equal(sim.limbs[limb].contact?.hold.id, hold, sim.notice.text);
    assert.ok(sim.limbs[limb].contact!.quality >= .95);
  }
  for (let i = 0; i < 35 && !sim.completed; i++) sim.stepPose();
  assert.equal(sim.completion?.holdId, 'T06', sim.topStatus.reason);
});

for (const numericSupport of [false, true]) test(numericSupport
  ? 'static analogue with live support completes all five wall segments while overloaded contacts can peel'
  : 'static analogue geometry climbs from slab to roof with all other anchors pinned', () => {
  const sim = new Simulation(GYM_ROUTE, { numericSupport });
  const route = [
    ['rightHand','C02'],['leftFoot','V01'],['rightFoot','J02'],['rightHand','E01'],['leftHand','H01'],
    ['rightFoot','C02'],['leftHand','M01'],['leftFoot','H01'],['leftHand','P02'],['rightHand','S02'],
    ['rightFoot','E01'],['leftFoot','M01'],['leftHand','R03',{ x:-.11,y:0 }],['rightHand','R03',{ x:.075,y:0 }],
  ] as const;
  const before = sim.rig.centerOfMass.y;
  const pitch = sim.pose.pitch;
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  const panels = new Set(sim.posture.contacts.map((contact) => contact.regionId));
  const camera = new Camera(sim.wall.bounds);
  camera.follow();
  const observed = { referenceHeight: 1.4, velocity: v(), heading: v(), burst: 0 };
  camera.update(0, sim.rig.centerOfMass, true, undefined, observed);
  const framing = camera.center.y;
  for (const [limb, hold, spot] of route) {
    const anchors = sim.anchors(limb);
    const check = () => {
      for (const id of LIMBS) if (anchors[id] && (!numericSupport || sim.limbs[id].contact)) nearPoint(sim.rig.limbs[id].end, anchors[id]!);
      const verify = sim.checkCurrentPose();
      assert.ok(verify.feasible, verify.reason ?? undefined);
      assert.ok(verify.boneError < POSE_STAGE.boneTolerance);
      camera.update(1 / 30, sim.rig.centerOfMass, false, undefined, { ...observed, velocity: sim.centerVelocity });
    };
    assert.ok(sim.beginStatic(limb));
    steerStatic(sim, limb, hold, check, spot);
    assert.equal(sim.limbs[limb].contact, null, 'passing over a hold does not bind on its own');
    sim.endStatic();
    assert.equal(sim.actionState, 'Contacting');
    for (let i = 0; i < 15 && sim.staticLimb; i++) { sim.stepPose(); check(); }
    assert.equal(sim.limbs[limb].contact?.hold.id, hold, sim.notice.text);
    panels.add(sim.limbs[limb].contact!.hold.wallRegion);
  }
  assert.equal(panels.size, 5);
  assert.equal(sim.limbs.rightHand.contact!.hold.wallRegion, 'roof');
  assert.ok(sim.wall.finishHoldIds.includes(sim.limbs.rightHand.contact!.hold.id));
  assert.equal(sim.limbs.leftHand.contact!.hold.wallRegion, 'roof');
  assert.ok(sim.pose.pitch > pitch + .5);
  assert.equal(sim.completed, false, 'matching the top starts the control clock');
  for (let i = 0; i < 35 && !sim.completed; i++) sim.stepPose();
  assert.ok(sim.completed && sim.completedTime === sim.time, sim.topStatus.reason);
  assert.equal(events.filter((type) => type === 'finish').length, 1);
  if (numericSupport) {
    assert.equal(sim.supportState, 'Stable');
    assert.ok(LIMBS.some((id) => sim.limbs[id].accumulatedFatigue > 0));
  }
  assert.equal(events.filter((type) => type === 'grip' || type === 'step').length, route.length);
  assert.ok(distance(sim.limbs.leftHand.contact!.point, sim.limbs.rightHand.contact!.point) > .12);
  assert.ok(sim.rig.centerOfMass.y > before + 1.7);
  assert.ok(camera.center.y > framing + 1);
  if (numericSupport) assert.ok(LIMBS.some((id) => sim.limbs[id].stamina < 100));
  else assert.deepEqual(LIMBS.map((id) => sim.limbs[id].stamina), [100,100,100,100]);
});

test('no joystick input keeps contact; small input adjusts, reverses, and can be repeated', () => {
  const sim = new Simulation(GYM_ROUTE);
  const id = 'rightHand';
  const origin = sim.limbs[id].contact!.point;
  const anchors = sim.anchors(id);
  assert.ok(sim.beginStatic(id));
  advance(sim, .15);
  assert.equal(sim.actionState, 'Idle');
  nearPoint(sim.rig.limbs[id].end, origin);
  sim.aimStatic(v(.32));
  advance(sim, .20);
  assert.equal(sim.actionState, 'StaticAdjusting');
  const displaced = sim.rig.limbs[id].end;
  assert.ok(displaced.x > origin.x + .017);
  sim.aimStatic(v());
  advance(sim, .15);
  nearPoint(sim.rig.limbs[id].end, displaced);
  sim.aimStatic(v(-.32));
  advance(sim, .20);
  nearPoint(sim.rig.limbs[id].end, origin);
  sim.endStatic();
  assert.equal(sim.limbs[id].contact?.hold.id, 'J02');
  advance(sim, .30);
  assert.ok(sim.beginStatic(id));
  sim.aimStatic(v(.24));
  advance(sim, .2);
  sim.endStatic();
  assert.equal(sim.limbs[id].contact?.hold.id, 'J02');
  assert.ok(sim.rig.limbs[id].end.x > origin.x + .006);
  for (const id of LIMBS) if (anchors[id]) nearPoint(sim.rig.limbs[id].end, anchors[id]!);
});

test('static can cancel to free space and reaches a constrained boundary without becoming dynamic', () => {
  const sim = new Simulation(GYM_ROUTE);
  const target = 'rightHand';
  assert.ok(sim.beginStatic(target));
  assert.equal(sim.execute({limb:target, direction:v(1), force:1, adjust:false, dynamic:true}), false);
  const anchors = sim.anchors(target);
  sim.aimStatic(v(1, .3));
  let blocked = false;
  for (let i=0;i<55;i++) {
    sim.stepPose();
    blocked ||= sim.poseReport?.feasible === false;
    assert.ok(sim.checkCurrentPose().feasible);
    for (const id of LIMBS) if (anchors[id]) nearPoint(sim.rig.limbs[id].end, anchors[id]!);
    assert.equal(sim.motion,null);
  }
  assert.ok(blocked);
  sim.endStatic(false);
  assert.equal(sim.limbs[target].contact, null);
  assert.equal(sim.actionState, 'FreeLimb');
});

test('the legacy pinned burst remains available in the geometry comparison fixture', () => {
  const sim = new Simulation(GYM_ROUTE, { dynamicMovement: false });
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  const power = new LimbGestures(true);
  const feet = [sim.limbs.leftFoot.contact!.point, sim.limbs.rightFoot.contact!.point];
  assert.ok(power.begin('rightHand', 'Power', 0));
  sim.setCharge({ limb:'rightHand', direction:v(0,1), amount:.95 });
  advance(sim,.2);
  assert.equal(sim.actionState,'DynamicCharging');
  assert.equal(sim.beginStatic('leftFoot'),false);
  assert.equal(sim.limbs.rightHand.contact?.hold.id,'J02');
  assert.ok(power.finish(sim,'Power',v(0,1),1150),sim.notice.text);
  for (let i=0;i<42&&sim.motion;i++) {
    sim.stepPose();
    nearPoint(sim.rig.limbs.leftFoot.end,feet[0]);
    nearPoint(sim.rig.limbs.rightFoot.end,feet[1]);
  }
  const stats = sim.actionTelemetry;
  assert.equal(stats.tier,'burst');
  assert.ok(stats.force > .92 && stats.charge > .93);
  assert.ok(stats.peakSpeed > .35 && length(stats.centerChange) > .045);
  assert.ok(Number.isFinite(stats.impactSpeed) && stats.supportingFeet.length === 2);
  assert.equal(sim.motion,null);
  assert.deepEqual(events, ['burst']);
});

test('voluntary foot release can sway while leaving other contact points fixed', () => {
  const sim = new Simulation(GYM_ROUTE);
  const fixed = sim.anchors('leftFoot');
  const old = sim.rig.centerOfMass;
  assert.ok(sim.release('leftFoot'));
  advance(sim,.2);
  assert.equal(sim.limbs.leftFoot.contact, null);
  assert.ok(distance(old, sim.rig.centerOfMass) > .005);
  assert.ok(sim.checkCurrentPose().feasible);
  for (const id of LIMBS) if (fixed[id]) nearPoint(sim.rig.limbs[id].end, fixed[id]!);
});

test('a shared view ray and pixel depth choose the front rock and reject a farther rock behind the wall', () => {
  const projection = new WallProjection(0, { yaw: 45, pitch: 20 });
  const selected = v(.07, .81, .29);
  const pixel = projection.project(selected);
  const nearPointOnRay = projection.hitPlane(pixel, v(0,0,.41), v(0,0,1))!;
  const format = TEST_WALL.holds[0];
  const back = holdVolume({ ...format, id: 'back', position: selected, baseDepth: .245 });
  const front = holdVolume({ ...format, id: 'front', position: nearPointOnRay, baseDepth: .37 });
  const panels = wallFrames({ ...TEST_WALL, segments: [{ id:'face', label:'face', width:2, length:2, angle:0, thickness:.05, origin:v(0,0,.36) }] });
  const visible = visibleFaces(projection, [], [back, front]);
  assert.equal(pickVisibleHold(projection, visible, [back, front], pixel)?.holdId, 'front');
  nearPoint(pickVisibleHold(projection, visible, [back, front], pixel)!.point, nearPointOnRay);
  assert.equal(pickVisibleHold(projection, visibleFaces(projection, panels, [back]), [back], pixel), null);
  const offRoute = { ...front, hold: { ...front.hold, onRoute:false } };
  assert.equal(pickVisibleHold(projection, visibleFaces(projection, [], [back, offRoute]), [back, offRoute], pixel), null);
  const depth = new ClimbDepth(31,31);
  const toArt = (p: Vec3) => {
    const at = projection.project(p);
    return v(15.5 + (at.x - pixel.x) * 80, 15.5 - (at.y - pixel.y) * 80, at.z);
  };
  depth.rebuild(visible, toArt);
  assert.ok(depth.rockPixelVisible(15,15,1) && !depth.rockPixelVisible(15,15,0));
  near(depth.depth[480], projection.project(nearPointOnRay).z);
  depth.rebuild(visibleFaces(projection, panels, [back]), toArt);
  assert.ok(!depth.rockPixelVisible(15,15,0));
});

test('only an actually moving limb fades, with independent hand and foot transitions and immediate restoration on attachment', () => {
  const motion = new LimbVisualMotion();
  const phases = limbMap<{ phase: LimbPhase }>(() => ({ phase: 'Attached' }));
  const ends = limbMap(() => ({ end: v() }));
  const rightBit = 1 << LIMBS.indexOf('rightHand'), footBit = 1 << LIMBS.indexOf('leftFoot');
  assert.equal(motion.update(phases, ends, 0), 0);
  phases.rightHand.phase = 'Moving';
  assert.equal(motion.update(phases, ends, 33), 0);
  ends.rightHand = { end: v(.01) };
  assert.equal(motion.update(phases, ends, 66), rightBit);
  phases.leftFoot.phase = 'Adjusting';
  ends.leftFoot = { end: v(-.01) };
  assert.equal(motion.update(phases, ends, 100), rightBit | footBit);
  phases.rightHand.phase = 'Attached';
  assert.equal(motion.update(phases, ends, 134), footBit);
  assert.equal(motion.update(phases, ends, 180), 0, 'the stopped foot does not stay transparent while the input is held');

  const fade = new ClimbFade();
  near(fade.update('rightHand', true, true, 0), 1);
  near(fade.update('rightHand', true, true, 50), .70);
  near(fade.update('leftFoot', true, true, 50), 1);
  near(fade.update('rightHand', true, true, 100), .40);
  near(fade.update('leftFoot', true, true, 100), .70);
  for (const limb of ['leftHand','rightFoot'] as const) near(fade.update(limb, false, true, 100), 1);
  near(fade.update('rightHand', false, true, 105), 1);
  near(fade.update('leftFoot', true, false, 150), .40);
  near(fade.update('leftFoot', true, false, 200), .70);
  near(fade.update('leftFoot', true, false, 250), 1);
});

test('the fixed level-or-downward route view exposes both roof grips and preserves local input direction', () => {
  const sim = new Simulation(GYM_ROUTE);
  const view = new WallProjection(0, GYM_ROUTE.camera as WallView);
  assert.ok(view.direction(v(0,1)).z > 0);
  const target = sim.holdVolumes.find(({ id }) => id === 'R03')!;
  const faces = visibleFaces(view, sim.wallPanels, sim.holdVolumes);
  for (const patch of target.hold.contactPatches!.hand) {
    const contact = panelContact(target, wallPoint(target.hold, patch.best![0]), 'rightHand')!;
    assert.equal(pickVisibleHold(view, faces, sim.holdVolumes, view.project(contact.point))?.holdId, target.id);
  }
  for (const mode of ['orthographic', 'perspective'] as const) {
    const lens = new WallProjection(0, { yaw: 35, pitch: 6, mode, distance: 9 }, v(0, 4.4, .6));
    for (const panel of sim.wallPanels) {
      const at = panel.at(v(.12, panel.segment.length * .6, .16));
      const normal = v(.37, .7);
      const local = lens.planeDirection(normal, panel.right, panel.up, at);
      const turned = lens.direction(panel.vector(v(local.x, local.y)), at);
      nearPoint(unit(v(turned.x, turned.y)), unit(normal), 1e-7);
      nearPoint(lens.hitPlane(lens.project(at), at, panel.normal)!, at);
    }
  }
});

test('perspective scene depth agrees with a ray inside a large tilted face', () => {
  const sim = new Simulation(GYM_ROUTE);
  const lens = new WallProjection(0, { yaw: 35, pitch: 6, mode:'perspective', distance: 9 }, v(0, 4.4, .6));
  const face = sim.wallPanels[1];
  const point = face.at(v(1.3, .5));
  const center = lens.project(point);
  const depth = new ClimbDepth(31,31);
  const art = (p: Vec3) => {
    const at = lens.project(p);
    return v(15.5 + (at.x - center.x) * 70, 15.5 - (at.y - center.y) * 70, at.z);
  };
  depth.rebuild(visibleFaces(lens, sim.wallPanels, []), art);
  near(depth.depth[480], center.z);
});

test('a tapped world target keeps the exact surface contact while camera settings and viewport change', () => {
  const sim = new Simulation(GYM_ROUTE, { dynamicMovement: false });
  const volume = sim.holdVolumes.find(({ id }) => id === 'C02')!;
  const point = panelContact(volume, wallPoint(volume.hold, { x: -.022,y:.004 }), 'rightHand')!.point;
  const target = { holdId: 'C02', point };
  const intent = { limb: 'rightHand' as const, direction: v(-1), dynamic: true, force: .92, adjust: false, target };
  const pinned = sim.anchors();
  const preview = sim.preview(intent, true);
  assert.ok(preview.pose);
  assert.equal(preview.possibleContact?.hold.id, 'C02');
  nearPoint(preview.target, point, POSE_STAGE.contactTolerance);
  assert.equal(sim.preview({ ...intent, force: .22 }).possibleContact, null);
  const camera = new Camera(sim.wall.bounds, GYM_ROUTE.camera);
  camera.follow();
  for (const [yaw, pitch, width, height] of [[45,20,360,188],[58,22,226,140]]) {
    const view = new WallProjection(0,{yaw,pitch});
    camera.resize(width,height);
    const [actor, aim] = [sim.rig.centerOfMass, point].map((p) => view.project(p));
    camera.update(.16, actor, true,
      { minX:Math.min(actor.x,aim.x), minY:Math.min(actor.y,aim.y)-.3, maxX:Math.max(actor.x,aim.x), maxY:Math.max(actor.y,aim.y) },
      { referenceHeight: 1.4, velocity:v(), heading:v(), burst:.8 });
    const pixel = camera.project(aim);
    assert.ok(pixel.x > 0 && pixel.x < width && pixel.y > 0 && pixel.y < height);
    const repeated = sim.preview(intent, true);
    nearPoint(repeated.target, preview.target, POSE_STAGE.contactTolerance);
    assert.deepEqual(repeated.pose, preview.pose);
    assert.deepEqual(sim.anchors(), pinned);
    assert.deepEqual(sim.posture.gravity, v(0,-1,0));
  }
  assert.ok(sim.execute(intent), sim.notice.text);
  nearPoint(sim.motion!.trajectories[0].to, point, POSE_STAGE.contactTolerance);
  for (let tick = 0; tick < 40 && sim.motion; tick++) {
    sim.stepPose();
    for (const limb of LIMBS.filter((id) => id !== intent.limb)) nearPoint(sim.rig.limbs[limb].end, pinned[limb]!);
  }
});

test('landscape HUD framing keeps actor and target clear without changing projection proportions', () => {
  const camera = new Camera({ minX: -5, maxX: 5, minY: -2, maxY: 7 });
  const safe = { left: .18, right: .82, top: .13, bottom: .83 };
  const subject = { minX: -2.6, maxX: -.5, minY: 2.1, maxY: 4.6 };
  const tracking = { referenceHeight: 1.5, velocity: v(-1, 2), heading: v(-1, 2), burst: 0, safe };
  camera.follow();
  for (const [width, height] of [[932, 430], [667, 375], [640, 300]]) {
    camera.resize(width, height);
    camera.update(.16, v(-2, 2.4), true, subject, tracking);
    const lowerLeft = camera.project(v(subject.minX, subject.minY));
    const upperRight = camera.project(v(subject.maxX, subject.maxY));
    assert.ok(lowerLeft.x >= width * safe.left && upperRight.x <= width * safe.right);
    assert.ok(upperRight.y >= height * safe.top && lowerLeft.y <= height * safe.bottom);
    const zero = camera.project(v());
    assert.ok(Math.abs(camera.project(v(1)).x - zero.x - (zero.y - camera.project(v(0, 1)).y)) < 1e-9);
  }
});

function dynamicCase(name: string) {
  const route = dynamicLab(name)!;
  const sim = new Simulation(route);
  const volume = sim.holdVolumes.find(({ id }) => id === 'D01')!;
  const point = panelContact(volume, volume.hold.position, 'rightHand')!.point;
  const target = { holdId: 'D01', point };
  const intent = { limb:'rightHand' as const, direction:v(0,1), force:1, charge:1, dynamic:true, adjust:false, target };
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => events.push(event));
  return { route, sim, intent, point, events };
}

function runDynamic(sim: Simulation, frames = 49) {
  const states = new Set([sim.bodyState]);
  for (let i = 0; i < frames; i++) {
    sim.stepPose();
    const pose = sim.checkCurrentPose();
    assert.ok(pose.feasible, pose.reason ?? undefined);
    assert.ok(pose.boneError <= POSE_STAGE.boneTolerance);
    assert.ok(Math.max(0, ...Object.values(pose.contactErrors)) <= POSE_STAGE.contactTolerance);
    states.add(sim.bodyState);
  }
  return states;
}

test('maximum Power reaches a target excluded by fixed supports, then swings on one hand', () => {
  const { route, sim, intent, point, events } = dynamicCase('reach');
  const pinned = new Simulation(route, { dynamicMovement: false });
  assert.equal(pinned.debugReach('rightHand',point,'grip'), false);
  const power = new LimbGestures(true);
  assert.ok(power.begin('rightHand','KeyP',0));
  sim.setCharge({ limb:'rightHand', direction:v(0,1), amount:1 });
  advance(sim,.10);
  assert.equal(sim.actionState,'DynamicCharging');
  assert.equal(sim.posture.contacts.length,4);
  assert.equal(power.preview(sim,v(0,1),1200,intent.target)?.possibleContact?.hold.id,'D01');
  assert.ok(power.finish(sim,'KeyP',v(0,1),1200,intent.target));
  const states = runDynamic(sim);
  assert.ok(states.has('Airborne') && states.has('Swinging'));
  assert.equal(sim.limbs.rightHand.contact?.hold.id,'D01');
  assert.deepEqual(sim.actionTelemetry.supporting,['rightHand']);
  assert.ok(events.some(({ type }) => type === 'push'));
  assert.ok(events.some(({ type, cause }) => type === 'foot-slip' && cause === 'constraint'));
  assert.ok(events.some(({ type, limb }) => type === 'hand-slip' && limb === 'leftHand'));
  assert.ok(sim.actionTelemetry.launchVelocity.y > 1 && sim.dynamic!.energy > 0);
  assert.ok(sim.dynamic!.effectiveMass < sim.body.weightKg);
  const grip = events.find(({ type }) => type === 'grip')!;
  nearPoint(grip.point, sim.limbs.rightHand.contact!.point);
  assert.ok(distance(grip.point, point) > .001, 'the live grab is at the actual contact point, not the rock center');
});

test('geometry releases both trailing feet and keeps the other hand pinned', () => {
  const { sim, intent, events } = dynamicCase('retain');
  const left = sim.limbs.leftHand.point;
  assert.ok(sim.execute(intent));
  for (let i = 0; i < 36; i++) {
    sim.stepPose();
    nearPoint(sim.rig.limbs.leftHand.end,left);
    assert.ok(sim.checkCurrentPose().feasible);
  }
  const slip = events.filter(({ type }) => type === 'foot-slip');
  assert.deepEqual(new Set(slip.map(({ limb }) => limb)), new Set(['leftFoot','rightFoot']));
  assert.ok(slip.every(({ cause }) => cause === 'constraint'));
  assert.deepEqual(sim.actionTelemetry.supporting,['leftHand','rightHand']);
  const dynamic = sim.dynamic!;
  assert.ok(dynamic.impactShares.leftHand > 0 && dynamic.impactShares.rightHand < dynamic.impactForce);
  near(Object.values(dynamic.impactShares).reduce((sum, force) => sum + force,0) + dynamic.impactResidual, dynamic.impactForce);
});

test('a legal outbound arc clears a Volume and a deeper one blocks the same target', () => {
  for (const name of ['volume','blocked']) {
    const { sim, intent, point } = dynamicCase(name);
    assert.ok(traceHoldPath(sim.holdVolumes.filter(({ id }) => id === 'B01'), sim.limbs.rightHand.point, point));
    const preview = sim.preview(intent);
    assert.equal(preview.possibleContact?.hold.id,'D01');
    assert.equal(preview.obstacle?.holdId,name === 'blocked' ? 'B01' : undefined);
    assert.ok(sim.execute(intent));
    runDynamic(sim);
    if (name === 'blocked') {
      assert.equal(sim.lastReach,'limited');
      assert.ok(sim.limbs.leftHand.contact, 'a blocked attempt may retain support');
      assert.notEqual(sim.limbs.rightHand.contact?.hold.id,'D01');
    } else assert.equal(sim.limbs.rightHand.contact?.hold.id,'D01');
  }
});

test('the same charge crosses a wall seam and a weaker Crimp slips after contact', () => {
  const cross = dynamicCase('cross');
  assert.equal(cross.sim.inputPanel('rightHand')?.segment.id,'vertical');
  assert.ok(cross.sim.execute(cross.intent));
  runDynamic(cross.sim);
  assert.equal(cross.sim.limbs.rightHand.contact?.hold.wallRegion,'slope');
  const crimp = dynamicCase('crimp');
  assert.ok(crimp.sim.execute(crimp.intent));
  assert.ok(runDynamic(crimp.sim).has('Unstable'));
  assert.ok(crimp.events.some(({ type, holdId }) => type === 'grip' && holdId === 'D01'));
  assert.ok(crimp.events.some(({ type, holdId, cause }) => type === 'hand-slip' && holdId === 'D01' && cause === 'impact'));
  assert.equal(crimp.sim.lastReach,'miss');
});

test('a new Power attempt can save a fall without adding unsupported launch force', () => {
  const { sim, intent, events } = dynamicCase('rescue');
  for (const limb of LIMBS) assert.ok(sim.release(limb));
  runDynamic(sim,5);
  assert.equal(sim.bodyState,'Falling');
  assert.ok(sim.velocity.y < 0);
  assert.ok(sim.canOperate);
  assert.ok(sim.execute(intent));
  assert.ok(runDynamic(sim,34).has('Swinging'));
  assert.ok(sim.limbs.rightHand.contact);
  assert.equal(events.find(({ type }) => type === 'burst')?.intensity,0);
  assert.ok(sim.actionTelemetry.launchVelocity.y < 0);
});

test('missed airborne recovery lands, marks failure and resets every motion channel', () => {
  const { sim, events } = dynamicCase('rescue');
  const start = sim.pose.pelvis;
  const pins = sim.anchors();
  for (const limb of LIMBS) assert.ok(sim.release(limb));
  assert.ok(sim.execute({ limb:'rightHand', direction:v(1),force:1,charge:1,adjust:false,dynamic:true }));
  const states = runDynamic(sim,70);
  assert.ok(states.has('Airborne') && states.has('Falling') && states.has('Landed'));
  assert.equal(sim.bodyState,'Failed');
  assert.equal(sim.phase,'Ground');
  assert.equal(events.filter(({ type }) => type === 'land').length,1);
  assert.ok(sim.pose.pelvis.y < start.y);
  assert.ok(sim.reset());
  assert.equal(sim.bodyState,'Supported');
  nearPoint(sim.pose.pelvis,start);
  assert.deepEqual(sim.anchors(),pins);
  nearPoint(sim.velocity,v());
  assert.equal(sim.angularVelocity,0);
  assert.equal(sim.dynamic!.impactForce,0);
  assert.equal(sim.time,0);
  assert.ok(LIMBS.every((id) => sim.limbs[id].stamina === 100));
});

test('a miss while supported allows immediate static input during remaining inertia', () => {
  const { sim } = dynamicCase('retain');
  assert.ok(sim.execute({ limb:'rightHand',direction:v(1),force:.72,charge:.72,adjust:false,dynamic:true }));
  for (let i = 0; i < 30 && sim.actionBusy; i++) sim.stepPose();
  assert.ok(sim.posture.contacts.length > 0);
  assert.equal(sim.limbs.rightHand.contact,null);
  assert.ok(sim.beginStatic('rightHand'));
  const pinned = sim.anchors('rightHand');
  sim.aimStatic(v(-.4));
  runDynamic(sim,4);
  sim.endStatic();
  for (const id of LIMBS) if (pinned[id]) nearPoint(sim.limbs[id].point,pinned[id]!);
});

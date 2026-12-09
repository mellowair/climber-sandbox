import assert from 'node:assert/strict';
import test from 'node:test';
import { POSE_STAGE } from '../src/config.ts';
import { COOP } from '../src/cooperative-drive.ts';
import { pickVisibleHold, visibleFaces } from '../src/climb-visibility.ts';
import { FOOT_SUPPORT, wallSmear } from '../src/foot-support.ts';
import { gymFacets, gymRasterSize } from '../src/gym-environment.ts';
import { floorWindowLight, GYM_SUN, shadowOnFloor, wallWindowLight } from '../src/gym-light.ts';
import { add, distance, dot, scale, unit, v } from '../src/math.ts';
import { defineRoute, FOLDED_ROUTE, ROUTES, routeRules, validateRoute } from '../src/route-data.ts';
import type { AuthoredRoute } from '../src/route-data.ts';
import { fitPerspective, routeLandmarks, routePad, routeVertices } from '../src/route-geometry.ts';
import { holdMeshGeometry } from '../src/route-preview.ts';
import { Simulation } from '../src/simulation.ts';
import { RouteGameplay } from '../src/route-gameplay.ts';
import { RouteHistory } from '../src/route-results.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { tracePanels, wallFrames } from '../src/wall-segments.ts';
import { DEFAULT_WALL_VIEW, wallClimbView, WallProjection } from '../src/wall-projection.ts';
import { prepareWholeBodyLab, replayWholeBodyLab, WHOLE_BODY_LABS, wholeBodyLab, wholeBodyLabIntent, wholeBodyLabProfile } from '../src/whole-body-lab.ts';
import { PerspectiveCamera, Vector3 } from 'three';

test('the route roof view improves visible finish access and preserves the wall-space joystick mapping', () => {
  const sim = new Simulation(FOLDED_ROUTE);
  const roof = sim.wallPanels.find(({ segment }) => segment.id === 'roof')!;
  const finish = sim.holdVolumes.find(({ id }) => id === FOLDED_ROUTE.top.holdId)!;
  const base = { ...DEFAULT_WALL_VIEW, ...FOLDED_ROUTE.camera };
  assert.equal(wallClimbView(base, 60).yaw, 30);
  const adjusted = wallClimbView(base, roof.segment.angle, roof.segment.camera);
  assert.equal(adjusted.pitch, 2);
  const visible = (projection: WallProjection) => {
    const faces = visibleFaces(projection, sim.wallPanels, sim.holdVolumes);
    const points = finish.surfaces.flatMap(({ points }) => points.map((point) => projection.project(point)));
    const left = Math.min(...points.map(({ x }) => x)), right = Math.max(...points.map(({ x }) => x));
    const low = Math.min(...points.map(({ y }) => y)), high = Math.max(...points.map(({ y }) => y));
    let count = 0;
    for (let i = 0; i < 18; i++) for (let j = 0; j < 18; j++) {
      const screen = v(left + (right - left) * (i + .5) / 18, low + (high - low) * (j + .5) / 18);
      if (pickVisibleHold(projection, faces, sim.holdVolumes, screen)?.holdId === finish.id) count++;
    }
    return count;
  };
  const projection = new WallProjection(0, adjusted);
  assert.ok(visible(projection) > 2 * visible(new WallProjection(0, base)));
  const origin = finish.point;
  const screen = unit(v(.56, .82));
  const input = projection.planeDirection(screen, roof.right, roof.up, origin);
  const output = projection.direction(roof.vector(v(input.x, input.y)), origin);
  assert.ok(dot(unit(v(output.x, output.y)), screen) > .999);
});

test('developer whole-body scenarios use legal authored starts and remain outside the public catalog', () => {
  assert.deepEqual(ROUTES.map(({ id }) => id), ['folded', 'blue-slope']);
  assert.equal(wholeBodyLab('folded'), undefined);
  for (const id of Object.keys(WHOLE_BODY_LABS)) {
    const lab = wholeBodyLab(id)!;
    assert.deepEqual(validateRoute(lab.route), [], id);
    const sim = new Simulation(lab.route, { geometryOnly: true });
    assert.ok(sim.setAbilityProfile(wholeBodyLabProfile(lab, null)), id);
    assert.ok(sim.checkCurrentPose().feasible, id);
    assert.equal(wholeBodyLabIntent(lab, sim)?.target?.holdId, lab.intent.holdId, id);
  }
  for (const [id, key] of [['tension', 'Core'], ['flexibility', 'Flexibility'], ['coordination', 'Coordination']] as const) {
    const lab = wholeBodyLab(id)!;
    const normal = wholeBodyLabProfile(lab, '60');
    for (const rating of [100, 150]) {
      const altered = wholeBodyLabProfile(lab, String(rating));
      assert.deepEqual(altered, { ...normal, body: { ...normal.body, [key]: rating } });
    }
  }
});

for (const [scenario, kind, push, release, tension, anchor] of [
  ['frontal-right', 'Frontal', 'leftFoot', 'leftFoot', 'rightFoot', 'leftHand'],
  ['frontal-left', 'Frontal', 'rightFoot', 'rightFoot', 'leftFoot', 'rightHand'],
  ['twist-right', 'Rotational', 'rightFoot', 'leftFoot', 'rightFoot', 'leftHand'],
  ['twist-left', 'Rotational', 'leftFoot', 'rightFoot', 'leftFoot', 'rightHand'],
] as const) {
  test(`${scenario} produces a measured push before release and remains directly controllable on catch`, () => {
    const lab = wholeBodyLab(scenario)!;
    const sim = new Simulation(lab.route, { geometryOnly: true });
    const storage = new Map<string, string>();
    const game = new RouteGameplay(sim, lab.route, new RouteHistory({
      getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); },
    }));
    const dt = 1 / 30;
    assert.ok(game.select() && game.start());
    game.step(dt);
    assert.equal(game.state, 'Climbing');
    const origin = sim.rig.centerOfMass;
    const pushContact = sim.limbs[push].contact!;
    const heldFoot = sim.limbs[tension].contact!.point;
    const heldHand = sim.limbs[anchor].contact!.point;
    const initialForceCone = sim.support!.limbs[push].cone!;
    const released: number[] = [];
    sim.events.subscribe((event) => { if (event.type === 'push' && event.limb === release) released.push(sim.time); });
    let replay = replayWholeBodyLab(lab, sim);
    assert.ok(replay);
    let caught = false;
    for (let tick = 0; tick < 65; tick++) {
      if (replay && !replay(dt)) replay = undefined;
      game.step(dt);
      const pose = sim.checkCurrentPose();
      assert.ok(pose.feasible, pose.reason ?? undefined);
      assert.ok(pose.boneError <= POSE_STAGE.boneTolerance);
      assert.ok(Math.max(0, ...Object.values(pose.contactErrors)) <= POSE_STAGE.contactTolerance);
      if (!released.length) assert.deepEqual(sim.limbs[push].contact?.point, pushContact.point);
      assert.deepEqual(sim.limbs[tension].contact?.point, heldFoot);
      assert.deepEqual(sim.limbs[anchor].contact?.point, heldHand);
      caught = sim.limbs[lab.intent.limb].contact?.hold.id === 'A01';
      if (caught && !sim.actionBusy) break;
    }
    const report = sim.wholeBodyDrive!;
    assert.equal(report.plan.kind, kind);
    assert.equal(report.plan.pushFoot, push);
    assert.equal(report.plan.releaseFoot, release);
    assert.equal(report.plan.tensionFoot, tension);
    assert.equal(report.releaseTime, released[0]);
    assert.equal(released.length, 1);
    assert.ok(report.samples.length >= 2);
    for (const frame of report.samples) {
      assert.deepEqual(frame.footPoint, pushContact.point);
      assert.ok(frame.time < report.releaseTime!);
      assert.ok(dot(frame.reaction, initialForceCone.normal) > 0);
      assert.ok(dot(frame.reaction, report.plan.direction) > 0);
      assert.ok(frame.forceError <= COOP.maxForceError && frame.momentError <= COOP.maxMomentError);
    }
    const turn = Math.abs(report.samples.at(-1)!.turn);
    assert.ok(kind === 'Rotational' ? turn > .035 : turn < .04);
    assert.ok(caught);
    assert.ok(report.energy && report.energy.shares[push] > 0);
    assert.ok(distance(origin, sim.rig.centerOfMass) > .06);
    assert.equal(sim.limbs[release].contact, null);
    assert.equal(sim.support!.limbs[release].demand, 0);
    if (kind === 'Rotational') assert.ok((report.flag?.side ?? 0) > .09);
    const freeFoot = sim.rig.limbs[release].end;
    assert.ok(sim.beginDirect(release));
    sim.aimStatic(v(release === 'leftFoot' ? -.8 : .8, .5));
    for (let tick = 0; tick < 5; tick++) game.step(dt);
    assert.ok(distance(freeFoot, sim.rig.limbs[release].end) > .004);
    assert.equal(sim.limbs[lab.intent.limb].contact?.hold.id, 'A01');
    assert.equal(game.state, 'Climbing');
  });
}

test('frontal and rotational stepping reach a contact rejected with the same original pins', () => {
  for (const [scenario, kind] of [['frontal-reach', 'Frontal'], ['twist-reach', 'Rotational']] as const) {
    const lab = wholeBodyLab(scenario)!;
    const sim = new Simulation(lab.route);
    const intent = wholeBodyLabIntent(lab, sim)!;
    const fixed = sim.preview({ ...intent, charge: undefined });
    assert.equal(fixed.pose, null, scenario);
    const arm = sim.rig.limbs[intent.limb].maxReach;
    let run = replayWholeBodyLab(lab, sim);
    for (let tick = 0; tick < 72; tick++) {
      if (run && !run(1 / 30)) run = undefined;
      sim.stepPose();
      if (sim.wholeBodyDrive?.catch) break;
    }
    assert.equal(sim.wholeBodyDrive?.plan.kind, kind);
    assert.equal(sim.wholeBodyDrive?.catch?.holdId, 'A01');
    assert.equal(sim.rig.limbs[intent.limb].maxReach, arm);
  }
});

test('a side drive with the opposite foot already free uses one real foot and never reports a second release', () => {
  const lab = wholeBodyLab('twist-right')!;
  const sim = new Simulation(lab.route);
  assert.ok(sim.release('leftFoot'));
  const pin = sim.anchors().rightFoot;
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  const intent = wholeBodyLabIntent(lab, sim)!;
  assert.ok(sim.execute({ ...intent, mode: 'SupportedPowerMove' }));
  for (let i = 0; i < 60 && sim.actionBusy; i++) sim.stepPose();
  assert.equal(sim.wholeBodyDrive?.plan.kind, 'Rotational');
  assert.equal(sim.wholeBodyDrive?.catch?.holdId, 'A01');
  assert.equal(sim.wholeBodyDrive?.energy?.shares.leftFoot, 0);
  assert.equal(sim.wholeBodyDrive?.releaseTime, undefined);
  assert.deepEqual(sim.anchors().rightFoot, pin);
  assert.equal(sim.support!.limbs.leftFoot.demand, 0);
  assert.equal(events.filter((type) => type === 'cooperative-drive').length, 1);
  assert.equal(events.filter((type) => type === 'push').length, 0);
});

test('the same wall and target respond independently to leg strength, core and flexibility', () => {
  const run = (attribute: 'LegStrength' | 'Core' | 'Flexibility', level: number) => {
    const lab = wholeBodyLab('tension')!;
    const sim = new Simulation(lab.route);
    const profile = structuredClone(sim.profile);
    if (attribute === 'LegStrength') profile.limbs.leftFoot.LegStrength = profile.limbs.rightFoot.LegStrength = level;
    else profile.body[attribute] = level;
    assert.ok(sim.setAbilityProfile(profile));
    assert.ok(sim.execute(wholeBodyLabIntent(lab, sim)!));
    for (let i = 0; i < 60 && sim.actionBusy; i++) sim.stepPose();
    const result = sim.wholeBodyDrive!;
    return { result, sample: result.samples.at(-1), reach: sim.rig.limbs.rightHand.root };
  };
  const weakLeg = run('LegStrength', 25), strongLeg = run('LegStrength', 115);
  assert.equal(weakLeg.result.failure, 'PUSH_LIMIT');
  assert.ok(strongLeg.result.catch && distance(strongLeg.result.start.centerOfMass, strongLeg.sample!.center) > .035);
  const weakerCore = run('Core', 5), strongerCore = run('Core', 150);
  assert.ok(weakerCore.sample!.core > strongerCore.sample!.core * 6);
  const rigid = run('Flexibility', 20), flexible = run('Flexibility', 150);
  assert.ok(distance(flexible.reach, flexible.result.start.limbs.rightHand.root) > distance(rigid.reach, rigid.result.start.limbs.rightHand.root));
});

test('developer 45 degree recovery catches the real Dyno and can plant a free foot', () => {
  const lab = wholeBodyLab('dyno-recovery')!;
  const sim = new Simulation(lab.route);
  const run = replayWholeBodyLab(lab, sim);
  assert.ok(run);
  run(1 / 30);
  let swung = false;
  for (let tick = 0; tick < 95; tick++) {
    sim.stepPose();
    swung ||= sim.bodyState === 'Swinging';
  }
  assert.ok(swung);
  const hand = sim.limbs.rightHand.contact;
  assert.equal(hand?.hold.id, 'D01');
  const volume = sim.holdVolumes.find(({ id }) => id === 'F03')!;
  const target = sim.findContact('rightFoot', volume.point, false, undefined, .12, 'F03');
  assert.ok(target && sim.debugReach('rightFoot', target.point, 'grip'), sim.notice.text);
  for (let tick = 0; tick < 45 && sim.actionBusy; tick++) sim.stepPose();
  assert.equal(sim.limbs.rightFoot.contact?.hold.id, 'F03');
  assert.deepEqual(sim.limbs.rightHand.contact?.point, hand!.point);
});

test('a matching free-leg and smear goal distinguishes zero force from allowed pressure and friction', () => {
  const lab = wholeBodyLab('flag-smear')!;
  for (const smear of [false, true]) {
    const sim = new Simulation(lab.route);
    prepareWholeBodyLab(lab, sim);
    replayWholeBodyLab(lab, sim, smear)!(1 / 30);
    for (let tick = 0; tick < 45; tick++) sim.stepPose();
    const load = sim.support!.limbs.leftFoot;
    if (!smear) {
      assert.equal(sim.limbs.leftFoot.contact, null);
      assert.deepEqual(load.force, v());
      continue;
    }
    assert.equal(sim.limbs.leftFoot.contact?.auxiliary, 'WallSmear');
    assert.ok(load.pressure > 0 && load.frictionForce > 0 && load.frictionForce <= load.pressure * load.cone!.friction);
  }
});

test('developer stress scenarios report tension and hand exhaustion as distinct causes', () => {
  for (const [scenario, cause] of [['low-core', 'tension'], ['weak-hand', 'exhausted']] as const) {
    const lab = wholeBodyLab(scenario)!;
    const sim = new Simulation(lab.route);
    assert.ok(sim.setAbilityProfile(wholeBodyLabProfile(lab, null)));
    prepareWholeBodyLab(lab, sim);
    let run = replayWholeBodyLab(lab, sim);
    for (let tick = 0; tick < 90; tick++) {
      if (run && !run(1 / 30)) run = undefined;
      sim.stepPose();
    }
    assert.ok(sim.supportCascade.some((release) => release.cause === cause), scenario);
  }
});

test('the enlarged route moves physical holds and preserves character size and wall continuity', () => {
  assert.deepEqual(ROUTES.map(({ id }) => id), ['folded', 'blue-slope']);
  const sim = new Simulation(FOLDED_ROUTE);
  const previous = new Simulation(GYM_ROUTE);
  assert.deepEqual(validateRoute(FOLDED_ROUTE), []);
  assert.equal(FOLDED_ROUTE.routeHoldIds.length, 10);
  assert.equal(FOLDED_ROUTE.optionalHoldIds.length, 2);
  assert.equal(sim.wallPanels.length, 5);
  assert.deepEqual(sim.wallPanels.map(({ segment }) => segment.angle), [-12, 0, 15, 45, 90]);
  assert.equal(sim.wallPanels[0].collision.max.x - sim.wallPanels[0].collision.min.x, 10.4);
  assert.ok(sim.wallPanels.at(-1)!.finish.y > 5);
  assert.ok(routePad(sim.wallPanels[0]).maxZ > routePad(previous.wallPanels[0]).maxZ + .75);
  assert.deepEqual(sim.body, previous.body);
  assert.ok(sim.checkCurrentPose().feasible);
  assert.ok(gymFacets(FOLDED_ROUTE.bounds).some(({ face }) => face.points.some((p) => p.x > FOLDED_ROUTE.bounds.maxX + 2)));
  assert.equal(tracePanels(sim.wallPanels, v(7.2, 1.6, 2.4), v(7.2, 1.6, -3)), undefined);
  for (const [index, panel] of sim.wallPanels.entries()) {
    if (index) {
      assert.deepEqual(panel.face[0], sim.wallPanels[index - 1].face[3]);
      assert.deepEqual(panel.face[1], sim.wallPanels[index - 1].face[2]);
    }
  }
  for (const id of ['F01', 'V01', 'R03']) {
    const before = previous.holdVolumes.find((hold) => hold.id === id)!;
    const after = sim.holdVolumes.find((hold) => hold.id === id)!;
    assert.ok(after.point.y > before.point.y + .25);
  }
  assert.deepEqual(routeLandmarks(sim.wall), new Map([
    ['F01', 'start'], ['F02', 'start'], ['J01', 'start'], ['J02', 'start'], ['R03', 'finish'],
  ]));
  const extra = { ...FOLDED_ROUTE.holds[0], id: 'reserved' };
  const layout = defineRoute({ ...FOLDED_ROUTE, holds: [...FOLDED_ROUTE.holds, extra] });
  assert.equal(layout.holds.at(-1)?.onRoute, false);
  assert.equal(defineRoute({ ...layout, optionalHoldIds: [...layout.optionalHoldIds, extra.id] }).holds.at(-1)?.onRoute, true);
  const marksUseAuthoring = { ...FOLDED_ROUTE, startHoldIds: ['J01'] };
  assert.equal(routeLandmarks(marksUseAuthoring).has('J02'), false);
  const volume = sim.holdVolumes.find(({ hold }) => hold.type === 'Volume')!;
  assert.ok(volume.hold.size.x > previous.holdVolumes.find(({ id }) => id === volume.id)!.hold.size.x);
  const mesh = holdMeshGeometry(volume);
  const points = mesh.getAttribute('position');
  const shared = volume.surfaces.flatMap(({ points }) => points);
  for (let i = 0; i < points.count; i++) {
    assert.ok(shared.some((point) => distance(point, v(points.getX(i), points.getY(i), points.getZ(i))) < .000001));
  }
  mesh.dispose();
});

test('the moderate pixel raster respects viewport ratio, and enlarged Folded fits all preview angles', () => {
  assert.deepEqual(gymRasterSize(932, 430), { width: 585, height: 270 });
  assert.deepEqual(gymRasterSize(667, 375), { width: 480, height: 270 });
  assert.equal(gymRasterSize(1280, 420).width, 680);
  const sim = new Simulation(FOLDED_ROUTE);
  const points = routeVertices(sim.wallPanels, sim.holdVolumes, sim.wall);
  for (const aspect of [1.2, 1.6, 2.2]) for (const offset of [v(0,-.07,1), v(1,-.12,.19), v(.62,.12,1)]) {
    const { distance, center } = fitPerspective(points, offset, 37, aspect);
    const camera = new PerspectiveCamera(37, aspect, .03, 65);
    const eye = add(center, scale(unit(offset), distance));
    camera.position.set(eye.x, eye.y, eye.z);
    camera.lookAt(center.x, center.y, center.z);
    camera.updateMatrixWorld();
    for (const { x, y, z } of points) {
      const point = new Vector3(x, y, z).project(camera);
      assert.ok(Math.abs(point.x) < .85 && Math.abs(point.y) < .85 && Math.abs(point.z) < 1);
    }
  }
});

test('shared window light hugs the active wall and pad, while foreground art stays outside the climb', () => {
  const panels = wallFrames(FOLDED_ROUTE);
  const pad = routePad(panels[0], FOLDED_ROUTE.landingZone);
  let illuminated = 0;
  for (const panel of panels) {
    const patches = wallWindowLight(FOLDED_ROUTE.bounds, panel);
    illuminated += Number(patches.length > 0);
    for (const points of patches) for (const point of points) {
      const { x, y, z } = panel.local(point);
      assert.ok(Math.abs(z) < 1e-8 && Math.abs(x) <= panel.segment.width / 2 + 1e-8);
      assert.ok(y >= -1e-8 && y <= panel.segment.length + 1e-8);
    }
  }
  assert.ok(illuminated >= 2);
  assert.deepEqual(wallWindowLight(FOLDED_ROUTE.bounds, panels.at(-1)!), []);
  const floor = floorWindowLight(FOLDED_ROUTE.bounds, pad.height, pad).flat();
  assert.ok(floor.length > 0);
  assert.ok(floor.every(({ x, y, z }) => y === pad.height && x >= pad.minX - 1e-8 && x <= pad.maxX + 1e-8
    && z >= pad.minZ - 1e-8 && z <= pad.maxZ + 1e-8));
  const top = v(7, 4, 3), shadow = shadowOnFloor(top);
  assert.equal(shadow.y, 0);
  assert.ok(distance(add(shadow, scale(GYM_SUN, top.y / GYM_SUN.y)), top) < 1e-8);
  const foreground = gymFacets(FOLDED_ROUTE.bounds).filter(({ foreground }) => foreground);
  assert.ok(foreground.length > 0);
  assert.ok(foreground.every(({ face }) => face.points.every(({ x }) => x > pad.maxX)));
});

test('style defaults and local rules vary independently from the authored wall angles', () => {
  const power = routeRules({ ...FOLDED_ROUTE, style: 'Power' });
  const balance = routeRules({ ...FOLDED_ROUTE, style: 'Balance' });
  const coordination = routeRules({ ...FOLDED_ROUTE, style: 'DynamicCoordination' });
  assert.ok(power.staminaCostMultiplier > 1 && power.minimumStrength > balance.minimumStrength);
  assert.ok(balance.minimumContactQuality.foot > balance.minimumContactQuality.hand);
  assert.ok(coordination.minimumDynos > 0 && coordination.matchWindowMultiplier < 1);
  const route: AuthoredRoute = { ...FOLDED_ROUTE, style: 'Balance', rules: {
    minimumContactQuality: { hand: .34 }, timeLimitSeconds: 25,
  }, segments: FOLDED_ROUTE.segments.map((segment) => segment.id === 'vertical' ? {
    ...segment, routeRules: { minimumContactQuality: { foot: .26 }, matchWindowMultiplier: 1.2 },
  } : segment), holdRules: { J01: { staminaCostMultiplier: 1.32 } } };
  const resolved = routeRules(route, 'J01');
  assert.deepEqual(resolved.minimumContactQuality, { hand: .34, foot: .26 });
  assert.equal(resolved.matchWindowMultiplier, 1.2);
  assert.equal(resolved.staminaCostMultiplier, 1.32);
  assert.equal(resolved.timeLimitSeconds, 25);
  assert.equal(routeRules(route, '@wall:vertical').matchWindowMultiplier, 1.2);
  resolved.minimumContactQuality.hand = 1;
  assert.equal(routeRules(route, 'J01').minimumContactQuality.hand, .34);
  assert.equal(routeRules(route, 'F01').minimumContactQuality.foot, .45);
  assert.deepEqual(validateRoute(route), []);
  assert.deepEqual(route.segments.map(({ angle }) => angle), FOLDED_ROUTE.segments.map(({ angle }) => angle));
});

test('route validation catches broken marks, graph references and impossible rules', () => {
  const invalid: AuthoredRoute = { ...FOLDED_ROUTE, style: 'DynamicCoordination', startHoldIds: ['R03'],
    optionalHoldIds: ['V01'], holdRules: { ghost: { staminaCostMultiplier: -2 } },
    rules: { allowDyno: false, matchWindowMultiplier: 40 },
    segments: [{ ...FOLDED_ROUTE.segments[0], after: 'unplaced' }, ...FOLDED_ROUTE.segments.slice(1)] };
  const reasons = validateRoute(invalid).join(' ');
  assert.match(reasons, /upstream wall segment/);
  assert.match(reasons, /Start marks/);
  assert.match(reasons, /optional hold lists/);
  assert.match(reasons, /Unknown hold rule/);
  assert.match(reasons, /matchWindowMultiplier/);
  assert.match(reasons, /Required Dynos are disabled/);
  assert.throws(() => defineRoute(invalid), /folded/);
});

test('material friction is read by real wall smears and preserves box collision geometry', () => {
  const segments = FOLDED_ROUTE.segments.map((segment) => segment.id === 'slab' ? {
    ...segment, material: { name: '高摩擦板', color: 0x778a69, friction: .92 },
  } : segment);
  const authored = defineRoute({ ...FOLDED_ROUTE, segments });
  const [panel] = wallFrames(authored);
  const [previous] = wallFrames(FOLDED_ROUTE);
  assert.equal(panel.segment.material?.color, 0x778a69);
  assert.equal(wallSmear(panel, panel.at(v(1.1, .55, .02)), [])?.hold.friction, .92);
  assert.equal(wallSmear(previous, previous.at(v(1.1, .55, .02)), [])?.hold.friction, FOOT_SUPPORT.wallFriction);
  assert.equal(tracePanels([panel], panel.at(v(1.1, .55, .1)), panel.at(v(1.1, .55, -.1))), 'slab');
  assert.deepEqual(panel.collision, previous.collision);
});

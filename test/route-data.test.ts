import assert from 'node:assert/strict';
import test from 'node:test';
import { FOOT_SUPPORT, wallSmear } from '../src/foot-support.ts';
import { gymFacets, gymRasterSize } from '../src/gym-environment.ts';
import { floorWindowLight, GYM_SUN, shadowOnFloor, wallWindowLight } from '../src/gym-light.ts';
import { add, distance, scale, unit, v } from '../src/math.ts';
import { defineRoute, FOLDED_ROUTE, ROUTES, routeRules, validateRoute } from '../src/route-data.ts';
import type { AuthoredRoute } from '../src/route-data.ts';
import { fitPerspective, routeLandmarks, routePad, routeVertices } from '../src/route-geometry.ts';
import { holdMeshGeometry } from '../src/route-preview.ts';
import { Simulation } from '../src/simulation.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { tracePanels, wallFrames } from '../src/wall-segments.ts';
import { PerspectiveCamera, Vector3 } from 'three';

test('the enlarged route moves physical holds and preserves character size and wall continuity', () => {
  assert.deepEqual(ROUTES.map(({ id }) => id), ['folded']);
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { FOOT_SUPPORT, wallSmear } from '../src/foot-support.ts';
import { distance, v } from '../src/math.ts';
import { defineRoute, FOLDED_ROUTE, ROUTES, routeRules, validateRoute } from '../src/route-data.ts';
import type { AuthoredRoute } from '../src/route-data.ts';
import { routeLandmarks, routeVertices } from '../src/route-geometry.ts';
import { holdMeshGeometry } from '../src/route-preview.ts';
import { Simulation } from '../src/simulation.ts';
import { GYM_ROUTE } from '../src/test-wall.ts';
import { tracePanels, wallFrames } from '../src/wall-segments.ts';

test('one full-height authored route preserves the play wall and shares geometry with the preview', () => {
  assert.deepEqual(ROUTES.map(({ id }) => id), ['folded']);
  const sim = new Simulation(FOLDED_ROUTE);
  const previous = new Simulation(GYM_ROUTE);
  assert.deepEqual(validateRoute(FOLDED_ROUTE), []);
  assert.equal(FOLDED_ROUTE.routeHoldIds.length, 10);
  assert.equal(FOLDED_ROUTE.optionalHoldIds.length, 2);
  assert.equal(sim.wallPanels.length, 5);
  assert.deepEqual(sim.wallPanels.map(({ segment }) => segment.angle), [-12, 0, 15, 45, 90]);
  assert.ok(Math.max(...sim.wallPanels.flatMap(({ face }) => face.map(({ y }) => y))) > 4);
  assert.deepEqual(sim.rig, previous.rig);
  assert.deepEqual(routeVertices(sim.wallPanels, sim.holdVolumes, sim.wall), routeVertices(previous.wallPanels, previous.holdVolumes, previous.wall));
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
  const mesh = holdMeshGeometry(volume);
  const points = mesh.getAttribute('position');
  const shared = volume.surfaces.flatMap(({ points }) => points);
  for (let i = 0; i < points.count; i++) {
    assert.ok(shared.some((point) => distance(point, v(points.getX(i), points.getY(i), points.getZ(i))) < .000001));
  }
  mesh.dispose();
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

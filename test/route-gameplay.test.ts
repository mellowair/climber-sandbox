import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CharacterRig } from '../src/character-rig.ts';
import { CLOCK, ENERGY, POSE_STAGE } from '../src/config.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { add, distance, length, scale, sub, unit, v } from '../src/math.ts';
import type { Vec2 } from '../src/math.ts';
import { LIMBS, limbMap } from '../src/model.ts';
import type { Limb, PlayerIntent, RouteStyle } from '../src/model.ts';
import { defineRoute, FOLDED_ROUTE, PRIMER_ROUTE, routeRules, ROUTES, ROUTE_STYLES } from '../src/route-data.ts';
import { RouteGameplay } from '../src/route-gameplay.ts';
import { routeLandmarks, routeVertices } from '../src/route-geometry.ts';
import { RouteHistory } from '../src/route-results.ts';
import { Simulation } from '../src/simulation.ts';
import { pickVisibleHold, visibleFaces } from '../src/climb-visibility.ts';
import { WallProjection } from '../src/wall-projection.ts';
import { reachSnapshot } from '../src/reach-inspection.ts';
import type { ClimbEvent } from '../src/climb-events.ts';
import { PlayControls } from '../src/play-controls.ts';
import { SNAP } from '../src/contact-assist.ts';
import { solveSkeleton } from '../src/rig.ts';
import { sweptLanding } from '../src/fall-geometry.ts';

const step = 1 / CLOCK.stepsPerSecond;
type Move = readonly [limb: Limb, holdId: string, spot?: Vec2];
const approach: readonly Move[] = [['rightHand', 'C02'], ['leftFoot', 'V01'], ['rightFoot', 'J02']];
function session(route = FOLDED_ROUTE) {
  const sim = new Simulation(route);
  const history = new RouteHistory();
  const gameplay = new RouteGameplay(sim, route, history);
  return { sim, history, gameplay };
}

function start(gameplay: RouteGameplay) {
  assert.equal(gameplay.state, 'RouteSelection');
  assert.ok(gameplay.select());
  assert.equal(gameplay.state, 'RoutePreview');
  assert.ok(gameplay.start());
  assert.equal(gameplay.state, 'Ready');
  gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
}

function tick(gameplay: RouteGameplay) {
  gameplay.step(step);
  const pose = gameplay.sim.checkCurrentPose();
  assert.ok(pose.feasible, pose.reason ?? undefined);
  assert.ok(pose.boneError <= POSE_STAGE.boneTolerance);
  assert.ok(Math.max(0, ...Object.values(pose.contactErrors)) <= POSE_STAGE.contactTolerance);
}

function staticMove(gameplay: RouteGameplay, [limb, holdId, spot]: Move, direct = false) {
  const { sim } = gameplay;
  const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const patch = volume.hold.contactPatches![limb.endsWith('Hand') ? 'hand' : 'foot'][0];
  const target = wallPoint(volume.hold, spot ?? patch.center);
  assert.equal(gameplay.canInput, true);
  assert.ok(direct ? sim.beginDirect(limb) : sim.beginStatic(limb));
  for (let i = 0; i < 90; i++) {
    const panel = sim.inputPanel(limb)!;
    const current = panel.local(sim.rig.limbs[limb].end);
    const delta = v(target.x - current.x, volume.panel!.start + target.y - panel.start - current.y);
    const error = length(delta);
    if (sim.staticPreview()?.possibleContact?.hold.id === holdId && error < .021) break;
    sim.aimStatic(scale(unit(delta, v()), Math.max(.20, Math.min(1, error * 7))));
    tick(gameplay);
  }
  sim.endStatic();
  for (let i = 0; i < 15 && sim.staticLimb; i++) tick(gameplay);
  assert.equal(sim.limbs[limb].contact?.hold.id, holdId, sim.notice.text);
}

function aimedMove(sim: Simulation, limb: Limb, holdId: string, charge: number): PlayerIntent {
  const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const patch = volume.hold.contactPatches![limb.endsWith('Hand') ? 'hand' : 'foot'][0];
  const contact = panelContact(volume, wallPoint(volume.hold, patch.center), limb)!;
  const target = { holdId, point: contact.point };
  const direction = sim.directionToTarget(limb, target);
  return { limb, mode: charge === 1 ? 'DynamicMove' : 'ChargedStaticMove', force: .2 + .8 * charge,
    charge, direction, adjust: false, target };
}

function edgeDynoIntent(sim: Simulation): PlayerIntent {
  const command = aimedMove(sim, 'rightHand', 'E01', 1);
  return { ...command, direction: unit(sub(command.target!.point, sim.rig.limbs.rightHand.end)) };
}

function dynoToEdge(gameplay: RouteGameplay) {
  const { sim } = gameplay;
  assert.ok(sim.execute(edgeDynoIntent(sim)), sim.notice.text);
  for (let i = 0; i < 75 && sim.dynamic!.busy; i++) tick(gameplay);
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'E01', sim.notice.text);
}

test('the migrated route keeps the Dyno catch and allows hanging off both hands before reclaiming a foothold', () => {
  const { sim, gameplay } = session();
  start(gameplay);
  for (const move of approach) staticMove(gameplay, move);
  dynoToEdge(gameplay);
  staticMove(gameplay, ['leftHand', 'H01']);
  const hands = [sim.anchors().leftHand, sim.anchors().rightHand];
  assert.ok(sim.release('rightFoot'));
  assert.ok(sim.release('leftFoot'));
  for (let i = 0; i < 17; i++) tick(gameplay);
  assert.equal(sim.bodyState, 'RelaxedHang');
  staticMove(gameplay, ['rightFoot', 'C02']);
  assert.deepEqual([sim.anchors().leftHand, sim.anchors().rightHand], hands);
});

function markedCommand(sim: Simulation, limb: Limb, id: string, charge: number) {
  const projection = new WallProjection(0, sim.wall.camera);
  const faces = visibleFaces(projection, sim.wallPanels, sim.holdVolumes);
  const rock = sim.holdVolumes.find(({ id: holdId }) => id === holdId)!;
  const target = pickVisibleHold(projection, faces, sim.holdVolumes, projection.project(rock.point))!;
  assert.equal(target.holdId, id);
  return { limb, target, charge, force: .2 + .8 * charge, adjust: false,
    direction: sim.directionToTarget(limb, target), mode: 'ChargedStaticMove' as const };
}

function chargeTo(gameplay: RouteGameplay, limb: Limb, holdId: string, charge: number) {
  const { sim } = gameplay;
  assert.ok(sim.execute(aimedMove(sim, limb, holdId, charge)), sim.notice.text);
  for (let i = 0; i < 95 && sim.actionBusy; i++) tick(gameplay);
  assert.equal(sim.limbs[limb].contact?.hold.id, holdId, sim.notice.text);
}

function steepApproach(gameplay: RouteGameplay) {
  for (const entry of approach) staticMove(gameplay, entry);
  staticMove(gameplay, ['rightHand', 'E01']);
  chargeTo(gameplay, 'leftHand', 'H01', .60);
  staticMove(gameplay, ['rightFoot', 'C02']);
  staticMove(gameplay, ['leftHand', 'M01']);
}

function establishHighFoot(gameplay: RouteGameplay) {
  const { sim } = gameplay;
  for (const entry of approach) staticMove(gameplay, entry);
  dynoToEdge(gameplay);
  staticMove(gameplay, ['leftHand', 'H01']);
  staticMove(gameplay, ['rightFoot', 'C02']);
  const volume = sim.holdVolumes.find(({ id }) => id === 'M01')!;
  const { center } = volume.hold.contactPatches!.hand[0];
  staticMove(gameplay, ['leftHand', 'M01', v(center.x - .08, center.y + .036)]);
  staticMove(gameplay, ['leftFoot', 'H01']);
  staticMove(gameplay, ['leftFoot', 'M01']);
}

function approachRoof(gameplay: RouteGameplay) {
  establishHighFoot(gameplay);
  chargeTo(gameplay, 'leftHand', 'P02', .84);
  chargeTo(gameplay, 'rightHand', 'S02', .62);
  chargeTo(gameplay, 'rightFoot', 'S02', .88);
  chargeTo(gameplay, 'rightHand', 'R03', .78);
}

function matchFinish(gameplay: RouteGameplay) {
  const { sim } = gameplay;
  assert.ok(sim.execute(aimedMove(sim, 'leftHand', 'R03', 1)), sim.notice.text);
  for (let i = 0; i < 95 && sim.actionBusy; i++) {
    if (i === 12) assert.ok(sim.dynamic!.queueMatch());
    tick(gameplay);
  }
  assert.equal(sim.limbs.leftHand.contact?.hold.id, 'R03');
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'R03');
}

test('a high left-hand drive reaches the visible 45 degree P02 by pushing before release, with the model tracking all limbs', async () => {
  // Replay the recorded low-hip stance that requires releasing V01. The
  // route-wide test exercises the current public start separately.
  const pelvis = v(0, 2.000114316667763, .1508003613558391);
  const { sim, gameplay } = session(defineRoute({ ...FOLDED_ROUTE, startSpawnPosition: pelvis,
    initialPose: { ...FOLDED_ROUTE.initialPose, pelvis, pitch: 0 } }));
  const modelBytes = await readFile(new URL('../public/models/quaternius-adventurer.glb', import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(modelBytes).buffer, '');
  const character = new CharacterRig(scene);
  start(gameplay);
  for (const entry of approach) staticMove(gameplay, entry);
  staticMove(gameplay, ['rightHand', 'E01']);
  staticMove(gameplay, ['leftHand', 'H01']);
  staticMove(gameplay, ['rightFoot', 'C02']);
  staticMove(gameplay, ['leftHand', 'M01']);
  const shallow = markedCommand(sim, 'leftHand', 'P02', .38);
  assert.equal(sim.execute(shallow), false);
  assert.equal(sim.reachDebug?.failure, 'SUPPORT_LIMIT');
  const pins = sim.anchors('leftHand');
  const command = markedCommand(sim, 'leftHand', 'P02', .90);
  const events: { event: ClimbEvent; toe: string | undefined }[] = [];
  let reachAtTick = sim.rig.limbs.leftFoot.reach;
  let extension = 0;
  sim.events.subscribe((event) => {
    events.push({ event, toe: sim.limbs.leftFoot.contact?.hold.id });
    if (event.type === 'cooperative-drive') extension = sim.rig.limbs.leftFoot.reach - reachAtTick;
  });
  assert.ok(sim.execute(command), sim.notice.text);
  assert.equal(sim.reachLevels?.allowed, 3);
  assert.equal(sim.reachLevels?.cooperation?.releaseFoot, 'leftFoot');
  assert.equal(sim.limbs.leftFoot.contact?.hold.id, 'V01');
  for (let i = 0; i < 95 && sim.actionBusy; i++) {
    reachAtTick = sim.rig.limbs.leftFoot.reach;
    tick(gameplay);
    character.sync(sim);
    for (const id of LIMBS) {
      const { x, y, z } = sim.rig.limbs[id].end;
      assert.ok(character.endpoints.get(id)!.distanceTo(new Vector3(x, y, z)) < 1e-6);
    }
    assert.notEqual(sim.bodyState, 'Airborne');
    assert.deepEqual(sim.anchors().rightFoot, pins.rightFoot);
    assert.deepEqual(sim.anchors().rightHand, pins.rightHand);
  }
  assert.equal(sim.limbs.leftHand.contact?.hold.id, 'P02');
  assert.equal(sim.limbs.leftFoot.contact, null);
  const push = events.findIndex(({ event }) => event.type === 'cooperative-drive');
  const detach = events.findIndex(({ event }) => event.type === 'push' && event.limb === 'leftFoot');
  assert.ok(push >= 0 && detach > push);
  assert.equal(events[push].toe, 'V01');
  assert.ok(extension > .001);
  assert.equal(events[detach].toe, undefined);
  assert.ok(events.some(({ event }) => event.type === 'cooperative-catch'));
  assert.equal(events.filter(({ event }) => event.type === 'burst').length, 0);
  const capture = reachSnapshot(sim, 'leftHand', command.target, command.direction, v(), sim.wall.camera);
  assert.equal(capture.wall?.angle, 45);
  assert.equal(capture.target?.holdId, 'P02');
  assert.equal(capture.before?.limbs.leftFoot.contact?.holdId, 'V01');
  assert.deepEqual(capture.current.limbs.leftHand.contact?.point, sim.limbs.leftHand.point);
  assert.ok(capture.target?.contactPatches?.hand.length);
});

test('after a higher foot is established, the 45 degree holds can be caught without cutting feet', () => {
  const { sim, gameplay } = session();
  start(gameplay);
  establishHighFoot(gameplay);
  for (const [limb, id, charge] of [['leftHand', 'P02', .84], ['rightHand', 'S02', .62]] as const) {
    const pins = sim.anchors(limb);
    chargeTo(gameplay, limb, id, charge);
    assert.deepEqual(sim.anchors(limb), pins);
    assert.equal(sim.reachLevels?.released, undefined);
  }
});

test('left P02 auto-grabs from the same stable stance below the old assist score, with the final IK tip as anchor', async () => {
  const { sim, gameplay } = session();
  start(gameplay);
  steepApproach(gameplay);
  staticMove(gameplay, ['leftFoot', 'H01']);
  sim.setLimbEnergy('rightHand', 50);
  const hand = 'leftHand';
  const volume = sim.holdVolumes.find(({ id }) => id === 'P02')!;
  const patch = volume.hold.contactPatches!.hand[0];
  const aim = panelContact(volume, wallPoint(volume.hold, v(.50 * patch.radius.x, .30 * patch.radius.y)), hand)!.point;
  const view = new WallProjection(0, sim.wall.camera);
  const pins = sim.anchors(hand);
  const controls = new PlayControls(sim);
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => { if (event.limb === hand && event.holdId === 'P02') events.push(event); });
  controls.select(hand);
  for (let i = 1; i < 55 && sim.limbs[hand].contact?.hold.id !== 'P02'; i++) {
    const tip = sim.rig.limbs[hand].end;
    const panel = sim.inputPanel(hand)!;
    const delta = sub(view.project(aim), view.project(tip));
    const heading = unit(v(delta.x, delta.y));
    const local = view.planeDirection(heading, panel.right, panel.up, tip);
    const stick = scale(unit(v(local.x, local.y)), .9);
    controls.setMagnitude(.9);
    controls.prepare(i * 1000 / 30, stick, stick);
    tick(gameplay);
    controls.next();
  }
  const contact = sim.limbs[hand].contact!;
  assert.equal(contact.hold.id, 'P02', sim.notice.text);
  assert.ok(contact.quality < .90);
  assert.equal(sim.staticLimb, hand);
  assert.equal(sim.actionState, 'Contacting');
  assert.equal(sim.contactAssist?.trigger, '稳定自动接触');
  assert.ok(sim.contactAssist!.stability < SNAP.autoStability);
  assert.equal(sim.directContactTrace?.confirmation, 'near-surface');
  assert.deepEqual(sim.anchors(hand), pins);
  assert.deepEqual(events.map(({ type }) => type), ['grip']);
  assert.ok(distance(sim.directContactTrace!.finalTip!, contact.point) < 1e-6);
  const modelBytes = await readFile(new URL('../public/models/quaternius-adventurer.glb', import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(modelBytes).buffer, '');
  const character = new CharacterRig(scene);
  character.sync(sim);
  const ik = sim.rig.limbs[hand].end, rendered = character.endpoints.get(hand)!;
  assert.ok(rendered.distanceTo(new Vector3(ik.x, ik.y, ik.z)) < 1e-6);
  assert.ok(character.palms.get(hand)!.distanceTo(rendered) > .025);
});

test('the selected route supplies the same physical walls, holds and active landmarks to preview and climb', () => {
  const { sim, history, gameplay } = session();
  assert.deepEqual(ROUTES.map(({ id }) => id), [PRIMER_ROUTE.id, FOLDED_ROUTE.id]);
  assert.deepEqual(sim.wallPanels.map(({ segment }) => segment.angle), [-12, 0, 15, 45, 90]);
  assert.equal(sim.holdVolumes.length, 21);
  const volume = sim.holdVolumes.find(({ hold }) => hold.type === 'Volume')!;
  assert.equal(volume.id, 'V01');
  assert.ok(volume.worldMax.z > volume.worldMin.z);
  const marks = routeLandmarks(sim.wall);
  assert.deepEqual(FOLDED_ROUTE.startHoldIds.map((id) => marks.get(id)), ['start', 'start', 'start', 'start']);
  assert.equal(marks.get(FOLDED_ROUTE.top.holdId), 'finish');
  assert.ok(gameplay.select());
  const previewWall = sim.wallPanels, previewHolds = sim.holdVolumes;
  const previewFrame = routeVertices(previewWall, previewHolds, sim.wall);
  for (let i = 0; i < 90; i++) gameplay.step(step);
  assert.equal(sim.time, 0);
  assert.equal(sim.energyConsumed, 0);
  assert.equal(history.attempts(FOLDED_ROUTE.id), 0);
  assert.ok(gameplay.start());
  gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
  assert.equal(sim.wallPanels, previewWall);
  assert.equal(sim.holdVolumes, previewHolds);
  assert.deepEqual(routeVertices(sim.wallPanels, sim.holdVolumes, sim.wall), previewFrame);
  assert.deepEqual(LIMBS.map((limb) => sim.limbs[limb].contact?.hold.id), LIMBS.map((limb) => FOLDED_ROUTE.initialContacts[limb].holdId));
});

test('two routes share their solids but neither can acquire or mark the other route’s holds', () => {
  for (const [active, excluded] of [[FOLDED_ROUTE, PRIMER_ROUTE], [PRIMER_ROUTE, FOLDED_ROUTE]]) {
    const sim = new Simulation(active);
    assert.deepEqual(active.segments, excluded.segments);
    assert.deepEqual(active.holds.map((hold) => [hold.id, hold.position]), excluded.holds.map((hold) => [hold.id, hold.position]));
    assert.ok(active.holds.filter((hold) => hold.onRoute && hold.type !== 'Volume').every((hold) => hold.color === active.routeColor));
    const foreign = sim.holdVolumes.find((shape) => shape.id === excluded.top.holdId)!;
    const marker = routeLandmarks(active);
    assert.ok(foreign.surfaces.length > 0);
    assert.equal(sim.findContact('rightHand', foreign.point, false, undefined, .20, foreign.id, true), null);
    assert.equal(sim.findContact('rightFoot', foreign.point, false, undefined, .20, foreign.id, true), null);
    assert.equal(marker.has(foreign.id), false);
    assert.equal(marker.get(active.top.holdId), 'finish');
  }
});

test('the unchanged default profile finishes Blue Slope using real direct movements and supported power catches', () => {
  const { sim, gameplay } = session(PRIMER_ROUTE);
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => events.push(event));
  start(gameplay);
  for (const move of [['rightHand', 'B08'], ['leftHand', 'B07'], ['leftFoot', 'B05'], ['rightFoot', 'B06']] as const)
    staticMove(gameplay, move, true);
  for (const [limb, x, charge] of [['rightHand', .075, .65], ['leftHand', -.102, .55]] as const) {
    const volume = sim.holdVolumes.find(({ id }) => id === 'B09')!;
    const point = panelContact(volume, wallPoint(volume.hold, v(x, .008)), limb)!.point;
    const target = { holdId: 'B09', point };
    assert.ok(sim.execute({ limb, target, mode: 'SupportedPowerMove', direction: sim.directionToTarget(limb, target), force: .2 + .8 * charge, charge, adjust: false }));
    for (let i = 0; i < 100 && sim.actionBusy; i++) tick(gameplay);
    assert.equal(sim.limbs[limb].contact?.hold.id, 'B09');
  }
  for (let i = 0; i < 40 && !gameplay.result; i++) tick(gameplay);
  assert.equal(gameplay.result?.result, 'Completed');
  assert.equal(gameplay.result?.fallCount, 0);
  assert.equal(gameplay.result?.highestProgress, 1);
  assert.ok(gameplay.result.elapsedTime < 12);
  assert.ok(gameplay.result.remainingEnergy.leftHand > 80 && gameplay.result.remainingEnergy.rightHand > 80);
  assert.equal(events.filter((event) => event.type === 'ContactPerfect' && event.holdId === 'B09').length, 2);
});

test('live Folded attempt climbs five facets and uses an airborne match to store one confirmed TOP', () => {
  const { sim, history, gameplay } = session();
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  start(gameplay);
  assert.equal(gameplay.progress, 0);
  approachRoof(gameplay);
  assert.equal(sim.completed, false);
  assert.ok(gameplay.progress < 1);
  matchFinish(gameplay);
  assert.ok(distance(sim.limbs.rightHand.point, sim.limbs.leftHand.point) > .10);
  assert.equal(gameplay.state, 'Climbing', 'stable two-hand control still has to accumulate');
  for (let i = 0; i < 55 && gameplay.state === 'Climbing'; i++) tick(gameplay);
  assert.equal(gameplay.state, 'Completed', sim.topStatus.reason);
  const result = gameplay.result!;
  assert.equal(result.routeId, FOLDED_ROUTE.id);
  assert.equal(result.attemptNumber, 1);
  assert.equal(result.result, 'Completed');
  assert.equal(result.completionTime, sim.completedTime);
  assert.equal(result.highestProgress, 1);
  assert.equal(result.dynoCount, 2);
  assert.equal(events.filter((type) => type === 'land').length, 0);
  assert.ok(result.energyConsumed > 0 && Object.values(result.remainingEnergy).some((value) => value < ENERGY.max));
  for (let i = 0; i < 65; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Result');
  assert.equal(gameplay.canInput, false);
  assert.equal(sim.time, result.completionTime);
  assert.equal(sim.energyConsumed, result.energyConsumed);
  assert.equal(events.filter((type) => type === 'finish').length, 1);
  assert.deepEqual(history.history(FOLDED_ROUTE.id), [result]);
  assert.deepEqual(history.best(FOLDED_ROUTE.id), result);
});

test('ordinary footholds remain economical while a hand loads the 90-degree roof of Folded', (t) => {
  const { sim, gameplay } = session();
  start(gameplay);
  approachRoof(gameplay);
  assert.equal(sim.wallPanels.find(({ segment }) => segment.id === 'roof')?.segment.angle, 90);
  const pins = sim.anchors();
  for (let i = 0; i < 30; i++) tick(gameplay);
  assert.deepEqual(sim.anchors(), pins);
  assert.ok(sim.limbs.rightHand.staminaChangeRate < 0);
  for (const id of ['leftFoot', 'rightFoot'] as const) {
    assert.ok(sim.limbs[id].contact);
    assert.ok(sim.limbs[id].staminaChangeRate > sim.limbs.rightHand.staminaChangeRate);
  }
  t.diagnostic(LIMBS.map((id) => `${id} ${sim.limbs[id].loadRatio.toFixed(3)} load, ${sim.limbs[id].staminaChangeRate.toFixed(3)}/s`).join(' | '));
});

test('six falls automatically respawn and rebuild contacts, stamina and motion while retaining each result', () => {
  const { sim, history, gameplay } = session();
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  start(gameplay);
  const startAnchors = sim.anchors();
  for (let attempt = 1; attempt <= 6; attempt++) {
    assert.equal(gameplay.state, 'Climbing');
    assert.equal(gameplay.elapsed, 0);
    assert.equal(gameplay.progress, 0);
    assert.deepEqual(sim.anchors(), startAnchors);
    assert.ok(LIMBS.every((limb) => sim.limbs[limb].stamina === ENERGY.max && sim.limbs[limb].accumulatedFatigue === 0));
    assert.equal(sim.dynamic!.matchStatus.pending, false);
    assert.equal(sim.dynamic!.swingStatus.capture, null);
    assert.equal(length(sim.dynamic!.velocity), 0);
    assert.equal(sim.lastDynamicCollision, null);
    if (attempt === 1) {
      for (const move of approach) staticMove(gameplay, move);
      dynoToEdge(gameplay);
      assert.ok(sim.dynamic!.swingStatus.capture);
    } else staticMove(gameplay, approach[0]);
    const progress = gameplay.progress;
    assert.ok(progress > 0 && progress < 1);
    sim.setLimbEnergy('rightHand', 63, 12);
    for (const limb of ['leftFoot', 'rightFoot', 'leftHand', 'rightHand'] as const) {
      if (sim.limbs[limb].contact) assert.ok(sim.release(limb), sim.notice.text);
    }
    const seen = new Set<string>();
    for (let i = 0; i < 140 && gameplay.state !== 'Failed'; i++) {
      gameplay.step(step);
      if (gameplay.state !== 'Climbing') seen.add(gameplay.state);
      if (gameplay.state === 'Falling') assert.equal(gameplay.canInput, false);
    }
    assert.deepEqual([...seen], ['Falling', 'Failed']);
    assert.equal(gameplay.result?.attemptNumber, attempt);
    assert.equal(gameplay.result?.result, 'Failed');
    assert.equal(gameplay.result?.completionTime, null);
    assert.equal(gameplay.result?.highestProgress, progress);
    assert.equal(gameplay.result?.fallCount, 1);
    assert.ok(gameplay.result?.failureReason && gameplay.result.elapsedTime > 0);
    assert.ok(LIMBS.every((limb) => sim.limbs[limb].contact === null));
    assert.equal(history.history(FOLDED_ROUTE.id).length, attempt);
    for (let i = 0; i < 25 && gameplay.state !== 'Climbing'; i++) gameplay.step(step);
    assert.equal(gameplay.state, 'Climbing');
    assert.equal(gameplay.spawnVersion, attempt + 1);
    assert.equal(gameplay.result, null);
  }
  assert.equal(events.filter((type) => type === 'fall').length, 6);
  assert.equal(events.filter((type) => type === 'land').length, 6);
  assert.equal(events.filter((type) => type === 'finish').length, 0);
  assert.equal(history.best(FOLDED_ROUTE.id), null);
});

test('all four styles preserve the same wall and apply their own stamina rules', () => {
  const spending = new Map<RouteStyle, number>();
  for (const style of Object.keys(ROUTE_STYLES) as RouteStyle[]) {
    const route = defineRoute({ ...FOLDED_ROUTE, style });
    const { sim, gameplay } = session(route);
    start(gameplay);
    assert.deepEqual(sim.wallPanels.map(({ segment }) => segment.angle), [-12, 0, 15, 45, 90]);
    assert.deepEqual(routeRules(sim.wall), ROUTE_STYLES[style].defaults);
    staticMove(gameplay, approach[0]);
    spending.set(style, sim.energyConsumed);
  }
  assert.ok(spending.get('Power')! > spending.get('Mixed')!);
  assert.ok(spending.get('Balance')! < spending.get('Mixed')!);
  assert.equal(routeRules(defineRoute({ ...FOLDED_ROUTE, style: 'DynamicCoordination' })).minimumDynos, 1);
  assert.equal(routeRules(defineRoute({ ...FOLDED_ROUTE, style: 'Balance', rules: { minimumContactQuality: { foot: .22 } } })).minimumContactQuality.foot, .22);
});

test('authored strength and per-hold rules affect real route input and contacts', () => {
  const strongRoute = defineRoute({ ...FOLDED_ROUTE, style: 'Power', rules: { minimumStrength: 75 } });
  const strong = session(strongRoute);
  start(strong.gameplay);
  assert.equal(strong.sim.beginStatic('rightHand'), false);
  assert.match(strong.sim.notice.text, /75/);

  const narrowRoute = defineRoute({ ...FOLDED_ROUTE, holdRules: { C02: { minimumContactQuality: { hand: 1 } } } });
  const normal = session();
  const narrow = session(narrowRoute);
  start(normal.gameplay);
  start(narrow.gameplay);
  const edge = normal.sim.holdVolumes.find(({ id }) => id === 'C02')!;
  const patch = edge.hold.contactPatches!.hand[0];
  const ordinary = [.45, .6, .74, .85]
    .map((fraction) => wallPoint(edge.hold, v(patch.center.x + fraction * patch.radius.x, patch.center.y)))
    .map((point) => panelContact(edge, point, 'rightHand'))
    .find((sample) => sample && sample.quality < .999 && normal.sim.contactDecision('rightHand', sample, false).kind !== 'blocked');
  assert.ok(ordinary, 'selected contact is usable by the unrestricted route');
  assert.deepEqual(narrow.sim.contactDecision('rightHand', ordinary, false), { kind: 'blocked', reason: 'route' });
  const noDynos = session(defineRoute({ ...FOLDED_ROUTE, holdRules: { E01: { allowDyno: false } } }));
  start(noDynos.gameplay);
  for (const move of approach) staticMove(noDynos.gameplay, move);
  const anchors = noDynos.sim.anchors();
  assert.equal(noDynos.sim.execute(edgeDynoIntent(noDynos.sim)), false);
  assert.match(noDynos.sim.notice.text, /不允许动态爆发/);
  assert.deepEqual(noDynos.sim.anchors(), anchors);
});

test('a minimum Dyno requirement prevents TOP with two legal grips but too few Dynos', () => {
  const route = defineRoute({ ...FOLDED_ROUTE, rules: { minimumDynos: 3 } });
  const { gameplay, sim } = session(route);
  start(gameplay);
  approachRoof(gameplay);
  matchFinish(gameplay);
  for (let i = 0; i < 55; i++) tick(gameplay);
  assert.equal(sim.limbs.leftHand.contact?.hold.id, 'R03');
  assert.equal(sim.limbs.rightHand.contact?.hold.id, 'R03');
  assert.equal(sim.completed, false);
  assert.equal(sim.routeDynos, 2);
  assert.equal(gameplay.state, 'Climbing');
  assert.match(sim.topStatus.reason, /至少 3 次有支撑发力的 Dyno/);
});

test('a route time limit stops input, records the fall and returns to the current route start', () => {
  const route = defineRoute({ ...FOLDED_ROUTE, rules: { timeLimitSeconds: .14 } });
  const { gameplay, sim } = session(route);
  start(gameplay);
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  for (let i = 0; i < 9 && gameplay.state === 'Climbing'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Falling');
  assert.equal(gameplay.canInput, false);
  const elapsed = gameplay.elapsed;
  assert.equal(sim.posture.contacts.length, 0);
  for (let i = 0; i < 140 && gameplay.state !== 'Failed'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Failed');
  assert.equal(gameplay.result?.failureReason, '达到线路时间上限');
  assert.equal(gameplay.result?.elapsedTime, elapsed);
  assert.equal(gameplay.result?.fallCount, 1);
  assert.equal(events.filter((type) => type === 'fall').length, 1);
  assert.equal(events.filter((type) => type === 'land').length, 1);
  for (let i = 0; i < 25 && gameplay.state !== 'Climbing'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
  assert.equal(gameplay.elapsed, 0);
});

test('leaving the world enters the same automatic retry without inventing a landing', () => {
  const { gameplay, sim, history } = session();
  start(gameplay);
  const initial = sim.pose.pelvis;
  const events: ClimbEvent[] = [];
  sim.events.subscribe((event) => events.push(event));
  for (const id of ['leftFoot', 'rightFoot', 'leftHand', 'rightHand'] as const) assert.ok(sim.release(id));
  sim.rig = { ...sim.rig, pelvis: v(sim.wall.bounds.maxX + 20, 4, 1) };
  gameplay.step(step);
  assert.equal(gameplay.state, 'Failed');
  assert.match(gameplay.result!.failureReason!, /场地边界/);
  assert.equal(gameplay.result!.fallCount, 1);
  assert.equal(events.filter(({ type }) => type === 'land').length, 0);
  for (let i = 0; i < 25 && gameplay.state !== 'Climbing'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
  assert.deepEqual(sim.pose.pelvis, initial);
  assert.equal(history.history(FOLDED_ROUTE.id).length, 1);
});

test('a free fall with an unrecoverable embedded pose cannot stay suspended indefinitely', () => {
  const { sim, gameplay } = session();
  const events: string[] = [];
  sim.events.subscribe(({ type }) => events.push(type));
  start(gameplay);
  const startPoint = sim.pose.pelvis;
  for (const id of ['leftFoot', 'rightFoot', 'leftHand', 'rightHand'] as const) assert.ok(sim.release(id));
  const pelvis = sim.wallPanels[1].at(v(0, .45, -.09));
  const offset = sub(pelvis, sim.rig.pelvis);
  sim.pose = { ...sim.pose, pelvis };
  sim.rig = solveSkeleton(sim.body, sim.abilities, sim.pose, limbMap((id) => add(sim.rig.limbs[id].end, offset)), undefined, sim.mass);
  for (const id of LIMBS) sim.limbs[id].point = sim.rig.limbs[id].end;
  for (let i = 0; i < 25 && gameplay.state !== 'Failed'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Failed');
  assert.match(gameplay.result!.failureReason!, /下坠路径/);
  assert.deepEqual(events.filter((type) => type === 'fall' || type === 'land'), ['fall']);
  for (let i = 0; i < 25 && gameplay.state !== 'Climbing'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
  assert.deepEqual(sim.pose.pelvis, startPoint);
  assert.ok(sim.checkCurrentPose().feasible);
});

test('pad hit uses a world-space sweep and the adjacent floor remains a separate hit surface', () => {
  const { sim } = session();
  const pad = sim.wall.landingZone!;
  const build = (x: number, y: number) => ({ ...sim.rig, pelvis: v(x, y + .6, 1),
    limbs: limbMap((id) => ({ ...sim.rig.limbs[id], end: v(x, id.endsWith('Foot') ? y : y + .6, 1) })) });
  const matHit = sweptLanding(build(0, .3), build(0, -.04), sim.wall.bounds, pad)!;
  assert.equal(matHit.point.y, pad.height);
  assert.ok(matHit.fraction > 0 && matHit.fraction < 1);
  const floor = sweptLanding(build(pad.maxX + .2, .3), build(pad.maxX + .2, -.04), sim.wall.bounds, pad)!;
  assert.equal(floor.point.y, 0);
  assert.ok(floor.fraction > matHit.fraction);
});

test('competition automatic respawn retains the fatigue that was recorded on landing', () => {
  const { sim, gameplay } = session();
  assert.ok(sim.resetSession('CompetitionMode'));
  start(gameplay);
  sim.setLimbEnergy('rightHand', 51, 27);
  for (const limb of ['leftFoot', 'rightFoot', 'leftHand', 'rightHand'] as const) assert.ok(sim.release(limb));
  for (let i = 0; i < 100 && gameplay.state !== 'Failed'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Failed');
  const remaining = gameplay.result!.remainingEnergy.rightHand;
  const fatigue = sim.limbs.rightHand.accumulatedFatigue;
  for (let i = 0; i < 25 && gameplay.state !== 'Climbing'; i++) gameplay.step(step);
  assert.equal(gameplay.state, 'Climbing');
  assert.equal(sim.limbs.rightHand.stamina, remaining);
  assert.equal(sim.limbs.rightHand.accumulatedFatigue, fatigue);
  assert.equal(sim.session.attempts, 2);
  assert.equal(sim.dynamic!.matchStatus.pending, false);
});

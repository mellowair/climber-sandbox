// Run separately to capture the full probe matrix: node test/climbing-audit.ts
import { POSE_STAGE, MASS } from '../src/config.ts';
import { planDynamic } from '../src/dynamic-plan.ts';
import { panelContact, wallPoint } from '../src/holds.ts';
import { add, distance, length, scale, sub, unit, v } from '../src/math.ts';
import { isHand, LIMBS, limbMap } from '../src/model.ts';
import type { Limb, RouteData } from '../src/model.ts';
import { PlayControls } from '../src/play-controls.ts';
import { checkPose } from '../src/pose-solver.ts';
import { chainFor, solveSkeleton } from '../src/rig.ts';
import { FOLDED_ROUTE } from '../src/route-data.ts';
import { Simulation } from '../src/simulation.ts';
import { abilityPreset, BODY_ABILITIES, BODY_GROWTH } from '../src/support-profile.ts';
import { strengthCapacity } from '../src/support-loads.ts';
import { trainingLab } from '../src/training-lab.ts';
import { WallProjection } from '../src/wall-projection.ts';

const round = (number: number | undefined) => number === undefined ? null : Number(number.toFixed(4));
const profiles = ['standard', 'flex150', 'coord150', 'core150', 'finger150', 'strength150', 'longArms', 'longLegs', 'all150'] as const;
type Profile = typeof profiles[number];

function setup(route: RouteData, name: Profile) {
  const sim = new Simulation(route);
  const profile = abilityPreset('normal');
  if (name === 'flex150') profile.body.Flexibility = 150;
  if (name === 'coord150') profile.body.Coordination = 150;
  if (name === 'core150') profile.body.Core = 150;
  if (name === 'finger150' || name === 'strength150') {
    const attr = name === 'finger150' ? 'FingerStrength' : 'Strength';
    for (const id of ['leftHand', 'rightHand'] as const) profile.limbs[id][attr] = 150;
  }
  if (name === 'all150') {
    for (const attr of [...BODY_ABILITIES, ...BODY_GROWTH]) profile.body[attr] = 150;
    for (const id of LIMBS) Object.assign(profile.limbs[id], { Strength: 150, LegStrength: 150, Grip: 150, FingerStrength: 150,
      GripStrength: 150, Power: 150, Endurance: 150, Recovery: 150, FatigueResistance: 150 });
  }
  const body = { ...sim.body };
  if (name === 'longArms') body.armSpanCm += 18;
  if (name === 'longLegs') body.legLengthCm += 12;
  if (name === 'longArms' || name === 'longLegs') {
    if (!sim.reset(body, profile)) throw new Error(`Invalid start: ${name}`);
  } else if (!sim.setAbilityProfile(profile)) throw new Error(`Invalid traits: ${name}`);
  return sim;
}

function target(sim: Simulation, limb: Limb, hold: string, x = 0, y = 0) {
  const volume = sim.holdVolumes.find(({ id }) => id === hold)!;
  const patch = volume.hold.contactPatches![isHand(limb) ? 'hand' : 'foot'][0];
  const local = wallPoint(volume.hold, v(patch.center.x + x, patch.center.y + y));
  return panelContact(volume, local, limb)?.point ?? volume.panel!.at(local);
}

function direct(sim: Simulation, limb: Limb, holdId: string, aim: ReturnType<typeof v>, ticks = 45, magnitude = 1) {
  const control = new PlayControls(sim);
  const camera = new WallProjection(0, sim.wall.camera);
  const pinned = JSON.stringify(sim.anchors(limb));
  const events: string[] = [];
  const stop = sim.events.subscribe(({ limb: acting, holdId: id, type }) => { if (acting === limb && id === holdId) events.push(type); });
  const pending: Record<string, number> = {};
  let near = Infinity;
  let pinnedThroughout = true;
  let automatic = null, rejected: unknown, attempts = 0;
  const heading = (from: ReturnType<typeof v>, to: ReturnType<typeof v>) => {
    const toScreen = sub(camera.project(to), camera.project(from));
    return unit(v(toScreen.x, toScreen.y), v());
  };
  control.select(limb);
  for (let tick = 1; tick <= ticks; tick++) {
    const tip = sim.rig.limbs[limb].end;
    const panel = sim.inputPanel(limb)!;
    const screen = heading(tip, aim);
    const local = camera.planeDirection(screen, panel.right, panel.up, tip);
    const stick = scale(unit(v(local.x, local.y), v()), magnitude);
    control.setMagnitude(magnitude);
    control.prepare(tick * 1000 / 30, stick, stick, (from, to) => {
      const direction = heading(from, to);
      return direction.x * screen.x + direction.y * screen.y;
    });
    sim.stepPose();
    control.next();
    pinnedThroughout &&= JSON.stringify(sim.anchors(limb)) === pinned;
    near = Math.min(near, distance(sim.rig.limbs[limb].end, aim));
    const current = sim.limbs[limb].contact;
    const trace = sim.directContactTrace;
    if (trace?.target?.holdId === holdId && trace.pending) {
      pending[trace.pending] = (pending[trace.pending] ?? 0) + 1;
      const assist = sim.contactAssist;
      const support = sim.inspectRemainingSupport(limb);
      rejected = { step: trace.pending, stability: round(assist?.stability), lateralGap: round(assist?.lateralCorrection),
        depthGap: round(assist?.depthCorrection), trial: trace.trials.at(-1), target: trace.target.point, search: assist?.search,
        support: support && { state: support.assessment.state, force: round(support.normalizedForce), moment: round(support.normalizedMoment),
          core: round(support.core.ratio), contacts: support.contacts.map(({ limb, holdId }) => ({ limb, holdId })) } };
    }
    attempts = tick;
    if (current?.hold.id === holdId) { automatic = tick; break; }
  }
  const beforeRelease = sim.limbs[limb].contact?.hold.id ?? null;
  const failure = sim.directContactTrace?.outcome ?? sim.reachDebug?.failure;
  sim.endStatic();
  for (let i = 0; i < 12 && sim.staticLimb; i++) sim.stepPose();
  stop();
  const contact = sim.limbs[limb].contact;
  const pose = sim.checkCurrentPose();
  return { automatic, attempts, near: round(near), target: aim, pending, rejected, beforeRelease, final: contact?.hold.id ?? null,
    quality: round(contact?.quality), anchorError: contact ? round(distance(contact.point, sim.rig.limbs[limb].end)) : null,
    boneError: round(pose.boneError), validPose: pose.feasible, pinnedThroughout, failure, events,
    confirmation: sim.lastDirectConfirmation?.confirmation, lastAssist: round(sim.contactAssist?.stability) };
}

function settle(sim: Simulation, limb: Limb, holdId: string) {
  const volume = sim.holdVolumes.find(({ id }) => id === holdId)!;
  const goal = wallPoint(volume.hold, volume.hold.contactPatches![isHand(limb) ? 'hand' : 'foot'][0].center);
  if (!sim.beginStatic(limb)) throw new Error(`Cannot start ${limb}: ${sim.notice.text}`);
  for (let i = 0; i < 90; i++) {
    const panel = sim.inputPanel(limb)!;
    const current = panel.local(sim.rig.limbs[limb].end);
    const delta = v(goal.x - current.x, volume.panel!.start + goal.y - panel.start - current.y);
    const error = length(delta);
    if (sim.staticPreview()?.possibleContact?.hold.id === holdId && error < .021) break;
    sim.aimStatic(scale(unit(delta, v()), Math.max(.20, Math.min(1, error * 7))));
    sim.stepPose();
  }
  sim.endStatic();
  for (let i = 0; i < 15 && sim.staticLimb; i++) sim.stepPose();
  if (sim.limbs[limb].contact?.hold.id !== holdId) throw new Error(`Cannot reach ${holdId}: ${sim.notice.text}`);
}

function highStep(sim: Simulation) {
  const pose = { pelvis: v(0, 1.4, .62), lean: 0, pitch: .1 };
  const free = limbMap((id) => {
    const side = id.startsWith('left') ? -1 : 1;
    return add(chainFor(sim.body, sim.abilities, pose, id).anchor, isHand(id) ? v(side * .3, .35) : v(side * .26, -.48));
  });
  const previous = solveSkeleton(sim.body, sim.abilities, pose, free, undefined, MASS, sim.wallPanels);
  const hi = [-.40, -.36, -.32, -.28, -.24, -.20].map((x) => {
    const goal = v(x, 2.075, .36);
    const result = checkPose({ current: pose, previous, body: sim.body, abilities: sim.abilities, anchors: { leftHand: free.leftHand },
      free, goals: { rightFoot: goal }, mass: MASS, panels: sim.wallPanels, volumes: sim.holdVolumes, bounds: sim.wall.bounds }, pose);
    return result.feasible ? 'ok' : (result.goalLimit ?? result.reason ?? 'blocked');
  });
  return hi;
}

function detour(sim: Simulation) {
  const limb = 'leftHand', hold = 'O02';
  const actual = target(sim, limb, hold);
  const pins = JSON.stringify(sim.anchors(limb));
  let pinned = true, feasible = true;
  const allowed = sim.execute({ limb, direction: v(1), force: .70, charge: .70, adjust: false,
    mode: 'ChargedStaticMove', target: { holdId: hold, point: actual } });
  const avoided = sim.avoidance;
  for (let i = 0; i < 50 && sim.actionBusy; i++) {
    sim.stepPose();
    pinned &&= JSON.stringify(sim.anchors(limb)) === pins;
    feasible &&= sim.checkCurrentPose().feasible;
  }
  return { allowed, contact: sim.limbs[limb].contact?.hold.id === hold, obstacle: avoided?.obstacle,
    path: avoided?.path.length, extra: round(avoided?.extra), pinned, feasible, failure: sim.lastMotionFailure };
}

const baseDyno = trainingLab('dyno-hang')!;
const pocket: RouteData = { ...baseDyno, holds: baseDyno.holds.map((hold) => hold.id !== 'D01' ? hold : {
  ...hold, type: 'Pocket', grip: .8, impactTolerance: 1.8, match: false, contactCapacity: { maxHandContacts: 1, maxTotalContacts: 1 },
  contactPatches: { hand: hold.contactPatches!.hand.map((patch) => ({ ...patch, style: 'pocket' as const,
    fit: { openingWidth: .024, openingDepth: .027, maxFingers: 1 } })), foot: [] },
}) };

function dynoCase(sim: Simulation) {
  const limb = 'rightHand', hold = 'D01', goal = target(sim, limb, hold);
  const intent = { limb, force: 1, charge: 1, adjust: false, direction: v(0, 1), mode: 'DynamicMove', target: { holdId: hold, point: goal } } as const;
  const prediction = planDynamic(sim, intent);
  const started = sim.execute(intent);
  let captured = false, mode;
  for (let i = 0; i < 140; i++) {
    sim.stepPose();
    const contact = sim.limbs[limb].contact;
    if (contact?.hold.id === hold) { captured = true; mode = contact.placement?.gripMode; }
  }
  return { started, captured, mode, final: sim.bodyState, prediction: prediction.target?.hold.id ?? null, launchSpeed: round(length(prediction.launch)) };
}

const standard = new Simulation(trainingLab('technique')!);
const foot = 'leftFoot';
const approach = target(standard, foot, 'T01', .045, .045);
const footRuns: readonly (readonly Limb[])[] = [[], ['rightFoot'], ['leftHand'], ['rightHand'], ['rightHand', 'rightFoot'], ['leftHand', 'rightFoot']];
const footApproaches = footRuns.map((released) => {
  const sim = new Simulation(trainingLab('technique')!);
  for (const id of released) sim.release(id);
  return { released, ...direct(sim, foot, 'T01', approach, 48) };
});

const steep = new Simulation(FOLDED_ROUTE);
for (const [limb, id] of [['rightHand', 'C02'], ['leftFoot', 'V01'], ['rightFoot', 'J02'], ['rightHand', 'E01'],
  ['leftHand', 'H01'], ['rightFoot', 'C02'], ['leftHand', 'M01'], ['leftFoot', 'H01']] as const) settle(steep, limb, id);
steep.setLimbEnergy('rightHand', 50);
const p02 = steep.holdVolumes.find(({ id }) => id === 'P02')!;
const patch = p02.hold.contactPatches!.hand[0];
const p02Aim = panelContact(p02, wallPoint(p02.hold, v(.50 * patch.radius.x, .30 * patch.radius.y)), 'leftHand')!.point;
const p02Approach = direct(steep, 'leftHand', 'P02', p02Aim, 55, .9);

const hang = new Simulation(baseDyno);
const hangResult = dynoCase(hang);
const hangAt = hang.rig.limbs.leftFoot.end;
const hangPins = hang.anchors('leftFoot');
const freeStart = hang.beginDirect('leftFoot');
for (let i = 0; i < 8 && hang.staticLimb; i++) {
  hang.aimStatic(v(-.6, .2));
  hang.stepPose();
}
const moveFreeFoot = { start: hangResult, freeStart, length: round(distance(hang.rig.limbs.leftFoot.end, hangAt)),
  pins: hangPins, endPins: hang.anchors('leftFoot'), state: hang.bodyState, failure: hang.reachDebug?.failure };

const matrix = profiles.map((name) => {
  const sim = setup(FOLDED_ROUTE, name);
  const hand = 'rightHand';
  const goal = target(sim, hand, 'C02');
  const { root, maxReach } = sim.rig.limbs[hand];
  const score = sim.inspectContactAssist(hand).stability;
  const move = direct(sim, hand, 'C02', goal, 48, .9);
  const core = setup(trainingLab('core-lock')!, name).support!.core;
  return { name, initialDistance: round(distance(root, goal)), maxHand: round(maxReach), maxFoot: round(sim.rig.limbs.rightFoot.maxReach),
    initialRemaining: round(score), armDrive: round(strengthCapacity(hand, sim.profile)), route: { automatic: move.automatic, final: move.final, failure: move.failure },
    high: highStep(setup(trainingLab('reach-0')!, name)), detour: detour(setup(trainingLab('avoidance')!, name)),
    pocket: dynoCase(setup(pocket, name)), coreLock: { demand: round(core.demand), capacity: round(core.capacity), ratio: round(core.ratio) } };
});

const angles = [0, 30, 45].map((angle) => {
  const sim = new Simulation(trainingLab(`reach-${angle}`)!);
  const limb = 'rightHand';
  const aim = target(sim, limb, 'A01', 0, .085);
  const root = sim.rig.limbs[limb].root;
  const measured = direct(sim, limb, 'A01', aim);
  return { angle, root: round(distance(root, aim)), ...measured };
});

console.log(JSON.stringify({ boneTolerance: POSE_STAGE.boneTolerance, footApproaches, p02Approach, moveFreeFoot, matrix, angles }, null, 2));

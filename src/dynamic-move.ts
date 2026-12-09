import { actionProfile, coilPose } from './climb-motion.ts';
import type { ActionProfile } from './climb-motion.ts';
import { DYNAMIC as C, DYNO, IMPACT_TOLERANCE } from './dynamic-config.ts';
import { matchHandSpeed, matchWindow, predictMatch } from './dynamic-match.ts';
import { captureProbes, dynamicPoint, planDynamic } from './dynamic-plan.ts';
import type { DynamicPlan } from './dynamic-plan.ts';
import { barrier, dynamicPose, stepDynamicPose } from './dynamic-pose.ts';
import { add, angleBetween, blend, clamp, clamp01, cross, distance, dot, finitePoint, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec2, Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Contact, Limb, PlayerIntent, Pose } from './model.ts';
import { routePad } from './route-geometry.ts';
import { outsideFallScene, sweptLanding } from './fall-geometry.ts';
import type { Skeleton } from './rig.ts';
import type { Simulation } from './simulation.ts';
import { ENERGY, LOAD } from './config.ts';
import { currentSupports, evaluateSupport, supportDrive, SUPPORT } from './support-loads.ts';
import type { SupportSnapshot } from './support-loads.ts';
import { contactConflictText } from './contact-management.ts';
import type { ContactFailure } from './stability.ts';
import { FAILURE_LABELS } from './stability.ts';
import { growthFraction, performanceRating } from './growth.ts';
import { readAbility } from './support-profile.ts';

export type BodyMotionState = 'Supported' | 'DynamicExecuting' | 'Airborne' | 'Swinging' | 'RelaxedHang' | 'Unstable' | 'Falling' | 'Landed' | 'Failed';
type Active = { plan: DynamicPlan; age: number; prepare: number; base: Pose; launched: boolean; airOffset: Vec3; blockedBy?: string };
type Hand = Extract<Limb, 'leftHand' | 'rightHand'>;
type MatchAttempt = {
  id: number; primary: Hand; hand: Hand; target: Contact | null; remaining: number; queued: boolean; finished: boolean;
  initial: number; checkIn: number; lost: number; elapsed: number; execution: number; openedAt?: number; clickedAt?: number;
  candidate?: Contact; reason: string; succeeded?: boolean;
  screen?: { x: number; y: number; seed?: number };
};
type CatchReading = {
  limb: Limb; before: Vec3; after: Vec3; endpointVelocity: Vec3; angularBefore: number; angularAfter: number;
  point: Vec3; lever: Vec3; supports: Limb[]; impact: number; capacity: number;
};
type Hooks = {
  commit: (pose: Pose, rig: Skeleton) => void;
  brace: (pose: Pose, amount: number) => void;
  detach: (limb: Limb) => void;
};

const gravity = v(0, -C.gravity);
const limitSpeed = (p: Vec3, speed: number) => length(p) > speed ? scale(unit(p), speed) : p;
const directionFit = (contact: Contact, force: Vec3) =>
  clamp01(1 - (angleBetween(contact.preferredWorldDirection ?? contact.hold.preferredDirection, force)
    / rad(Math.max(1,contact.hold.toleranceDeg))) ** contact.hold.directionFalloff);

export class DynamicMove {
  state: BodyMotionState = 'Supported';
  velocity = v();
  angularVelocity = 0;
  limbVelocity = limbMap(() => v());
  loads = limbMap(() => 0);
  impactShares = limbMap(() => 0);
  gripCapacity = limbMap(() => 0);
  instability = limbMap(() => 0);
  impactResidual = 0;
  effectiveMass = 0;
  energy = 0;
  impactForce = 0;
  airTime = 0;
  private supportAcceleration: Vec3 | null = null;
  private slipping = new Map<Limb, number>();
  private active: Active | null = null;
  private landed = 0;
  private fallStall = 0;
  private fallReported = false;
  private match: MatchAttempt | null = null;
  private matchSequence = 0;
  private catchReading: CatchReading | null = null;
  private hanging = false;
  private settleSupport = 0;
  private nextRelax = 0;
  private relaxDelta: number | null = null;
  private yawSpeed = 0;
  private measuredVelocity = v();
  private airControl: { limb: Limb; direction: Vec2 } | null = null;
  private recent: NonNullable<DynamicMove['diagnostic']>[] = [];
  brakingEffort = limbMap(() => 0);
  private sim: Simulation;
  private hooks: Hooks;
  private metrics: { limb: Limb; profile: ActionProfile; startCenter: Vec3; launch: Vec3; impulse: Vec3; driveSeconds: number; elapsedAir: number;
    peakSpeed: number; maximumSwing: number; contactVelocity: Vec3; landingVelocity: Vec3; impactSpeed: number; force: number; charge: number;
    trigger?: PlayerIntent['trigger']; direction: Vec3; target: Contact | null; supportBefore: ReturnType<typeof currentSupports>; failure?: string;
    driveShares: ReturnType<typeof supportDrive>['shares']; spentBefore: ReturnType<typeof limbMap<number>>;
    primaryCatch?: CatchReading & { time: number }; secondaryCatch?: CatchReading & { time: number };
    trace: { time: number; state: BodyMotionState; center: Vec3; endpoint: Vec3; pose: Pose }[];
    result?: { state: BodyMotionState; failure: string; spent: ReturnType<typeof limbMap<number>> } } | null = null;

  constructor(sim: Simulation, hooks: Hooks) { this.sim = sim; this.hooks = hooks; }
  get busy(): boolean { return this.active !== null; }
  get limb(): Limb | null { return this.active?.plan.limb ?? null; }
  get goal(): Vec3 | undefined { return this.active?.plan.goal; }
  get moving(): boolean {
    const supports = this.contacts();
    return this.busy || this.state !== 'Supported' || !supports.length || this.settleSupport > 0
      || this.matchStatus.visible || this.matchStatus.pending
      || this.hanging && supports.every(isHand);
  }
  get stage(): 'Moving' | 'Preparing' | null { return this.active ? this.active.launched ? 'Moving' : 'Preparing' : null; }
  get stats() { return this.metrics; }
  get previousDynos() { return this.recent; }
  get diagnostic() {
    if (!this.metrics) return null;
    return { ...this.metrics, match: this.matchStatus, state: this.metrics.result?.state ?? this.state,
      failure: this.metrics.result?.failure ?? this.metrics.failure ?? this.sim.lastMotionFailure,
      staminaSpent: this.metrics.result?.spent ?? this.dynoSpending() };
  }
  get matchStatus() {
    const match = this.match;
    const visible = !!match && !match.finished && !match.queued && match.remaining > 0;
    const pending = !!match && !match.finished && match.queued;
    const presentation = match?.succeeded ? 'success' : pending ? match.candidate ? 'moving' : 'queued' : visible ? 'open'
      : match?.finished && match.openedAt !== undefined && match.reason !== '并手输入取消' ? 'expired' : 'idle';
    return {
      id: match?.id, visible, available: visible, pending,
      presentation,
      remaining: match?.remaining ?? 0, duration: match?.initial ?? 0,
      candidate: match?.candidate?.point, reason: match?.reason ?? '',
      openedAt: match?.openedAt, clickedAt: match?.clickedAt, target: match?.target?.hold.id,
      screen: match?.screen,
      reaction: match?.clickedAt !== undefined && match.openedAt !== undefined ? match.clickedAt - match.openedAt : undefined,
    };
  }
  get swingStatus() {
    const hand = this.contacts().find(isHand);
    const lever = hand ? sub(this.sim.rig.centerOfMass, this.sim.limbs[hand].point) : v(0, -1);
    return { capture: this.catchReading, angle: angleBetween(lever, v(0, -1)), yawSpeed: this.yawSpeed,
      relaxing: this.state === 'RelaxedHang', loadDelta: this.relaxDelta, supports: this.contacts() };
  }
  get swingYaw(): number { return this.yawSpeed; }
  get caughtDyno(): boolean { return this.catchReading !== null; }

  restoreControlMomentum(velocity: Vec3, angular: number, yaw: number): void {
    this.velocity = velocity;
    this.angularVelocity = angular;
    this.yawSpeed = yaw;
    this.hanging = this.contacts().every(isHand);
    this.updateState(0);
  }

  resumeSupportedMotion(velocity: Vec3, yaw: number, point: Vec3, angular?: number): void {
    const lever = unit(sub(this.sim.rig.centerOfMass, point), v());
    this.velocity = scale(sub(velocity, scale(lever, Math.max(0, dot(velocity, lever)))), .46);
    this.yawSpeed = clamp(yaw * .40, -1.4, 1.4);
    if (angular !== undefined) this.angularVelocity = clamp(angular * .46, -2, 2);
    if (length(this.velocity) > C.recoverSpeed || Math.max(Math.abs(this.yawSpeed), angular === undefined ? 0 : Math.abs(this.angularVelocity)) > DYNO.settleTurn) {
      this.hanging = true;
      this.nextRelax = this.sim.time + DYNO.hangStep;
    }
    this.updateState(0);
  }
  queueMatch(): boolean {
    if (!this.matchStatus.available || this.sim.paused || !this.sim.canOperate || !this.match) return false;
    this.match.queued = true;
    this.match.clickedAt = this.match.elapsed;
    this.match.execution = Math.max(this.match.remaining, DYNO.matchExecution);
    this.match.remaining = 0;
    this.match.reason = '已缓存并手';
    return true;
  }
  cancelMatch(reason = '并手输入取消'): void {
    if (this.match && !this.match.finished) {
      this.match.finished = true;
      this.match.remaining = 0;
      this.match.reason = reason;
    }
  }
  get actionTime(): number { return this.active?.age ?? 0; }
  recordMatchScreen(id: number | undefined, position: Vec2, seed?: number): void {
    if (this.match && id === this.match.id
      && (this.match.screen?.x !== position.x || this.match.screen?.y !== position.y)) this.match.screen = { x: position.x, y: position.y, seed };
  }
  aimAir(limb: Limb | null, direction: Vec2 = v()): void {
    this.airControl = limb ? { limb, direction } : null;
  }

  reset(): void {
    this.archiveDyno();
    this.state = 'Supported';
    this.active = null;
    this.metrics = null;
    this.match = null;
    this.airControl = null;
    this.catchReading = null;
    this.hanging = false;
    this.settleSupport = 0;
    this.nextRelax = 0;
    this.relaxDelta = null;
    this.yawSpeed = 0;
    this.measuredVelocity = v();
    this.brakingEffort = limbMap(() => 0);
    this.velocity = v();
    this.angularVelocity = this.airTime = this.energy = this.effectiveMass = this.impactForce = this.landed = 0;
    this.fallStall = 0;
    this.impactResidual = 0;
    this.limbVelocity = limbMap(() => v());
    this.loads = limbMap(() => 0);
    this.impactShares = limbMap(() => 0);
    this.gripCapacity = limbMap(() => 0);
    this.instability = limbMap(() => 0);
    this.slipping.clear();
    this.supportAcceleration = null;
    this.fallReported = false;
  }

  decayTransient(dt: number): void {
    for (const id of LIMBS) {
      this.loads[id] *= Math.exp(-dt * 6);
      this.instability[id] = Math.max(0, this.instability[id] - dt * 1.6);
      this.sim.limbs[id].impulse *= Math.exp(-dt * 6);
    }
  }

  private dynoSpending() {
    return limbMap((id) => Math.max(0, this.sim.energySpentBy(id) - (this.metrics?.spentBefore[id] ?? 0)));
  }

  settleDiagnostic(): void {
    if (!this.metrics || this.metrics.result || this.busy || this.matchStatus.pending || this.matchStatus.available) return;
    if (this.state !== 'RelaxedHang' && this.state !== 'Landed' && this.state !== 'Failed'
      && (this.state !== 'Supported' || this.settleSupport > 0)) return;
    this.metrics.result = { state: this.state, failure: this.metrics.failure ?? this.sim.lastMotionFailure, spent: this.dynoSpending() };
  }

  private archiveDyno(): void {
    const diagnostic = this.diagnostic;
    if (!diagnostic) return;
    this.recent.push(diagnostic);
    if (this.recent.length > 6) this.recent.shift();
  }

  start(intent: PlayerIntent): boolean {
    const sim = this.sim;
    if (!isHand(intent.limb) || this.busy || this.state === 'Landed' || this.state === 'Failed'
      || ![intent.force, intent.charge ?? intent.force, intent.direction.x, intent.direction.y].every(Number.isFinite)
      || !(intent.target ? Number.isFinite(length(intent.target.point)) : Math.hypot(intent.direction.x, intent.direction.y) > .02)) return false;
    const plan = planDynamic(sim, intent);
    if (!sim.rulesAt(plan.target?.hold.id ?? intent.target?.holdId ?? sim.limbs[intent.limb].contact?.hold.id).allowDyno) {
      sim.say('当前线路位置不允许动态爆发。', 'warn');
      return false;
    }
    sim.lastContactConflict = plan.conflict ?? null;
    if (plan.conflict) { sim.say(contactConflictText[plan.conflict] + '。', 'warn'); return false; }
    const profile = actionProfile(plan.limb, plan.direction, plan.charge);
    this.archiveDyno();
    sim.lastMotionFailure = '';
    this.catchReading = null;
    this.hanging = false;
    this.settleSupport = 0;
    this.relaxDelta = null;
    this.active = { plan, age: 0, prepare: this.contacts().length && plan.charge > .50 ? .067 : 0, base: sim.pose, launched: false, airOffset: v() };
    this.match = { id: ++this.matchSequence, primary: intent.limb, hand: intent.limb === 'leftHand' ? 'rightHand' : 'leftHand',
      target: plan.target, queued: false, finished: false, remaining: 0, initial: 0, checkIn: 0, lost: 0, elapsed: 0,
      execution: 0, reason: plan.target ? '等待动态抓点范围' : '尚无合法动态目标' };
    this.metrics = { limb: plan.limb, profile, startCenter: sim.rig.centerOfMass, launch: v(), peakSpeed: 0, contactVelocity: v(),
      landingVelocity: v(), impactSpeed: 0, force: plan.force, charge: plan.charge, trace: [],
      trigger: intent.trigger, direction: plan.direction, target: plan.target, impulse: v(), driveSeconds: 0, elapsedAir: 0, maximumSwing: 0,
      supportBefore: currentSupports(sim.limbs), driveShares: limbMap(() => 0), spentBefore: limbMap((id) => sim.energySpentBy(id)) };
    sim.lastReach = null;
    this.state = 'DynamicExecuting';
    sim.say(plan.target ? `爆发出手 · 尝试抓取 ${plan.target.hold.id}。` : '爆发出手 · 空向移动。');
    return true;
  }

  private contacts() { return LIMBS.filter((id) => this.sim.limbs[id].contact); }

  private release(id: Limb, cause: 'constraint' | 'load' | 'impact' | 'push', reason?: ContactFailure): void {
    const contact = this.sim.limbs[id].contact;
    if (!contact) return;
    this.slipping.delete(id);
    this.hooks.detach(id);
    this.sim.recordRelease(id, reason ?? cause, contact);
    if (cause !== 'push') this.sim.lastMotionFailure = contact.hold.id + ' · '
      + (reason ? FAILURE_LABELS[reason] : cause === 'impact' ? '动态冲击超载' : '几何约束超限');
    this.limbVelocity[id] = add(this.velocity, scale(sub(this.sim.rig.limbs[id].end, this.sim.pose.pelvis), .19));
    this.sim.events.emit({ type: cause === 'push' ? 'push' : isHand(id) ? 'hand-slip' : 'foot-slip',
      point: contact.point, limb: id, holdId: contact.hold.id, cause, reason });
    if (cause === 'impact') this.sim.lastReach = 'miss';
  }

  forgetContact(id: Limb): void {
    this.slipping.delete(id);
    this.instability[id] = 0;
  }

  releaseFromLoad(id: Limb, reason: ContactFailure): void {
    this.release(id, 'load', reason);
  }

  loseSupport(velocity = this.velocity, angular = this.angularVelocity, yaw = this.yawSpeed): void {
    if (this.active || this.contacts().length || this.state === 'Landed' || this.state === 'Failed') return;
    this.velocity = velocity;
    this.angularVelocity = angular;
    this.yawSpeed = yaw;
    this.hanging = false;
    this.state = velocity.y <= 0 ? 'Falling' : 'Airborne';
    this.supportAcceleration = null;
    this.updateState(0);
  }

  feetReleased(): void {
    if (this.active || this.contacts().some((id) => !isHand(id)) || !this.contacts().some(isHand)) return;
    this.hanging = true;
    this.nextRelax = this.sim.time;
    this.updateState(0);
  }

  stopForRouteFall(velocity = this.velocity, angular = this.angularVelocity, yaw = this.yawSpeed): void {
    this.active = null;
    this.slipping.clear();
    this.hanging = false;
    this.brakingEffort = limbMap(() => 0);
    this.cancelMatch('已进入掉落');
    this.loseSupport(velocity, angular, yaw);
  }

  reactToSupport(load: SupportSnapshot, dt: number, balance: number, core: number, tension = 0): void {
    const physical = C.gravity / Math.max(1, -load.gravity.y);
    const contacts = this.contacts();
    const resultants = contacts.map((id) => ({ point: this.sim.limbs[id].point, force: Math.max(0, load.forces[id].y) }));
    const total = resultants.reduce((sum, item) => sum + item.force, 0);
    const center = this.sim.rig.centerOfMass;
    const pin = total > 1 ? scale(resultants.reduce((sum, item) => add(sum, scale(item.point, item.force)), v()), 1 / total) : center;
    const horizontalLever = sub(pin, center);
    const centering = scale(v(horizontalLever.x, 0, horizontalLever.z), 7 * clamp01(load.normalizedMoment / .4));
    this.supportAcceleration = limitSpeed(add(add(scale(load.residualForce, physical * SUPPORT.balanceAcceleration), centering),
      v(0, -Math.min(1.8, tension * 2.4))), C.gravity);
    const inertia = this.sim.body.weightKg * LOAD.baseGravity / LOAD.baseWeight * .24;
    this.angularVelocity += clamp(load.residualMoment.z / inertia, -4, 4) * dt * (1.4 - performanceRating(core, 'Core') * .007);
    this.supportAcceleration = scale(this.supportAcceleration, .72 + performanceRating(balance, 'Balance') * .004);
    this.state = 'Unstable';
  }

  private launch(action: Active, dt: number): void {
    const sim = this.sim;
    const { plan } = action;
    const hadSupport = this.contacts().length > 0;
    const drive = sim.numericSupport ? supportDrive(currentSupports(sim.limbs), sim.profile, plan.limb, plan.direction, sim.fatigue, sim.rig) : null;
    const remaining = drive ? clamp01(drive.leverage * drive.fatigue / Math.max(1e-8, plan.launchAvailability)) : 1;
    const takeoff = hadSupport ? scale(plan.launch, remaining) : v();
    const rules = sim.rulesAt(plan.target?.hold.id ?? sim.limbs[plan.limb].contact?.hold.id);
    if (length(takeoff) > ENERGY.action.motionThreshold) sim.routeDynos++;
    if (drive && length(takeoff) > ENERGY.action.motionThreshold) {
      const [min, max] = ENERGY.action.dynamic;
      const output = .45 * plan.charge + .55 * clamp01(length(takeoff) / ENERGY.action.launchReference);
      sim.actionEnergy.add('dynamic', mix(min, max, output), drive.shares, rules.staminaCostMultiplier);
    }
    const before = this.velocity;
    this.velocity = limitSpeed(add(before, takeoff), C.maxSpeed);
    const deltaV = sub(this.velocity, before);
    this.metrics!.impulse = scale(deltaV, sim.body.weightKg);
    this.metrics!.driveSeconds = dt;
    this.metrics!.supportBefore = currentSupports(sim.limbs);
    if (drive) this.metrics!.driveShares = drive.shares;
    this.angularVelocity += -deltaV.x * .31;
    this.slipping.delete(plan.limb);
    this.hooks.detach(plan.limb);
    sim.limbs[plan.limb].phase = 'Moving';
    this.metrics!.launch = this.velocity;
    action.launched = true;
    sim.events.emit({ type: 'burst', point: sim.rig.centerOfMass, limb: plan.limb, intensity: length(takeoff) });
    // A high hand launch can actively leave one loaded toe. The other pins are resolved independently.
    if (isHand(plan.limb) && plan.charge >= C.legPushCharge && takeoff.y > 1.2) {
      const toes = this.contacts().filter((id) => !isHand(id) && (!drive || drive.shares[id] > 0));
      const trailing = toes.sort((a,b) => sim.limbs[a].point.y - sim.limbs[b].point.y)[0];
      const contact = trailing && sim.limbs[trailing].contact;
      if (contact && dot(unit(sub(sim.pose.pelvis, contact.point)), plan.direction) > .72
        && (contact.volumeSurface?.quality ?? contact.hold.step) * contact.quality > .5) {
        this.release(trailing, 'push');
      }
    }
  }

  step(dt: number, controlled?: Limb): void {
    if (this.state === 'Failed') return;
    if (this.state === 'Landed') {
      this.landed += dt;
      if (this.landed >= C.landingTime) {
        this.fail();
      }
      return;
    }
    const action = this.active;
    if (action && !action.launched) {
      if (action.age < action.prepare) {
        action.age += dt;
        this.hooks.brace(coilPose(action.base, action.plan.limb, this.metrics!.profile, action.plan.charge * .8), .38);
        return;
      }
      action.age = 0;
      this.launch(action, dt);
    }
    for (let i = 0; i < C.substeps; i++) {
      this.integrate(dt / C.substeps, controlled);
      if (['Landed', 'Failed'].includes(this.state)) break;
    }
    this.supportAcceleration = null;
    if (this.metrics && (action?.launched || this.hanging) && this.metrics.trace.length < 180) {
      this.metrics.trace.push({ time: this.sim.time, state: this.state, center: this.sim.rig.centerOfMass,
        endpoint: this.sim.rig.limbs[this.metrics.limb].end, pose: this.sim.pose });
    }
  }

  private integrate(dt: number, controlled?: Limb): void {
    const sim = this.sim;
    this.settleSupport = Math.max(0, this.settleSupport - dt);
    for (const [id, remaining] of this.slipping) {
      if (remaining <= dt) this.release(id, 'impact');
      else this.slipping.set(id, remaining - dt);
    }
    sim.reconcileSupport();
    const supports = this.contacts();
    const pad = sim.wallPanels[0] ? routePad(sim.wallPanels[0], sim.wall.landingZone) : sim.wall.landingZone;
    if (supports.length === 0 && (outsideFallScene(sim.rig.pelvis, sim.wall.bounds, pad) || !finitePoint(this.velocity))) {
      this.fail('超出场地边界，已结束本次尝试');
      return;
    }
    const action = this.active;
    const swing = !action && supports.length > 0;
    this.updateMatch(dt);
    const matchAim = this.matchAim(controlled);
    const rest = swing && this.hanging && !controlled && !sim.playerAdjusting && !this.matchStatus.pending
      && supports.every(isHand) && length(this.velocity) < DYNO.settleSpeed && Math.abs(this.angularVelocity) < DYNO.settleTurn;
    const hands = supports.filter(isHand);
    let acceleration = supports.length ? scale(gravity, action ? C.driveGravity : C.preloadGravity) : gravity;
    if (swing && this.supportAcceleration) acceleration = this.supportAcceleration;
    else if (swing && hands.length && !rest) {
      const pin = scale(hands.reduce((sum, id) => add(sum, sim.limbs[id].point), v()), 1 / hands.length);
      const tether = unit(sub(sim.rig.centerOfMass, pin), v(0,-1));
      const taut = Math.max(...hands.map((id) => sim.rig.limbs[id].reach));
      const weight = clamp01((taut - .65) / .31);
      acceleration = scale(sub(gravity, scale(tether, dot(gravity, tether) * weight)), .60);
      const separating = Math.max(0, dot(this.velocity, tether));
      this.velocity = sub(this.velocity, scale(tether, separating * weight * .72));
    }
    const fatigueControl = hands.length ? hands.reduce((n, id) => n + sim.fatigue[id], 0) / hands.length : 1;
    const handControl = hands.length ? hands.reduce((total, id) => {
      const contact = sim.limbs[id].contact;
      const context = { limb: id, action: 'dyno' as const, holdType: contact?.hold.type, gripMode: contact?.placement?.gripMode };
      const grip = contact?.placement?.fingers || contact?.style === 'pocket' ? 'FingerStrength' : 'GripStrength';
      return total + (performanceRating(readAbility(sim.profile, grip, context), grip)
        + performanceRating(readAbility(sim.profile, 'Strength', context), 'Strength')) / 200;
    }, 0) / hands.length : 0;
    const core = performanceRating(readAbility(sim.profile, 'Core', { action: 'dyno' }), 'Core');
    const coordination = performanceRating(readAbility(sim.profile, 'Coordination', { action: 'dyno' }), 'Coordination');
    const activeBrake = (.18 + .0032 * core + .0026 * coordination + .27 * handControl) * fatigueControl;
    const brakeAbility = .48 + activeBrake;
    const speed = length(this.velocity);
    const effort = this.hanging && swing && !rest ? Math.min(12, sim.body.weightKg / 70 * speed * activeBrake * 4.8) : 0;
    this.brakingEffort = limbMap((id) => isHand(id) && hands.includes(id) ? effort / hands.length : 0);
    const massDrag = Math.sqrt(70 / Math.max(25, sim.body.weightKg));
    const balance = performanceRating(readAbility(sim.profile, 'Balance', { action: 'dyno' }), 'Balance');
    const controlDrag = .88 + balance * .002;
    const damping = supports.length ? action ? .35 : hands.length && supports.every(isHand)
      ? C.swingDrag * DYNO.swingDamping * clamp(brakeAbility * massDrag * controlDrag, .43, 1.55) : C.supportBrake : C.airborneDrag;
    this.velocity = limitSpeed(scale(add(this.velocity, scale(acceleration, dt)), Math.exp(-damping * dt)), C.maxSpeed);
    if (swing && hands.length && !rest && this.hanging) {
      const pin = this.handPivot(hands);
      const lever = sub(sim.rig.centerOfMass, pin);
      const torque = cross(lever, gravity);
      const radius = Math.max(.25, length(lever));
      this.angularVelocity += clamp(torque.z / (radius ** 2), -10, 10) * dt * .44;
      const yawResponse = supports.every(isHand) ? hands.length > 1 ? .58 : .94 : .82;
      this.yawSpeed += clamp(cross(lever, this.velocity).y / (radius ** 2), -5, 5) * dt * yawResponse;
    }
    this.angularVelocity *= Math.exp(-(this.hanging ? damping + .45 : 2.7) * dt);
    this.yawSpeed *= Math.exp(-(damping + .64) * dt);
    const before = sim.rig;
    let advance = scale(this.velocity, dt);
    let followTurn = this.yawSpeed * dt;
    if (!action && matchAim && hands.length && this.match) {
      const chain = before.limbs[this.match.hand];
      const toGoal = sub(matchAim, chain.root);
      const extension = clamp01((length(toGoal) / chain.maxReach - .77) / .38);
      advance = add(advance, scale(unit(toGoal), dt * .89 * extension));
      followTurn += Math.sign(toGoal.x) * extension * dt * .51;
    }
    const limb = action?.plan.limb;
    const air = !supports.length ? this.airControl : null;
    const airRate = C.airLimbSpeed * (.65 + coordination * .005) * (.75 + core / 240);
    const airVector = air ? scale(sim.inputPanel(air.limb)?.vector(v(air.direction.x, air.direction.y))
      ?? v(air.direction.x, air.direction.y), airRate * dt) : v();
    if (air && action && air.limb === limb) action.airOffset = limitSpeed(add(action.airOffset, airVector), C.airAimRange);
    const aimed = action ? add(dynamicPoint(action.plan, (action.age + dt) / action.plan.duration), action.airOffset) : null;
    const airPose = .36 * (.70 + core * .005) * (.70 + balance * .005) * dt;
    if (air) followTurn += air.direction.x * airPose;
    const balanceLeg = !action && !rest && supports.length > 0 ? sim.balanceLeg(controlled, matchAim, this.yawSpeed) : undefined;
    const free = limbMap((id) => {
      const point = before.limbs[id].end;
      if (id === limb && aimed) {
        const next = add(point, limitSpeed(sub(aimed, point), (isHand(id) ? C.reachHand : C.reachFoot) * dt));
        const obstruction = barrier(sim, point, next);
        if (obstruction && obstruction !== action!.plan.target?.hold.id) action!.blockedBy = obstruction;
        return next;
      }
      if (this.match?.hand === id && matchAim) {
        const speed = matchHandSpeed(sim, this.match.hand, this.match.target!);
        const next = add(point, limitSpeed(sub(matchAim, point), speed * dt));
        if (!barrier(sim, point, next)) return next;
        const lift = scale(sim.inputPanel(id)?.normal ?? v(0, 0, 1), speed * dt * .7);
        return barrier(sim, point, add(point, lift)) ? point : add(point, lift);
      }
      if (id === controlled) return point;
      const follow = this.hanging && supports.every(isHand) && !isHand(id) && !sim.limbs[id].contact ? C.swingLegCarry : 0;
      const momentum = scale(this.limbVelocity[id], (C.idleCarry + follow) * dt);
      if (balanceLeg?.limb === id) return add(balanceLeg.point, scale(advance, .48));
      if (air?.limb === id) return add(point, add(advance, airVector));
      return add(point, add(scale(advance, .84), add(momentum, v(0, -dt * (isHand(id) ? .14 : .26)))));
    });
    let { solution: solved, collision } = rest ? this.relax(dt, hands) : stepDynamicPose(sim, advance,
      this.velocity.z * dt * .21 + (air?.direction.y ?? 0) * airPose,
      this.angularVelocity * dt, free, !!action && !controlled, controlled, followTurn);
    if (!supports.length && !action && advance.y < -.0001 && (!solved || solved.fraction === 0) && this.fallStall > .07) {
      const outward = collision?.normal ?? sim.panelAt(before.pelvis)?.normal ?? v(0, 0, 1);
      const down = v(0, Math.min(-.004, advance.y), 0);
      const glance = add(sub(down, scale(outward, Math.min(0, dot(down, outward)))), scale(outward, .020));
      const tucked = limbMap((id) => blend(free[id], before.limbs[id].wrist, .24));
      const recovery = stepDynamicPose(sim, glance, 0, 0, tucked, false);
      if (recovery.solution && recovery.solution.fraction > 0) solved = recovery.solution;
      collision ??= recovery.collision;
    }
    if (collision) sim.lastDynamicCollision = { ...collision, corrected: !!solved };
    const bodyHit = collision && ['head', 'torso', 'pelvis'].includes(collision.part) ? collision : undefined;
    if (solved) {
      const ground = supports.length === 0 && this.velocity.y <= 0 ? sweptLanding(before, solved.rig, sim.wall.bounds, pad) : undefined;
      if (ground) {
        const landingPose = ground.fraction === 1 ? solved : ground.fraction > 0
          ? dynamicPose(sim, { ...solved.pose, pelvis: blend(before.pelvis, solved.pose.pelvis, ground.fraction) }, {},
            limbMap((id) => blend(before.limbs[id].end, solved.rig.limbs[id].end, ground.fraction))) : null;
        if (landingPose) this.hooks.commit(landingPose.pose, landingPose.rig);
        this.land(ground.point);
        return;
      }
      for (const id of solved.released) this.release(id, 'constraint');
      this.hooks.commit(solved.pose, solved.rig);
      sim.reconcileSupport();
      if (solved.fraction < 1) {
        const normal = bodyHit?.normal ?? sim.panelAt(before.pelvis)?.normal ?? v(0,0,1);
        const into = Math.min(0, dot(this.velocity, normal));
        this.velocity = scale(sub(this.velocity, scale(normal, into)), solved.fraction ? .79 : .63);
      }
    } else {
      const normal = bodyHit?.normal;
      if (normal) this.velocity = sub(this.velocity, scale(normal, Math.min(0, dot(this.velocity, normal))));
      this.velocity = scale(this.velocity, .63);
    }

    const blockedFall = !supports.length && !action && advance.y < -.0001 && before.pelvis.y - sim.rig.pelvis.y < .0006;
    this.fallStall = blockedFall ? this.fallStall + dt : 0;
    if (this.fallStall >= C.fallStallSeconds) { this.fail('下坠路径无法恢复，已结束本次尝试'); return; }

    for (const id of LIMBS) {
      this.limbVelocity[id] = scale(sub(sim.rig.limbs[id].end, before.limbs[id].end), 1 / dt);
    }
    this.measuredVelocity = limitSpeed(scale(sub(sim.rig.centerOfMass, before.centerOfMass), 1 / dt), C.maxSpeed);
    this.decayTransient(dt);
    // Repeatable peel from levers or opposing directional loads. Sustained rest has no slip budget.
    for (const id of sim.numericSupport ? [] : this.contacts()) {
      if (id === controlled || this.slipping.has(id)) continue;
      const contact = sim.limbs[id].contact!;
      const away = unit(sub(sim.rig.limbs[id].root, contact.point));
      const pulling = Math.max(0, dot(this.velocity, away));
      const quality = contact.quality * (isHand(id) ? contact.hold.grip : contact.hold.step);
      const facing = dot(unit(contact.preferredWorldDirection ?? contact.hold.preferredDirection), unit(this.velocity, away));
      const angularPenalty = Math.max(0, .55 - facing);
      const ratio = pulling * (1 + angularPenalty * .52) / ((isHand(id) ? 4.0 : 1.85) * (.52 + .65 * quality));
      this.loads[id] = Math.max(this.loads[id], ratio * this.sim.body.weightKg * C.gravity * .22);
      if (controlled || !action && !swing) continue;
      const excess = ratio - (isHand(id) ? 1.18 : (action?.plan.charge ?? 0) >= C.footPeelCharge ? .95 : 1.24);
      if (excess > 0 && !controlled) {
        this.instability[id] += dt * (1.6 + excess * 7.6);
        if (this.instability[id] > .21) this.release(id, 'load');
      }
    }
    if (this.metrics) this.metrics.peakSpeed = Math.max(this.metrics.peakSpeed, distance(sim.rig.centerOfMass, before.centerOfMass) / dt);
    if (action) {
      action.age += dt;
      if (limb && action.age > action.plan.duration * C.captureFloor) this.catch(action, before.limbs[limb].end);
      if (this.active && action.age + 1e-9 >= action.plan.duration + .17) {
        sim.limbs[action.plan.limb].phase = 'Free';
        const blocked = action.plan.obstacle?.holdId ?? action.blockedBy;
        sim.lastReach = blocked ? 'limited' : action.plan.target ? 'miss' : 'free';
        const failure = blocked ? `爆发受 ${blocked} 阻挡` : '没有建立新接触';
        if (this.metrics) this.metrics.failure = failure;
        if (!this.contacts().length) sim.lastMotionFailure = failure;
        sim.say(blocked ? failure + '。' : '没有建立新接触，可继续补抓。', 'warn');
        this.active = null;
        this.cancelMatch(this.match?.reason || '本次爆发已结束');
      }
    }
    if (matchAim && this.match) this.tryMatch(before.limbs[this.match.hand].end);
    this.updateState(dt);
    if (this.metrics) {
      if (!this.contacts().length && this.active) this.metrics.elapsedAir += dt;
      if (this.hanging && hands.length) this.metrics.maximumSwing = Math.max(this.metrics.maximumSwing, this.swingStatus.angle);
    }
    if (rest && this.state === 'Supported') this.state = 'RelaxedHang';
  }

  private handPivot(hands: readonly Limb[]): Vec3 {
    const weighted = hands.map((id) => ({ point: this.sim.limbs[id].point, weight: 1 + Math.max(0, (this.sim.support?.forces[id].y ?? 0) / 30) }));
    return scale(weighted.reduce((sum, item) => add(sum, scale(item.point, item.weight)), v()),
      1 / weighted.reduce((sum, item) => sum + item.weight, 0));
  }

  private relax(dt: number, hands: Limb[]) {
    const sim = this.sim;
    const empty = { solution: null, collision: undefined };
    this.velocity = scale(this.velocity, Math.exp(-11 * dt));
    if (sim.time < this.nextRelax || !sim.numericSupport) return empty;
    this.nextRelax = sim.time + DYNO.hangStep;
    const constraints = sim.anchors();
    const rig = sim.rig;
    const pin = this.handPivot(hands);
    const out = sim.panelAt(rig.pelvis)?.normal ?? v(0, 0, 1);
    const center = sub(pin, rig.centerOfMass);
    const contacts = currentSupports(sim.limbs);
    const common = { body: sim.body, profile: sim.profile, fatigue: sim.fatigue, contacts };
    const effort = (candidate: Skeleton): number => {
      const result = evaluateSupport({ ...common, rig: candidate });
      return result.core.ratio + .42 * LIMBS.reduce((total, id) => total + result.limbs[id].muscleRatio, 0)
        + 1.4 * (result.normalizedForce + result.normalizedMoment);
    };
    const postureCost = (candidate: Skeleton) => DYNO.hangExtensionWeight * hands.reduce((sum, id) =>
      sum + Math.max(0, DYNO.hangExtensionTarget - candidate.limbs[id].reach), 0) / hands.length;
    const baseline = effort(rig);
    const feet = limbMap((id) => {
      const chain = rig.limbs[id];
      if (constraints[id] || isHand(id)) return chain.end;
      const goal = add(chain.root, add(v(0, -chain.maxReach * .86, 0), scale(out, .1)));
      return add(chain.end, limitSpeed(sub(goal, chain.end), .036));
    });
    const follow = clamp(center.x * .16, -.023, .023);
    const stretch = hands.some((id) => rig.limbs[id].reach > .94) ? 0 : -.024;
    const offsets = [v(follow, stretch, clamp(center.z * .12, -.018, .018)), v(follow * .7, 0, 0), v()];
    let better = baseline + postureCost(rig) - .0004;
    let loadDelta = 0;
    let solution: { pose: Pose; rig: Skeleton; released: Limb[]; fraction: number } | null = null;
    for (const offset of offsets) {
      const lean = clamp(center.x * .07, -.029, .029);
      const result = dynamicPose(sim, { ...sim.pose, pelvis: add(sim.pose.pelvis, offset), lean: clamp(sim.pose.lean + lean, -.8, .8) }, constraints, feet);
      if (!result) continue;
      const load = effort(result.rig);
      if (load > baseline + .005) continue;
      const score = load + postureCost(result.rig);
      if (score < better) {
        better = score;
        loadDelta = load - baseline;
        solution = { ...result, released: [], fraction: 1 };
      }
    }
    if (solution) this.relaxDelta = (this.relaxDelta ?? 0) + loadDelta;
    return { solution, collision: undefined };
  }

  private updateMatch(dt: number): void {
    const match = this.match;
    if (!match || match.finished) return;
    match.elapsed += dt;
    if (match.queued) {
      match.execution -= dt;
      if (match.execution <= 0) { this.cancelMatch('补抓机会已结束'); return; }
    } else if (match.openedAt !== undefined) {
      match.remaining = Math.max(0, match.remaining - dt);
      if (!match.remaining) { this.cancelMatch('并手窗口已结束'); return; }
    }
    const sim = this.sim, action = this.active;
    const pinned = !!match.target && sim.limbs[match.primary].contact?.hold.id === match.target.hold.id;
    if (!action && !pinned) {
      // A queued second hand can still finish a nearby catch when the first hand just missed.
      if (!match.queued || !match.target || !match.candidate) this.cancelMatch('已失去动态抓点机会');
      return;
    }
    if (!action && !match.queued && this.state === 'RelaxedHang') {
      this.cancelMatch('已进入稳定悬挂');
      return;
    }
    if (!match.target || action && !action.launched) return;
    match.checkIn -= dt;
    if (match.checkIn > 0) return;
    match.checkIn = DYNO.matchCheck;
    if (sim.limbs[match.hand].contact?.hold.id === match.target.hold.id && pinned) {
      this.cancelMatch('双手已经连接目标点');
      return;
    }
    const horizon = pinned ? DYNO.matchForecast : Math.min(DYNO.matchForecast, action!.plan.duration + .17 - action!.age);
    const forecast = predictMatch(sim, match.primary, match.hand, match.target, this.velocity, horizon, pinned, match.candidate);
    if (!forecast.candidate) {
      match.reason = forecast.reason;
      match.lost += DYNO.matchCheck;
      if (match.lost < DYNO.matchGrace) return;
      match.candidate = undefined;
      if (match.openedAt !== undefined) this.cancelMatch(forecast.reason);
      return;
    }
    match.candidate = forecast.candidate;
    match.reason = match.queued ? '正在尝试补抓' : '预测存在合法双手抓点';
    match.lost = 0;
    if (match.openedAt === undefined) {
      match.openedAt = match.elapsed;
      match.initial = match.remaining = Math.min(matchWindow(sim, match.hand, match.target),
        pinned ? horizon : horizon + DYNO.matchLandingAllowance);
    }
  }

  private matchAim(controlled?: Limb): Vec3 | undefined {
    const match = this.match;
    if (!match?.candidate || !match.target || !match.queued || match.finished || controlled === match.hand || this.sim.playerAdjusting) return;
    const sim = this.sim;
    const { hand, target, candidate } = match;
    const attached = sim.limbs[hand].contact;
    if (attached) {
      if (sim.limbs[match.primary].contact?.hold.id !== target.hold.id) return;
      const chain = sim.rig.limbs[hand];
      const normal = attached.normal ?? attached.wallNormal ?? v(0, 0, 1);
      const shift = unit(add(normal, scale(unit(sub(candidate.point, chain.end)), .6)));
      const releasePoint = add(chain.end, scale(shift, .048));
      if (distance(chain.root, candidate.point) > chain.maxReach + .015 || barrier(sim, chain.end, releasePoint)
        || !dynamicPose(sim, sim.pose, sim.anchors(hand), limbMap((id) => sim.rig.limbs[id].end), { [hand]: releasePoint })) {
        match.reason = '另一只手无法安全离开原抓点';
        return;
      }
      this.hooks.detach(hand);
      this.limbVelocity[hand] = add(this.velocity, scale(shift, .44));
    }
    return candidate.point;
  }

  private *sweepContact(limb: Limb, from: Vec3, gap: number, target?: Contact, reserved = false, markedHold?: string) {
    const sim = this.sim, tip = sim.rig.limbs[limb].end;
    if (reserved && target && distance(tip, target.point) <= gap && !barrier(sim, tip, target.point)) yield target;
    for (const { point: probe, earlier } of captureProbes(from, tip)) {
      const sample = sim.findContact(limb, probe, false, undefined, gap, target?.hold.id ?? markedHold, true);
      if (!sample || distance(probe, sample.point) > gap || (target && distance(sample.point, target.point) > .14)
        || (earlier && barrier(sim, from, probe)) || barrier(sim, probe, sample.point)) continue;
      yield sample;
    }
  }

  private tryMatch(from: Vec3): void {
    const match = this.match;
    if (!match?.candidate || match.finished || !match.queued) return;
    const { candidate, hand } = match;
    const sim = this.sim;
    // Use the reserved patch first; a swept sample must still use an unoccupied surface.
    for (const sample of this.sweepContact(hand, from, DYNO.matchGap, candidate, true)) {
      const fit = sim.fitContact(hand, sample, undefined, false);
      if (!fit) { match.checkIn = 0; match.reason = '另一只手暂时无法合法接触'; continue; }
      match.finished = true;
      match.remaining = 0;
      match.succeeded = this.grasp(hand, fit, true);
      match.reason = match.succeeded ? '空中并手抓点成功' : '另一只手未能承受冲击';
      return;
    }
  }

  private catch(action: Active, from: Vec3): boolean {
    const sim = this.sim;
    const { limb, target } = action.plan;
    const context = { limb, action: 'dyno' as const, holdType: target?.hold.type, gripMode: target?.placement?.gripMode };
    const gap = C.captureGap + C.trainedCapture.coordination * growthFraction(readAbility(sim.profile, 'Coordination', context), 'Coordination');
    for (const sample of this.sweepContact(limb, from, gap, target ?? undefined, false, action.plan.markedHold)) {
      if (!target && dot(sub(sample.point, action.plan.origin), action.plan.direction) < .09) continue;
      const matched = this.match;
      const otherCaught = matched?.succeeded && sim.limbs[matched.hand].contact?.hold.id === sample.hold.id;
      const fit = sim.fitContact(limb, sample, undefined, !otherCaught);
      if (!fit) continue;
      if (!target) {
        action.plan.target = sample;
        if (this.metrics) this.metrics.target = sample;
      }
      this.grasp(limb, fit, false);
      return true;
    }
    return false;
  }
  private grasp(limb: Limb, fit: NonNullable<ReturnType<Simulation['fitContact']>>, secondary: boolean): boolean {
    const sim = this.sim;
    const { result, exit, contact } = fit;
    const others = this.contacts().filter((id) => id !== exit?.id);
    const normal = contact.normal ?? v(0,0,1);
    const moving = this.limbVelocity[limb];
    const relativeSpeed = length(moving) * .32 + Math.max(0, -dot(moving, normal)) * .45;
    const speed = length(this.velocity);
    const context = { limb, action: 'dyno' as const, holdType: contact.hold.type, gripMode: contact.placement?.gripMode };
    const coordination = performanceRating(readAbility(sim.profile, 'Coordination', context), 'Coordination') / 100;

    const mass = sim.body.weightKg * clamp(.29 + (others.length ? .07 : .31) + speed * .037, .29, .82);
    this.effectiveMass = mass;
    this.energy = .5 * mass * speed ** 2;
    this.impactForce = mass * (speed * .53 + relativeSpeed * .55) / (C.brakeTime * (.7 + coordination * .5));
    const tolerance = Number(contact.hold.impactTolerance ?? contact.hold.extensions.impactTolerance ?? IMPACT_TOLERANCE[contact.hold.type]);
    const forceDirection = unit(sub(contact.point, sim.rig.centerOfMass), v(0,1));
    const alignment = dot(forceDirection, unit(contact.preferredWorldDirection ?? contact.hold.preferredDirection));
    const quality = Math.max(.06, contact.quality) * (isHand(limb) ? contact.hold.grip : contact.hold.step);
    const grip = contact.placement?.fingers || contact.style === 'pocket' ? 'FingerStrength' : 'GripStrength';
    const factor = (attribute: typeof grip | 'Strength' | 'LegStrength' | 'Balance') =>
      performanceRating(readAbility(sim.profile, attribute, context), attribute);
    const ability = isHand(limb) ? factor(grip) * .58 + factor('Strength') * .42 : factor('LegStrength') * .63 + factor('Balance') * .37;
    const stamina = clamp01(sim.limbs[limb].stamina / 100);
    const toleranceFactor = Number.isFinite(tolerance) ? clamp(tolerance,.1,2.5) : 1;
    const chain = result.rig.limbs[limb];
    let capacity = 810 * (.43 + ability * .0095) * toleranceFactor * (.30 + .70 * quality)
      * (.70 + .21 * clamp01((alignment + 1) / 2) + .09 * directionFit(contact, forceDirection))
      * (contact.placement?.fit ?? 1) * (contact.placement?.engagement ?? 1)
      * (.48 + .52 * stamina) * (.94 - Math.max(0, chain.reach - .86) * .80);
    const share = 1 / (1 + others.length * .25);
    let demand = this.impactForce * share;
    let ratio = demand / Math.max(1, capacity);
    let reject = ratio > 2.7;
    let overloaded = ratio > 1.17;
    let contactReaction: Vec3 | undefined;
    if (sim.numericSupport) {
      const tether = unit(sub(contact.point, result.rig.centerOfMass), v(0, 1));
      const rebound = Math.max(0, -dot(this.velocity, tether));
      const incoming = Math.max(0, -dot(moving, normal));
      const arrest = unit(add(scale(tether, .45 + rebound), scale(normal, incoming * .15)));
      const toNewtons = C.gravity * LOAD.baseWeight / LOAD.baseGravity;
      const load = sim.estimateImpact(limb, contact, result.rig, scale(arrest, this.impactForce / toNewtons), exit?.id);
      const item = load.limbs[limb];
      contactReaction = item.force;
      const carry = Math.max(0, 1 - load.normalizedForce);
      const shareForce = LIMBS.map((id) => Math.max(0, dot(load.forces[id], arrest)));
      const total = shareForce.reduce((sum, value) => sum + value, 0);
      this.impactShares = limbMap((id) => total > 1e-8 ? this.impactForce * carry * shareForce[LIMBS.indexOf(id)] / total : 0);
      this.impactResidual = Math.max(0, this.impactForce - LIMBS.reduce((sum, id) => sum + this.impactShares[id], 0));
      demand = this.impactShares[limb];
      capacity = item.capacity * toNewtons;
      ratio = Math.max(item.ratio, load.normalizedForce / .51, load.normalizedMoment / .55);
      reject = ratio > SUPPORT.impactReject || load.normalizedForce > SUPPORT.catchResidual || !item.cone?.rays.length || item.gripCapacity <= LOAD.zeroCapacity;
      overloaded = ratio > SUPPORT.impactOverload;
    } else this.impactShares = limbMap((id) => id === limb ? demand : others.includes(id) ? (this.impactForce - demand) / others.length : 0);
    this.gripCapacity[limb] = capacity;
    this.loads[limb] = demand;
    for (const id of others) this.loads[id] += this.impactShares[id];
    if (this.metrics && !secondary) {
      this.metrics.impactSpeed = Math.max(0, -dot(moving, normal));
      this.metrics.contactVelocity = moving;
      this.metrics.landingVelocity = this.measuredVelocity;
    }
    const preCatch = this.measuredVelocity;
    const angularBefore = this.angularVelocity;
    if (sim.numericSupport) {
      const [min, max] = ENERGY.action.catch;
      const offered = LIMBS.reduce((sum, id) => sum + this.impactShares[id], 0);
      if (offered > 0) sim.actionEnergy.add('catch', mix(min, max, clamp01(offered / ENERGY.action.impactReference)),
        this.impactShares, sim.rulesAt(contact.hold.id).staminaCostMultiplier);
    }
    const impact = { type: 'impact' as const, point: contact.point, limb, holdId: contact.hold.id, intensity: demand };
    if (quality <= (sim.numericSupport ? 0 : .10) || reject || (exit && overloaded) || !sim.commitContact(fit, demand, undefined, contactReaction)) {
      sim.reportContactFailure(limb, reject || overloaded ? 'dynamic-impact' : 'dynamic-grip', contact);
      sim.events.emit(impact);
      if (secondary) return false;
      this.active = null;
      if (!this.match?.queued) this.cancelMatch('首手未能抓住岩点');
      else this.match.execution = Math.min(this.match.execution, .13);
      sim.limbs[limb].phase = 'Free';
      sim.lastReach = 'miss';
      sim.lastMotionFailure = contact.hold.id + (reject || overloaded ? ' · 动态冲击超载' : ' · 动态接触未成立');
      sim.say(exit ? '换点冲击过大，未替换原接触。' : '触到岩点，但冲击过大，未抓住。', 'warn');
      this.updateState(0);
      return false;
    }
    sim.events.emit(impact);
    sim.lastReach = 'attached';
    if (!secondary) this.active = null;
    this.fallReported = false;
    this.airTime = 0;
    const supports = this.contacts();
    const pin = this.handPivot(supports.filter(isHand));
    const lever = sub(sim.rig.centerOfMass, pin);
    const tether = unit(lever, v(0, -1));
    const incoming = length(preCatch) > .04 ? preCatch : this.velocity;
    const angular = cross(lever, incoming);
    const radial = Math.max(0, dot(incoming, tether));
    const hanging = supports.every(isHand);
    const retention = hanging ? .90 : .88;
    this.velocity = scale(sub(incoming, scale(tether, radial * .93)), clamp(retention - Math.max(0, ratio - 1) * .16, .48, retention));
    const inertia = Math.max(.14, dot(lever, lever));
    const twoHands = supports.filter(isHand).length > 1;
    this.angularVelocity = clamp(.50 * this.angularVelocity + (hanging ? .60 : .56) * angular.z / inertia, -5, 5);
    const yawResponse = twoHands ? .55 : hanging ? .72 : .64;
    this.yawSpeed = clamp(.54 * this.yawSpeed + yawResponse * angular.y / inertia, -3.5, 3.5);
    this.hanging = true;
    if (!hanging) this.settleSupport = DYNO.supportedSettleSeconds;
    this.nextRelax = sim.time + DYNO.hangStep;
    this.catchReading = { limb, before: preCatch, after: this.velocity, endpointVelocity: moving,
      angularBefore, angularAfter: this.angularVelocity, point: contact.point,
      lever: sub(sim.rig.centerOfMass, contact.point), supports, impact: demand, capacity };
    if (this.metrics) this.metrics[secondary ? 'secondaryCatch' : 'primaryCatch'] = { ...this.catchReading, time: sim.time };
    if (!secondary && this.match && !this.match.finished) {
      if (sim.limbs[this.match.hand].contact?.hold.id === contact.hold.id) this.cancelMatch('双手已经连接目标点');
      else {
        this.match.target = contact;
        this.match.checkIn = 0;
        this.match.lost = 0;
      }
    }
    if (overloaded) {
      this.instability[limb] = ratio;
      this.slipping.set(limb, C.overloadTime);
      sim.say('短暂接触，岩点承受不了冲击。', 'warn');
    } else sim.say(exit ? '已换点，原肢体转为自由。' : speed > .56 ? '抓住岩点，身体仍在摆荡。' : '动态抓握已稳定。', 'ok');
    this.updateState(0);
    return true;
  }

  private updateState(dt: number): void {
    const count = this.contacts().length;
    if (!count) {
      this.airTime += dt;
      this.state = this.velocity.y < -C.fallSpeed || this.state === 'Falling' && this.velocity.y <= 0 ? 'Falling' : 'Airborne';
      this.sim.phase = this.state === 'Falling' ? 'Falling' : 'Climbing';
      if (!this.active && this.state === 'Falling' && !this.matchStatus.pending) this.cancelMatch('已进入掉落');
      if (this.state === 'Falling') this.reportFall();
      return;
    }
    this.sim.phase = 'Climbing';
    this.airTime = 0;
    this.fallReported = false;
    this.state = this.slipping.size ? 'Unstable' : this.active ? 'DynamicExecuting'
      : length(this.velocity) > (this.hanging && this.matchStatus.pending ? .055 : C.recoverSpeed) || this.hanging && (Math.abs(this.angularVelocity) > DYNO.settleTurn || Math.abs(this.yawSpeed) > DYNO.settleTurn)
        ? 'Swinging' : 'Supported';
    if (this.state === 'Supported' && this.hanging && this.contacts().every(isHand) && !this.sim.playerAdjusting && !this.matchStatus.pending) {
      this.state = 'RelaxedHang';
    }
    if (this.state === 'Supported') { this.velocity = v(); this.angularVelocity = 0; this.yawSpeed = 0; }
  }

  private reportFall(): void {
    if (this.fallReported) return;
    this.fallReported = true;
    if (!this.sim.lastMotionFailure) this.sim.lastMotionFailure = '失去全部有效支撑';
    this.sim.events.emit({ type: 'fall', point: this.sim.rig.centerOfMass });
  }

  private fail(reason?: string): void {
    if (reason) this.sim.lastMotionFailure = reason;
    this.reportFall();
    if (reason) this.finishMotion();
    this.state = 'Failed';
    this.sim.phase = 'Ground';
    this.sim.say(reason ?? '本次挑战失败。', 'warn');
  }

  private land(point: Vec3): void {
    this.reportFall();
    this.sim.events.emit({ type: 'land', point, intensity: length(this.velocity) });
    this.finishMotion();
    this.state = 'Landed';
    this.sim.phase = 'Falling';
    this.sim.say('落地。', 'warn');
  }

  private finishMotion(): void {
    const sim = this.sim;
    for (const id of LIMBS) this.hooks.detach(id);
    this.cancelMatch('掉落动作已结束');
    this.slipping.clear();
    this.hanging = false;
    this.settleSupport = 0;
    this.yawSpeed = 0;
    this.brakingEffort = limbMap(() => 0);
    if (this.active) sim.lastReach = 'miss';
    this.active = null;
    this.velocity = v();
    this.angularVelocity = 0;
    this.limbVelocity = limbMap(() => v());
  }
}

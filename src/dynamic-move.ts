import { actionProfile, coilPose } from './climb-motion.ts';
import type { ActionProfile } from './climb-motion.ts';
import { DYNAMIC as C, DYNO, IMPACT_TOLERANCE } from './dynamic-config.ts';
import { dynamicPoint, planDynamic } from './dynamic-plan.ts';
import type { DynamicPlan } from './dynamic-plan.ts';
import { barrier, dynamicPose, stepDynamicPose } from './dynamic-pose.ts';
import { add, angleBetween, blend, clamp, clamp01, cross, distance, dot, finitePoint, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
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
import { sharingSamples } from './contact-assist.ts';
import { contactCapacity } from './contact-management.ts';
import { dynamicMatchWindow, growthFraction, performanceRating } from './growth.ts';
import { readAbility } from './support-profile.ts';

export type BodyMotionState = 'Supported' | 'DynamicExecuting' | 'Airborne' | 'Swinging' | 'RelaxedHang' | 'Unstable' | 'Falling' | 'Landed' | 'Failed';
type Active = { plan: DynamicPlan; age: number; prepare: number; base: Pose; launched: boolean; blockedBy?: string };
type Hand = Extract<Limb, 'leftHand' | 'rightHand'>;
type MatchAttempt = {
  primary: Limb; hand: Hand; target: Contact | null; remaining: number; queued: boolean; finished: boolean;
  window: number; initial: number; nextSearch: number; candidate?: Contact; reason: string; succeeded?: boolean;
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
  private catchReading: CatchReading | null = null;
  private hanging = false;
  private nextRelax = 0;
  private relaxDelta: number | null = null;
  private yawSpeed = 0;
  private measuredVelocity = v();
  brakingEffort = limbMap(() => 0);
  private sim: Simulation;
  private hooks: Hooks;
  private metrics: { limb: Limb; profile: ActionProfile; startCenter: Vec3; launch: Vec3; peakSpeed: number; contactVelocity: Vec3;
    landingVelocity: Vec3; impactSpeed: number; force: number; charge: number; trace: { center: Vec3; endpoint: Vec3 }[] } | null = null;

  constructor(sim: Simulation, hooks: Hooks) { this.sim = sim; this.hooks = hooks; }
  get busy(): boolean { return this.active !== null; }
  get limb(): Limb | null { return this.active?.plan.limb ?? null; }
  get goal(): Vec3 | undefined { return this.active?.plan.goal; }
  get moving(): boolean {
    const supports = this.contacts();
    return this.busy || this.state !== 'Supported' || !supports.length || this.matchStatus.visible
      || this.hanging && supports.every(isHand);
  }
  get stage(): 'Moving' | 'Preparing' | null { return this.active ? this.active.launched ? 'Moving' : 'Preparing' : null; }
  get stats() { return this.metrics; }
  get matchStatus() {
    const match = this.match;
    const visible = !!match && !match.finished && match.remaining > 0;
    const presentation = match?.succeeded ? 'success' : visible ? !match.queued ? 'open' : match.candidate ? 'moving' : 'queued'
      : match?.finished && match.reason !== '并手输入取消' ? 'expired' : 'idle';
    return {
      visible, available: visible && !match.queued, pending: visible && match.queued,
      presentation,
      remaining: match?.remaining ?? 0, duration: match?.initial ?? 0,
      candidate: match?.candidate?.point, reason: match?.reason ?? '',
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

  reset(): void {
    this.state = 'Supported';
    this.active = null;
    this.metrics = null;
    this.match = null;
    this.catchReading = null;
    this.hanging = false;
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
    this.catchReading = null;
    this.hanging = false;
    this.relaxDelta = null;
    this.active = { plan, age: 0, prepare: this.contacts().length && plan.charge > .50 ? .067 : 0, base: sim.pose, launched: false };
    const coordination = readAbility(sim.profile, 'Coordination', { limb: plan.limb, action: 'dynamic-match', holdType: plan.target?.hold.type });
    const rules = sim.rulesAt(plan.target?.hold.id ?? sim.limbs[plan.limb].contact?.hold.id);
    const window = dynamicMatchWindow(DYNO.matchWindowMin, DYNO.matchWindowMax, coordination) * DYNO.matchWindowScale * rules.matchWindowMultiplier;
    const initial = plan.duration + .17;
    this.match = { primary: plan.limb, hand: plan.limb === 'leftHand' ? 'rightHand' : 'leftHand',
      target: plan.target, queued: false, finished: false, remaining: initial, initial, window, nextSearch: 0, reason: '' };
    this.metrics = { limb: plan.limb, profile, startCenter: sim.rig.centerOfMass, launch: v(), peakSpeed: 0, contactVelocity: v(),
      landingVelocity: v(), impactSpeed: 0, force: plan.force, charge: plan.charge, trace: [] };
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

  private launch(action: Active): void {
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
    this.velocity = limitSpeed(add(this.velocity, takeoff), C.maxSpeed);
    this.angularVelocity += -takeoff.x * .31;
    const start = sim.limbs[plan.limb].contact;
    this.slipping.delete(plan.limb);
    this.hooks.detach(plan.limb);
    if (start && !isHand(plan.limb)) sim.events.emit({ type: 'push', point: start.point, limb: plan.limb, holdId: start.hold.id });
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
      this.launch(action);
    }
    for (let i = 0; i < C.substeps; i++) {
      this.integrate(dt / C.substeps, controlled);
      if (['Landed', 'Failed'].includes(this.state)) break;
    }
    this.supportAcceleration = null;
    if (this.metrics && action?.launched && this.metrics.trace.length < 120) {
      this.metrics.trace.push({ center: this.sim.rig.centerOfMass, endpoint: this.sim.rig.limbs[action.plan.limb].end });
    }
  }

  private integrate(dt: number, controlled?: Limb): void {
    const sim = this.sim;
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
    if (this.match && !this.match.finished && !action) {
      this.match.remaining = Math.max(0, this.match.remaining - dt);
      if (!this.match.remaining) this.cancelMatch(this.match.reason === '已缓存并手' ? '并手窗口已结束' : this.match.reason || '并手窗口已结束');
    }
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
    const damping = supports.length ? action ? .35 : hands.length && supports.every(isHand)
      ? C.swingDrag * DYNO.swingDamping * clamp(brakeAbility * massDrag, .43, 1.55) : C.supportBrake : C.airborneDrag;
    this.velocity = limitSpeed(scale(add(this.velocity, scale(acceleration, dt)), Math.exp(-damping * dt)), C.maxSpeed);
    if (swing && hands.length && !rest && this.hanging) {
      const pin = this.handPivot(hands);
      const lever = sub(sim.rig.centerOfMass, pin);
      const torque = cross(lever, gravity);
      const radius = Math.max(.25, length(lever));
      this.angularVelocity += clamp(torque.z / (radius ** 2), -10, 10) * dt * .44;
      this.yawSpeed += clamp(cross(lever, this.velocity).y / (radius ** 2), -5, 5) * dt * .82;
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
    const aimed = action ? dynamicPoint(action.plan, (action.age + dt) / action.plan.duration) : null;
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
        const next = add(point, limitSpeed(sub(matchAim, point), DYNO.matchReach * dt));
        if (!barrier(sim, point, next)) return next;
        const lift = scale(sim.inputPanel(id)?.normal ?? v(0, 0, 1), DYNO.matchReach * dt * .7);
        return barrier(sim, point, add(point, lift)) ? point : add(point, lift);
      }
      if (id === controlled) return point;
      const momentum = scale(this.limbVelocity[id], C.idleCarry * dt);
      if (balanceLeg?.limb === id) return add(balanceLeg.point, scale(advance, .48));
      return add(point, add(scale(advance, .84), add(momentum, v(0, -dt * (isHand(id) ? .14 : .26)))));
    });
    let { solution: solved, collision } = rest ? this.relax(dt, hands) : stepDynamicPose(sim, advance,
      this.velocity.z * dt * .21, this.angularVelocity * dt, free, !!action && !controlled, controlled, followTurn);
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
      if (limb && action.plan.target && action.age > action.plan.duration * C.captureFloor) this.catch(action);
      if (this.active && action.age + 1e-9 >= action.plan.duration + .17) {
        sim.limbs[action.plan.limb].phase = 'Free';
        const blocked = action.plan.obstacle?.holdId ?? action.blockedBy;
        sim.lastReach = blocked ? 'limited' : action.plan.target ? 'miss' : 'free';
        sim.say(blocked ? `爆发受 ${blocked} 阻挡。` : '没有建立新接触，可继续补抓。', 'warn');
        this.active = null;
        this.cancelMatch(this.match?.reason || '本次爆发已结束');
      } else if (this.active && this.match && !this.match.finished) {
        this.match.remaining = Math.max(0, this.match.initial - action.age);
      }
    }
    if (matchAim) this.tryMatch();
    this.updateState(dt);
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

  private matchAim(controlled?: Limb): Vec3 | undefined {
    const match = this.match;
    if (!match?.queued || match.finished || controlled === match.hand || this.sim.playerAdjusting) return;
    const sim = this.sim;
    if (!match.target) {
      const action = this.active;
      if (!action || action.age < action.plan.duration * C.captureFloor) return;
      match.target = sim.findContact(match.primary, sim.rig.limbs[match.primary].end, false, undefined, C.captureGap, undefined, true);
      if (!match.target) return;
      action.plan.target = match.target;
    }
    const { hand, target } = match;
    const attached = sim.limbs[hand].contact;
    const primaryContact = sim.limbs[match.primary].contact;
    if (attached?.hold.id === target.hold.id && primaryContact?.hold.id === target.hold.id) {
      this.cancelMatch('双手已经连接目标点');
      return;
    }
    if (attached && primaryContact?.hold.id !== target.hold.id) return;
    const volume = sim.holdVolumes.find(({ hold }) => hold.id === target.hold.id);
    if (!volume) return;
    const limit = contactCapacity(target.hold);
    if (!limit.allowMatch || limit.maxHandContacts < 2 || limit.maxTotalContacts < 2) {
      this.cancelMatch('目标点不支持双手');
      return;
    }
    if (match.nextSearch > sim.time && match.candidate) return match.candidate.point;
    if (match.nextSearch > sim.time) return;
    match.nextSearch = sim.time + DYNO.matchCheck;
    const chain = sim.rig.limbs[hand];
    const pin = sim.limbs[match.primary].contact;
    const reserve = pin?.hold.id === target.hold.id ? pin.point : target.point;
    const near = sim.findContact(hand, chain.end, false, undefined, DYNO.matchSearch, target.hold.id, true);
    const radius = clamp(Math.max(target.hold.size.x, target.hold.size.y) * 1.3, DYNO.matchSearch, .38);
    const samples = [...(near ? [near] : []), target, ...sharingSamples(volume, hand, target.point, radius)];
    const travelAllowance = Math.min(.42, (length(this.velocity) + (pin ? .85 : 0)) * match.remaining);
    const rated = samples.filter((sample) => distance(chain.root, sample.point) <= chain.maxReach + travelAllowance)
      .filter((sample) => distance(sample.point, reserve) > (pin ? .018 : .046))
      .map((sample) => ({ sample, score: distance(chain.end, sample.point) + (match.candidate ? .14 * distance(match.candidate.point, sample.point) : 0) + (pin ? 0 : Math.max(0, .09 - distance(sample.point, reserve))) }))
      .sort((a,b) => a.score - b.score);
    let candidate: Contact | undefined;
    for (const { sample } of rated.slice(0, 14)) {
      const decision = sim.contactDecision(hand, sample, false);
      if (decision.kind !== 'attach' && decision.kind !== 'match') continue;
      if (distance(chain.end, sample.point) <= DYNO.matchGap) {
        if (barrier(sim, chain.end, sample.point)) continue;
        const fit = sim.fitContact(hand, sample, undefined, false);
        if (!fit) continue;
        if (fit.contact.placement?.coverage === undefined || fit.contact.placement.coverage >= .95) {
          candidate = sample;
          break;
        }
      }
      candidate ??= sample;
    }
    if (candidate && attached) {
      const start = chain.end;
      const normal = attached.normal ?? attached.wallNormal ?? v(0, 0, 1);
      const direct = unit(sub(candidate.point, start));
      const shift = unit(add(normal, scale(direct, .6)));
      const releasePoint = add(start, scale(shift, .048));
      const before = sim.rig;
      if (distance(chain.root, candidate.point) > chain.maxReach + .015 || barrier(sim, start, releasePoint)
        || !dynamicPose(sim, sim.pose, sim.anchors(hand), limbMap((id) => before.limbs[id].end), { [hand]: releasePoint })) {
        match.reason = '另一只手无法安全离开原抓点';
        return;
      }
      this.hooks.detach(hand);
      this.limbVelocity[hand] = add(this.velocity, scale(shift, .44));
    }
    match.candidate = candidate;
    match.reason = candidate ? '' : '另一只手没有可用的抓握区域';
    return candidate?.point;
  }

  private tryMatch(): void {
    const match = this.match;
    if (!match?.candidate || match.finished || !match.queued) return;
    const { candidate, hand } = match;
    const sim = this.sim;
    const tip = sim.rig.limbs[hand].end;
    if (distance(tip, candidate.point) > DYNO.matchGap || barrier(sim, tip, candidate.point)) return;
    const fit = sim.fitContact(hand, candidate, undefined, false);
    if (!fit) { match.candidate = undefined; match.nextSearch = 0; match.reason = '另一只手暂时无法合法接触'; return; }
    match.finished = true;
    match.remaining = 0;
    match.succeeded = this.grasp(hand, fit, true);
    match.reason = match.succeeded ? '空中并手抓点成功' : '另一只手未能承受冲击';
  }

  private catch(action: Active): boolean {
    const sim = this.sim;
    const { limb, target } = action.plan;
    if (!target) return false;
    const end = sim.rig.limbs[limb].end;
    const context = { limb, action: 'dyno' as const, holdType: target.hold.type, gripMode: target.placement?.gripMode };
    const gap = C.captureGap + C.trainedCapture.coordination * growthFraction(readAbility(sim.profile, 'Coordination', context), 'Coordination');
    const sample = sim.findContact(limb, end, false, undefined, gap, target.hold.id, true);
    if (!sample || distance(end, sample.point) > gap || distance(sample.point, target.point) > .14
      || barrier(sim, end, sample.point)) return false;
    const matched = this.match;
    const otherCaught = matched?.reason === '空中并手抓点成功' && sim.limbs[matched.hand].contact?.hold.id === target.hold.id;
    const fit = sim.fitContact(limb, sample, undefined, !otherCaught);
    if (!fit) return false;
    this.grasp(limb, fit, false);
    return true;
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
    if (sim.numericSupport) {
      const tether = unit(sub(contact.point, result.rig.centerOfMass), v(0, 1));
      const rebound = Math.max(0, -dot(this.velocity, tether));
      const incoming = Math.max(0, -dot(moving, normal));
      const arrest = unit(add(scale(tether, .45 + rebound), scale(normal, incoming * .15)));
      const toNewtons = C.gravity * LOAD.baseWeight / LOAD.baseGravity;
      const load = sim.estimateImpact(limb, contact, result.rig, scale(arrest, this.impactForce / toNewtons), exit?.id);
      const item = load.limbs[limb];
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
    if (quality <= (sim.numericSupport ? 0 : .10) || reject || (exit && overloaded) || !sim.commitContact(fit, demand)) {
      sim.reportContactFailure(limb, reject || overloaded ? 'dynamic-impact' : 'dynamic-grip', contact);
      sim.events.emit(impact);
      if (secondary) return false;
      this.active = null;
      if (!this.match?.queued) this.cancelMatch('首手未能抓住岩点');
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
    this.velocity = scale(sub(incoming, scale(tether, radial * .93)), clamp(.88 - Math.max(0, ratio - 1) * .16, .48, .88));
    const inertia = Math.max(.14, dot(lever, lever));
    this.angularVelocity = clamp(.50 * this.angularVelocity + .56 * angular.z / inertia, -5, 5);
    this.yawSpeed = clamp(.54 * this.yawSpeed + .64 * angular.y / inertia, -3.5, 3.5);
    this.hanging = true;
    this.nextRelax = sim.time + DYNO.hangStep;
    this.catchReading = { limb, before: preCatch, after: this.velocity, endpointVelocity: moving,
      angularBefore, angularAfter: this.angularVelocity, point: contact.point,
      lever: sub(sim.rig.centerOfMass, contact.point), supports, impact: demand, capacity };
    if (!secondary && this.match && !this.match.finished) {
      if (sim.limbs[this.match.hand].contact?.hold.id === contact.hold.id) this.cancelMatch('双手已经连接目标点');
      else {
        this.match.target = contact;
        this.match.remaining = this.match.initial = this.match.window;
        this.match.nextSearch = 0;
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
      if (!this.active && this.state === 'Falling') this.cancelMatch('已进入掉落');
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
    this.yawSpeed = 0;
    this.brakingEffort = limbMap(() => 0);
    if (this.active) sim.lastReach = 'miss';
    this.active = null;
    this.velocity = v();
    this.angularVelocity = 0;
    this.limbVelocity = limbMap(() => v());
  }
}

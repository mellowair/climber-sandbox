import { actionProfile, coilPose } from './climb-motion.ts';
import type { ActionProfile } from './climb-motion.ts';
import { DYNAMIC as C, IMPACT_TOLERANCE } from './dynamic-config.ts';
import { dynamicPoint, planDynamic } from './dynamic-plan.ts';
import type { DynamicPlan } from './dynamic-plan.ts';
import { barrier, stepDynamicPose } from './dynamic-pose.ts';
import { add, angleBetween, clamp, clamp01, distance, dot, length, mix, rad, scale, sub, unit, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, limbMap, LIMBS } from './model.ts';
import type { Contact, Limb, PlayerIntent, Pose } from './model.ts';
import { routePad } from './route-geometry.ts';
import type { Skeleton } from './rig.ts';
import type { Simulation } from './simulation.ts';
import { ENERGY, LOAD } from './config.ts';
import { currentSupports, supportDrive, SUPPORT } from './support-loads.ts';
import type { SupportSnapshot } from './support-loads.ts';
import { contactConflictText } from './contact-management.ts';
import type { ContactFailure } from './stability.ts';
import { FAILURE_LABELS } from './stability.ts';

export type BodyMotionState = 'Supported' | 'DynamicExecuting' | 'Airborne' | 'Swinging' | 'Unstable' | 'Falling' | 'Landed' | 'Failed';
type Active = { plan: DynamicPlan; age: number; prepare: number; base: Pose; launched: boolean; blockedBy?: string };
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
  private fallReported = false;
  private sim: Simulation;
  private hooks: Hooks;
  private metrics: { limb: Limb; profile: ActionProfile; startCenter: Vec3; launch: Vec3; peakSpeed: number; contactVelocity: Vec3;
    landingVelocity: Vec3; impactSpeed: number; force: number; charge: number; trace: { center: Vec3; endpoint: Vec3 }[] } | null = null;

  constructor(sim: Simulation, hooks: Hooks) { this.sim = sim; this.hooks = hooks; }
  get busy(): boolean { return this.active !== null; }
  get limb(): Limb | null { return this.active?.plan.limb ?? null; }
  get goal(): Vec3 | undefined { return this.active?.plan.goal; }
  get moving(): boolean { return this.busy || this.state !== 'Supported' || !this.contacts().length; }
  get stage(): 'Moving' | 'Preparing' | null { return this.active ? this.active.launched ? 'Moving' : 'Preparing' : null; }
  get stats() { return this.metrics; }
  get actionTime(): number { return this.active?.age ?? 0; }

  reset(): void {
    this.state = 'Supported';
    this.active = null;
    this.metrics = null;
    this.velocity = v();
    this.angularVelocity = this.airTime = this.energy = this.effectiveMass = this.impactForce = this.landed = 0;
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
    sim.lastContactConflict = plan.conflict ?? null;
    if (plan.conflict) { sim.say(contactConflictText[plan.conflict] + '。', 'warn'); return false; }
    const profile = actionProfile(plan.limb, plan.direction, plan.charge);
    this.active = { plan, age: 0, prepare: this.contacts().length && plan.charge > .50 ? .067 : 0, base: sim.pose, launched: false };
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
    this.sim.recordRelease(id, reason ?? cause);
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
    this.updateState(0);
  }

  loseSupport(): void {
    if (this.active || this.contacts().length || this.state === 'Landed' || this.state === 'Failed') return;
    this.velocity = v(this.velocity.x, Math.min(this.velocity.y, -.12), this.velocity.z);
    this.state = 'Falling';
    this.supportAcceleration = null;
    this.updateState(0);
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
    this.angularVelocity += clamp(load.residualMoment.z / inertia, -4, 4) * dt * (1.4 - core * .007);
    this.supportAcceleration = scale(this.supportAcceleration, .72 + balance * .004);
    this.state = 'Unstable';
  }

  private launch(action: Active): void {
    const sim = this.sim;
    const { plan } = action;
    const hadSupport = this.contacts().length > 0;
    const drive = sim.numericSupport ? supportDrive(currentSupports(sim.limbs), sim.profile, plan.limb, plan.direction, sim.fatigue, sim.rig) : null;
    const remaining = drive ? clamp01(drive.leverage * drive.fatigue / Math.max(1e-8, plan.launchAvailability)) : 1;
    const takeoff = hadSupport ? scale(plan.launch, remaining) : v();
    if (drive && length(takeoff) > ENERGY.action.motionThreshold) {
      const [min, max] = ENERGY.action.dynamic;
      const output = .45 * plan.charge + .55 * clamp01(length(takeoff) / ENERGY.action.launchReference);
      sim.actionEnergy.add('dynamic', mix(min, max, output), drive.shares);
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
        this.state = 'Failed';
        this.sim.phase = 'Ground';
        this.sim.say('本次挑战失败。可以重新挑战。', 'warn');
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
      if ((this.state as BodyMotionState) === 'Landed') break;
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
    const action = this.active;
    const swing = !action && supports.length > 0;
    const hands = supports.filter(isHand);
    let acceleration = supports.length ? scale(gravity, action ? C.driveGravity : C.preloadGravity) : gravity;
    if (swing && this.supportAcceleration) acceleration = this.supportAcceleration;
    else if (swing && hands.length) {
      const pin = scale(hands.reduce((sum, id) => add(sum, sim.limbs[id].point), v()), 1 / hands.length);
      const tether = unit(sub(sim.rig.centerOfMass, pin), v(0,-1));
      const taut = Math.max(...hands.map((id) => sim.rig.limbs[id].reach));
      const weight = clamp01((taut - .65) / .31);
      acceleration = scale(sub(gravity, scale(tether, dot(gravity, tether) * weight)), .60);
      const separating = Math.max(0, dot(this.velocity, tether));
      this.velocity = sub(this.velocity, scale(tether, separating * weight * .72));
    }
    const damping = supports.length ? action ? .35 : hands.length && !supports.some((id) => !isHand(id)) ? C.swingDrag : C.supportBrake : C.airborneDrag;
    this.velocity = limitSpeed(scale(add(this.velocity, scale(acceleration, dt)), Math.exp(-damping * dt)), C.maxSpeed);
    this.angularVelocity *= Math.exp(-2.7 * dt);
    const before = sim.rig;
    const advance = scale(this.velocity, dt);
    const limb = action?.plan.limb;
    const aimed = action ? dynamicPoint(action.plan, (action.age + dt) / action.plan.duration) : null;
    const free = limbMap((id) => {
      const point = before.limbs[id].end;
      if (id === limb && aimed) {
        const next = add(point, limitSpeed(sub(aimed, point), (isHand(id) ? C.reachHand : C.reachFoot) * dt));
        const obstruction = barrier(sim, point, next);
        if (obstruction && obstruction !== action!.plan.target?.hold.id) action!.blockedBy = obstruction;
        return next;
      }
      if (id === controlled) return point;
      const momentum = scale(this.limbVelocity[id], C.idleCarry * dt);
      return add(point, add(scale(advance, .84), add(momentum, v(0, -dt * (isHand(id) ? .14 : .26)))));
    });
    const { solution: solved, collision } = stepDynamicPose(sim, advance, this.velocity.z * dt * .21, this.angularVelocity * dt,
      free, !!action && !controlled, controlled);
    if (collision) sim.lastDynamicCollision = { ...collision, corrected: !!solved };
    const bodyHit = collision && (collision.part === 'head' || collision.part === 'torso' || collision.part === 'pelvis');
    if (solved) {
      const ground = supports.length === 0 && this.velocity.y <= 0 ? this.landingPoint(solved.rig) : undefined;
      if (ground) { this.land(ground); return; }
      for (const id of solved.released) this.release(id, 'constraint');
      this.hooks.commit(solved.pose, solved.rig);
      sim.reconcileSupport();
      if (solved.fraction < 1) {
        const normal = bodyHit ? collision.normal : sim.panelAt(before.pelvis)?.normal ?? v(0,0,1);
        const into = Math.min(0, dot(this.velocity, normal));
        this.velocity = scale(sub(this.velocity, scale(normal, into)), solved.fraction ? .79 : .63);
      }
    } else {
      const normal = bodyHit ? collision.normal : undefined;
      if (normal) this.velocity = sub(this.velocity, scale(normal, Math.min(0, dot(this.velocity, normal))));
      this.velocity = scale(this.velocity, .63);
    }

    for (const id of LIMBS) {
      this.limbVelocity[id] = scale(sub(sim.rig.limbs[id].end, before.limbs[id].end), 1 / dt);
    }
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
      if (limb && action.plan.target && action.age > action.plan.duration * C.captureFloor && this.catch(action)) return;
      if (action.age >= action.plan.duration + .17) {
        sim.limbs[action.plan.limb].phase = 'Free';
        const blocked = action.plan.obstacle?.holdId ?? action.blockedBy;
        sim.lastReach = blocked ? 'limited' : action.plan.target ? 'miss' : 'free';
        sim.say(blocked ? `爆发受 ${blocked} 阻挡。` : '没有建立新接触，可继续补抓。', 'warn');
        this.active = null;
      }
    }
    this.updateState(dt);
  }

  private catch(action: Active): boolean {
    const sim = this.sim;
    const { limb, target } = action.plan;
    if (!target) return false;
    const end = sim.rig.limbs[limb].end;
    const sample = sim.findContact(limb, end, false, undefined, C.captureGap, target.hold.id, true);
    if (!sample || distance(end, sample.point) > C.captureGap || distance(sample.point, target.point) > .14
      || barrier(sim, end, sample.point)) return false;
    const fit = sim.fitContact(limb, sample);
    if (!fit) return false;
    const { result, exit, contact } = fit;
    const others = this.contacts().filter((id) => id !== exit?.id);
    const normal = contact.normal ?? v(0,0,1);
    const moving = this.limbVelocity[limb];
    const relativeSpeed = length(moving) * .32 + Math.max(0, -dot(moving, normal)) * .45;
    const speed = length(this.velocity);
    const coordination = sim.abilities.Coordination / 100;
    const core = sim.abilities.Core / 100;
    const mass = sim.body.weightKg * clamp(.29 + (others.length ? .07 : .31) + speed * .037, .29, .82);
    this.effectiveMass = mass;
    this.energy = .5 * mass * speed ** 2;
    this.impactForce = mass * (speed * .53 + relativeSpeed * .55) / (C.brakeTime * (.7 + coordination * .5));
    const tolerance = Number(contact.hold.impactTolerance ?? contact.hold.extensions.impactTolerance ?? IMPACT_TOLERANCE[contact.hold.type]);
    const forceDirection = unit(sub(contact.point, sim.rig.centerOfMass), v(0,1));
    const alignment = dot(forceDirection, unit(contact.preferredWorldDirection ?? contact.hold.preferredDirection));
    const quality = Math.max(.06, contact.quality) * (isHand(limb) ? contact.hold.grip : contact.hold.step);
    const ability = isHand(limb) ? sim.abilities.Grip * .58 + sim.abilities.Strength * .42 : sim.abilities.Strength * .63 + sim.abilities.Balance * .37;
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
    this.metrics!.impactSpeed = Math.max(0, -dot(moving, normal));
    this.metrics!.contactVelocity = moving;
    this.metrics!.landingVelocity = this.velocity;
    if (sim.numericSupport) {
      const [min, max] = ENERGY.action.catch;
      const offered = LIMBS.reduce((sum, id) => sum + this.impactShares[id], 0);
      if (offered > 0) sim.actionEnergy.add('catch', mix(min, max, clamp01(offered / ENERGY.action.impactReference)), this.impactShares);
    }
    const impact = { type: 'impact' as const, point: contact.point, limb, holdId: contact.hold.id, intensity: demand };
    if (quality <= (sim.numericSupport ? 0 : .10) || reject || (exit && overloaded) || !sim.commitContact(fit, demand)) {
      sim.events.emit(impact);
      this.active = null;
      sim.limbs[limb].phase = 'Free';
      sim.lastReach = 'miss';
      sim.lastMotionFailure = contact.hold.id + (reject || overloaded ? ' · 动态冲击超载' : ' · 动态接触未成立');
      sim.say(exit ? '换点冲击过大，未替换原接触。' : '触到岩点，但冲击过大，未抓住。', 'warn');
      this.updateState(0);
      return true;
    }
    sim.events.emit(impact);
    sim.lastReach = 'attached';
    this.active = null;
    this.fallReported = false;
    this.airTime = 0;
    this.velocity = scale(this.velocity, clamp(.44 + core * .22 - Math.max(0, ratio - 1) * .07, .26, .72));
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
      if (this.state === 'Falling' && !this.fallReported) {
        this.fallReported = true;
        if (!this.sim.lastMotionFailure) this.sim.lastMotionFailure = '失去全部有效支撑';
        this.sim.events.emit({ type: 'fall', point: this.sim.rig.centerOfMass });
      }
      return;
    }
    this.sim.phase = 'Climbing';
    this.airTime = 0;
    this.fallReported = false;
    this.state = this.slipping.size ? 'Unstable' : this.active ? 'DynamicExecuting'
      : length(this.velocity) > C.recoverSpeed ? 'Swinging' : 'Supported';
    if (this.state === 'Supported') { this.velocity = v(); this.angularVelocity = 0; }
  }

  private landingPoint(rig: Skeleton): Vec3 | undefined {
    const sim = this.sim;
    const pad = sim.wallPanels[0] ? routePad(sim.wallPanels[0]) : null;
    for (const p of [rig.limbs.leftFoot.end, rig.limbs.rightFoot.end, rig.pelvis]) {
      const height = pad && p.x >= pad.minX && p.x <= pad.maxX && p.z >= pad.minZ && p.z <= pad.maxZ ? pad.height : C.floor;
      if (p.y <= height + .018) return v(p.x, height, p.z);
    }
    if (rig.pelvis.y < .19 || Math.abs(rig.pelvis.x) > Math.max(Math.abs(sim.wall.bounds.minX), sim.wall.bounds.maxX) + 4) {
      return v(rig.pelvis.x, C.floor, rig.pelvis.z);
    }
  }

  private land(point: Vec3): void {
    const sim = this.sim;
    sim.events.emit({ type: 'land', point, intensity: length(this.velocity) });
    for (const id of LIMBS) this.hooks.detach(id);
    this.state = 'Landed';
    if (this.active) sim.lastReach = 'miss';
    this.active = null;
    this.velocity = v();
    this.angularVelocity = 0;
    this.limbVelocity = limbMap(() => v());
    sim.phase = 'Falling';
    sim.say('落地。', 'warn');
  }
}

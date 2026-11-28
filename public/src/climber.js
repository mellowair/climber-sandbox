import { LIMB_ACTION, StateMachine } from './actions.js';
import { ContactSystem } from './contacts.js';
import { HoldSystem } from './holds.js';
import { forwardLimb } from './ik.js';
import { add, clamp, distance, mix, pointMix, rad, rotate, smooth } from './math.js';
import { PhysicsSystem } from './physics.js';
import { PoseController } from './pose.js';
import { CHAINS, LIMBS, TUNING, WORLD } from './rig-config.js';
import { Skeleton } from './skeleton.js';

const GROUND_Y = WORLD.floor - 26;
const ready = {
  rest: { leftHand: [-23, 2], rightHand: [23, 2], leftFoot: [-8, 26], rightFoot: [8, 26] },
  wall: { leftHand: [-19, -16], rightHand: [19, -16], leftFoot: [-12, 27], rightFoot: [12, 27] },
  fall: { leftHand: [-27, -21], rightHand: [27, -21], leftFoot: [-11, 25], rightFoot: [11, 25] },
};
const targetFrom = (pose, [x, y]) => add(pose.position, rotate({ x, y }, pose.rotation));

export class ClimberController {
  constructor(wall) {
    this.wall = wall;
    this.holds = new HoldSystem(wall.holds);
    this.skeleton = new Skeleton();
    this.contacts = new ContactSystem();
    this.poses = new PoseController(this.skeleton);
    this.physics = new PhysicsSystem();
    this.state = new StateMachine();
    this.reset(false);
  }

  reset(showAction = true) {
    this.pose = structuredClone(this.wall.initialPose);
    const entries = LIMBS.map((id) => [id, this.holds.anchor(this.wall.initialHolds[id], id)]);
    this.initialContacts = Object.fromEntries(entries);
    if (entries.some(([, anchor]) => !anchor)) throw new Error('Missing starting hold anchors');
    const initialSlots = new Set(entries.map(([, anchor]) => `${anchor.holdId}/${anchor.slot}`));
    if (initialSlots.size < LIMBS.length || !this.poses.feasible(this.pose, entries.map(([id, anchor]) => [id, anchor.position]))) {
      throw new Error('The wall requires reachable, unshared starting anchors for all four limbs');
    }
    this.contacts.reset(this.initialContacts);
    this.physics.stop();
    this.state.enter('wall', 'LockOff');
    if (showAction) this.state.set('Reset', 0.55);
    this.stamina = 1;
    this.clock = 0;
    this.start = null;
    this.bindingFeedback = null;
    this.aims = {};
    this.tracked = {};
    this.sync(0, true);
    this.notify(showAction ? '已恢复四点起始姿态。' : '选择一个肢体，再点击岩点试试。');
  }

  notify(message, severity = 'info') { this.notice = { message, severity }; }
  reject(message) { this.notify(message, 'error'); return false; }

  ground() {
    this.pose = { position: { x: this.wall.initialPose.position.x, y: GROUND_Y }, rotation: 0 };
    this.contacts.reset();
    this.physics.stop();
    this.start = null;
    this.bindingFeedback = null;
    this.aims = {};
    this.state.enter('ground', 'Idle');
    this.sync(0, true);
    this.notify('按「起步上墙」体验四点起步。');
  }

  startClimb() {
    if (this.state.phase !== 'ground') return this.reject('起步上墙需要先进入地面待机。');
    this.aims = {};
    this.start = { from: this.pose, ends: this.targets, elapsed: 0 };
    this.state.enter('starting', 'StartClimb');
    this.notify('正在连接四个起始岩点。');
    return true;
  }

  inspectHold(id, holdId) {
    if (this.state.phase !== 'wall') return { ok: false, message: '先起步上墙。' };
    const anchor = this.holds.anchor(holdId, id);
    if (!anchor) return { ok: false, message: `${holdId} 不支持${CHAINS[id].label}接触。` };
    return this.inspectAnchor(id, anchor);
  }

  inspectAnchor(id, anchor, except = [id]) {
    if (this.contacts.occupied(anchor, except)) return { ok: false, message: `${anchor.holdId} 的锚点已被占用。` };
    if (!this.skeleton.limb(this.pose, id, anchor.position).reachable) {
      return { ok: false, message: `${CHAINS[id].label}无法触及${anchor.holdId ?? '目标'}，超出臂展、腿长或关节范围。` };
    }
    return { ok: true, anchor };
  }

  bindHold(id, holdId) {
    const result = this.inspectHold(id, holdId);
    if (!result.ok) return this.reject(result.message);
    return this.queueBindings([[id, result.anchor]], LIMB_ACTION[id]);
  }

  bindPoint(id, point) {
    if (this.state.phase !== 'wall') return this.reject('先起步上墙。');
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return this.reject('世界坐标无效。');
    const anchor = { holdId: null, slot: null, position: { ...point } };
    const result = this.inspectAnchor(id, anchor);
    if (!result.ok) return this.reject(result.message);
    return this.queueBindings([[id, anchor]], LIMB_ACTION[id]);
  }

  inspectMatch(holdId) {
    if (this.state.phase !== 'wall') return { ok: false, message: '先起步上墙。' };
    const hold = this.holds.byId.get(holdId);
    if (!hold?.allowHands || !hold.allowMatch) return { ok: false, message: `${holdId} 不支持双手合点。` };
    const hands = ['leftHand', 'rightHand'];
    const entries = hands.map((id) => [id, this.holds.anchor(holdId, id)]);
    if (entries.some(([, anchor]) => !anchor) || distance(entries[0][1].position, entries[1][1].position) < 1e-6) {
      return { ok: false, message: `${holdId} 需要两个独立的手部锚点。` };
    }
    for (const [id, anchor] of entries) {
      const result = this.inspectAnchor(id, anchor, hands);
      if (!result.ok) return result;
    }
    return { ok: true, entries };
  }

  match(holdId) {
    const result = this.inspectMatch(holdId);
    if (!result.ok) return this.reject(result.message);
    return this.queueBindings(result.entries, 'Match');
  }

  queueBindings(entries, action) {
    const alreadyThere = (id, anchor) => {
      const active = this.contacts.bound[id] ?? this.contacts.pending[id]?.anchor;
      return active && active.holdId === anchor.holdId && active.slot === anchor.slot && distance(active.position, anchor.position) < 1e-6;
    };
    const moving = entries.filter(([id, anchor]) => !alreadyThere(id, anchor));
    if (!moving.length) {
      this.notify('已经选择了这个锚点。');
      return true;
    }
    const releasing = moving.filter(([id]) => this.contacts.bound[id]).length;
    if (this.contacts.count <= releasing) return this.reject('换点期间需要至少保留一个支撑。');
    this.physics.stop();
    for (const [id, anchor] of moving) {
      delete this.aims[id];
      this.contacts.queue(id, anchor, this.solved.limbs[id].end);
    }
    this.state.set(action, TUNING.attachSeconds);
    const [id, anchor] = entries[0];
    const who = action === 'Match' ? '双手' : CHAINS[id].label;
    const destination = anchor.holdId ?? '指定坐标';
    this.notify(`${who}移向 ${destination}${action === 'Match' ? ' 的独立锚点' : ''}。`);
    this.bindingFeedback = { progress: this.notice, completion: `${who}已绑定 ${destination}。` };
    return true;
  }

  release(id) {
    if (this.state.phase !== 'wall') return this.reject('当前未在岩墙上。');
    if (!this.contacts.bound[id] && !this.contacts.pending[id]) return this.reject(`${CHAINS[id].label}已经自由。`);
    this.contacts.release(id);
    delete this.aims[id];
    if (!this.contacts.count) return this.drop();
    if (this.contacts.handCount > 0) {
      const sign = CHAINS[id].side === 'left' ? 1 : -1;
      this.physics.beginSettle(this.pose.position, Object.values(this.contacts.bound), sign * 8);
    }
    this.state.set(this.contacts.handCount === this.contacts.count ? 'Hang' : LIMB_ACTION[id], 0.45);
    this.notify(`${CHAINS[id].label}已松开，保留 ${this.contacts.count} 个支撑。`);
    return true;
  }

  drop() {
    if (this.state.phase !== 'wall') return this.reject('当前未在岩墙上。');
    this.contacts.reset();
    this.bindingFeedback = null;
    this.physics.settle = null;
    this.aims = {};
    this.state.enter('falling', 'Fall');
    this.notify('全部支撑已释放，人物正在掉落。');
    return true;
  }

  aim(id, point) {
    if (this.state.phase !== 'wall') return this.reject('先起步上墙。');
    if (this.contacts.bound[id] || this.contacts.pending[id]) return this.reject(`请先松开${CHAINS[id].label}，再自由拖动。`);
    this.aims[id] = point;
    this.state.set(LIMB_ACTION[id], 0.55);
    const reachable = this.skeleton.limb(this.pose, id, point).reachable;
    this.notify(reachable ? `${CHAINS[id].label}正在跟随目标。` : `${CHAINS[id].label}超出可触及范围，骨骼保持原长。`, reachable ? 'info' : 'error');
    return reachable;
  }

  move(position) { return this.movePose({ ...this.pose, position }, 'WeightShift'); }
  lean(degrees) { return this.movePose({ ...this.pose, rotation: rad(degrees) }, 'BodyLean'); }

  lockOff() {
    const x = this.pose.position.x;
    return this.movePose({ ...this.pose, position: { x, y: this.pose.position.y - 2 }, rotation: rad(6) }, 'LockOff');
  }

  movePose(requested, action) {
    if (this.state.phase !== 'wall') return this.reject('先起步上墙。');
    this.physics.stop();
    const result = this.poses.restrict(this.pose, requested, this.contacts.constraints);
    this.pose = result.pose;
    this.sync(0);
    this.state.set(action, 0.58);
    if (result.limited) return this.reject('超出可行姿态范围，已限制动作并保留支撑。');
    this.notify(action === 'BodyLean' ? '倾角已更新，岩点锚点保持固定。' : '姿态已更新，岩点锚点保持固定。');
    return true;
  }

  sync(dt, snap = false, override = null) {
    const final = {};
    const smoothed = {};
    const phase = this.state.phase;
    const style = phase === 'ground' ? 'rest' : phase === 'falling' ? 'fall' : 'wall';
    const limit = dt * TUNING.reachSpeed;
    let attached = false;
    for (const id of LIMBS) {
      const bound = this.contacts.bound[id];
      const pending = this.contacts.pending[id];
      const fallback = targetFrom(this.pose, ready[style][id]);
      if (phase === 'ground' && CHAINS[id].kind === 'hand') fallback.y += Math.sin(this.clock * 3) * 1.3;
      const goal = bound?.position ?? pending?.anchor.position ?? this.aims[id] ?? override?.[id] ?? fallback;
      const flight = pending ? smooth(clamp(pending.elapsed / TUNING.attachSeconds, 0, 1)) : 1;
      const interim = pending && flight < 1 ? pointMix(pending.from, goal, flight) : goal;
      const ik = this.skeleton.limb(this.pose, id, interim);
      const previous = this.tracked[id];
      const approach = (from, to) => from + clamp(to - from, -limit, limit);
      const solution = !bound && previous && !snap ? forwardLimb(ik.origin, ik.parentAngle, CHAINS[id],
        approach(previous.baseOffset, ik.baseOffset), approach(previous.flex, ik.flex), interim, ik.tipAngle) : ik;
      if (pending && flight === 1 && solution.error < 1e-7) {
        this.contacts.complete(id);
        attached = true;
      }
      final[id] = goal;
      smoothed[id] = solution;
    }
    this.tracked = smoothed;
    this.targets = final;
    const headAngle = phase === 'ground' ? Math.sin(this.clock * 2.2) * 0.06 : -this.pose.rotation * 0.18;
    this.solved = this.skeleton.solve(this.pose, final, headAngle, this.tracked);
    this.centerOfMass = this.solved.centerOfMass;
    this.stability = this.physics.stability(this.centerOfMass, Object.values(this.contacts.bound));
    if (attached && Object.keys(this.contacts.pending).length === 0) {
      if (this.notice === this.bindingFeedback?.progress) this.notify(this.bindingFeedback.completion);
      this.bindingFeedback = null;
    }
  }

  step(dt) {
    dt = clamp(dt, 0, 1 / 30);
    if (dt === 0) return;
    this.clock += dt;
    let override = null;
    if (this.state.phase === 'starting') {
      const start = this.start;
      start.elapsed += dt;
      const progress = clamp(start.elapsed / TUNING.startSeconds, 0, 1);
      const t = smooth(progress);
      this.pose = { ...this.wall.initialPose, position: pointMix(start.from.position, this.wall.initialPose.position, t),
        rotation: mix(start.from.rotation, this.wall.initialPose.rotation, t) };
      override = Object.fromEntries(LIMBS.map((id) => [id, pointMix(start.ends[id], this.initialContacts[id].position, t)]));
      if (progress === 1) {
        this.start = null;
        this.contacts.reset(this.initialContacts);
        this.state.enter('wall', 'LockOff');
        this.notify('起步完成，四肢已各自绑定。');
      }
    } else if (this.state.phase === 'falling') {
      const result = this.physics.stepFall(this.pose, dt, GROUND_Y);
      this.pose = result.pose;
      if (result.landed) {
        this.pose.rotation = 0;
        this.physics.stop();
        this.state.enter('ground', 'Idle');
        this.notify('已落地。可以起步上墙或重置。');
      }
    } else if (this.state.phase === 'wall') {
      this.pose = this.physics.stepAttached(this.pose, dt, (from, to) => this.poses.restrict(from, to, this.contacts.constraints));
    }
    for (const pending of Object.values(this.contacts.pending)) pending.elapsed += dt;
    this.sync(dt, false, override);
    this.state.step(dt, this.contacts);
  }

  limbStatus(id) {
    const target = this.targets[id];
    const limb = this.solved.limbs[id];
    const contact = this.contacts.bound[id];
    const pending = this.contacts.pending[id];
    return { target, actual: limb.end, contact, pending, reachable: this.skeleton.limb(this.pose, id, target).reachable,
      error: distance(target, limb.end), angles: [limb.baseJoint, limb.flex, limb.tipAngle] };
  }
}

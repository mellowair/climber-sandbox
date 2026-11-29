import { CLIMB_INPUT, MOVE } from './config.ts';
import { clamp01, mix, unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import type { Limb, PlayerIntent, WorldTarget } from './model.ts';
import { chainFor } from './rig.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { Preview, Simulation } from './simulation.ts';
import { CHARGE_ACTIONS } from './climb-motion.ts';

type Source = string | number;
type Press = { limb: Limb; source: Source; since: number };
type Gesture = { limb: Limb; direction: Vec2; seconds: number; target?: WorldTarget };

function intentFor(sim: Simulation, { limb, direction, seconds, target }: Gesture, dynamic: boolean): PlayerIntent {
  const chain = chainFor(sim.body, sim.abilities, sim.pose, limb);
  const fullTravel = MOVE.normalTravel * chain.lengths.reduce((sum, n) => sum + n, 0);
  const { tapSeconds, tapMinTravel, tapMaxTravel, chargeSeconds } = CLIMB_INPUT;
  const charge = clamp01(seconds / chargeSeconds);
  if (dynamic) return { limb, direction, force: mix(.17, 1, charge), adjust: false, charge, dynamic, target };
  const precisionTime = sim.geometryOnly ? chargeSeconds * CHARGE_ACTIONS.precision : tapSeconds;
  if (seconds <= precisionTime) {
    const travel = mix(tapMinTravel, tapMaxTravel, clamp01(seconds / tapSeconds));
    const origin = sim.rig.limbs[limb].end;
    const target = v(origin.x + direction.x * travel, origin.y + direction.y * travel, origin.z);
    const adjust = sim.findContact(limb, target, true) !== null;
    return { limb, direction, force: clamp01(travel / (adjust ? MOVE.adjustmentTravel : fullTravel)), adjust, charge };
  }
  const ramp = clamp01((seconds - tapSeconds) / Math.max(0.001, chargeSeconds - tapSeconds));
  return { limb, direction, force: mix(clamp01(tapMaxTravel / fullTravel), 1, ramp), adjust: false, charge };
}

export class LimbGestures {
  selected: Limb = 'rightHand';
  active: Press | null = null;
  private queued: { gesture: Gesture; expiresAt: number } | null = null;
  private readonly dynamic: boolean;

  constructor(dynamic = false) { this.dynamic = dynamic; }

  select(limb: Limb): void {
    this.selected = limb;
    if (this.active) this.active = { ...this.active, limb };
  }

  get pendingLimb(): Limb | null { return this.queued?.gesture.limb ?? null; }

  begin(limb: Limb, source: Source, now: number): boolean {
    if (this.active) return false;
    this.selected = limb;
    this.active = { limb, source, since: now };
    return true;
  }

  progress(now: number): number {
    return this.active ? clamp01(this.seconds(now) / CLIMB_INPUT.chargeSeconds) : 0;
  }

  preview(sim: Simulation, direction: Vec2, now: number, lock?: WorldTarget): Preview | null {
    if (!this.active) return null;
    const target = this.gesture(this.active.limb, direction, this.seconds(now), lock);
    return sim.preview(intentFor(sim, target, this.dynamic), true, true);
  }

  finish(sim: Simulation, source: Source, direction: Vec2, now: number, lock?: WorldTarget): boolean {
    if (this.active?.source !== source) return false;
    const gesture = this.gesture(this.active.limb, direction, this.seconds(now), lock);
    this.active = null;
    this.queued = null;
    if (sim.phase !== 'Climbing' || sim.paused) return false;
    if (!sim.motion) return this.execute(sim, gesture);
    this.queued = { gesture, expiresAt: sim.time + CLIMB_INPUT.bufferSeconds };
    sim.say(`${LIMB_LABELS[gesture.limb]}已缓冲，当前动作结束后接续。`);
    return true;
  }

  cancel(source?: Source): void {
    if (source === undefined || this.active?.source === source) this.active = null;
  }

  clear(): void { this.cancel(); this.queued = null; }

  step(sim: Simulation): void {
    if (sim.phase !== 'Climbing') { this.clear(); return; }
    const next = this.queued;
    if (!next || sim.paused) return;
    if (sim.time > next.expiresAt) {
      this.queued = null;
      sim.say('缓冲动作已过期，可以再次按下肢体按钮。');
    } else if (!sim.motion) {
      this.queued = null;
      this.execute(sim, next.gesture);
    }
  }

  private seconds(now: number): number {
    return Math.max(0, (now - this.active!.since) / 1000);
  }

  private gesture(limb: Limb, direction: Vec2, seconds: number, target?: WorldTarget): Gesture {
    return { limb, direction: unit(v(direction.x, direction.y), v()), seconds, target };
  }

  private execute(sim: Simulation, gesture: Gesture): boolean {
    return sim.execute(intentFor(sim, gesture, this.dynamic), CLIMB_INPUT.transitionSeconds);
  }
}

import { CLIMB_INPUT } from './config.ts';
import { clamp, clamp01, length, mix, unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import { isFoot } from './manual-posture.ts';
import type { Limb, PlayerIntent, WorldTarget } from './model.ts';
import type { ContactAlignment } from './simulation.ts';
import type { Preview, Simulation } from './simulation.ts';
import { LIMB_LABELS } from './simulation.ts';

export type ActionMode = 'DirectMove' | 'ChargedStaticMove' | 'DynamicMove';
export type InputSource = string | number;
type Press = { limb: Limb; source: InputSource; since: number; ready: boolean; consumed?: boolean };

export function dynoSwipe(start: Vec2, end: Vec2, viewport: number, heldMs: number) {
  const { holdMs, minSwipe, maxSwipe, viewportScale, minUpwardRatio } = CLIMB_INPUT.dyno;
  const threshold = clamp(viewport * viewportScale, minSwipe, maxSwipe);
  const rise = start.y - end.y, drift = end.x - start.x;
  const valid = [rise, drift, threshold, heldMs].every(Number.isFinite) && heldMs >= holdMs && rise >= threshold
    && rise >= Math.hypot(rise, drift) * minUpwardRatio;
  return { kind: 'swipe' as const, heldMs, rise, drift, threshold, valid };
}


export class PlayControls {
  selected: Limb = 'rightHand';
  waitNeutral = false;
  poseMode = false;
  lastSwap: { from: Limb; to: Limb; time: number; waited: boolean } | null = null;
  lastGesture: ReturnType<typeof dynoSwipe> | null = null;
  press: Press | null = null;
  private direct: Limb | null = null;
  private magnitude = 0;
  private queued: { intent: PlayerIntent; expiry: number } | null = null;
  private readonly sim: Simulation;
  private readonly changed: () => void;

  constructor(sim: Simulation, changed: () => void = () => {}) {
    this.sim = sim;
    this.changed = changed;
    sim.events.subscribe((event) => {
      if ((event.type !== 'HandSwap' && event.type !== 'FootSwap') || !event.otherLimb || !event.limb) return;
      this.press = null;
      this.queued = null;
      this.direct = null;
      this.sim.setCharge(null);
      this.selected = event.otherLimb;
      if (isHand(this.selected)) this.poseMode = false;
      this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
      this.lastSwap = { from: event.limb, to: event.otherLimb, time: sim.time, waited: this.waitNeutral };
      this.changed();
    });
  }

  togglePose(): boolean {
    if (!isFoot(this.selected) || this.press || this.queued || this.sim.actionBusy || !this.sim.canOperate) return false;
    this.stopDirect(false);
    this.sim.cancelDirectDock();
    this.sim.aimManualPosture(null);
    this.poseMode = !this.poseMode;
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    this.changed();
    return true;
  }

  get pendingLimb(): Limb | null { return this.queued?.intent.limb ?? null; }
  get activeLimb(): Limb | null { return this.press?.limb ?? this.sim.staticLimb ?? this.sim.actionLimb; }

  mode(now: number): ActionMode {
    return this.isCharging(now) ? 'ChargedStaticMove'
      : this.sim.moveMode === 'DynamicMove' ? 'DynamicMove'
      : this.sim.moveMode === 'ChargedStaticMove' ? 'ChargedStaticMove' : 'DirectMove';
  }

  isCharging(now: number): boolean {
    return !!this.press && !this.press.consumed && now - this.press.since >= CLIMB_INPUT.tapSeconds * 1000;
  }

  progress(now: number): number {
    return this.isCharging(now) ? clamp01((now - this.press!.since) / (CLIMB_INPUT.chargeSeconds * 1000)) : 0;
  }

  dynamicReady(now: number): boolean {
    return !!this.press && !this.press.consumed && isHand(this.press.limb) && now - this.press.since >= CLIMB_INPUT.dyno.holdMs;
  }

  setMagnitude(magnitude: number): void {
    this.magnitude = Number.isFinite(magnitude) ? clamp01(magnitude) : 0;
    if (this.magnitude <= CLIMB_INPUT.neutral) {
      this.waitNeutral = false;
      for (const limb of LIMBS) this.sim.blocksPerfectMovement(limb, 0);
    }
  }

  select(limb: Limb): void {
    if (this.selected === limb) return;
    this.sim.aimManualPosture(null);
    this.stopDirect(false);
    this.selected = limb;
    if (isHand(limb)) this.poseMode = false;
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    this.changed();
  }

  begin(limb: Limb, source: InputSource, now: number): boolean {
    if (!this.sim.canOperate || this.sim.paused || this.press) return false;
    this.stopDirect(false);
    this.sim.aimManualPosture(null);
    this.press = { limb, source, since: now, ready: false };
    this.lastGesture = null;
    this.changed();
    return true;
  }

  finish(source: InputSource, released: boolean, now: number, direction: Vec2, target?: WorldTarget): void {
    const press = this.press;
    if (press?.source !== source) return;
    const long = this.isCharging(now);
    const intent = long && released ? this.intent(press, now, direction, target) : null;
    this.press = null;
    this.sim.setCharge(null);
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    if (released && !press.consumed) {
      this.select(press.limb);
      if (intent) {
        this.poseMode = false;
        this.submit(intent);
      }
    } else if (!released && !press.consumed) this.sim.cancelPostureAction();
    this.changed();
  }

  swipe(source: InputSource, now: number, start: Vec2, end: Vec2, viewport: number, direction: Vec2, target?: WorldTarget): boolean {
    if (!this.press || this.press.source !== source || this.press.consumed || !isHand(this.press.limb)) return false;
    const { valid, ...trigger } = this.lastGesture = dynoSwipe(start, end, viewport, now - this.press.since);
    return valid && this.launch(source, now, direction, target, trigger);
  }

  launch(source: InputSource, now: number, direction: Vec2, target?: WorldTarget, trigger?: PlayerIntent['trigger']): boolean {
    const press = this.press;
    if (!press || press.source !== source || !this.dynamicReady(now) || this.sim.paused || !this.sim.canOperate) return false;
    const intent = this.intent(press, now, direction, target, trigger ?? { kind: 'keyboard', heldMs: now - press.since });
    press.consumed = true;
    this.sim.setCharge(null);
    this.poseMode = false;
    this.select(press.limb);
    this.submit(intent);
    this.changed();
    return true;
  }

  preview(now: number, aim: Vec2, target?: WorldTarget): Preview | null {
    return this.press && this.isCharging(now) ? this.sim.preview(this.intent(this.press, now, aim, target), false, true) : this.sim.staticPreview();
  }

  prepare(now: number, direction: Vec2, aim: Vec2, projectDirection?: ContactAlignment, screen: Vec2 = direction): void {
    if (this.direct && this.sim.directOwner !== this.direct) this.direct = null;
    this.sim.dynamic?.aimAir(null);
    const press = this.press?.consumed ? null : this.press;
    const blocked = !press && !this.queued && this.sim.blocksPerfectMovement(this.selected, this.magnitude);
    if (!press && !this.queued && !this.waitNeutral && this.poseMode && isFoot(this.selected)
      && !blocked && this.magnitude > CLIMB_INPUT.neutral && this.sim.phase === 'Climbing'
      && this.sim.bodyState !== 'Airborne' && this.sim.bodyState !== 'Falling') {
      this.sim.aimManualPosture({ subject: this.selected, screen, wall: direction });
      return;
    }
    this.sim.aimManualPosture(null);
    if (press || this.queued) {
      if (press && this.isCharging(now)) {
        if (this.poseMode) {
          this.poseMode = false;
          this.changed();
        }
        const world = this.sim.inputPanel(press.limb)?.vector(v(aim.x, aim.y)) ?? v(aim.x, aim.y);
        const ready = this.dynamicReady(now);
        if (ready && !press.ready) {
          press.ready = true;
          this.sim.events.emit({ type: 'dynamic-ready', limb: press.limb, point: this.sim.rig.limbs[press.limb].end });
        }
        this.sim.setCharge({ limb: press.limb, direction: world, amount: this.progress(now),
          mode: isHand(press.limb) ? 'SupportedPowerMove' : 'ChargedStaticMove' });
      }
      return;
    }
    if (blocked) { this.stopDirect(false); return; }
    if (this.waitNeutral) return;
    if (this.sim.bodyState === 'Airborne' || this.sim.bodyState === 'Falling') {
      this.stopDirect(false);
      if (this.magnitude > CLIMB_INPUT.neutral) this.sim.dynamic?.aimAir(this.selected, direction);
      return;
    }
    if (this.sim.phase !== 'Climbing') {
      this.stopDirect(false);
      return;
    }
    if (this.magnitude <= CLIMB_INPUT.neutral) {
      this.stopDirect(true);
      return;
    }
    if (!this.direct && this.sim.beginDirect(this.selected)) this.direct = this.selected;
    if (this.direct) this.sim.aimStatic(direction, projectDirection);
  }

  next(): void {
    const queued = this.queued;
    if (!queued || this.sim.paused) return;
    if (!this.sim.canOperate || this.sim.time > queued.expiry) { this.queued = null; this.sim.cancelPostureAction(); }
    else if (!this.sim.actionBusy && !this.sim.staticLimb) {
      this.queued = null;
      this.sim.execute(queued.intent, CLIMB_INPUT.transitionSeconds);
    }
  }

  stopDirect(confirm: boolean): void {
    if (this.direct) {
      this.direct = null;
      this.sim.endStatic(confirm);
    }
  }

  clear(): void {
    this.stopDirect(false);
    this.sim.cancelDirectDock();
    this.sim.aimManualPosture(null);
    this.sim.dynamic?.aimAir(null);
    this.press = this.queued = null;
    this.waitNeutral = false;
    this.magnitude = 0;
    this.sim.setCharge(null);
    this.sim.cancelPostureAction();
  }

  reset(): void {
    this.clear();
    this.selected = 'rightHand';
    this.poseMode = false;
    this.lastSwap = null;
    this.changed();
  }

  private intent(press: Press, now: number, direction: Vec2, target?: WorldTarget, trigger?: PlayerIntent['trigger']): PlayerIntent {
    const charge = clamp01((now - press.since) / (CLIMB_INPUT.chargeSeconds * 1000));
    const dynamic = !!trigger;
    const aim = v(direction.x, direction.y);
    return { limb: press.limb, direction: length(aim) ? unit(aim) : v(), force: mix(dynamic ? .17 : .20, 1, charge),
      charge, adjust: false, dynamic, mode: dynamic ? 'DynamicMove' : isHand(press.limb) ? 'SupportedPowerMove' : 'ChargedStaticMove', target, trigger };
  }

  private submit(intent: PlayerIntent): void {
    this.queued = null;
    if (!this.sim.canOperate || this.sim.paused) return;
    if (!this.sim.actionBusy && !this.sim.staticLimb) this.sim.execute(intent, CLIMB_INPUT.transitionSeconds);
    else {
      this.queued = { intent, expiry: this.sim.time + CLIMB_INPUT.bufferSeconds };
      this.sim.say(`${LIMB_LABELS[intent.limb]}已缓冲，当前动作结束后接续。`);
    }
  }
}

import { CLIMB_INPUT } from './config.ts';
import { clamp01, length, mix, unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import { isHand } from './model.ts';
import type { Limb, PlayerIntent, WorldTarget } from './model.ts';
import type { ContactAlignment } from './simulation.ts';
import type { Preview, Simulation } from './simulation.ts';
import { LIMB_LABELS } from './simulation.ts';

export type ActionMode = 'DirectMove' | 'ChargedStaticMove' | 'DynamicMove';
export type InputSource = string | number;
type Press = { limb: Limb; source: InputSource; since: number; ready: boolean };


export class PlayControls {
  selected: Limb = 'rightHand';
  waitNeutral = false;
  poseMode = false;
  poseSubject: 'limb' | 'body' = 'limb';
  lastSwap: { from: Limb; to: Limb; time: number; waited: boolean } | null = null;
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
      this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
      this.lastSwap = { from: event.limb, to: event.otherLimb, time: sim.time, waited: this.waitNeutral };
      this.changed();
    });
  }

  get postureSubject() { return this.poseSubject === 'body' ? 'body' : this.selected; }

  togglePose(): boolean {
    if (this.press || this.queued || this.sim.actionBusy || !this.sim.canOperate) return false;
    this.stopDirect(false);
    this.sim.cancelDirectDock();
    this.sim.aimManualPosture(null);
    this.poseMode = !this.poseMode;
    if (this.poseMode) this.poseSubject = 'limb';
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    this.changed();
    return true;
  }

  togglePostureSubject(): void {
    if (!this.poseMode || this.press) return;
    this.sim.aimManualPosture(null);
    this.poseSubject = this.poseSubject === 'body' ? 'limb' : 'body';
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    this.changed();
  }

  get pendingLimb(): Limb | null { return this.queued?.intent.limb ?? null; }
  get activeLimb(): Limb | null { return this.press?.limb ?? this.sim.staticLimb ?? this.sim.actionLimb; }

  mode(now: number): ActionMode {
    return this.isCharging(now) && this.press ? this.dynamicReady(now) ? 'DynamicMove' : 'ChargedStaticMove'
      : this.sim.moveMode === 'DynamicMove' ? 'DynamicMove'
      : this.sim.moveMode === 'ChargedStaticMove' ? 'ChargedStaticMove' : 'DirectMove';
  }

  isCharging(now: number): boolean {
    return !!this.press && now - this.press.since >= CLIMB_INPUT.tapSeconds * 1000;
  }

  progress(now: number): number {
    return this.isCharging(now) ? clamp01((now - this.press!.since) / (CLIMB_INPUT.chargeSeconds * 1000)) : 0;
  }

  dynamicReady(now: number): boolean { return !!this.press && isHand(this.press.limb) && this.progress(now) >= 1; }

  setMagnitude(magnitude: number): void {
    this.magnitude = Number.isFinite(magnitude) ? clamp01(magnitude) : 0;
    if (this.magnitude <= CLIMB_INPUT.neutral) this.waitNeutral = false;
  }

  select(limb: Limb): void {
    if (this.selected === limb && (!this.poseMode || this.poseSubject === 'limb')) return;
    if (this.poseMode) this.poseSubject = 'limb';
    this.sim.aimManualPosture(null);
    this.stopDirect(false);
    this.selected = limb;
    this.waitNeutral = this.magnitude > CLIMB_INPUT.neutral;
    this.changed();
  }

  begin(limb: Limb, source: InputSource, now: number): boolean {
    if (!this.sim.canOperate || this.sim.paused || this.press) return false;
    this.stopDirect(false);
    this.sim.aimManualPosture(null);
    this.press = { limb, source, since: now, ready: false };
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
    if (released) {
      this.select(press.limb);
      if (intent) {
        this.poseMode = false;
        this.submit(intent);
      }
    }
    this.changed();
  }

  preview(now: number, aim: Vec2, target?: WorldTarget): Preview | null {
    return this.press && this.isCharging(now) ? this.sim.preview(this.intent(this.press, now, aim, target), false, true) : this.sim.staticPreview();
  }

  prepare(now: number, direction: Vec2, aim: Vec2, projectDirection?: ContactAlignment, screen: Vec2 = direction): void {
    this.sim.aimManualPosture(null);
    const press = this.press;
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
          mode: ready ? 'DynamicMove' : isHand(press.limb) ? 'SupportedPowerMove' : 'ChargedStaticMove' });
      }
      return;
    }
    if (this.waitNeutral) return;
    if (this.sim.phase !== 'Climbing' || this.sim.bodyState === 'Airborne') {
      this.stopDirect(false);
      return;
    }
    if (this.magnitude <= CLIMB_INPUT.neutral) {
      this.stopDirect(true);
      return;
    }
    if (this.poseMode) {
      this.sim.aimManualPosture({ subject: this.postureSubject, screen, wall: direction });
      return;
    }
    if (!this.direct && this.sim.beginDirect(this.selected)) this.direct = this.selected;
    if (this.direct) this.sim.aimStatic(direction, projectDirection);
  }

  next(): void {
    const queued = this.queued;
    if (!queued || this.sim.paused) return;
    if (!this.sim.canOperate || this.sim.time > queued.expiry) this.queued = null;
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
    this.press = this.queued = null;
    this.waitNeutral = false;
    this.magnitude = 0;
    this.sim.setCharge(null);
  }

  reset(): void {
    this.clear();
    this.selected = 'rightHand';
    this.poseMode = false;
    this.poseSubject = 'limb';
    this.lastSwap = null;
    this.changed();
  }

  private intent(press: Press, now: number, direction: Vec2, target?: WorldTarget): PlayerIntent {
    const charge = clamp01((now - press.since) / (CLIMB_INPUT.chargeSeconds * 1000));
    const dynamic = isHand(press.limb) && charge >= 1;
    const aim = v(direction.x, direction.y);
    return { limb: press.limb, direction: length(aim) ? unit(aim) : v(), force: mix(dynamic ? .17 : .20, 1, charge),
      charge, adjust: false, dynamic, mode: dynamic ? 'DynamicMove' : isHand(press.limb) ? 'SupportedPowerMove' : 'ChargedStaticMove', target };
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

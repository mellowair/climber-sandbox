import { ENERGY, POSE_STAGE } from './config.ts';
import { distance } from './math.ts';
import { LIMBS, limbMap } from './model.ts';
import { routeRules } from './route-data.ts';
import type { AuthoredRoute } from './route-data.ts';
import { AttemptRecord } from './route-results.ts';
import type { RouteHistory, RouteResult } from './route-results.ts';
import type { Simulation } from './simulation.ts';

export type GameplayState = 'RouteSelection' | 'RoutePreview' | 'Ready' | 'Climbing' | 'Falling'
  | 'Completed' | 'Failed' | 'Result' | 'Retry';

type Fall = { elapsed: number; reason: string };
const presentationSeconds = { Completed: .72, Failed: .28 };

export class RouteGameplay {
  state: GameplayState = 'RouteSelection';
  result: RouteResult | null = null;
  private attempt: AttemptRecord | null = null;
  private falling: Fall | null = null;
  private presentation = 0;
  spawnVersion = 0;
  readonly sim: Simulation;
  readonly route: AuthoredRoute;
  private readonly history: RouteHistory;

  constructor(sim: Simulation, route: AuthoredRoute, history: RouteHistory) {
    this.sim = sim;
    this.route = route;
    this.history = history;
    sim.events.subscribe(({ type, intensity }) => {
      if (type === 'burst' && (intensity ?? 0) > ENERGY.action.motionThreshold) this.attempt?.dyno();
      if (type === 'fall') this.attempt?.fall();
    });
  }

  get canInput() { return this.state === 'Climbing'; }
  get elapsed() { return this.result?.elapsedTime ?? this.falling?.elapsed ?? (this.attempt ? this.sim.time : 0); }
  get progress() { return this.result?.highestProgress ?? this.attempt?.highestProgress ?? 0; }

  select(): boolean {
    if (this.route.status !== 'available' || !['RouteSelection', 'Result'].includes(this.state)) return false;
    this.result = null;
    this.state = 'RoutePreview';
    return true;
  }

  preview(): boolean {
    if (this.state !== 'Climbing') return false;
    this.sim.ceaseRouteInput();
    this.state = 'RoutePreview';
    return true;
  }

  toSelection(): void {
    if (this.attempt) this.record('Failed', '主动结束挑战');
    this.result = null;
    this.state = 'RouteSelection';
  }

  start(): boolean {
    if (this.state !== 'RoutePreview') return false;
    this.result = null;
    this.state = this.attempt ? 'Climbing' : 'Ready';
    return true;
  }

  retry(): boolean {
    if (this.state !== 'Result' && this.state !== 'Climbing') return false;
    if (this.attempt) this.record('Failed', '主动重新挑战');
    this.result = null;
    this.state = 'Retry';
    return true;
  }

  resetPreview(): void {
    this.attempt = null;
    this.falling = null;
    this.result = null;
    this.state = 'RoutePreview';
  }

  step(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    switch (this.state) {
      case 'Retry': this.state = 'Ready'; return;
      case 'Ready': this.prepare(); return;
      case 'Climbing':
      case 'Falling': this.advanceClimb(seconds); return;
      case 'Completed':
      case 'Failed':
        this.presentation += seconds;
        if (this.presentation >= presentationSeconds[this.state]) {
          this.state = this.state === 'Failed' && !this.sim.session.expired ? 'Retry' : 'Result';
        }
    }
  }

  private prepare(): void {
    this.falling = null;
    this.presentation = 0;
    try {
      if (!this.sim.resetAttempt() || !this.sim.checkCurrentPose().feasible || !this.sim.beginAttempt()) {
        this.state = 'RoutePreview';
        return;
      }
    } catch {
      this.sim.say('无法建立有效起始姿态。请检查线路配置。', 'warn');
      this.state = 'RoutePreview';
      return;
    }
    this.attempt = new AttemptRecord(this.route.id, this.history.begin(this.route.id), this.route.progress);
    this.result = null;
    this.spawnVersion++;
    this.observe();
    this.sim.paused = false;
    this.state = 'Climbing';
  }

  private observe(): void {
    const sim = this.sim;
    this.attempt?.observe(LIMBS.flatMap((limb) => {
      const { contact, phase } = sim.limbs[limb];
      const chain = sim.rig.limbs[limb];
      return contact && !contact.auxiliary && phase === 'Attached' && contact.quality > 0 && chain.valid
        && distance(contact.point, chain.end) <= POSE_STAGE.contactTolerance ? [{ limb, holdId: contact.hold.id }] : [];
    }));
  }

  private advanceClimb(seconds: number): void {
    const { sim } = this;
    if (sim.paused) return;
    sim.step(seconds);
    if (this.state === 'Climbing') {
      this.observe();
      if (sim.completed) { this.record('Completed'); return; }
      const limit = routeRules(sim.wall).timeLimitSeconds;
      if (limit !== null && sim.time + 1e-9 >= limit) {
        sim.forceRouteFall('达到线路时间上限');
        this.enterFall('达到线路时间上限');
      } else {
        const recovering = sim.dynamic?.busy || sim.dynamic?.matchStatus.pending || sim.dynamic?.matchStatus.available;
        if (sim.bodyState === 'Landed' || sim.phase === 'Ground' || sim.phase === 'Falling' && !recovering) {
          this.enterFall(sim.lastMotionFailure || '失去全部有效支撑');
        }
      }
    }
    if (this.state === 'Falling' && sim.phase === 'Ground') {
      sim.ceaseRouteInput();
      this.record('Failed', sim.lastMotionFailure || this.falling?.reason);
    }
  }

  private enterFall(reason: string): void {
    this.falling = { elapsed: this.sim.time, reason };
    this.sim.ceaseRouteInput();
    this.state = 'Falling';
  }

  private record(outcome: 'Completed' | 'Failed', reason?: string): void {
    if (!this.attempt) return;
    this.sim.ceaseRouteInput();
    this.result = this.attempt.finish({ result: outcome,
      elapsed: this.falling?.elapsed ?? this.sim.completedTime ?? this.sim.time,
      remainingEnergy: limbMap((id) => this.sim.limbs[id].stamina),
      energyConsumed: this.sim.energyConsumed, failureReason: reason });
    this.history.record(this.result);
    this.attempt = null;
    this.falling = null;
    this.presentation = 0;
    this.state = outcome;
  }
}

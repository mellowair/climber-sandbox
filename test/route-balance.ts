import { panelContact, wallPoint } from '../src/holds.ts';
import { length, scale, sub, unit, v } from '../src/math.ts';
import type { Vec2 } from '../src/math.ts';
import type { AuthoredRoute, Limb } from '../src/model.ts';
import { FOLDED_ROUTE, PRIMER_ROUTE } from '../src/route-data.ts';
import { RouteGameplay } from '../src/route-gameplay.ts';
import { RouteHistory } from '../src/route-results.ts';
import { Simulation } from '../src/simulation.ts';

const dt = 1 / 30;
const hands = ['leftHand', 'rightHand'] as const;
type Move = { limb: Limb; hold: string; spot?: Vec2; charge?: number; dyno?: 'edge' | 'match'; direct?: boolean };
const introMoves: Move[] = [
  { limb: 'rightHand', hold: 'B08', direct: true }, { limb: 'leftHand', hold: 'B07', direct: true },
  { limb: 'leftFoot', hold: 'B05', direct: true }, { limb: 'rightFoot', hold: 'B06', direct: true },
  { limb: 'rightHand', hold: 'B09', spot: v(.075,.008), charge: .40 },
  { limb: 'leftHand', hold: 'B09', spot: v(-.102,.008), charge: .40 },
];

const foldedMoves: Move[] = [
  { limb: 'rightHand', hold: 'C02' }, { limb: 'leftFoot', hold: 'V01' }, { limb: 'rightFoot', hold: 'J02' },
  { limb: 'rightHand', hold: 'E01', dyno: 'edge' }, { limb: 'leftHand', hold: 'H01' }, { limb: 'rightFoot', hold: 'C02' },
  { limb: 'leftHand', hold: 'M01', spot: v(-.08,.048) }, { limb: 'leftFoot', hold: 'H01' }, { limb: 'leftFoot', hold: 'M01' },
  { limb: 'leftHand', hold: 'P02', charge: .84 }, { limb: 'rightHand', hold: 'S02', charge: .62 },
  { limb: 'rightFoot', hold: 'S02', charge: .88 }, { limb: 'rightHand', hold: 'R03', charge: .78 },
  { limb: 'leftHand', hold: 'R03', dyno: 'match' },
];

/** Executes exactly the same movement commands on each attempt of a given route. */
export class BalanceReplay {
  private stage = 0;
  private started = false;
  private returning = false;
  private frames = 0;
  private pause = 0;
  private totalFrames = 0;
  private readonly moves: Move[];
  private readonly restFrames: number;
  failure: string | null = null;
  readonly curve: { time: number; left: number; right: number; leftLoad: number; rightLoad: number; footForce: number }[] = [];
  readonly captures: { time: number; limb: Limb; hold: string; grade: string }[] = [];
  readonly releases: { time: number; limb?: Limb; reason?: string }[] = [];
  readonly gameplay: RouteGameplay;

  constructor(gameplay: RouteGameplay, restSeconds = 0) {
    this.gameplay = gameplay;
    this.moves = gameplay.route.id === PRIMER_ROUTE.id ? introMoves : foldedMoves;
    this.restFrames = Math.round(restSeconds / dt);
    gameplay.sim.events.subscribe((event) => {
      if (event.type === 'hand-slip' || event.type === 'foot-slip' || event.type === 'fall')
        this.releases.push({ time: gameplay.sim.time, limb: event.limb, reason: event.cause });
    });
  }

  beforeTick(): void {
    const { gameplay } = this;
    const { sim } = gameplay;
    if (!gameplay.canInput || this.failure || this.stage >= this.moves.length) return;
    if (this.pause > 0) { this.pause--; return; }
    const move = this.moves[this.stage];
    const { limb, hold } = move;
    const rock = sim.holdVolumes.find(({ id }) => id === hold)!;
    const patch = rock.hold.contactPatches![limb.endsWith('Hand') ? 'hand' : 'foot'][0];
    const xy = wallPoint(rock.hold, move.spot ?? patch.center);
    const isStatic = !move.dyno && move.charge === undefined;
    if (!this.started) {
      if (isStatic) this.started = move.direct ? sim.beginDirect(limb) : sim.beginStatic(limb);
      else {
        const point = panelContact(rock, xy, limb)!.point;
        const target = { holdId: hold, point };
        const direction = move.dyno === 'edge' ? unit(sub(point,sim.rig.limbs[limb].end)) : sim.directionToTarget(limb,target);
        const charge = move.dyno ? 1 : move.charge!;
        this.started = sim.execute({ limb, target, direction, force: .2 + .8 * charge, charge, adjust: false,
          mode: move.dyno ? 'DynamicMove' : 'ChargedStaticMove' });
      }
      if (!this.started) this.failure = `${hold} · ${sim.notice.text}`;
      return;
    }
    const frame = this.frames++;
    if (isStatic && !this.returning) {
      const panel = sim.inputPanel(limb)!;
      const tip = panel.local(sim.rig.limbs[limb].end);
      const delta = v(xy.x - tip.x, rock.panel!.start + xy.y - panel.start - tip.y);
      const remaining = length(delta);
      if (frame >= 90 || sim.staticPreview()?.possibleContact?.hold.id === hold && remaining < .021) {
        sim.endStatic();
        this.returning = true;
      } else sim.aimStatic(scale(unit(delta,v()), Math.max(.20, Math.min(1,remaining * 7))));
      return;
    }
    if (move.dyno === 'match' && frame === 12) sim.dynamic?.queueMatch();
    if ((sim.actionBusy || sim.staticLimb) && frame < 115) return;
    if (sim.limbs[limb].contact?.hold.id !== hold) { this.failure = `${hold} · ${sim.notice.text}`; return; }
    this.captures.push({ time: sim.time, hold, limb, grade: sim.contactTechnique(limb)?.grade ?? 'ordinary' });
    this.stage++;
    this.started = this.returning = false;
    this.frames = 0;
    this.pause = this.restFrames;
  }

  afterTick(): void {
    if (this.totalFrames++ % 15) return;
    const { sim } = this.gameplay;
    this.curve.push({ time: sim.time, left: sim.limbs.leftHand.stamina, right: sim.limbs.rightHand.stamina,
      leftLoad: sim.limbs.leftHand.loadRatio, rightLoad: sim.limbs.rightHand.loadRatio,
      footForce: (sim.support?.forces.leftFoot.y ?? 0) + (sim.support?.forces.rightFoot.y ?? 0) });
  }

  report() {
    const { sim, result } = this.gameplay;
    const split = hands.map((limb) => [sim.limbs[limb].stamina,
      sim.energySpentBy(limb) - sim.actionEnergy.spent[limb], sim.actionEnergy.spent[limb]]);
    return { result: result?.result ?? 'Stopped', time: result?.elapsedTime ?? sim.time,
      progress: result?.highestProgress ?? this.gameplay.progress, split, failure: result?.failureReason ?? this.failure,
      releases: this.releases, captures: this.captures, curve: this.curve };
  }
}

export function balanceComparison(restSeconds = 2) {
  const cases: [string, AuthoredRoute, number][] = [
    ['A', FOLDED_ROUTE, 1], ['B', PRIMER_ROUTE, 1], ['C', FOLDED_ROUTE, .85], ['D', PRIMER_ROUTE, .85],
  ];
  return Object.fromEntries(cases.map(([name, base, steadyHandDrainScale]) => {
    const route = { ...base, steadyHandDrainScale };
    const gameplay = new RouteGameplay(new Simulation(route), route, new RouteHistory());
    gameplay.select();
    gameplay.start();
    gameplay.step(dt);
    const replay = new BalanceReplay(gameplay, restSeconds);
    for (let step = 0; step < 2700 && !gameplay.result; step++) {
      replay.beforeTick();
      gameplay.step(dt);
      replay.afterTick();
      if (replay.failure && gameplay.state === 'Climbing' && !gameplay.sim.actionBusy) break;
    }
    return [name, replay.report()];
  }));
}

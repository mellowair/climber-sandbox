import { CLIMB_INPUT, CLOCK } from './config.ts';
import { panelContact, wallPoint } from './holds.ts';
import { distance, mix, rad, scale, sub, unit, v } from './math.ts';
import type { AuthoredRoute, Hold, Limb, PlayerIntent, RouteData, WorldTarget } from './model.ts';
import { defineRoute } from './route-data.ts';
import type { Simulation } from './simulation.ts';
import { abilityPreset } from './support-profile.ts';
import { GYM_ROUTE } from './test-wall.ts';
import { trainingLab } from './training-lab.ts';

export const WHOLE_BODY_LABS = {
  'frontal-right': '右手正身发力',
  'frontal-left': '左手正身发力',
  'twist-right': '右手侧身发力',
  'twist-left': '左手侧身发力',
  'frontal-reach': '静态不可达 · 正身伸展',
  'twist-reach': '静态不可达 · 侧身伸展',
  'drop-knee': '双脚转脚与折膝',
  'leg-prepare-left': '左膝向内 · 准备后出手',
  'leg-prepare-right': '右膝向内 · 准备后出手',
  flagging: '单脚支撑与旗式平衡',
  'cross-flagging': '内侧与后侧交叉旗式',
  'flag-smear': '悬空与抵墙对照',
  tension: '45° 单手单脚身体张力',
  'low-core': '低核心身体张力与脱脚',
  'low-friction': '低摩擦脚点与推进选择',
  'weak-hand': '低抓握承载对照',
  flexibility: '高柔韧与折膝对照',
  coordination: '高协调与发力对照',
  'dyno-recovery': 'Dyno 后的自由腿',
  'reach-comparison': '静态、蓄力与 Dyno 触及对照',
} as const;

export type WholeBodyLabId = keyof typeof WHOLE_BODY_LABS;
type LabIntent = { limb: Limb; holdId: string; charge: number; mode?: 'ChargedStaticMove' | 'DynamicMove'; verticalLaunch?: boolean };
export type WholeBodyLab = { id: WholeBodyLabId; route: AuthoredRoute; intent: LabIntent; releaseOnStart?: readonly Limb[] };

const hand = GYM_ROUTE.holds[2];
const foot = GYM_ROUTE.holds[0];
const startIds = ['J01', 'J02', 'F01', 'F02'] as const;

function handhold(id: string, x: number, y: number, z = .105, grip = 1.08): Hold {
  return { ...hand, id, position: v(x, y, z), grip, sculpted: false, shape: 'rail', rotationDeg: 0,
    size: v(.104, .064), effective: v(.100, .054), wallRegion: 'coordination-wall', feet: false,
    preferredDirection: v(0, 1, -.59), toleranceDeg: 147,
    contactPatches: { hand: [{ style: 'jug', center: v(), radius: v(.090, .049) }], foot: [] } };
}

function foothold(id: string, x: number, y: number, rotation: number, lowFriction: boolean): Hold {
  return { ...foot, id, position: v(x, y, .094), rotationDeg: rotation, feet: true, sculpted: false,
    shape: 'box', wallRegion: 'coordination-wall', size: v(.09, .061), effective: v(.083, .055),
    preferredDirection: v(0, 1, .29), toleranceDeg: 148, step: 1.16,
    friction: lowFriction ? .025 : .86,
    support: { foot: { mode: 'pressure', normal: lowFriction ? v(0, .12, 1) : v(0, .98, .31) } },
    contactPatches: { hand: [], foot: [{ style: 'toe', center: v(), radius: v(.079, .050) }] } };
}

function author(id: WholeBodyLabId, base: RouteData, target: string, description: string): AuthoredRoute {
  const name = WHOLE_BODY_LABS[id];
  return defineRoute({ ...base, id: `p0-${id}`, label: `P0 · ${name}`, name, description, difficulty: '开发者测试',
    style: 'Mixed', status: 'available', segments: base.segments!, startHoldIds: startIds,
    routeHoldIds: base.holds.filter(({ onRoute }) => onRoute !== false).map(({ id }) => id), optionalHoldIds: [],
    specialHolds: [], finishHoldIds: [target],
    top: { holdId: target, requiredHands: target === 'D01' || id.startsWith('leg-prepare-') ? 2 : 1, controlSeconds: .8 },
    progress: [{ holdIds: [target] }] });
}

export function wholeBodyLab(raw: string | null): WholeBodyLab | undefined {
  if (!raw || !Object.hasOwn(WHOLE_BODY_LABS, raw)) return;
  const id = raw as WholeBodyLabId;
  if (id === 'low-core') {
    const route = trainingLab('body-turn')!;
    const intent = { limb: 'rightHand', holdId: 'T04', charge: .58 } as const;
    return { id, intent, route: author(id, route, intent.holdId, '脚部从低体力开始。观察锁定预备或出手后的身体张力与脱脚。') };
  }
  if (id === 'flag-smear') {
    const route = trainingLab('technique')!;
    const intent = { limb: 'rightHand', holdId: 'T04', charge: 0 } as const;
    return { id, intent, route: author(id, route, intent.holdId, '同一鞋尖位置分别试悬空与抵墙，查看法向压力及切向摩擦。'),
      releaseOnStart: ['leftFoot'] };
  }
  if (id === 'dyno-recovery' || id === 'reach-comparison') {
    const route = trainingLab(id === 'dyno-recovery' ? 'dyno-hang' : 'dyno-match')!;
    const recovery = id === 'dyno-recovery';
    const intent = { limb: 'rightHand', holdId: 'D01', charge: 1, mode: 'DynamicMove', verticalLaunch: recovery } as const;
    const recoveryFoot = { ...route.holds.find(({ id }) => id === 'F02')!, id: 'F03', position: v(.30, .97, .60) };
    return { id, intent, route: author(id, recovery ? { ...route, holds: [...route.holds, recoveryFoot] } : route, intent.holdId,
      recovery ? '按住右手再上划，抓住 D01 后尝试用自由右脚踩 F03。' : '使用相同的站姿和 D01，对比普通伸手、长按松手和上划 Dyno。') };
  }

  const left = id.endsWith('-left');
  const manualKnee = id === 'leg-prepare-left' || id === 'leg-prepare-right';
  const mirror = left ? -1 : 1;
  const frontal = id.startsWith('frontal');
  const longer = id === 'frontal-reach' || id === 'twist-reach';
  const folding = id === 'drop-knee' || id === 'flexibility' || manualKnee;
  const flag = id === 'flagging' || id === 'cross-flagging';
  const tension = id === 'tension' || id === 'low-friction' || id === 'weak-hand';
  const tilt = tension ? 45 : frontal || flag ? 0 : 25;
  const pitch = rad(tilt);
  const limb = left || id === 'cross-flagging' ? 'leftHand' : 'rightHand';
  const charge = folding || flag ? 0 : longer ? .90 : .58;
  const targetX = mirror * (longer ? frontal ? .62 : .69 : frontal ? .35 : folding ? .52 : id === 'flagging' ? .58 : flag ? .32 : .79);
  const targetY = longer ? frontal ? 2.25 : 2.18 : frontal ? 2.02 : folding || flag ? 1.86 : 1.90;
  const holdId = 'A01';
  const positions = {
    nearFoot: mirror * (id === 'flagging' ? .35 : frontal ? .39 : id === 'cross-flagging' ? .43 : folding || flag ? .29 : -.12),
    farFoot: mirror * (id === 'frontal-reach' ? -.43 : frontal || id === 'flagging' ? -.22 : -.44),
  };
  const leftX = left ? positions.nearFoot : positions.farFoot;
  const rightX = left ? positions.farFoot : positions.nearFoot;
  const footHeight = folding ? .82 : id === 'flagging' ? .73 : .49;
  const holds: Hold[] = [
    handhold('J01', id === 'flagging' ? .34 : -.39, 1.56, .125, id === 'weak-hand' ? .31 : 1.15),
    handhold('J02', .39, 1.56, .125, 1.15),
    foothold('F01', leftX, id === 'frontal-reach' ? .29 : id === 'twist-reach' ? .28 : left ? footHeight : .51, folding ? 22 : 0, false),
    foothold('F02', rightX, left ? .51 : footHeight, folding ? -24 : 0, id === 'low-friction'),
    handhold(holdId, targetX, targetY, .133),
    ...(manualKnee ? [foothold('F03', mirror * -.38, .67, 0, false)] : []),
  ];
  const preparationHeight = 1.04;
  const depth = tension ? .35 : .34;
  const origin = v(0, 0, .24);
  const pelvis = v(0, preparationHeight * Math.cos(pitch) - depth * Math.sin(pitch),
    origin.z + preparationHeight * Math.sin(pitch) + depth * Math.cos(pitch));
  const initialPose = { pelvis, pitch, lean: 0 };
  const description = manualKnee ? `选${left ? '左脚' : '右脚'}并打开腿姿态，摇杆向${left ? '右' : '左'}内收，换同侧手抓 A01，再移动另一只脚。`
    : charge ? `用${left ? '左手' : '右手'}向 A01 释放约 ${Math.round(charge * 100)}% 蓄力，观察蹬伸、脱脚和剩余支撑。`
    : '向 A01 静态移动，观察支撑脚、骨盆、膝部与自由腿。';
  const route = author(id, { ...GYM_ROUTE, wallAngle: tilt, holds, initialPose, startSpawnPosition: pelvis,
    landingZone: undefined, segments: [{ id: 'coordination-wall', label: `协调测试墙 ${tilt}°`, width: 4.2, length: 3.6, angle: tilt, thickness: .16, origin }],
    bounds: { minX: -2.1, maxX: 2.1, minY: 0, maxY: 3.7 } }, holdId, description);
  return { id, route, intent: { limb, holdId, charge },
    releaseOnStart: flag ? ['leftFoot'] : undefined };
}

export function wholeBodyLabProfile(lab: WholeBodyLab, rating: string | null) {
  const profile = abilityPreset(lab.id === 'low-core' ? 'extreme' : 'normal');
  const setting = rating === '5' ? 5 : rating === '100' ? 100 : rating === '150' ? 150 : 60;
  if (lab.id === 'low-core') profile.body.Core = rating === null ? 0 : setting;
  if (lab.id === 'tension') profile.body.Core = setting;
  if (lab.id === 'flexibility') profile.body.Flexibility = setting;
  if (lab.id === 'coordination') profile.body.Coordination = setting;
  return profile;
}

export function prepareWholeBodyLab(lab: WholeBodyLab, sim: Simulation): void {
  for (const limb of lab.releaseOnStart ?? []) sim.release(limb);
  if (lab.id === 'low-core') for (const foot of ['leftFoot', 'rightFoot'] as const) sim.setLimbEnergy(foot, 8, 35);
  if (lab.id === 'weak-hand') sim.setLimbEnergy('leftHand', 17, 55);
}

export function wholeBodyLabIntent(lab: WholeBodyLab, sim: Simulation): PlayerIntent | undefined {
  const { limb, holdId, charge, mode = 'ChargedStaticMove', verticalLaunch } = lab.intent;
  const volume = sim.holdVolumes.find(({ id }) => id === holdId);
  if (!volume) return;
  const target = panelContact(volume, wallPoint(volume.hold, v()), limb);
  if (!target) return;
  const panel = sim.inputPanel(limb);
  const delta = sub(target.point, sim.rig.limbs[limb].end);
  const heading = panel ? sub(panel.local(target.point), panel.local(sim.rig.limbs[limb].end)) : delta;
  return { limb, target: { holdId, point: target.point }, direction: verticalLaunch ? v(0, 1) : unit(v(heading.x, heading.y)), charge,
    force: mix(mode === 'DynamicMove' ? .17 : .20, 1, charge), adjust: false, mode, dynamic: mode === 'DynamicMove' };
}

export function replayWholeBodyLab(lab: WholeBodyLab, sim: Simulation, smear = false): ((seconds: number) => boolean) | undefined {
  const intent = wholeBodyLabIntent(lab, sim);
  if (!intent || !sim.canOperate || sim.actionBusy || sim.staticLimb) return;
  const charge = intent.charge ?? 0;
  let elapsed = 0;
  if (lab.id === 'flag-smear') return () => {
    sim.debugReach('leftFoot', sim.wallPanels[0].at(v(-.42, .66, .015)), smear ? 'grip' : 'free');
    return false;
  };
  if (lab.id === 'leg-prepare-left' || lab.id === 'leg-prepare-right') {
    const grip = intent.target;
    if (!grip) return;
    const left = intent.limb === 'leftHand';
    const foot = left ? 'leftFoot' : 'rightFoot', other = left ? 'rightFoot' : 'leftFoot';
    const steer = v(left ? 1 : -1);
    const step = sim.holdVolumes.find(({ id }) => id === 'F03')!;
    const landing: WorldTarget = { holdId: step.id, point: panelContact(step, wallPoint(step.hold, v()), other)!.point };
    let ticks = 0, since = 0;
    let stage: 'prepare' | 'hand' | 'settle' | 'foot' | 'confirm' = 'prepare';
    const enter = (next: typeof stage) => { stage = next; since = ticks; };
    return (seconds) => {
      ticks += Math.round(seconds * CLOCK.stepsPerSecond);
      if (stage === 'prepare') {
        if (ticks <= 13) sim.aimManualPosture({ subject: foot, wall: steer, screen: steer });
        else sim.aimManualPosture(null);
        if (ticks < 20) return true;
        if (!sim.beginDirect(intent.limb)) return false;
        enter('hand');
      }
      const move = (id: Limb, goal: WorldTarget, speed: number) => sim.aimStatic(scale(sim.directionToTarget(id, goal),
        Math.min(speed, distance(goal.point, sim.rig.limbs[id].end) * 5)));
      if (stage === 'hand') {
        if (ticks - since < 26 && sim.limbs[intent.limb].contact?.hold.id !== grip.holdId) { move(intent.limb, grip, .77); return true; }
        sim.endStatic();
        if (sim.limbs[intent.limb].contact?.hold.id !== grip.holdId) return false;
        enter('settle');
      }
      if (stage === 'settle') {
        if (ticks - since < 15) return true;
        if (!sim.beginDirect(other)) return false;
        enter('foot');
      }
      if (stage === 'foot') {
        if (ticks - since < 23 && sim.limbs[other].contact?.hold.id !== landing.holdId) { move(other, landing, .63); return true; }
        sim.endStatic();
        enter('confirm');
      }
      return ticks - since < 25;
    };
  }
  if (!charge) {
    if (!sim.beginDirect(intent.limb)) return;
    return (seconds) => {
      elapsed += seconds;
      if (!sim.staticLimb) return false;
      if (elapsed >= 1.8 || sim.limbs[intent.limb].contact?.hold.id === intent.target?.holdId) {
        sim.endStatic();
        return false;
      }
      if (intent.target) sim.aimStatic(scale(sim.directionToTarget(intent.limb, intent.target),
        Math.min(lab.id === 'flagging' ? .96 : .60, distance(intent.target.point, sim.rig.limbs[intent.limb].end) * 4)));
      return true;
    };
  }
  if (lab.id === 'dyno-recovery') return () => {
    sim.execute(intent, CLIMB_INPUT.transitionSeconds);
    return false;
  };
  const heading = v(intent.direction.x, intent.direction.y);
  const direction = sim.inputPanel(intent.limb)?.vector(heading) ?? heading;
  const duration = charge * CLIMB_INPUT.chargeSeconds;
  return (seconds) => {
    elapsed += seconds;
    if (elapsed < duration) {
      if (elapsed >= CLIMB_INPUT.tapSeconds)
        sim.setCharge({ limb: intent.limb, direction, amount: elapsed / CLIMB_INPUT.chargeSeconds, mode: intent.mode });
      return true;
    }
    sim.setCharge(null);
    sim.execute(intent, CLIMB_INPUT.transitionSeconds);
    return false;
  };
}

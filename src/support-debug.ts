import { limbMap, LIMBS, isHand } from './model.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';
import type { Vec3 } from './math.ts';
import { ENERGY } from './config.ts';

const num = (value: number) => value.toFixed(2);
const percent = (value: number) => Math.round(value * 100) + '%';
const vector = (point: Vec3 | null) => point ? [point.x, point.y, point.z].map(num).join(' / ') : '—';
const set = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };

export function mountSupportDebug(sim: Simulation) {
  const grid = document.querySelector('#support-metrics')!;
  const table = document.querySelector('#support-rows')!;
  const fatigue = document.querySelector('#fatigue-fields')!;
  const energyTable = document.querySelector('#energy-rows')!;
  const fields = ['支撑状态', '失稳原因', '最近负荷脱离', '世界重力 XYZ · U', '重心 XYZ · m', '力残差 XYZ · U',
    '力矩残差 XYZ · U·m', '归一化力 / 力矩', '核心需求 / 能力 · U', '核心负荷率', '支撑力大小之和 · U',
    '全身失稳', '尝试次数', '比赛剩余时间', '地面累计休息', '最近动作消耗', '最近脱手或掉落原因'];
  const outputs = fields.map((field) => {
    const row = document.createElement('div');
    const caption = document.createElement('span');
    const value = document.createElement('strong');
    value.dataset.metric = field;
    caption.textContent = field;
    row.append(caption, value);
    grid.append(row);
    return value;
  });
  const rows = limbMap((id) => {
    const row = document.createElement('tr');
    row.dataset.supportLimb = id;
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = LIMB_LABELS[id];
    const cells = Array.from({ length: 15 }, () => document.createElement('td'));
    row.append(name, ...cells);
    table.append(row);
    const energyRow = document.createElement('tr');
    energyRow.dataset.energyLimb = id;
    const heading = name.cloneNode(true);
    const energyCells = Array.from({ length: 4 }, () => document.createElement('td'));
    energyRow.append(heading, ...energyCells);
    energyTable.append(energyRow);
    const inputs = [
      ['stamina', '当前体力', ENERGY.max], ['accumulatedFatigue', '累积疲劳', ENERGY.fatigueLimit],
      ['Endurance', '耐力', 100], ['Recovery', '恢复', 100],
    ].map(([field, label, max]) => {
      const holder = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number';
      input.name = field + '-' + id;
      input.min = '0';
      input.max = String(max);
      input.step = 'any';
      input.addEventListener('input', () => {
        const value = input.valueAsNumber;
        if (!input.validity.valid || !Number.isFinite(value)) return;
        const state = sim.limbs[id];
        if (field === 'stamina' || field === 'accumulatedFatigue') {
          sim.setLimbEnergy(id, field === 'stamina' ? value : state.stamina, field === 'accumulatedFatigue' ? value : state.accumulatedFatigue);
        } else {
          const profile = structuredClone(sim.profile);
          profile.limbs[id][field as 'Endurance' | 'Recovery'] = value;
          sim.setAbilityProfile(profile);
        }
      });
      holder.append(LIMB_LABELS[id] + ' · ' + label, input);
      fatigue.append(holder);
      return input;
    });
    return { cells, energyCells, inputs };
  });

  return () => {
    if (!grid.closest('details')?.open || !sim.support) return;
    const load = sim.support;
    const released = sim.lastSupportRelease;
    const session = sim.session;
    const last = sim.actionEnergy.last;
    const summary = [sim.supportState, sim.supportReason || '—', released ? LIMB_LABELS[released.limb] + ' · ' + released.reason : '—',
      vector(load.gravity), vector(sim.rig.centerOfMass), vector(load.residualForce), vector(load.residualMoment),
      percent(load.normalizedForce) + ' / ' + percent(load.normalizedMoment), num(load.core.demand) + ' / ' + num(load.core.capacity),
      percent(load.core.ratio), num(load.externalMagnitude), num(sim.unstable) + ' / 100', String(session.attempts),
      session.mode === 'CompetitionMode' ? Math.ceil(session.remaining) + ' s' : '自由练习',
      num(session.groundRestSeconds) + ' s', last ? last.kind + ' · ' + LIMBS.map((id) => LIMB_LABELS[id] + ' ' + num(last.paid[id])).join(' / ') : '—',
      sim.lastMotionFailure || '—'];
    outputs.forEach((node, i) => set(node, summary[i]));
    for (const id of LIMBS) {
      const limb = load.limbs[id];
      const energy = sim.limbs[id];
      const contact = energy.contact;
      const cone = limb.cone;
      const cell = [contact?.hold.id ?? sim.limbs[id].phase, vector(limb.force), [limb.demand, limb.muscle].map(num).join(' / '),
        num(limb.baseStrength) + ' / ' + (isHand(id) ? num(limb.baseGrip) : '—'),
        [limb.capacity, limb.gripCapacity, limb.muscleCapacity].map(num).join(' / '),
        [limb.gripRatio, limb.muscleRatio, limb.ratio].map(percent).join(' / '),
        [limb.holdQuality, limb.positionQuality, limb.directionQuality].map(percent).join(' / '),
        contact ? num(limb.fitFactor) : '—',
        cone ? cone.mode + ' · μ ' + num(cone.friction) : '—',
        cone ? vector(cone.surface) + ' ｜ ' + vector(cone.normal) : '—',
        vector(limb.actualDirection) + ' ｜ ' + vector(limb.preferredDirection),
        cone ? cone.rays.map(vector).join(' ｜ ') || '无合法方向' : '—',
        isHand(id) ? '—' : (contact?.placement?.footMode ?? 'FreeLimb') + ' · ' + percent(contact?.placement?.coverage ?? 0)
          + (contact?.volumeSurface ? ' · ' + contact.volumeSurface.id : ''),
        contact?.placement ? [contact.placement.footprint.x * 200, contact.placement.footprint.y * 200,
          contact.placement.footprint.depth * 200].map(num).join(' × ') : '—',
        isHand(id) ? '—' : num(limb.pressure) + ' / ' + num(limb.frictionForce)];
      rows[id].cells.forEach((node, i) => set(node, cell[i]));
      const values = [[energy.stamina, energy.maxStamina].map(num).join(' / '), num(energy.staminaChangeRate),
        percent(energy.fatigueMultiplier), num(energy.instability)];
      rows[id].energyCells.forEach((node, i) => set(node, values[i]));
      const abilities = sim.profile.limbs[id];
      const edits = [energy.stamina, energy.accumulatedFatigue, abilities.Endurance, abilities.Recovery];
      rows[id].inputs.forEach((input, i) => {
        if (input !== document.activeElement) input.value = String(Number(edits[i].toFixed(2)));
      });
    }
  };
}

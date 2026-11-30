import { limbMap, LIMBS, isHand } from './model.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';
import type { Vec3 } from './math.ts';

const num = (value: number) => value.toFixed(2);
const percent = (value: number) => Math.round(value * 100) + '%';
const vector = (point: Vec3 | null) => point ? [point.x, point.y, point.z].map(num).join(' / ') : '—';
const set = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };

export function mountSupportDebug(sim: Simulation) {
  const grid = document.querySelector('#support-metrics')!;
  const table = document.querySelector('#support-rows')!;
  const fatigue = document.querySelector('#fatigue-fields')!;
  const fields = ['支撑状态', '失稳原因', '最近负荷脱离', '世界重力 XYZ · U', '重心 XYZ · m', '力残差 XYZ · U',
    '力矩残差 XYZ · U·m', '归一化力 / 力矩', '核心需求 / 能力 · U', '核心负荷率', '支撑力大小之和 · U'];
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
    const cells = Array.from({ length: 12 }, () => document.createElement('td'));
    row.append(name, ...cells);
    table.append(row);
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'number';
    input.name = 'fatigue-' + id;
    input.min = '0';
    input.max = '1';
    input.step = '.01';
    input.value = '1';
    input.addEventListener('input', () => { if (input.validity.valid) sim.setFatigue(id, input.valueAsNumber); });
    label.append(LIMB_LABELS[id] + ' · 疲劳能力系数', input);
    fatigue.append(label);
    return { cells, input };
  });

  return () => {
    if (!grid.closest('details')?.open || !sim.support) return;
    const load = sim.support;
    const released = sim.lastSupportRelease;
    const summary = [sim.supportState, sim.supportReason || '—', released ? LIMB_LABELS[released.limb] + ' · ' + released.reason : '—',
      vector(load.gravity), vector(sim.rig.centerOfMass), vector(load.residualForce), vector(load.residualMoment),
      percent(load.normalizedForce) + ' / ' + percent(load.normalizedMoment), num(load.core.demand) + ' / ' + num(load.core.capacity),
      percent(load.core.ratio), num(load.externalMagnitude)];
    outputs.forEach((node, i) => set(node, summary[i]));
    for (const id of LIMBS) {
      const limb = load.limbs[id];
      const contact = sim.limbs[id].contact;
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
        cone ? cone.rays.map(vector).join(' ｜ ') || '无合法方向' : '—'];
      rows[id].cells.forEach((node, i) => set(node, cell[i]));
      const input = rows[id].input;
      if (input !== document.activeElement && input.valueAsNumber !== sim.fatigue[id]) input.value = String(sim.fatigue[id]);
    }
  };
}

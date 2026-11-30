import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';
import type { InputController } from './input.ts';
import type { Preview } from './simulation.ts';
import { contactConflictText } from './contact-management.ts';

export function mountAssistDebug(sim: Simulation, input: InputController, transparent: () => readonly string[], latestSound: () => string) {
  const grid = document.querySelector<HTMLElement>('#assist-metrics')!;
  const fields = ['选中肢体', '动作模式', '剩余支撑稳定性', '普通吸附范围', '最佳吸附范围', '候选岩点',
    '候选世界坐标', '实际修正距离', '位置质量前后', '最近自动选择', '最近实际换点原因', '摇杆中立保护', '接触确认原因', '当前透明部位', '最近音效事件'];
  const outputs = fields.map((label) => {
    const row = document.createElement('div');
    const heading = document.createElement('span');
    const value = document.createElement('strong');
    heading.textContent = label;
    value.dataset.assistMetric = label;
    row.append(heading, value);
    grid.append(row);
    return value;
  });
  const cm = (value: number) => (value * 100).toFixed(1) + ' cm';
  const quality = (value: number | null) => value === null ? '—' : Math.round(value * 100) + '%';
  return (aim: Preview | null) => {
    if (!grid.closest('details')?.open) return;
    const last = input.lastSwap;
    const read = aim?.assist ?? sim.inspectContactAssist(input.selected);
    const dynamic = input.mode === 'DynamicMove';
    const confirmed = sim.contactAssist?.applied ? sim.contactAssist : read;
    const candidate = dynamic ? aim?.possibleContact : read.candidate;
    const values = [LIMB_LABELS[input.selected], input.mode, quality(read.stability), dynamic ? '动态独立窗口' : cm(read.radius),
      dynamic ? '—' : cm(read.bestRadius), dynamic ? aim?.possibleContact?.hold.id ?? '—'
        : read.candidate ? read.candidate.hold.id + (read.kind === 'best' ? ' · 最佳位' : '') : '—',
      candidate ? [candidate.point.x, candidate.point.y, candidate.point.z].map((n) => n.toFixed(3)).join(' / ') + ' m' : '—',
      dynamic ? '—' : cm(confirmed.applied), dynamic ? '—' : quality(confirmed.before) + ' → ' + quality(confirmed.after),
      last ? LIMB_LABELS[last.from] + ' → ' + LIMB_LABELS[last.to] + ' · ' + last.time.toFixed(2) + ' s' + (last.waited ? ' · 等待过回中' : '') : '—',
      sim.lastSwapReason ? contactConflictText[sim.lastSwapReason] : '—',
      input.waitNeutral ? '等待回中' : '可输入', sim.lastContactTrigger ?? '—', transparent().join(' / ') || '—', latestSound()];
    outputs.forEach((node, i) => { if (node.textContent !== values[i]) node.textContent = values[i]; });
  };
}

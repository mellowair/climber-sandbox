import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';
import type { InputController } from './input.ts';
import type { Preview } from './simulation.ts';
import { contactConflictText } from './contact-management.ts';
import { distance } from './math.ts';
import type { Vec3 } from './math.ts';
import type { Limb } from './model.ts';

export function contactTraceLabel(trace: Simulation['directContactTrace']): string {
  if (!trace) return '—';
  if (trace.outcome) return trace.outcome;
  if (trace.confirmation) return { assisted: '稳定自动确认', 'near-surface': '近表面自动确认',
    'support-recovery': '新支点改善承重，自动确认', 'surface-contact': '已触到合法表面', neutral: '回中确认' }[trace.confirmation];
  return trace.pending ? { support: '剩余支撑不足以自动确认', approach: '等待末端靠近合法表面', swap: '等待确认换点',
    direction: '摇杆已偏离候选位置', commit: '最终接触提交未通过' }[trace.pending] : '候选路径待确认';
}

export function mountAssistDebug(sim: Simulation, input: InputController, transparent: () => readonly string[], latestSound: () => string,
  renderMarkers: (limb: Limb) => { tip: Vec3; palm?: Vec3 } | undefined) {
  const grid = document.querySelector<HTMLElement>('#assist-metrics')!;
  const fields = ['选中肢体', '动作模式', '剩余支撑稳定性', '辅助识别范围', '普通吸附范围', '最佳吸附范围', '候选岩点',
    '吸附前世界坐标', '候选世界坐标', '吸附后世界坐标', '实际修正距离', '位置质量前后', '肩髋世界坐标', '最终 IK 末端',
    'GLB 掌心', 'GLB 视觉末端', '实际接触锚点', '末端与锚点偏差', '模型与 IK 偏差', '最终确认结果',
    '最近自动选择', '最近实际换点原因', '摇杆中立保护', '接触确认原因', '当前透明部位', '最近音效事件'];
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
  const coords = (point?: Vec3) => point ? [point.x, point.y, point.z].map((n) => n.toFixed(3)).join(' / ') + ' m' : '—';
  const quality = (value: number | null) => value === null ? '—' : Math.round(value * 100) + '%';
  return (aim: Preview | null) => {
    if (!grid.closest('details')?.open) return;
    const last = input.lastSwap;
    const read = aim?.assist ?? sim.inspectContactAssist(input.selected);
    const dynamic = input.mode === 'DynamicMove';
    const stored = sim.contactAssist?.limb === input.selected && sim.contactAssist.trigger ? sim.contactAssist : null;
    const confirmed = stored ?? read;
    const candidate = dynamic ? aim?.possibleContact : read.candidate;
    const root = sim.rig.limbs[input.selected].root;
    const tip = sim.rig.limbs[input.selected].end;
    const visual = renderMarkers(input.selected);
    const anchor = sim.limbs[input.selected].contact?.point;
    const trace = sim.directContactTrace?.limb === input.selected ? sim.directContactTrace : null;
    const commit = sim.lastDirectConfirmation?.limb === input.selected ? sim.lastDirectConfirmation : null;
    const values = [LIMB_LABELS[input.selected], input.mode, quality(read.stability), dynamic ? '动态独立窗口'
      : `面内 ${cm(read.identificationRadius)} · 深度 ${cm(read.depthRadius)}`, dynamic ? '—' : cm(read.radius),
      dynamic ? '—' : cm(read.bestRadius), dynamic ? candidate?.hold.id ?? '—'
        : (read.targetHold ?? candidate?.hold.id ?? '—') + (read.kind === 'best' ? ' · 最佳位' : ''),
      dynamic ? '—' : coords(confirmed.origin), coords(candidate?.point ?? trace?.target?.point), dynamic ? '—' : coords(commit?.finalTip),
      dynamic ? '—' : !stored ? '待确认' : `${cm(confirmed.applied)} · 面内 ${cm(confirmed.lateralCorrection)} · 深度 ${cm(confirmed.depthCorrection)}`,
      dynamic ? '—' : quality(confirmed.before) + ' → ' + quality(confirmed.after),
      coords(root), coords(tip), coords(visual?.palm), coords(visual?.tip), coords(anchor),
      anchor ? (distance(tip, anchor) * 1000).toFixed(2) + ' mm' : '—',
      visual ? (distance(tip, visual.tip) * 1000).toFixed(2) + ' mm' : '—',
      trace ? contactTraceLabel(trace) : (sim.reachDebug?.limb === input.selected ? sim.reachDebug.failure : null) ?? '—',
      last ? LIMB_LABELS[last.from] + ' → ' + LIMB_LABELS[last.to] + ' · ' + last.time.toFixed(2) + ' s' + (last.waited ? ' · 等待过回中' : '') : '—',
      sim.lastSwapReason ? contactConflictText[sim.lastSwapReason] : '—',
      input.waitNeutral ? '等待回中' : '可输入', sim.lastContactTrigger ?? '—', transparent().join(' / ') || '—', latestSound()];
    outputs.forEach((node, i) => { if (node.textContent !== values[i]) node.textContent = values[i]; });
  };
}

import { v } from './math.ts';
import { contactCapacity, contactConflictText } from './contact-management.ts';
import { contactPatchesFor, recommendedUsage } from './contact-surfaces.ts';
import { CONTACT_FIT } from './contact-fit.ts';
import { inspectContactSpace } from './contact-space.ts';
import { HOLD_SUPPORT } from './support-cone.ts';
import { HOLD_MODELS } from './hold-models.ts';
import type { HoldModel } from './hold-models.ts';
import type { Hold, HoldType, Limb } from './model.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';

const numeric = {
  x: ['X · m', -1.42, 1.42, .001], y: ['Y · m', 0, 2.58, .001], z: ['最大凸出 Z · m', 0, .5, .001],
  baseDepth: ['安装面 Z · m', 0, .5, .001],
  sizeX: ['外形半宽 · m', .02, .65, .001], sizeY: ['外形半高 · m', .02, .50, .001], rotation: ['旋转 °', -180, 180, .1],
  extentX: ['有效半宽 · m', .02, .65, .001], extentY: ['有效半高 · m', .02, .50, .001],
  grip: ['抓握质量', 0, 1.5, .01], foot: ['踩踏质量', 0, 1.5, .01], edge: ['边缘质量下限', .01, 1, .01],
  positionFalloff: ['位置衰减指数', .1, 8, .1], directionFalloff: ['方向衰减指数', .1, 8, .1],
  dirX: ['最佳方向 X', -1, 1, .01], dirY: ['最佳方向 Y', -1, 1, .01], dirZ: ['最佳方向 Z', -1, 1, .01],
  tolerance: ['方向容错 °', 1, 180, 1], friction: ['摩擦系数', 0, 3, .01], impact: ['动态冲击容忍度', .10, 3, .01],
  maxHandContacts: ['最大手部接触', 0, 2, 1], maxFootContacts: ['最大脚部接触', 0, 2, 1],
  maxTotalContacts: ['最大总接触', 0, 4, 1],
  handX: ['标准手部占用半宽 · m', .005, .25, .001], handY: ['标准手部占用半长 · m', .005, .25, .001],
  footX: ['标准脚部占用半宽 · m', .005, .25, .001], footY: ['标准脚部占用半长 · m', .005, .25, .001],
} as const;
const types: HoldType[] = ['Jug', 'Crimp', 'Sloper', 'Pinch', 'Pocket', 'Edge', 'Foothold', 'Macro', 'Volume'];
const shapes: Hold['shape'][] = ['ellipse', 'box', 'triangle', 'wedge', 'facet', 'rail', 'asymmetric'];
const flags = { hands: '推荐手部', feet: '推荐脚部', match: '允许并点', palmPush: '允许掌推', onRoute: '当前线路' } as const;
type Flag = keyof typeof flags;

export function mountHoldEditor(sim: Simulation, onChange: () => void) {
  const form = document.querySelector<HTMLFormElement>('#hold-form')!;
  const selector = document.querySelector<HTMLSelectElement>('#hold-select')!;
  const fields = document.querySelector<HTMLElement>('#hold-fields')!;
  const kind = document.querySelector<HTMLElement>('#hold-kind')!;
  const note = document.querySelector<HTMLElement>('#hold-edit-note')!;
  const occupancy = document.querySelector<HTMLElement>('#hold-occupancy')!;
  const space = document.querySelector<HTMLElement>('#hold-space')!;
  const activeLimb = document.querySelector<HTMLSelectElement>('#debug-limb')!;
  let sampled: { rig: Simulation['rig']; volume: Simulation['holdVolumes'][number]; limb: Limb; report: ReturnType<typeof inspectContactSpace> } | undefined;
  const refreshOccupancy = () => {
    if (!form.closest('details')?.open) return;
    const format = (n: number) => n.toFixed(3);
    const occupied = sim.occupiedContacts(selector.value);
    const limb = activeLimb.value as Limb;
    const volume = sim.holdVolumes.find(({ id }) => id === selector.value);
    if (volume && limb && (sampled?.rig !== sim.rig || sampled?.volume !== volume || sampled?.limb !== limb)) {
      sampled = { rig: sim.rig, volume, limb, report: inspectContactSpace(volume, limb, sim.body, sim.rig.limbs[limb].wrist, occupied) };
    }
    if (sampled) {
      const { area, remaining, matches, partialMatches, swaps, maxFit, conflicts } = sampled.report;
      const hasPeer = occupied.some((item) => item.limb !== limb);
      const status = hasPeer
        ? `完整并点 ${matches ? '可' : '不可'} · 部分并点 ${partialMatches ? '可' : '不可'} · 占位换点 ${swaps ? '可' : '不可'}`
        : '无其他肢体占用';
      const last = sim.lastContactConflict ? contactConflictText[sim.lastContactConflict] : '';
      const frequent = (Object.keys(conflicts) as (keyof typeof conflicts)[]).sort((a, b) => conflicts[b]! - conflicts[a]!)[0];
      const issue = last ? '最近尝试 · ' + last : frequent ? '常见限制 · ' + contactConflictText[frequent] : '';
      const value = `${LIMB_LABELS[limb]} · 完整接触剩余空间约 ${(remaining * 10000).toFixed(1)} / ${(area * 10000).toFixed(1)} cm² · ${status} · K_fit 上限 ${maxFit.toFixed(2)}${issue ? ' · ' + issue : ''}`;
      if (space.textContent !== value) space.textContent = value;
    }
    const content = occupied.map(({ limb, contact, footprint, fit, mode }) =>
      `${LIMB_LABELS[limb]} · ${(contact.placement?.gripMode ?? contact.placement?.footMode ?? mode) + (contact.placement?.fingers ? ' · ' + contact.placement.fingers + ' 指' : '')} · ${[contact.point.x, contact.point.y, contact.point.z].map(format).join(' / ')} m · ${format(2 * footprint.x)} × ${format(2 * footprint.y)} m / ${Math.round(footprint.angle * 180 / Math.PI)}° · 位置 ${Math.round(contact.quality * 100)}% · K_fit ${fit.toFixed(2)}`).join(' ｜ ');
    const value = content || '当前无接触';
    if (occupancy.textContent !== value) occupancy.textContent = value;
  };
  const originals = structuredClone(sim.wall.holds);
  const makeLabel = (name: string, control: HTMLElement) => {
    const label = document.createElement('label');
    label.append(name, control);
    fields.append(label);
  };
  const makeSelect = (name: string, items: readonly string[]) => {
    const node = document.createElement('select');
    node.name = name;
    for (const item of items) node.add(new Option(item, item));
    makeLabel(name, node);
    return node;
  };
  const holdType = makeSelect('类型', types);
  const shape = makeSelect('形状', shapes);
  const model = makeSelect('三维模型', []);
  function modelChoices(type: string, selected?: HoldModel): void {
    const family = type === 'Edge' ? 'Rail' : type === 'Foothold' ? 'Micro' : type;
    model.replaceChildren(new Option('既有轮廓', ''), ...Object.entries(HOLD_MODELS)
      .filter(([, item]) => item.family === family).map(([id, item]) => new Option(item.label, id)));
    model.value = selected ?? '';
  }
  holdType.addEventListener('change', () => modelChoices(holdType.value));
  const panelSelect = sim.wallPanels.length ? makeSelect('墙段', sim.wallPanels.map((panel) => panel.segment.id)) : null;
  const entry = Object.fromEntries(Object.entries(numeric).map(([id, [label, lo, hi, step]]) => {
    const node = document.createElement('input');
    const { minX, maxX, minY, maxY } = sim.wall.bounds;
    Object.assign(node, { name: id, type: 'number',
      min: String(id === 'x' ? minX : id === 'y' ? minY : lo), max: String(id === 'x' ? maxX : id === 'y' ? maxY : hi),
      step: String(step), required: true });
    makeLabel(label, node);
    return [id, node];
  })) as Record<keyof typeof numeric, HTMLInputElement>;
  const checks = Object.fromEntries(Object.entries(flags).map(([id, label]) => {
    const node = document.createElement('input');
    Object.assign(node, { name: id, type: 'checkbox' });
    makeLabel(label, node);
    return [id, node];
  })) as Record<Flag, HTMLInputElement>;
  const allowSwap = document.createElement('input');
  allowSwap.type = 'checkbox';
  allowSwap.name = 'allowSwap';
  makeLabel('允许同类换点', allowSwap);
  const flagsList = Object.keys(flags) as Flag[];
  for (const hold of sim.wall.holds) selector.add(new Option(hold.id, hold.id));
  const current = () => sim.wall.holds.find((hold) => hold.id === selector.value)!;
  const limits = () => {
    const panel = sim.wallPanels.find((item) => item.segment.id === panelSelect?.value);
    if (!panel) return;
    entry.x.min = String(-panel.segment.width / 2);
    entry.x.max = String(panel.segment.width / 2);
    entry.y.min = '0';
    entry.y.max = String(panel.segment.length);
  };
  panelSelect?.addEventListener('change', limits);
  function fill(): void {
    const hold = current();
    holdType.value = hold.type;
    shape.value = hold.shape;
    modelChoices(hold.type, hold.model);
    if (panelSelect) { panelSelect.value = hold.wallRegion; limits(); }
    const { position, size, effective, preferredDirection } = hold;
    const policy = contactCapacity(hold);
    const { hand = CONTACT_FIT.footprint.hand, foot = CONTACT_FIT.footprint.foot } = policy.footprint ?? {};
    const values: Record<keyof typeof numeric, number> = {
      x: position.x, y: position.y, z: position.z, baseDepth: hold.baseDepth ?? 0,
      sizeX: size.x, sizeY: size.y, rotation: hold.rotationDeg,
      extentX: effective.x, extentY: effective.y, grip: hold.grip, foot: hold.step, edge: hold.edgeQuality, positionFalloff: hold.positionFalloff,
      directionFalloff: hold.directionFalloff, dirX: preferredDirection.x, dirY: preferredDirection.y, dirZ: preferredDirection.z,
      tolerance: hold.toleranceDeg, friction: hold.friction,
      maxHandContacts: policy.maxHandContacts, maxFootContacts: policy.maxFootContacts, maxTotalContacts: policy.maxTotalContacts,
      handX: hand.x, handY: hand.y, footX: foot.x, footY: foot.y,
      impact: Math.round(Number(hold.impactTolerance ?? hold.extensions.impactTolerance ?? HOLD_SUPPORT[hold.type].impact) * 100) / 100,
    };
    for (const key of Object.keys(values) as (keyof typeof numeric)[]) entry[key].value = String(values[key]);
    for (const key of flagsList) checks[key].checked = key === 'onRoute' ? hold.onRoute !== false : hold[key];
    checks.match.checked = policy.allowMatch;
    allowSwap.checked = policy.allowSwap;
    const hands = contactPatchesFor(hold, 'hand'), feet = contactPatchesFor(hold, 'foot');
    kind.textContent = `${hold.type} · ${hold.wallRegion} · 推荐 ${recommendedUsage(hold)} · 手区 ${hands?.length ?? '整面'} / 脚区 ${feet?.length ?? '整面'}`;
  }
  const n = (key: keyof typeof numeric) => entry[key].valueAsNumber;
  const apply = (patch: Partial<Hold>) => {
    if (sim.editHold(current().id, patch)) { fill(); onChange(); }
    note.textContent = sim.notice.text;
    refreshOccupancy();
  };
  selector.addEventListener('change', () => { note.textContent = ''; fill(); refreshOccupancy(); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    apply({
      type: holdType.value as HoldType, shape: shape.value as Hold['shape'], position: v(n('x'), n('y'), n('z')), baseDepth: n('baseDepth'),
      model: (model.value || undefined) as HoldModel | undefined,
      size: { x: n('sizeX'), y: n('sizeY') }, effective: { x: n('extentX'), y: n('extentY') }, rotationDeg: n('rotation'),
      grip: n('grip'), step: n('foot'), edgeQuality: n('edge'), positionFalloff: n('positionFalloff'), directionFalloff: n('directionFalloff'),
      preferredDirection: v(n('dirX'), n('dirY'), n('dirZ')), toleranceDeg: n('tolerance'), friction: n('friction'),
      impactTolerance: n('impact'), hands: checks.hands.checked, feet: checks.feet.checked, match: checks.match.checked, palmPush: checks.palmPush.checked,
      contactCapacity: { allowMatch: checks.match.checked, allowSwap: allowSwap.checked,
        maxHandContacts: n('maxHandContacts'), maxFootContacts: n('maxFootContacts'), maxTotalContacts: n('maxTotalContacts'),
        footprint: { hand: { x: n('handX'), y: n('handY') }, foot: { x: n('footX'), y: n('footY') } } },
      wallRegion: panelSelect?.value ?? current().wallRegion, onRoute: checks.onRoute.checked,
    });
  });
  document.querySelector<HTMLButtonElement>('#default-hold')!.addEventListener('click', () => {
    const original = originals.find((hold) => hold.id === current().id)!;
    apply({ ...original, baseDepth: original.baseDepth ?? 0, impactTolerance: original.impactTolerance, contactCapacity: original.contactCapacity });
  });
  fill();
  return refreshOccupancy;
}

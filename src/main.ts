import './styles.css';
import { ActionPlan } from './action-plan.ts';
import type { ActionMode } from './action-plan.ts';
import { FixedClock } from './clock.ts';
import { DEFAULT_ABILITIES, DEFAULT_BODY, ENERGY, LOAD, POSE, WORLD } from './config.ts';
import { staminaRate } from './energy.ts';
import { mountHoldEditor } from './hold-editor.ts';
import { InputController } from './input.ts';
import { wireLandscape } from './landscape.ts';
import { deg, length, rad, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { ABILITIES, LIMBS, limbMap } from './model.ts';
import type { Abilities, Ability, Body, Limb, LimbPhase } from './model.ts';
import { Renderer } from './renderer.ts';
import type { Overlays } from './renderer.ts';
import { LIMB_LABELS, Simulation } from './simulation.ts';
import type { Preview } from './simulation.ts';
import { TEST_WALL } from './test-wall.ts';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };
const pct = (value: number) => `${Math.round(value * 100)}%`;
const vector = (point: Vec3, precision = 2) => [point.x, point.y, point.z].map((n) => n.toFixed(precision)).join(' / ');
const meterHeading: Record<LimbPhase, string> = { Attached: '接触', Free: '自由', Moving: '出手', Adjusting: '微调', Slipping: '脱落中' };

const sim = new Simulation(TEST_WALL);
const game = get('game');
const canvas = get<HTMLCanvasElement>('wall-canvas');
const renderer = new Renderer(canvas, sim.wall.holds);
const force = get<HTMLInputElement>('force-range');
const stick = get<HTMLDivElement>('stick');
const charge = get<HTMLButtonElement>('charge');
let previewDirty = true;
const plan = new ActionPlan();
const dialog = get<HTMLDialogElement>('debug-dialog');
let overviewMode = true;
let portraitBlocked = false;
let hasStarted = false;
const gameplayAllowed = () => !overviewMode && !portraitBlocked && !dialog.open && !sim.paused;
const input = new InputController(sim, renderer, { stick, range: force, charge, canvas }, {
  enabled: gameplayAllowed,
  changed: () => { previewDirty = true; },
  confirm: (intent, fromCharge) => fromCharge && plan.mode !== 'single' ? plan.record(sim, intent) : plan.execute(sim, intent),
});

const pause = get<HTMLButtonElement>('pause');
const reset = get<HTMLButtonElement>('reset');
const overview = get<HTMLButtonElement>('overview');
const overviewSheet = get('overview-sheet');
const begin = get<HTMLButtonElement>('begin');
const record = get<HTMLButtonElement>('record');
const clearPlan = get<HTMLButtonElement>('clear-plan');
const planLine = get('plan-line');
const planEntries = get('plan-entries');
const planModes = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-mode]'));
const adjust = get<HTMLButtonElement>('adjust');
const rest = get<HTMLButtonElement>('rest');
const release = get<HTMLButtonElement>('release');
const execute = get<HTMLButtonElement>('execute');
const executeActions = execute.parentElement!;
const bones = get<HTMLInputElement>('bones');
const overlays = { bones, targets: get<HTMLInputElement>('draw-targets'), com: get<HTMLInputElement>('draw-com'), gravity: get<HTMLInputElement>('draw-gravity'),
  support: get<HTMLInputElement>('draw-support'), preferred: get<HTMLInputElement>('draw-preferred'), quality: get<HTMLInputElement>('draw-quality'), range: get<HTMLInputElement>('draw-range') };
const angle = get<HTMLInputElement>('angle');
const depth = get<HTMLInputElement>('depth');
const autoDepth = get<HTMLButtonElement>('auto-depth');
const selected = get('selected-limb');
const notice = get('notice');
const forceValue = get('force-value');
const directionValue = get('direction-value');
const distanceValue = get('preview-distance');
const holdValue = get('preview-hold');
const statusValue = get('preview-status');
const angleValue = get('angle-value');
const wallType = get('wall-type');
const depthValue = get('depth-value');
const simState = get('sim-state');
const simTime = get('sim-time');
const simFps = get('sim-fps');
const globalState = get('global-state');
const limbButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-limb]'));
const poseButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-shift]'));

angle.min = String(WORLD.minWallDeg);
angle.max = String(WORLD.maxWallDeg);
angle.value = String(sim.wallAngle);
depth.min = String(POSE.minDepth * 100);
depth.max = String(POSE.maxDepth * 100);
get('wall-title').textContent = TEST_WALL.label;
get('overview-summary').textContent = `${sim.wall.holds.length} 个岩点 · ${TEST_WALL.label}`;

for (const button of limbButtons) button.addEventListener('click', () => input.select(button.dataset.limb as Limb));
execute.addEventListener('click', () => input.fire());
pause.addEventListener('click', () => {
  sim.paused = !sim.paused;
  suspendTiming();
  sim.say(sim.paused ? '已暂停。可调整墙角、重心和离墙距离进行对比。' : '模拟继续。');
});
function setOverview(show: boolean): void {
  overviewMode = show;
  game.dataset.overview = String(show);
  if (show) {
    renderer.camera.overview();
    renderer.camera.update(0, sim.rig.centerOfMass, true);
  } else renderer.camera.follow();
  suspendTiming();
}
begin.addEventListener('click', () => {
  hasStarted = true;
  sim.paused = false;
  setOverview(false);
  stick.focus({ preventScroll: true });
});
overview.addEventListener('click', () => setOverview(true));
reset.addEventListener('click', () => {
  input.adjust = false;
  plan.clear();
  sim.reset();
  sim.paused = false;
  hasStarted = false;
  setOverview(true);
});
get<HTMLButtonElement>('debug-open').addEventListener('click', () => {
  dialog.showModal();
  suspendTiming();
});
get<HTMLButtonElement>('debug-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', suspendTiming);
for (const button of planModes) button.addEventListener('click', () => {
  input.clearGestures();
  plan.setMode(button.dataset.mode as ActionMode);
  previewDirty = true;
});
record.addEventListener('click', () => { plan.record(sim, input.intent()); previewDirty = true; });
clearPlan.addEventListener('click', () => { plan.clear(); previewDirty = true; });
adjust.addEventListener('click', () => input.toggleAdjust());
rest.addEventListener('click', () => { sim.toggleRest(input.selected); previewDirty = true; });
release.addEventListener('click', () => { sim.release(input.selected); input.adjust = false; previewDirty = true; });
angle.addEventListener('input', () => { sim.setWallAngle(angle.valueAsNumber); previewDirty = true; });
depth.addEventListener('input', () => { sim.setDepth(depth.valueAsNumber / 100); previewDirty = true; });
autoDepth.addEventListener('click', () => { sim.setDepth(null); previewDirty = true; });
const halfStep = POSE.manualStep;
const shifts: Record<string, [Vec3, number]> = {
  left: [v(-halfStep), 0], right: [v(halfStep), 0], up: [v(0, halfStep), 0], down: [v(0, -halfStep), 0],
  leanLeft: [v(), rad(POSE.manualLean)], leanRight: [v(), -rad(POSE.manualLean)],
};
for (const button of poseButtons) button.addEventListener('click', () => { sim.shiftBody(...shifts[button.dataset.shift!]); previewDirty = true; });

const abilityLabels: Record<Ability, string> = {
  Strength: '力量', Grip: '指力', Power: '爆发力', Core: '核心', Flexibility: '柔韧性',
  Balance: '平衡', Coordination: '协调', Endurance: '耐力', Recovery: '恢复能力',
};
const bodyLabels: Record<keyof Body, [string, number, number, number]> = {
  heightCm: ['身高 cm', 125, 225, 1], armSpanCm: ['臂展 cm', 100, 245, 1], weightKg: ['体重 kg', 35, 155, 0.5],
  legLengthCm: ['腿长 cm', 55, 140, 1], upperArmCm: ['上臂 cm', 19, 46, 0.5], forearmCm: ['前臂 cm', 18, 43, 0.5],
  thighCm: ['大腿 cm', 28, 62, 0.5], shinCm: ['小腿 cm', 25, 58, 0.5], shoulderRangeDeg: ['肩限位 °', 70, 172, 1],
  hipRangeDeg: ['髋限位 °', 65, 172, 1], elbowMinDeg: ['肘最小弯曲 °', 1, 30, 1], elbowMaxDeg: ['肘最大弯曲 °', 80, 172, 1],
  kneeMinDeg: ['膝最小弯曲 °', 1, 35, 1], kneeMaxDeg: ['膝最大弯曲 °', 85, 172, 1],
};
const bodyKeys = Object.keys(bodyLabels) as (keyof Body)[];

function field(parent: HTMLElement, key: string, name: string, value: number, min: number, max: number, step: number): HTMLInputElement {
  const label = document.createElement('label');
  const node = document.createElement('input');
  node.name = key;
  node.type = 'number';
  node.value = String(value);
  node.min = String(min);
  node.max = String(max);
  node.step = String(step);
  node.required = true;
  label.append(name, node);
  parent.append(label);
  return node;
}

const abilities = Object.fromEntries(ABILITIES.map((key) => [key, field(get('ability-fields'), key, abilityLabels[key], sim.abilities[key], 0, 100, 1)])) as Record<Ability, HTMLInputElement>;
const bodies = Object.fromEntries(bodyKeys.map((key) => {
  const [name, min, max, step] = bodyLabels[key];
  return [key, field(get('body-fields'), key, name, sim.body[key], min, max, step)];
})) as Record<keyof Body, HTMLInputElement>;

get<HTMLFormElement>('profile-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const nextAbilities = Object.fromEntries(ABILITIES.map((key) => [key, abilities[key].valueAsNumber])) as Abilities;
  const nextBody = Object.fromEntries(bodyKeys.map((key) => [key, bodies[key].valueAsNumber])) as Body;
  if (sim.reset(nextBody, nextAbilities)) {
    input.clearGestures();
    input.adjust = false;
    plan.clear();
    hasStarted = false;
    setOverview(true);
    sim.say('已应用角色参数并重置姿态。', 'ok');
  }
  text(get('profile-note'), sim.notice.text);
  previewDirty = true;
});
get<HTMLButtonElement>('default-profile').addEventListener('click', () => {
  for (const key of ABILITIES) abilities[key].value = String(DEFAULT_ABILITIES[key]);
  for (const key of bodyKeys) bodies[key].value = String(DEFAULT_BODY[key]);
  sim.reset(DEFAULT_BODY, DEFAULT_ABILITIES);
  input.adjust = false;
  plan.clear();
  hasStarted = false;
  setOverview(true);
  text(get('profile-note'), '已恢复默认角色参数。');
});

mountHoldEditor(sim, () => { renderer.updateHolds(sim.wall.holds); previewDirty = true; });

const cards = limbMap((id) => {
  const hud = document.createElement('div');
  hud.className = 'hud-limb';
  hud.dataset.limb = id;
  hud.innerHTML = `<div><span>${LIMB_LABELS[id]}</span><strong data-energy>100</strong></div><div class="meter" aria-hidden="true"><i></i></div>`;
  get('limb-metrics').append(hud);
  const card = document.createElement('article');
  card.className = 'limb-stat';
  card.dataset.limb = id;
  card.innerHTML = `<header><strong><i class="limb-dot"></i>${LIMB_LABELS[id]}</strong><span data-phase></span></header><div class="limb-load">体力 <b data-detail-energy></b> · 负荷 <b data-load></b> / 能力 <b data-capacity></b> <b data-ratio></b></div>`;
  get('limb-details').append(card);
  const row = document.createElement('tr');
  const label = document.createElement('th');
  label.scope = 'row';
  label.textContent = LIMB_LABELS[id];
  row.append(label);
  const cells = Array.from({ length: 15 }, () => document.createElement('td'));
  row.append(...cells);
  get('force-rows').append(row);
  return { hud, card, cells, phase: card.querySelector<HTMLElement>('[data-phase]')!, energy: hud.querySelector<HTMLElement>('[data-energy]')!, meter: hud.querySelector<HTMLElement>('.meter i')!,
    detailEnergy: card.querySelector<HTMLElement>('[data-detail-energy]')!, demand: card.querySelector<HTMLElement>('[data-load]')!, capacity: card.querySelector<HTMLElement>('[data-capacity]')!, ratio: card.querySelector<HTMLElement>('[data-ratio]')! };
});

function metric(label: string): HTMLElement {
  const block = document.createElement('div');
  const caption = document.createElement('span');
  caption.textContent = label;
  const output = document.createElement('strong');
  block.append(caption, output);
  get('physics-metrics').append(block);
  return output;
}
const stats = {
  center: metric('重心 XYZ · m'), pelvis: metric('骨盆 XYZ · m'), body: metric('躯干 XYZ · m'), depth: metric('骨盆 / 躯干 Z · cm'),
  gravity: metric('重力 XYZ · U'), forceError: metric('剩余力 · U'), momentError: metric('剩余力矩 · U·m'), total: metric('接触合力幅值之和 / 重量 · U'),
  tension: metric('身体张力 / 横倾 / 俯仰'), unstable: metric('全身失稳值'), motion: metric('当前动作'), speed: metric('移动速度 · m/s'),
};

function updateInterface(aim: Preview, fps: number): void {
  const selection = input.selected;
  const limb = sim.limbs[selection];
  if (!limb.contact && input.adjust) input.adjust = false;
  const changing = sim.phase !== 'Climbing' || !!sim.motion || plan.running;
  const ready = gameplayAllowed() && !changing;
  const dual = plan.mode !== 'single';
  for (const button of limbButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.limb === selection));
    button.disabled = !ready;
  }
  text(selected, LIMB_LABELS[selection]);
  pause.setAttribute('aria-pressed', String(sim.paused));
  text(pause, sim.paused ? '继续' : '暂停');
  pause.disabled = overviewMode;
  overview.setAttribute('aria-pressed', String(overviewMode));
  overview.disabled = overviewMode;
  overviewSheet.hidden = !overviewMode;
  text(begin, hasStarted ? '继续攀爬' : '开始攀爬');
  adjust.setAttribute('aria-pressed', String(input.adjust));
  rest.setAttribute('aria-pressed', String(limb.resting));
  adjust.disabled = !ready || !limb.contact;
  release.disabled = !ready || !limb.contact;
  rest.disabled = !ready || limb.phase === 'Slipping';
  execute.disabled = !ready || input.charging || (dual && !plan.ready);
  charge.disabled = !ready;
  force.disabled = !ready;
  stick.setAttribute('aria-disabled', String(!gameplayAllowed()));
  for (const button of planModes) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === plan.mode));
    button.disabled = !ready;
  }
  planLine.hidden = record.hidden = !dual;
  executeActions.dataset.dual = String(dual);
  record.disabled = !ready || input.charging;
  clearPlan.disabled = !ready || !plan.entries.length;
  text(execute, dual ? (plan.mode === 'sync' ? '同步执行' : '顺序执行') : '执行');
  const planSummary = plan.entries.map((entry) => `${LIMB_LABELS[entry.limb]} ${Math.round(entry.force * 100)}%`).join(plan.mode === 'sequence' ? ' → ' : ' + ');
  text(planEntries, planSummary || '录入两个肢体');
  planEntries.title = planSummary;
  depth.disabled = changing;
  autoDepth.disabled = sim.manualDepth === null;
  poseButtons.forEach((button) => { button.disabled = changing; });
  const currentForce = Math.round(input.force * 100);
  if (force.valueAsNumber !== currentForce) force.value = String(currentForce);
  text(forceValue, `${currentForce}%`);
  charge.dataset.active = String(input.charging);
  text(charge, input.charging ? (dual ? '松开录入' : '松开执行') : '蓄力');
  const angleFromUp = Math.round((deg(Math.atan2(input.direction.x, input.direction.y)) + 360) % 360) % 360;
  text(directionValue, `${angleFromUp}°`);
  stick.style.setProperty('--dx', `${input.direction.x * 102}%`);
  stick.style.setProperty('--dy', `${-input.direction.y * 102}%`);
  text(distanceValue, overviewMode ? '—' : `${Math.round(aim.distance * 100)} cm`);
  text(holdValue, overviewMode ? '—' : aim.possibleContact?.hold.id ?? '—');
  text(statusValue, overviewMode ? '预览' : sim.motion ? '动作中' : aim.pose ? '可达' : '受限');
  statusValue.dataset.tone = overviewMode || aim.pose || sim.motion ? 'normal' : 'warn';
  statusValue.title = aim.reason || '根据当前接触求解姿态';
  text(notice, sim.notice.text);
  notice.dataset.tone = sim.notice.level;
  const currentAngle = sim.wallAngle;
  text(angleValue, `${currentAngle}°`);
  text(wallType, `墙角 ${currentAngle}°`);
  wallType.title = currentAngle < 0 ? 'Slab 平衡墙' : currentAngle === 0 ? '垂直墙' : currentAngle === 90 ? '水平屋檐' : '仰角墙';
  if (document.activeElement !== depth) depth.value = String((sim.manualDepth ?? sim.pose.pelvis.z) * 100);
  text(depthValue, `${(sim.pose.pelvis.z * 100).toFixed(1)} cm`);
  text(simFps, fps ? `${Math.round(fps)} FPS` : '— FPS');
  const count = LIMBS.filter((id) => sim.limbs[id].contact).length;
  text(simState, overviewMode ? '全墙预览' : sim.paused ? '已暂停' : sim.phase === 'Falling' ? '掉落中' : sim.phase === 'Ground' ? '尝试结束' : `${count} 点支撑`);
  text(simTime, `${sim.time.toFixed(1)}s`);
  text(globalState, `稳定性 ${pct(Math.min(sim.loads.stability, 1 - sim.unstable / LOAD.instabilityMax))}`);
  globalState.dataset.tone = sim.loads.stability < 0.6 ? 'warn' : 'normal';
  for (const id of LIMBS) {
    const state = sim.limbs[id];
    const load = sim.loads.limbs[id];
    const chain = sim.rig.limbs[id];
    const panel = cards[id];
    panel.card.dataset.focus = String(id === selection);
    panel.hud.dataset.focus = String(id === selection);
    text(panel.phase, `${state.contact?.hold.id ?? meterHeading[state.phase]}${state.phase === 'Adjusting' || state.phase === 'Slipping' ? ` · ${meterHeading[state.phase]}` : ''}${state.resting ? ' · 休' : ''}`);
    text(panel.energy, `${Math.round(state.stamina)}`);
    text(panel.detailEnergy, state.stamina.toFixed(1));
    panel.meter.style.transform = `scaleX(${state.stamina / ENERGY.max})`;
    text(panel.demand, load.demand.toFixed(1));
    text(panel.capacity, load.capacity.toFixed(1));
    text(panel.ratio, `· ${pct(load.ratio)}`);
    const target = sim.motion?.trajectories.find((item) => item.id === id)?.to ?? state.contact?.point ?? state.point;
    const rawRate = staminaRate(id, state, load, sim.abilities);
    const rate = !gameplayAllowed() || sim.phase !== 'Climbing' || (state.stamina === ENERGY.max && rawRate > 0) || (state.stamina === 0 && rawRate < 0) ? 0 : rawRate;
    const values = [state.contact ? `${meterHeading[state.phase]} · ${state.contact.hold.id}` : meterHeading[state.phase], vector(target), vector(chain.end), state.contact ? vector(state.contact.point) : '—',
      state.contact ? load.holdQuality.toFixed(2) : '—', state.contact ? pct(load.positionQuality) : '—', load.preferredDirection ? vector(load.preferredDirection) : '—',
      load.actualDirection ? vector(load.actualDirection) : '—', load.angleErrorDeg === null ? '—' : `${load.angleErrorDeg.toFixed(1)}°`, state.contact ? pct(load.directionQuality) : '—',
      vector(load.force, 1), `${Math.round(deg(chain.baseAngle))}° / ${Math.round(deg(chain.flex))}°`, load.muscle.toFixed(1),
      rate.toFixed(2), state.strain.toFixed(1)];
    panel.cells.forEach((cell, index) => text(cell, values[index]));
  }
  text(stats.center, vector(sim.rig.centerOfMass));
  text(stats.pelvis, vector(sim.pose.pelvis));
  text(stats.body, vector(sim.rig.chest));
  text(stats.depth, `${(sim.pose.pelvis.z * 100).toFixed(1)} / ${(sim.rig.chest.z * 100).toFixed(1)}`);
  text(stats.gravity, vector(sim.loads.gravity, 1));
  text(stats.forceError, `${sim.loads.forceError.toFixed(2)} · ${pct(sim.loads.normalizedForce)}`);
  text(stats.momentError, `${sim.loads.momentError.toFixed(2)} · ${pct(sim.loads.normalizedMoment)}`);
  text(stats.total, `${sim.loads.externalMagnitude.toFixed(1)} / ${length(sim.loads.gravity).toFixed(1)}`);
  text(stats.tension, `${sim.loads.tension.toFixed(1)} / ${Math.round(deg(sim.pose.lean))}° / ${Math.round(deg(sim.pose.pitch))}°`);
  text(stats.unstable, sim.unstable.toFixed(1));
  const move = sim.motion?.trajectories[0];
  text(stats.motion, overviewMode ? '全墙预览' : move ? `${sim.motion!.trajectories.length === 2 ? '同步' : LIMB_LABELS[move.id]}${move.adjusting ? '微调' : '出手'} · ${sim.kinematics.actionTime.toFixed(2)}s` : sim.phase === 'Climbing' ? '保持姿态' : sim.phase === 'Falling' ? `掉落 · ${sim.airTime.toFixed(2)}s` : '已落地');
  text(stats.speed, vector(sim.kinematics.velocity));
}

let preview = sim.preview(input.intent());
let queued: { limb: Limb; preview: Preview; order: number | null }[] = [];
let last: number | undefined;
let fps = 0;
let uiTime = 0;
let previewTime = 0;
const clock = new FixedClock();
function suspendTiming(): void {
  last = undefined;
  clock.clear();
  input.clearGestures();
  previewDirty = true;
  updateInterface(preview, fps);
}
document.addEventListener('visibilitychange', suspendTiming);
new ResizeObserver(() => { renderer.resize(); input.clearGestures(); }).observe(canvas);
wireLandscape(game, get('rotate-prompt'), get<HTMLButtonElement>('try-landscape'), get('rotate-help'), (blocked) => {
  portraitBlocked = blocked;
  if (blocked && dialog.open) dialog.close();
  suspendTiming();
});

function frame(now: number): void {
  const elapsed = (now - (last ?? now)) / 1000;
  last = now;
  if (document.hidden) { requestAnimationFrame(frame); return; }
  if (elapsed > 0 && elapsed < 0.21) fps = fps ? fps * 0.91 + (1 / elapsed) * 0.09 : 1 / elapsed;
  input.update(now);
  if (gameplayAllowed()) clock.advance(elapsed, (seconds) => { sim.step(seconds); plan.step(sim); });
  renderer.track(sim.rig, elapsed);
  previewTime += elapsed;
  uiTime += elapsed;
  if (previewTime > (previewDirty ? 0.036 : 0.14)) {
    preview = sim.preview(input.intent());
    queued = plan.entries.map((intent, index) => ({ limb: intent.limb, preview: sim.preview(intent), order: plan.mode === 'sequence' ? index + 1 : null }));
    previewDirty = false;
    previewTime = 0;
  }
  const view = Object.fromEntries(Object.entries(overlays).map(([key, node]) => [key, node.checked])) as Overlays;
  renderer.draw(sim, input.selected, preview, view, queued);
  if (uiTime > 0.055) { updateInterface(preview, fps); uiTime = 0; }
  requestAnimationFrame(frame);
}

updateInterface(preview, fps);
requestAnimationFrame(frame);

import './styles.css';
import './gameplay-hud.css';
import { FixedClock } from './clock.ts';
import { ClimbSound } from './climb-sound.ts';
import { DYNO } from './dynamic-config.ts';
import { STRAIN_FEEDBACK, StrainFeedback } from './strain-feedback.ts';
import { DEFAULT_BODY, ENERGY, LOAD, POSE, WORLD } from './config.ts';
import { ACTION_LABELS, CHARGE_ACTIONS } from './climb-motion.ts';
import { WALL_DISTANCE_LIMITS, WALL_VIEW_LIMITS } from './wall-projection.ts';
import type { ProjectionMode } from './wall-projection.ts';
import { ACTOR_OCCLUSION } from './climb-visibility.ts';
import { mountPoseDebug } from './pose-debug.ts';
import { mountHoldEditor } from './hold-editor.ts';
import { InputController } from './input.ts';
import { contactTraceLabel, mountAssistDebug } from './assist-debug.ts';
import { FullscreenManager } from './fullscreen-manager.ts';
import { ViewportManager } from './viewport-manager.ts';
import { protectGameGestures } from './game-gestures.ts';
import { mountAppInstallation, standaloneApp } from './install-app.ts';
import { deg, length, rad, v } from './math.ts';
import type { Vec3 } from './math.ts';
import { isHand, LIMBS, limbMap } from './model.ts';
import type { Limb, LimbPhase } from './model.ts';
import { abilityPreset, ABILITY_PRESETS, BODY_ABILITIES, BODY_GROWTH, readAbility } from './support-profile.ts';
import type { AbilityProfile } from './support-profile.ts';
import type { GrowthAttribute } from './growth.ts';
import { mountSupportDebug } from './support-debug.ts';
import { currentSupports, describeSupportReserve } from './support-loads.ts';
import { failureHint } from './action-failure.ts';
import { Renderer } from './renderer.ts';
import type { Overlays } from './renderer.ts';
import type { RoutePreview3D, RouteView } from './route-preview.ts';
import { LIMB_LABELS, Simulation } from './simulation.ts';
import type { ContactFeedbackMode } from './contact-feedback.ts';
import { PERFECT_LOCK } from './contact-feedback.ts';
import { contactOutlines } from './holds.ts';
import { holdModel, holdName } from './hold-models.ts';
import type { ClimbInputState } from './simulation.ts';
import type { Preview } from './simulation.ts';
import { BODY_BUILDS, bodyFromBuild, buildFromHeight } from './body-profile.ts';
import type { BodyBuild } from './body-profile.ts';
import { GameplayHUD, hudStyle } from './gameplay-hud.ts';
import { mountGameplaySettings } from './gameplay-settings.ts';
import { FOLDED_ROUTE, PRIMER_ROUTE, ROUTES, ROUTE_STYLES } from './route-data.ts';
import { RouteGameplay } from './route-gameplay.ts';
import { RouteHistory } from './route-results.ts';
import type { RouteResult } from './route-results.ts';
import { reachSnapshot } from './reach-inspection.ts';
import { prepareWholeBodyLab, replayWholeBodyLab, WHOLE_BODY_LABS, wholeBodyLab, wholeBodyLabProfile } from './whole-body-lab.ts';

const get = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (element: HTMLElement, value: string) => { if (element.textContent !== value) element.textContent = value; };
const pct = (value: number) => `${Math.round(value * 100)}%`;
const meterHeading: Record<LimbPhase, string> = { Attached: '接触', Free: '自由', Moving: '出手', Adjusting: '微调', Slipping: '脱落中' };

const query = new URLSearchParams(location.search);
const developerLab = query.get('dev') === '1' ? wholeBodyLab(query.get('lab')) : undefined;
const availableRoutes = ROUTES.filter((route) => route.status === 'available');
const requestedRoute = developerLab?.route ?? availableRoutes.find((route) => route.id === query.get('route'));
const route = requestedRoute ?? availableRoutes[0] ?? FOLDED_ROUTE;
const history = new RouteHistory();
const sim = new Simulation(route, { geometryOnly: true });
if (developerLab) sim.setAbilityProfile(wholeBodyLabProfile(developerLab, query.get('rating')));
const gameplay = new RouteGameplay(sim, route, history);
const game = get('game');
const canvas = get<HTMLCanvasElement>('wall-canvas');
const renderer = new Renderer(canvas, sim.wall, sim.holdVolumes, sim.wallPanels);
const characterMode = get<HTMLSelectElement>('character-mode');
const characterDensity = get<HTMLInputElement>('character-density');
const characterMetrics = get('character-metrics');
function applyCharacterMode(): void {
  const mode = characterMode.value;
  characterDensity.disabled = mode !== 'pixel';
  if (mode === 'original' || mode === 'model' || mode === 'pixel') void renderer.setCharacterMode(mode);
}
characterMode.addEventListener('change', applyCharacterMode);
characterDensity.addEventListener('input', () => {
  renderer.setCharacterPixelHeight(characterDensity.valueAsNumber);
  text(get('character-density-value'), characterDensity.value + ' px');
});
const sound = new ClimbSound();
const strain = new StrainFeedback();
const vignette = get('strain-vignette');
const settingsPanel = get<HTMLDialogElement>('play-settings');
const pauseMenu = get<HTMLDialogElement>('pause-menu');
const settings = mountGameplaySettings(settingsPanel, game, sound, renderer);
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
renderer.strain = strain;
const dynoMetrics = get('dyno-metrics');
get<HTMLInputElement>('swing-damping').addEventListener('input', (e) => { DYNO.swingDamping = (e.target as HTMLInputElement).valueAsNumber; });
get<HTMLInputElement>('swing-visual').addEventListener('input', (e) => { DYNO.swingVisualGain = (e.target as HTMLInputElement).valueAsNumber; });
get<HTMLInputElement>('match-window').addEventListener('input', (e) => { DYNO.matchWindowScale = (e.target as HTMLInputElement).valueAsNumber; });
get<HTMLInputElement>('strain-start').addEventListener('input', (e) => { STRAIN_FEEDBACK.coreLight = (e.target as HTMLInputElement).valueAsNumber; });
window.addEventListener('pointerdown', () => sound.enable(), { once: true, passive: true });
window.addEventListener('keydown', () => sound.enable(), { once: true });
sim.events.subscribe((event) => {
  sound.play(event);
  renderer.feedback(event, reducedMotion.matches);
});
const stick = get<HTMLDivElement>('stick');
const limbButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-limb]'));
const liveMove = get('live-move');
const livePointers = get('live-pointer-metrics');
const stabilityOverlay = get('live-stability-metrics');
const drawStability = get<HTMLInputElement>('draw-stability-values');
const drawPointers = get<HTMLInputElement>('draw-pointers');
const browserMetrics = get('browser-metrics');
let previewDirty = true;
const dialog = get<HTMLDialogElement>('debug-dialog');
let replayLab: ReturnType<typeof replayWholeBodyLab>;
let overviewMode = false;
let portraitBlocked = false;
const gameplayAllowed = () => gameplay.canInput && !portraitBlocked && !dialog.open && !settingsPanel.open && !pauseMenu.open && !sim.paused;
const matchButton = get<HTMLButtonElement>('air-match');
const matchSeed = query.get('dev') === '1' && /^\d{1,10}$/.test(query.get('matchSeed') ?? '') ? Number(query.get('matchSeed')) : undefined;
const poseToggle = get<HTMLButtonElement>('pose-toggle');
const poseLabel = get('pose-subject-label');
const poseLimit = get('pose-limit');
const poseStatus = get('pose-status');
const hud = new GameplayHUD(limbButtons, { stick, dyno: get('dyno-ready'), charge: get('charge-readout'), match: matchButton,
  matchLayer: get('match-layer'), matchCue: get('match-cue'), stamina: get('overall-stamina'), matchSeed,
  matchExclusions: () => {
    const controls = [stick, ...limbButtons, poseToggle, get('play-pause'), get('play-retry'), get('settings-open'),
      get('debug-open'), get('top-control'), stabilityOverlay, get('play-route-name').closest('.hud-stats')!];
    const exclude = controls.filter((node) => node.getClientRects().length).map((node) => node.getBoundingClientRect());
    const body = [sim.rig.pelvis, sim.rig.head, sim.rig.chest, ...LIMBS.map((id) => sim.rig.limbs[id].end)].map((p) => renderer.clientPoint(p));
    if (body.length) {
      const x = body.map((p) => p.x), y = body.map((p) => p.y);
      exclude.push(new DOMRect(Math.min(...x) - 12, Math.min(...y) - 12, Math.max(...x) - Math.min(...x) + 24,
        Math.max(...y) - Math.min(...y) + 24));
    }
    const target = sim.dynamic?.goal ?? sim.dynamic?.matchStatus.candidate;
    if (target) {
      const p = renderer.clientPoint(target);
      exclude.push(new DOMRect(p.x - 30, p.y - 30, 60, 60));
    }
    return exclude;
  },
});
const reflectMatch = (now = performance.now()) => {
  const status = sim.dynamic?.matchStatus;
  hud.match(status, gameplayAllowed() && sim.canOperate, now);
  if (status?.available && !matchButton.hidden && hud.placedMatch) {
    sim.dynamic!.recordMatchScreen(status.id, hud.placedMatch, matchSeed);
  }
};
const useMatch = () => { if (gameplayAllowed() && sim.dynamic?.queueMatch()) reflectMatch(); };
matchButton.addEventListener('click', useMatch);
let matchTouch: { pointer: number; match?: number } | null = null;
matchButton.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'touch' && matchTouch === null) matchTouch = { pointer: event.pointerId, match: sim.dynamic?.matchStatus.id };
});
matchButton.addEventListener('pointerup', (event) => {
  if (matchTouch?.pointer !== event.pointerId) return;
  const current = matchTouch.match === sim.dynamic?.matchStatus.id;
  matchTouch = null;
  if (current && matchButton.contains(document.elementFromPoint(event.clientX, event.clientY))) useMatch();
});
for (const type of ['pointercancel', 'lostpointercapture'] as const) {
  matchButton.addEventListener(type, (event) => { if (matchTouch?.pointer === event.pointerId) matchTouch = null; });
}
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !dialog.open) sim.dynamic?.cancelMatch();
  const target = event.target;
  if (!event.repeat && event.code === 'KeyM' && !matchButton.hidden &&
    !(target instanceof HTMLElement && (target.matches('input,textarea,select') || target.isContentEditable))) {
    event.preventDefault();
    useMatch();
  }
});
const input = new InputController(sim, renderer, { stick, canvas, buttons: limbButtons }, {
  enabled: gameplayAllowed,
  changed: () => { previewDirty = true; },
});
poseToggle.addEventListener('click', () => input.togglePose());
function reflectPosture() {
  const subject = input.selected;
  const available = !isHand(subject);
  const active = available && input.poseMode;
  poseToggle.hidden = !available;
  poseToggle.disabled = !available;
  const report = sim.manualPosture && sim.manualPostureReport?.input.subject === subject ? sim.manualPostureReport : null;
  if (poseToggle.getAttribute('aria-pressed') !== String(active)) poseToggle.setAttribute('aria-pressed', String(active));
  poseStatus.hidden = !active;
  text(poseLabel, LIMB_LABELS[subject] + ' · 髋膝');
  const reason = report?.result?.reason;
  const limit = report?.outcome === 'busy' ? '摆荡中可调整自由腿'
    : report?.outcome === 'limited' && (reason === 'hold-obstacle' || reason === 'wall-clearance') ? '空间受限'
    : report?.reason === 'knee-bend-sector' ? '已到转动边界'
    : report?.outcome === 'limited' ? '当前方向受限'
    : report?.postureLimit === 'tension' ? '身体张力不足'
    : report?.postureLimit === 'strength' ? '支撑负荷较高' : '';
  poseLimit.hidden = !limit;
  text(poseLimit, limit);
}
protectGameGestures(document.querySelectorAll<HTMLElement>('[data-game-surface]'));
const fullscreen = new FullscreenManager(get<HTMLButtonElement>('fullscreen-toggle'),
  get<HTMLButtonElement>('try-landscape'), get('rotate-help'));
mountAppInstallation(get<HTMLButtonElement>('install-app'), get('install-help'));

const pause = get<HTMLButtonElement>('pause');
const reset = get<HTMLButtonElement>('reset');
const playPause = get<HTMLButtonElement>('play-pause');
const playRetry = get<HTMLButtonElement>('play-retry');
const debugOpen = get<HTMLButtonElement>('debug-open');
let devMode = query.get('dev') === '1';
const developerToggle = get<HTMLInputElement>('developer-toggle');
const overview = get<HTMLButtonElement>('overview');
const overviewSheet = get('overview-sheet');
const begin = get<HTMLButtonElement>('begin');
const routeBack = get<HTMLButtonElement>('route-back');
const routeSelection = get('route-selection');
const routeResult = get('route-result');
const routeProgress = get('route-progress');
text(get('play-route-name'), route.name);
text(get('play-difficulty'), route.difficulty);
const topPanel = get('top-control');
const topBar = get<HTMLProgressElement>('top-progress');
const sessionTitle = get('session-title');
const sessionSummary = get('overview-summary');
const refreshPoseDebug = mountPoseDebug(sim, () => ({ enabled: input.poseMode, subject: input.selected }));
const refreshAssistDebug = mountAssistDebug(sim, input, () => renderer.transparentParts, () => sound.latest,
  (limb) => renderer.contactMarkers(sim.rig, limb));
const refreshSupportDebug = mountSupportDebug(sim);
const release = get<HTMLButtonElement>('release');
const releaseAll = get<HTMLButtonElement>('release-all');
const debugLimb = get<HTMLSelectElement>('debug-limb');
const debugNote = get('debug-action-note');
const reachLevels = get('reach-levels');
get('reach-export').addEventListener('click', () => {
  const data = reachSnapshot(sim, input.selected, input.selectedTarget, input.heading, input.direction, renderer.view);
  const visualByLimb = limbMap((limb) => renderer.contactMarkers(sim.rig, limb));
  const dyno = { reading: sim.dynamic?.diagnostic, previous: sim.dynamic?.previousDynos, gesture: input.lastGesture, matchSeed };
  const url = URL.createObjectURL(new Blob([JSON.stringify({ ...data, controls: sim.exportControlSnapshot(),
    pointers: input.pointerState, dyno, visual: visualByLimb[input.selected], visualByLimb }, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `climber-${data.route}-reach-${new Date().toISOString().replaceAll(':', '-')}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});
const snapshotInput = get<HTMLInputElement>('reach-import');
snapshotInput.addEventListener('change', async () => {
  const file = snapshotInput.files?.[0];
  if (!file) return;
  snapshotInput.value = '';
  try {
    if (!gameplay.canInput) throw new Error('请先开始对应线路的开发者测试。');
    const source = JSON.parse(await file.text()).controls as ReturnType<Simulation['exportControlSnapshot']>;
    if (source?.version !== 1 || JSON.stringify(source.route) !== JSON.stringify(sim.wall)) throw new Error('快照与当前线路或岩点配置不一致。');
    const replay = get<HTMLInputElement>('reach-replay').checked;
    const frame = replay ? source.start : source.current;
    if (!frame) throw new Error('快照没有最近一次动作的起始数据。');
    input.clearGestures();
    if (!sim.restoreControlFrame(frame)) throw new Error('快照中的接触或骨骼未通过当前几何验证。');
    closeDebug();
    renderer.resetTracking();
    if (!replay) { sim.say('已载入快照。'); return; }
    if (source.intent) { sim.execute(source.intent); return; }
    const id = source.inputLimb;
    const frames = source.input.filter(({ direction, time }) => Number.isFinite(time + direction.x + direction.y));
    if (!id || !LIMBS.includes(id) || !frames.length || !sim.beginDirect(id)) { sim.say('快照没有可重放的摇杆输入。', 'warn'); return; }
    let index = 0;
    replayLab = () => {
      if (index >= frames.length || sim.directOwner !== id) { sim.endStatic(); return false; }
      sim.aimStatic(frames[index++].direction);
      return true;
    };
  } catch (error) { text(debugNote, error instanceof Error ? error.message : '快照载入失败。'); }
});
const bones = get<HTMLInputElement>('bones');
const overlays = { bones, manualPoles: get<HTMLInputElement>('draw-manual-poles'), areas: get<HTMLInputElement>('draw-contact-areas'), optimal: get<HTMLInputElement>('draw-optimal-areas'), colliders: get<HTMLInputElement>('draw-colliders'), assist: get<HTMLInputElement>('draw-assist'), targets: get<HTMLInputElement>('draw-targets'), com: get<HTMLInputElement>('draw-com'), gravity: get<HTMLInputElement>('draw-gravity'),
  rockSolids: get<HTMLInputElement>('draw-rock-solids'), supportForces: get<HTMLInputElement>('draw-support-forces'),
  avoidance: get<HTMLInputElement>('draw-avoidance'), endpointDetails: get<HTMLInputElement>('draw-contact-endpoints'),
  mass: get<HTMLInputElement>('draw-mass'), contacts: get<HTMLInputElement>('draw-contacts'), range: get<HTMLInputElement>('draw-range'),
  motion: get<HTMLInputElement>('draw-motion') };
const angle = get<HTMLInputElement>('angle');
const segmentSelect = get<HTMLSelectElement>('wall-segment');
const depth = get<HTMLInputElement>('depth');
const autoDepth = get<HTMLButtonElement>('auto-depth');
const notice = get('notice');
const gestureHint = get('gesture-hint');
const limbValue = get('preview-limb');
const directionValue = get('direction-value');
const distanceValue = get('preview-distance');
const holdValue = get('preview-hold');
const statusValue = get('preview-status');
const angleValue = get('angle-value');
const wallType = get('wall-type');
const depthValue = get('depth-value');
const simState = get('sim-state');
const simTime = get('sim-time');
const poseButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-shift]'));
const routeCanvas = get<HTMLCanvasElement>('route-canvas');
const routeNote = get('route-preview-note');
const routeHoldData = get('route-hold-data');
const viewButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-route-view]'));
let routePreview: RoutePreview3D | undefined;
let routeStatus: 'loading' | 'ready' | 'fallback' = 'loading';
let inspectedHold: string | null = null;

function reflectHold(holdId: string | null): void {
  inspectedHold = holdId;
  const volume = sim.holdVolumes.find((item) => item.id === holdId);
  if (!volume) { text(routeHoldData, '点按岩点查看尺寸'); return; }
  const { hold, depth } = volume;
  const cm = (meters: number) => (meters * 100).toFixed(1);
  const angle = hold.rotationDeg;
  const patches = [contactOutlines(volume, 'leftHand').length && '金色手区', contactOutlines(volume, 'leftFoot').length && '蓝色脚区']
    .filter(Boolean).join(' · ');
  const model = holdModel(hold);
  text(routeHoldData, `${hold.id} · ${holdName(hold)} (${model?.family ?? hold.type})\n${model ? model.label + ' · ' : ''}宽 ${cm(2 * hold.size.x)} × 高 ${cm(2 * hold.size.y)} cm\n凸出 ${cm(depth)} cm · ${angle < 0 ? '↻' : angle > 0 ? '↺' : ''}${Math.abs(angle)}°${patches ? '\n' + patches : ''}`);
}

function reflectRouteView(view: RouteView | null): void {
  for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.routeView === view));
}

function showRouteSurface(): void {
  const use3D = overviewMode && routeStatus === 'ready' && !!routePreview;
  routeCanvas.hidden = !use3D;
  canvas.hidden = use3D;
  routeHoldData.hidden = !use3D;
  game.dataset.routePreview = routeStatus;
  routeNote.hidden = !overviewMode;
  text(routeNote, routeStatus === 'loading' ? '正在载入三维线路…' : use3D
    ? '拖动旋转 · 双指或滚轮缩放' : '三维预览不可用 · 当前显示 2D 全墙图');
  for (const button of viewButtons) button.disabled = !use3D;
  renderer.resize();
}

for (const button of viewButtons) button.addEventListener('click', () => {
  const view = button.dataset.routeView as RouteView;
  routePreview?.setView(view);
  reflectRouteView(view);
});
routeCanvas.addEventListener('webglcontextlost', () => {
  routeStatus = 'fallback';
  showRouteSurface();
});
routeCanvas.addEventListener('webglcontextrestored', () => {
  routeStatus = 'ready';
  routePreview?.syncHolds(sim.holdVolumes);
  showRouteSurface();
});

async function mountRoutePreview() {
  try {
    const { RoutePreview3D } = await import('./route-preview.ts');
    routePreview = new RoutePreview3D(routeCanvas, sim.wall, sim.holdVolumes, () => reflectRouteView(null), reflectHold, sim.wallPanels);
    routeStatus = 'ready';
  } catch {
    routeStatus = 'fallback';
  }
  showRouteSurface();
}

angle.min = String(WORLD.minWallDeg);
angle.max = String(WORLD.maxWallDeg);
for (const { segment } of sim.wallPanels) segmentSelect.add(new Option(segment.label, segment.id));
segmentSelect.value = sim.wallPanels.some(({ segment }) => segment.id === 'vertical') ? 'vertical' : sim.wallPanels[0]?.segment.id ?? '';
function reflectSegment() { angle.value = String(sim.wall.segments?.find((segment) => segment.id === segmentSelect.value)?.angle ?? sim.wallAngle); }
reflectSegment();
segmentSelect.addEventListener('change', reflectSegment);
depth.min = String(POSE.minDepth * 100);
depth.max = String(POSE.maxDepth * 100);
get('wall-title').textContent = sim.wall.label;
const wallSummary = () => {
  const base = `${route.difficulty} · ${ROUTE_STYLES[route.style].label} · ${route.routeHoldIds.length + route.optionalHoldIds.length} 个线路岩点 · ${sim.wallPanels.length} 段墙`;
  const first = sim.wallPanels[0], last = sim.wallPanels.at(-1);
  return first && last ? `${base} · ${first.segment.width.toFixed(1)}\u00a0×\u00a0${(last.finish.y - first.origin.y).toFixed(1)}\u00a0m` : base;
};
function togglePause(): void {
  sim.paused = !sim.paused;
  sim.say(sim.paused ? '已暂停。' : '继续攀爬。');
  text(debugNote, sim.notice.text);
  suspendTiming();
}
pause.addEventListener('click', togglePause);
playPause.addEventListener('click', () => {
  if (!sim.paused) togglePause();
  pauseMenu.showModal();
});
function resumePlay(): void {
  pauseMenu.close();
  if (sim.paused) togglePause();
}
function openSettings(): void {
  if (portraitBlocked || settingsPanel.open) return;
  settingsPanel.showModal();
  suspendTiming();
}
get('play-resume').addEventListener('click', resumePlay);
pauseMenu.addEventListener('cancel', (event) => { event.preventDefault(); resumePlay(); });
get('settings-open').addEventListener('click', openSettings);
get('pause-settings').addEventListener('click', openSettings);
get('settings-close').addEventListener('click', () => settingsPanel.close());
settingsPanel.addEventListener('close', () => { suspendTiming(); if (!sound.muted) sound.enable(); });
let lastSpawnVersion = -1;
function reflectGameplay(): void {
  const state = gameplay.state;
  const spawned = lastSpawnVersion !== gameplay.spawnVersion;
  if (game.dataset.gameplay === state && !spawned) return;
  lastSpawnVersion = gameplay.spawnVersion;
  game.dataset.gameplay = state;
  overviewMode = state === 'RoutePreview';
  game.dataset.overview = String(overviewMode);
  const fullStage = !['RouteSelection', 'RoutePreview', 'Result'].includes(state);
  game.dataset.fullStage = String(fullStage);
  routeSelection.hidden = state !== 'RouteSelection';
  routeResult.hidden = state !== 'Result';
  if (overviewMode) renderer.camera.overview();
  else renderer.camera.follow();
  if (state === 'Ready' || spawned && state === 'Climbing') {
    warningUntil = warningCooldown = 0;
    applyCharacterMode();
    input.reset();
    if (spawned && state === 'Climbing' && developerLab) prepareWholeBodyLab(developerLab, sim);
    hud.resetContacts(sim.limbs);
    renderer.resetTracking();
    strain.reset();
  }
  showRouteSurface();
  renderer.track(sim, 0, true);
  suspendTiming();
  if (state === 'Result' && gameplay.result) {
    renderResult(gameplay.result);
    get('result-title').focus({ preventScroll: true });
  } else if (overviewMode) begin.focus({ preventScroll: true });
  else if (state === 'Climbing') stick.focus({ preventScroll: true });
  else if (state === 'RouteSelection') get('route-selection-title').focus({ preventScroll: true });
}

const routeList = get('route-list');
for (const choice of availableRoutes) {
  const card = document.createElement('article');
  card.className = 'route-choice';
  if (choice.routeColor) card.style.setProperty('--route-pigment', choice.routeColor);
  const name = document.createElement('h3');
  name.textContent = choice.name;
  const meta = document.createElement('p');
  meta.className = 'route-meta';
  const activePanels = new Set(choice.holds.filter((hold) => hold.onRoute).map(({ wallRegion }) => wallRegion));
  const walls = choice.segments?.filter(({ id }) => activePanels.has(id))
    .map(({ label, angle }) => `${label} ${angle}°`).join(' / ') || `${choice.wallAngle}°`;
  meta.textContent = `${choice.difficulty} · ${ROUTE_STYLES[choice.style].label} · ${walls}`;
  const description = document.createElement('p');
  description.textContent = choice.description;
  const select = document.createElement('button');
  select.type = 'button';
  select.className = 'primary';
  select.dataset.routeId = choice.id;
  select.textContent = '预览线路';
  select.setAttribute('aria-label', `预览线路 ${choice.name}`);
  select.addEventListener('click', () => {
    if (choice.id !== route.id) {
      const url = new URL(location.href);
      url.searchParams.set('route', choice.id);
      location.assign(url);
    } else if (gameplay.select()) reflectGameplay();
  });
  card.append(name, meta, description, select);
  routeList.append(card);
}

function renderResult(result: RouteResult): void {
  const success = result.result === 'Completed';
  routeResult.dataset.outcome = result.result;
  text(get('result-title'), success ? 'TOP! 线路完成' : '本次挑战结束');
  text(get('result-route'), `${route.name} · ${route.difficulty} · ${ROUTE_STYLES[route.style].label}`);
  text(get('result-summary'), success ? '已稳定控制结束点，成绩已记录。' : result.failureReason ?? '失去全部有效支撑');
  text(get('result-time'), `${result.elapsedTime.toFixed(2)} 秒`);
  text(get('result-progress'), pct(result.highestProgress));
  text(get('result-energy'), result.energyConsumed.toFixed(1));
  text(get('result-dynos'), String(result.dynoCount));
  text(get('result-falls'), String(result.fallCount));
  text(get('result-attempt'), `第 ${result.attemptNumber} 次`);
  text(get('result-stamina'), LIMBS.map((id) => `${LIMB_LABELS[id]} ${Math.round(result.remainingEnergy[id])}`).join(' · '));
  const best = history.best(route.id);
  text(get('result-best'), best?.completionTime != null ? `${best.completionTime.toFixed(2)} 秒 · 第 ${best.attemptNumber} 次` : '尚未完攀');
  const recent = history.history(route.id).slice(0, 5).map((entry) => {
    const item = document.createElement('li');
    const date = new Date(entry.completedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    item.textContent = `#${entry.attemptNumber} · ${entry.result === 'Completed' ? '完攀' : '失败'} · ${entry.elapsedTime.toFixed(2)} 秒 · ${pct(entry.highestProgress)} · ${date}`;
    return item;
  });
  get('result-history').replaceChildren(...recent);
}

begin.addEventListener('click', () => {
  if (!gameplay.start()) return;
  sim.paused = false;
  sound.enable();
  reflectGameplay();
});
overview.addEventListener('click', () => { if (gameplay.preview()) { dialog.close(); reflectGameplay(); } });
function resetView(): void {
  input.reset();
  sim.paused = false;
  renderer.resetTracking();
  dialog.close();
  gameplay.resetPreview();
  reflectGameplay();
  suspendTiming();
}
function retry(): void {
  if (!gameplay.retry()) return;
  pauseMenu.close();
  reflectGameplay();
}
function returnToRoutes(): void {
  gameplay.toSelection();
  if (developerLab) {
    const url = new URL(location.href);
    url.searchParams.delete('lab');
    url.searchParams.delete('rating');
    location.assign(url);
  } else reflectGameplay();
}
routeBack.addEventListener('click', returnToRoutes);
get('result-routes').addEventListener('click', returnToRoutes);
get('result-retry').addEventListener('click', retry);
reset.addEventListener('click', () => { if (sim.resetAttempt()) resetView(); });
playRetry.addEventListener('click', retry);
get('pause-retry').addEventListener('click', retry);
function openDebug(): void {
  if (!devMode || portraitBlocked || dialog.open) return;
  debugLimb.value = input.selected;
  text(debugNote, '');
  dialog.showModal();
  suspendTiming();
}
function reflectDevMode(): void {
  sim.contactAuditEnabled = devMode;
  game.dataset.dev = String(devMode);
  debugOpen.hidden = !devMode;
  developerToggle.checked = devMode;
}
developerToggle.addEventListener('change', () => { devMode = developerToggle.checked; reflectDevMode(); });
debugOpen.addEventListener('click', openDebug);
let debugTouch: { id: number; x: number; y: number } | undefined;
debugOpen.addEventListener('pointerdown', (event) => {
  if (event.pointerType === 'touch' && event.isPrimary) debugTouch = { id: event.pointerId, x: event.clientX, y: event.clientY };
});
debugOpen.addEventListener('pointercancel', () => { debugTouch = undefined; });
debugOpen.addEventListener('pointerup', (event) => {
  if (debugTouch?.id !== event.pointerId) return;
  const { x, y } = debugTouch;
  debugTouch = undefined;
  // A touch immediately after a joystick drag can arrive without a synthesized click.
  if (Math.hypot(event.clientX - x, event.clientY - y) < 8 &&
    debugOpen.contains(document.elementFromPoint(event.clientX, event.clientY))) openDebug();
});
window.addEventListener('keydown', (event) => {
  if (event.key !== 'F2' || !event.shiftKey || event.repeat) return;
  event.preventDefault();
  if (dialog.open) { closeDebug(); return; }
  devMode = true;
  reflectDevMode();
  openDebug();
});
function closeDebug(): void {
  dialog.close();
  suspendTiming();
}
get<HTMLButtonElement>('debug-close').addEventListener('click', closeDebug);
dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeDebug(); });
const labSetup = document.createElement('div');
labSetup.className = 'debug-actions';
const labChoice = document.createElement('select');
labChoice.setAttribute('aria-label', '全身动作专项场景');
for (const [id, label] of Object.entries(WHOLE_BODY_LABS)) labChoice.add(new Option(label, id));
if (developerLab) labChoice.value = developerLab.id;
const labRating = document.createElement('select');
labRating.setAttribute('aria-label', '专项属性等级');
labRating.add(new Option('场景默认属性', ''));
for (const rating of ['5', '60', '100', '150']) labRating.add(new Option(`专项属性 ${rating}`, rating));
labRating.value = query.get('rating') ?? '';
const openLab = document.createElement('button');
openLab.type = 'button';
openLab.textContent = '打开专项场景';
openLab.addEventListener('click', () => {
  const url = new URL(location.href);
  url.searchParams.set('dev', '1');
  url.searchParams.delete('route');
  url.searchParams.set('lab', labChoice.value);
  if (labRating.value) url.searchParams.set('rating', labRating.value);
  else url.searchParams.delete('rating');
  location.assign(url);
});
labSetup.append('全身动作测试', labChoice, labRating, openLab);
if (developerLab) {
  const comparison = document.createElement('select');
  if (developerLab.id === 'reach-comparison') {
    comparison.setAttribute('aria-label', '可达性对照动作');
    comparison.add(new Option('静态摇杆', 'direct'));
    comparison.add(new Option('58% 静态蓄力', 'charged'));
    comparison.add(new Option('满蓄 Dyno', 'dyno'));
    comparison.value = 'dyno';
    labSetup.append(comparison);
  } else if (developerLab.id === 'flag-smear') {
    comparison.setAttribute('aria-label', '自由脚支撑对照');
    comparison.add(new Option('悬空配重', 'air'));
    comparison.add(new Option('抵墙摩擦', 'smear'));
    labSetup.append(comparison);
  }
  const replay = document.createElement('button');
  replay.type = 'button';
  replay.textContent = '执行标准动作';
  replay.addEventListener('click', () => {
    if (!gameplay.canInput || sim.paused) { text(debugNote, '请先开始攀爬并恢复模拟。'); return; }
    const lab = comparison.value === 'direct' || comparison.value === 'charged'
      ? { ...developerLab, intent: { ...developerLab.intent, mode: 'ChargedStaticMove' as const,
        charge: comparison.value === 'charged' ? .58 : 0 } } : developerLab;
    const action = replayWholeBodyLab(lab, sim, comparison.value === 'smear');
    if (!action) { text(debugNote, '请等待当前动作结束后再试。'); return; }
    closeDebug();
    replayLab = action;
  });
  labSetup.append(replay);
}
dialog.querySelector('.debug-actions')?.after(labSetup);
get<HTMLButtonElement>('pose-step').addEventListener('click', () => {
  const paused = sim.paused;
  sim.paused = false;
  gameplay.step(1 / 30);
  sim.paused = paused;
  reflectGameplay();
  previewDirty = true;
});
release.addEventListener('click', () => { sim.release(debugLimb.value as Limb); text(debugNote, sim.notice.text); });
releaseAll.addEventListener('click', () => {
  for (const id of LIMBS) if (sim.limbs[id].contact) sim.release(id);
  text(debugNote, '已释放所有支撑。关闭面板后继续计算掉落。');
});
angle.addEventListener('input', () => {
  input.clearGestures();
  input.clearTarget();
  if (sim.setSegmentAngle(segmentSelect.value, angle.valueAsNumber)) gameplay.resetPreview();
  reflectSegment();
  routePreview?.syncPanels(sim.wallPanels);
  routePreview?.syncHolds(sim.holdVolumes);
  renderer.syncRoute(sim.holdVolumes, sim.wallPanels);
  renderer.resetTracking();
  renderer.track(sim, 0, true);
  reflectGameplay();
  previewDirty = true;
});
depth.addEventListener('input', () => { sim.setDepth(depth.valueAsNumber / 100); previewDirty = true; });
autoDepth.addEventListener('click', () => { sim.setDepth(null); previewDirty = true; });
const halfStep = POSE.manualStep;
const shifts: Record<string, [Vec3, number, number?, number?]> = {
  left: [v(-halfStep), 0], right: [v(halfStep), 0], up: [v(0, halfStep), 0], down: [v(0, -halfStep), 0],
  leanLeft: [v(), rad(POSE.manualLean)], leanRight: [v(), -rad(POSE.manualLean)],
  pitchIn: [v(), 0, -rad(POSE.manualLean)], pitchOut: [v(), 0, rad(POSE.manualLean)],
  turnLeft: [v(), 0, 0, -rad(5)], turnRight: [v(), 0, 0, rad(5)],
};
for (const button of poseButtons) button.addEventListener('click', () => { sim.shiftBody(...shifts[button.dataset.shift!]); previewDirty = true; });

const abilityLabels: Record<GrowthAttribute, string> = {
  Strength: '上肢力量', LegStrength: '下肢力量', FingerStrength: '指力', GripStrength: '握力',
  Power: '爆发力', Core: '核心', Flexibility: '柔韧性', Balance: '平衡', Coordination: '协调',
  Endurance: '耐力', Recovery: '恢复', Focus: '专注 · 手部最佳抓点',
};
const bodyLabels: Record<keyof BodyBuild, [string, number, number, number]> = {
  heightCm: ['身高 cm', 125, 225, 1], armSpanCm: ['臂展 cm', 100, 245, 1], weightKg: ['体重 kg', 35, 155, 0.5],
  legLengthCm: ['腿长 cm', 55, 140, 1], handSize: ['手型大小倍率', .65, 1.45, .01],
};
const bodyKeys = Object.keys(bodyLabels) as (keyof BodyBuild)[];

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

const cameraFields = get('camera-fields');
const originalView = { ...renderer.view };
const contactFeedbackMode = get<HTMLSelectElement>('contact-feedback-mode');
contactFeedbackMode.addEventListener('change', () => renderer.setContactFeedback(contactFeedbackMode.value as ContactFeedbackMode));
const perfectLockMs = get<HTMLInputElement>('perfect-lock-ms');
perfectLockMs.addEventListener('change', () => {
  if (perfectLockMs.validity.valid && Number.isFinite(perfectLockMs.valueAsNumber)) PERFECT_LOCK.seconds = perfectLockMs.valueAsNumber / 1000;
  perfectLockMs.value = String(Math.round(PERFECT_LOCK.seconds * 1000));
});
const projectionLabel = document.createElement('label');
const projectionMode = document.createElement('select');
projectionMode.name = 'projectionMode';
projectionMode.add(new Option('正交', 'orthographic'));
projectionMode.add(new Option('透视', 'perspective'));
projectionMode.value = originalView.mode;
projectionMode.addEventListener('change', () => {
  renderer.setView({ ...renderer.view, mode: projectionMode.value as ProjectionMode });
  previewDirty = true;
});
projectionLabel.append('投影方式', projectionMode);
cameraFields.append(projectionLabel);
const knobs = [
  { key: 'yaw', title: '横向偏转 °', range: [...WALL_VIEW_LIMITS.yaw, 1], value: renderer.view.yaw, apply: (value: number) => renderer.setView({ ...renderer.view, yaw: value }) },
  { key: 'pitch', title: '纵向俯视 °', range: [...WALL_VIEW_LIMITS.pitch, 1], value: renderer.view.pitch, apply: (value: number) => renderer.setView({ ...renderer.view, pitch: value }) },
  { key: 'distance', title: '透视镜头距离 · m', range: [...WALL_DISTANCE_LIMITS, .5], value: renderer.view.distance,
    apply: (value: number) => renderer.setView({ ...renderer.view, distance: value }) },
  { key: 'limbOpacity', title: '移动肢体不透明度 %', range: [10, 100, 1], value: ACTOR_OCCLUSION.opacity * 100,
    apply: (value: number) => renderer.setOcclusion('opacity', value / 100) },
  { key: 'fadeMs', title: '透明过渡 · ms', range: [0, 400, 10], value: ACTOR_OCCLUSION.fadeMs,
    apply: (value: number) => renderer.setOcclusion('fadeMs', value) },
  ...([
    ['zoomFactor', '镜头缩放倍率', .6, 1.5, .05],
    ['subjectFraction', '人物占画面比例', .25, .65, .01], ['response', '跟随响应', 1, 14, .5],
    ['deadZoneX', '横向死区', 0, .35, .01], ['deadZoneY', '纵向死区', 0, .35, .01],
    ['lowerBias', '人物偏下比例', 0, .25, .01], ['lead', '提前观察 · s', 0, .55, .01],
    ['actionZoomOut', '爆发拉远比例', 0, .30, .01],
    ['safeFraction', '取景安全比例', .70, .96, .01], ['targetRange', '目标取景范围 · m', .6, 2.5, .05],
    ['nearbyLead', '附近岩点构图权重', 0, .35, .01],
  ] as const).map(([key, title, min, max, step]) => ({ key, title, range: [min, max, step], value: renderer.camera.settings[key],
    apply: (value: number) => { renderer.camera.settings[key] = value; } })),
  { key: 'speed', title: '动作速度倍率', range: [.5, 1.5, .05], value: 1, apply: (value: number) => { sim.actionSpeed = value; } },
];
const cameraInputs = knobs.map(({ key, title, range: [min, max, step], value, apply }) => {
  const input = field(cameraFields, key, title, value, min, max, step);
  input.addEventListener('input', () => {
    if (!input.validity.valid) return;
    apply(input.valueAsNumber);
    previewDirty = true;
  });
  return input;
});
get('camera-defaults').addEventListener('click', () => {
  projectionMode.value = originalView.mode;
  renderer.resetWallView();
  knobs.forEach(({ key, value, apply }, i) => {
    cameraInputs[i].value = String(value);
    if (key !== 'yaw' && key !== 'pitch' && key !== 'distance') apply(value);
  });
  previewDirty = true;
});
text(get('action-reference'), `蓄力分界 ${pct(CHARGE_ACTIONS.precision)} / ${pct(CHARGE_ACTIONS.normal)} / ${pct(CHARGE_ACTIONS.wide)}。手键长按松手发力，向上划触发 Dyno。脚部蓄力保持静态。改动墙段角度从起步重置本次测试。`);
text(get('load-reference'), `参考重力 ${LOAD.baseGravity} U / ${LOAD.baseWeight} kg。墙上体力随综合负荷更新，地面休息以真实时间计算。`);

const abilityField = (parent: HTMLElement, name: string, attribute: GrowthAttribute, limb?: Limb) =>
  field(parent, name, abilityLabels[attribute], readAbility(sim.profile, attribute, { limb }), 0, Number.MAX_SAFE_INTEGER, 1);
const bodyAbilities = [...BODY_ABILITIES, ...BODY_GROWTH].map((key) =>
  [key, abilityField(get('ability-fields'), key, key)] as const);
const limbFields = limbMap((id) => {
  const group = document.createElement('div');
  const title = document.createElement('h3');
  title.textContent = LIMB_LABELS[id];
  const fields = document.createElement('div');
  fields.className = 'fields';
  group.append(title, fields);
  get('limb-ability-fields').append(group);
  const keys = isHand(id) ? ['Strength', 'FingerStrength', 'GripStrength'] as const : ['LegStrength'] as const;
  return Object.fromEntries(([...keys, 'Power', 'Endurance', 'Recovery'] as const).map((key) =>
    [key, abilityField(fields, id + '-' + key, key, id)])) as Partial<Record<GrowthAttribute, HTMLInputElement>>
      & Record<'Endurance' | 'Recovery', HTMLInputElement>;
});
const preset = get<HTMLSelectElement>('ability-preset');
for (const [id, label] of Object.entries(ABILITY_PRESETS)) preset.add(new Option(label, id));
function choosePreset(name: keyof typeof ABILITY_PRESETS) {
  const values = abilityPreset(name);
  for (const [key, field] of bodyAbilities) field.value = String(readAbility(values, key));
  for (const limb of LIMBS) for (const [key, field] of Object.entries(limbFields[limb])) {
    field.value = String(readAbility(values, key as GrowthAttribute, { limb }));
  }
}
preset.addEventListener('change', () => choosePreset(preset.value as keyof typeof ABILITY_PRESETS));
get('apply-ability-preset').addEventListener('click', () => {
  const name = preset.value as keyof typeof ABILITY_PRESETS;
  choosePreset(name);
  if (sim.setAbilityProfile(abilityPreset(name))) text(debugNote, `已应用${ABILITY_PRESETS[name]}，保留当前姿态和体力。`);
  else text(debugNote, '当前姿态无法应用此预设。');
  previewDirty = true;
});
get('apply-energy-preset').addEventListener('click', () => {
  const name = get<HTMLSelectElement>('energy-preset').value;
  const next = structuredClone(sim.profile);
  for (const id of LIMBS) {
    const fatigued = id === 'rightHand' && name === 'right' || isHand(id) && name === 'hands';
    sim.setLimbEnergy(id, fatigued ? 20 : ENERGY.max, fatigued ? 27 : 0);
    next.limbs[id].Endurance = name === 'endurance' ? 100 : ENERGY.abilityNeutral;
    next.limbs[id].Recovery = name === 'recovery' ? 100 : ENERGY.abilityNeutral;
    limbFields[id].Endurance.value = String(next.limbs[id].Endurance);
    limbFields[id].Recovery.value = String(next.limbs[id].Recovery);
  }
  sim.setAbilityProfile(next);
  previewDirty = true;
});
const bodies = Object.fromEntries(bodyKeys.map((key) => {
  const [name, min, max, step] = bodyLabels[key];
  return [key, field(get('body-fields'), key, name, BODY_BUILDS.standard.build[key], min, max, step)];
})) as Record<keyof BodyBuild, HTMLInputElement>;

const bodySelection = get<HTMLSelectElement>('body-preset');
for (const [id, { label }] of Object.entries(BODY_BUILDS)) bodySelection.add(new Option(label, id));
function showBody(body: BodyBuild): void {
  for (const key of bodyKeys) {
    const input = bodies[key];
    const step = Number(input.step), base = Number(input.min);
    input.value = String(Number((base + Math.round((body[key] - base) / step) * step).toFixed(3)));
  }
}
bodySelection.addEventListener('change', () => showBody(BODY_BUILDS[bodySelection.value as keyof typeof BODY_BUILDS].build));
get('body-proportions').addEventListener('click', () => {
  if (bodies.heightCm.validity.valid) showBody(buildFromHeight(bodies.heightCm.valueAsNumber));
});
get<HTMLFormElement>('profile-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const nextAbilities: AbilityProfile = {
    ...sim.profile,
    body: { ...sim.profile.body, ...Object.fromEntries(bodyAbilities.map(([key, field]) => [key, field.valueAsNumber])) },
    limbs: limbMap((id) => ({ ...sim.profile.limbs[id],
      ...Object.fromEntries(Object.entries(limbFields[id]).map(([key, field]) => [key, field.valueAsNumber])) })),
  };
  const nextBody = bodyFromBuild(Object.fromEntries(bodyKeys.map((key) => [key, bodies[key].valueAsNumber])) as BodyBuild);
  if (sim.reset(nextBody, nextAbilities)) {
    renderer.resetTracking();
    input.reset();
    gameplay.resetPreview();
    reflectGameplay();
    sim.say('已应用角色参数并重置姿态。', 'ok');
  }
  text(get('profile-note'), sim.notice.text);
  previewDirty = true;
});
get<HTMLButtonElement>('default-profile').addEventListener('click', () => {
  preset.value = 'normal';
  choosePreset('normal');
  bodySelection.value = 'standard';
  showBody(BODY_BUILDS.standard.build);
  sim.reset(DEFAULT_BODY, abilityPreset('normal'));
  renderer.resetTracking();
  input.reset();
  gameplay.resetPreview();
  reflectGameplay();
  text(get('profile-note'), '已恢复默认角色参数。');
});

const refreshHoldOccupancy = mountHoldEditor(sim, () => {
  input.clearTarget();
  renderer.syncRoute(sim.holdVolumes, sim.wallPanels);
  routePreview?.syncHolds(sim.holdVolumes);
  reflectHold(inspectedHold);
  previewDirty = true;
});

const cards = limbMap((id) => {
  const card = document.createElement('article');
  card.className = 'limb-stat';
  card.dataset.limb = id;
  card.innerHTML = `<header><strong><i class="limb-dot"></i>${LIMB_LABELS[id]}</strong><span data-phase></span></header>`;
  get('limb-details').append(card);
  return { card, phase: card.querySelector<HTMLElement>('[data-phase]')! };
});

let lastNotice = sim.notice;
let warningUntil = 0, warningCooldown = 0;

const actionNames: Record<ClimbInputState, string> = {
  ChargedStaticExecuting: '静态蓄力移动', Idle: '就绪', StaticMoving: '静态移动', StaticAdjusting: '局部调整',
  StaticCharging: '静态蓄力', DynamicCharging: '动态蓄力', DynamicReady: '爆发就绪',
  DynamicExecuting: '动态执行', Contacting: '接触中', FreeLimb: '自由肢体', Recovering: '动作缓冲',
};

function updateInterface(aim: Preview | null, fps: number): void {
  const selection = input.selected;
  const debugState = sim.limbs[debugLimb.value as Limb];
  const changing = sim.phase !== 'Climbing' || sim.actionBusy || !!sim.staticLimb;
  const ready = gameplayAllowed() && sim.canOperate;
  const stageActive = gameplay.state === 'Climbing' || gameplay.state === 'Falling';
  const ended = gameplay.state === 'Completed' || gameplay.state === 'Failed' || gameplay.state === 'Result';
  for (const button of limbButtons) button.disabled = !ready;
  pause.setAttribute('aria-pressed', String(sim.paused));
  text(pause, sim.paused ? '继续模拟' : '暂停模拟');
  playPause.hidden = !gameplay.canInput;
  playRetry.hidden = !gameplay.canInput;
  playPause.setAttribute('aria-pressed', String(sim.paused));

  overview.setAttribute('aria-pressed', String(overviewMode));
  overview.disabled = !gameplay.canInput;
  game.dataset.session = String(!gameplay.canInput);
  overviewSheet.hidden = !overviewMode;
  text(sessionTitle, route.name);
  text(sessionSummary, overviewMode && sim.notice.level === 'warn' ? sim.notice.text : wallSummary());
  text(begin, gameplay.elapsed > 0 ? '继续攀爬' : '开始攀爬');
  release.disabled = changing || !debugState.contact;
  releaseAll.disabled = changing || !LIMBS.some((id) => sim.limbs[id].contact);
  stick.setAttribute('aria-disabled', String(!ready));
  text(gestureHint, input.waitNeutral ? '摇杆回中后再移动' : input.pendingLimb ? `${LIMB_LABELS[input.pendingLimb]}已缓冲`
    : input.dynamicReady ? '上划爆发 · 松手发力' : input.charging ? aim?.cooperation ? '松手协同发力' : '松手移动' : '点选肢体后推摇杆');
  depth.disabled = changing;
  autoDepth.disabled = sim.manualDepth === null;
  poseButtons.forEach((button) => { button.disabled = changing; });
  const angleFromUp = Math.round((deg(Math.atan2(input.heading.x, input.heading.y)) + 360) % 360) % 360;
  text(directionValue, `${angleFromUp}°`);
  text(limbValue, LIMB_LABELS[input.activeLimb ?? selection]);
  text(distanceValue, aim ? `${Math.round(aim.distance * 100)} cm` : '—');
  text(holdValue, aim?.obstacle?.holdId ?? input.selectedTarget?.holdId ?? aim?.possibleContact?.hold.id ?? '—');
  const targetRockType = get('target-rock-type');
  const targetId = input.selectedTarget?.holdId ?? aim?.possibleContact?.hold.id;
  const targetRock = targetId && sim.wall.holds.find((hold) => hold.id === targetId && hold.onRoute !== false);
  targetRockType.hidden = !gameplay.canInput || !targetRock;
  if (targetRock) text(targetRockType, holdName(targetRock));
  const primerCue = get('primer-cue');
  primerCue.hidden = route.id !== PRIMER_ROUTE.id || !gameplay.canInput || input.charging;
  if (!primerCue.hidden) {
    const highFeet = [sim.limbs.leftFoot, sim.limbs.rightFoot]
      .filter(({ contact }) => contact?.hold.id === 'B05' || contact?.hold.id === 'B06').length;
    text(primerCue, sim.topStatus.hands.length ? '双手稳住同一个结束点'
      : highFeet === 2 ? '双脚踩稳可短歇。长按手键再松手出手'
      : highFeet === 1 ? '抬高另一只脚，可用姿态键转膝'
      : gameplay.progress > 0 ? '抓稳大把手，选脚抬高'
      : '点选一只手，用摇杆够上方大把手');
  }
  const action = sim.actionState;
  const modeLabel = input.charging ? (input.dynamicReady ? '可上划爆发' : aim?.cooperation ? '协同发力' : '静态蓄力')
    : action === 'ChargedStaticExecuting' && sim.reachLevels?.cooperation ? '协同发力' : actionNames[action];
  game.dataset.chargeState = input.dynamicReady ? 'DynamicReady' : input.charging ? 'Charging' : 'Idle';
  text(statusValue, overviewMode ? '预览' : aim?.obstacle ? '路径受阻' : modeLabel);
  liveMove.setAttribute('aria-hidden', String(overviewMode || (!input.activeLimb && action !== 'FreeLimb')));
  text(liveMove, `${LIMB_LABELS[input.activeLimb ?? input.selected]} · ${modeLabel}`);
  statusValue.dataset.tone = aim && (!aim.pose || aim.obstacle) && !sim.actionBusy ? 'warn' : 'normal';
  statusValue.title = aim?.reason || (input.mode === 'ChargedStaticMove' ? '静态蓄力' : aim?.tier ? ACTION_LABELS[aim.tier] : '');
  const now = performance.now();
  if (lastNotice !== sim.notice) {
    lastNotice = sim.notice;
    if (sim.notice.level === 'warn' && gameplay.canInput && now > warningCooldown) {
      warningUntil = now + 730;
      warningCooldown = now + 1700;
    } else if (sim.notice.level === 'ok') warningUntil = 0;
  }
  const complete = gameplay.state === 'Completed';
  const failed = gameplay.state === 'Failed';
  const actionIssue = sim.actionFailure;
  text(notice, complete ? 'TOP!' : failed ? (sim.session.expired ? '本次挑战结束' : '失手 · 返回起点') : devMode ? sim.notice.text
    : actionIssue && sim.time - actionIssue.time < .85 ? failureHint[actionIssue.kind] : '动作受限');
  topPanel.hidden = !gameplay.canInput || sim.topTime <= 0;
  if (!topPanel.hidden) { topBar.max = sim.topStatus.seconds; topBar.value = sim.topTime; }
  game.dataset.attempt = ended ? gameplay.result?.result ?? gameplay.state : stageActive ? 'Active' : 'Idle';
  notice.hidden = !complete && !failed && !devMode && !(gameplay.canInput && now < warningUntil);
  notice.dataset.tone = complete ? 'top' : failed ? 'landed' : devMode ? sim.notice.level : 'warn';
  const currentAngle = sim.wallAngle;
  text(angleValue, `${angle.value}°`);
  text(wallType, `墙角 ${currentAngle}°`);
  wallType.title = currentAngle < 0 ? 'Slab 平衡墙' : currentAngle === 0 ? '垂直墙' : currentAngle === 90 ? '水平屋檐' : '仰角墙';
  const clearance = sim.panelAt(sim.pose.pelvis)?.local(sim.pose.pelvis).z ?? sim.pose.pelvis.z;
  if (document.activeElement !== depth) depth.value = String((sim.manualDepth ?? clearance) * 100);
  text(depthValue, `${(clearance * 100).toFixed(1)} cm`);
  const count = LIMBS.filter((id) => sim.limbs[id].contact).length;
  const movement = { Supported: `${count} 点支撑`, DynamicExecuting: '爆发出手', Airborne: '腾空 · 可补抓',
    Swinging: '摆荡', RelaxedHang: '自然悬挂', Unstable: '支撑失稳', Falling: '下坠 · 可补抓', Landed: '已落地', Failed: '挑战失败' };
  game.dataset.bodyMotion = sim.bodyState;
  text(simState, overviewMode ? '全墙预览' : sim.paused ? '已暂停' : sim.bodyState === 'Failed' ? movement.Failed
    : sim.completed ? '已完攀' : gameplay.state === 'Falling' ? '掉落' : movement[sim.bodyState]);
  text(simTime, `${gameplay.elapsed.toFixed(1)}s`);
  routeProgress.hidden = !stageActive && !ended;
  text(routeProgress, pct(gameplay.progress));
  hudStyle(game, '--route-progress', pct(gameplay.progress));
  for (const id of LIMBS) {
    const state = sim.limbs[id];
    const panel = cards[id];
    panel.card.dataset.focus = String(id === selection);
    text(panel.phase, state.contact ? state.contact.hold.id + (state.phase === 'Adjusting' ? ' · 微调' : '') : meterHeading[state.phase]);
    hud.energy(id, state);
  }
  hud.teamEnergy(sim.limbs);
  stabilityOverlay.hidden = !devMode || !drawStability.checked || overviewMode;
  if (!stabilityOverlay.hidden) {
    const contacts = currentSupports(sim.limbs);
    const moving = ['Airborne', 'Falling', 'DynamicExecuting', 'Swinging'].includes(sim.bodyState);
    const reserve = !moving && sim.support && contacts.length ? describeSupportReserve(sim.support, contacts) : null;
    const pins = contacts.map(({ limb, contact }) => `${LIMB_LABELS[limb]} ${contact.hold.id}`).join(' · ');
    const state = sim.dynamic?.stage === 'Preparing' ? '爆发准备'
      : sim.dynamic?.busy && !contacts.length ? '动态飞行'
      : sim.dynamic?.swingStatus.capture && sim.bodyState === 'Unstable' ? '抓点冲击 / 失稳'
      : sim.chargedResolution?.state === 'Returning' ? '回位' : movement[sim.bodyState];
    const peak = sim.support ? Math.max(...contacts.map(({ limb }) => sim.support!.limbs[limb].ratio), 0) : 0;
    const release = sim.lastSupportRelease;
    text(stabilityOverlay, [
      `${state} · ${pins || '无有效接触'}`,
      `静态平衡 ${moving ? '动态阶段' : reserve?.staticEquilibriumFeasible ? '可行' : '不可用'} · 支撑余量 ${reserve?.supportReserve == null ? '—' : reserve.supportReserve.toFixed(0) + '%'}`,
      `峰值负荷 ${pct(peak)} · 核心 ${pct(sim.support?.core.ratio ?? 0)} · 失稳 ${sim.unstable.toFixed(1)}`,
      `速度 ${length(sim.velocity).toFixed(2)} m/s · 角速度 ${sim.angularVelocity.toFixed(2)} / ${(sim.dynamic?.swingYaw ?? 0).toFixed(2)} rad/s`,
      release ? `最近脱落 ${LIMB_LABELS[release.limb]} · ${release.reason}` : sim.lastMotionFailure || '',
    ].filter(Boolean).join('\n'));
  }
  livePointers.hidden = !devMode || !drawPointers.checked || overviewMode;
  if (!livePointers.hidden || dialog.open) {
    const pointers = input.pointerState;
    const active = LIMBS.filter((id) => pointers.limbs[id] !== null).map((id) => `${LIMB_LABELS[id]} ${pointers.limbs[id]}`);
    const state = `摇杆 ${pointers.stick ?? '—'} · 画布 ${pointers.canvas ?? '—'} · ${active.join(' / ') || '无肢体指针'} · ${input.dynamicReady ? '可上划爆发' : input.mode}`;
    text(livePointers, state);
    if (dialog.open) text(browserMetrics, `全屏 ${fullscreen.active ? '已进入' : fullscreen.supported ? '可用' : '不可用'} · ${standaloneApp() ? '主屏幕应用' : '浏览器页面'} · ${state}`);
  }
  if (dialog.open) {
    text(debugNote, sim.notice.text);
    refreshPoseDebug(fps);
    refreshSupportDebug(debugLimb.value as Limb);
    const swing = sim.dynamic?.swingStatus;
    const match = sim.dynamic?.matchStatus;
    const capture = swing?.capture;
    const dyno = sim.dynamic?.diagnostic;
    const spot = hud.placedMatch;
    const coords = (p?: Vec3) => p ? [p.x, p.y, p.z].map((value) => value.toFixed(2)).join(', ') : '—';
    const reach = sim.reachDebug;
    const levels = sim.reachLevels;
    const drive = aim?.cooperation ?? levels?.cooperation;
    const roots = LIMBS.map((id) => `${LIMB_LABELS[id]} ${coords(sim.rig.limbs[id].root)}`).join(' · ');
    const trace = sim.directContactTrace?.limb === selection ? sim.directContactTrace : null;
    const trials = trace?.trials.slice(-8).map(({ holdId, point, root, distance, maximum, failure, path, obstacle, collision, gate }) =>
      `${holdId} 落点 ${coords(point)} · 肩/髋 ${coords(root)} · ${distance.toFixed(3)} / ${maximum.toFixed(3)} m · ${failure ?? '姿态可行'}${gate ? ' / ' + gate : ''}${obstacle ? ` · ${collision?.part ?? '末端路径'} → ${obstacle}` : ''} · 路径 ${path.length} 点`);
    text(reachLevels, [
      `等级 ${levels?.allowed ?? '—'}  ·  固定支撑 ${levels?.fixed ?? '—'}  ·  执行 ${levels?.result ?? (reach ? '可行或待确认' : '—')}`,
      `肩/髋世界坐标 m  ${roots}`,
      `目标 ${coords(reach?.goal)} m  ·  实际距离 ${reach?.distance.toFixed(3) ?? '—'} m  ·  实际最大骨长 ${reach?.maximum.toFixed(3) ?? '—'} m`,
      ...(trace ? [`直接移动 ${trace.target?.holdId ?? '—'} · 原末端 ${coords(trace.origin)} · 输入目标 ${coords(trace.attempted)} · ${contactTraceLabel(trace)}`,
        `提交末端 ${coords(trace.finalTip)} · 固定锚点 ${coords(trace.anchor)}`,
        ...(trials ?? [])] : []),
      drive ? `发力脚 ${drive.feet.map(({ limb }) => LIMB_LABELS[limb]).join('、')} · 输出 ${pct(drive.output)} · 主动脱脚 ${levels?.released ? LIMB_LABELS[levels.released] : '—'} · 抓点间隙 ${levels?.captureGap?.toFixed(3) ?? '—'} m`
        : `协同发力  ${levels?.pushFailure ?? '—'}`,
      '浅蓝为固定肩髋截面，金色为调整后姿态截面和候选轨迹。',
    ].join('\n'));
    const control = sim.controlReading;
    const recentFault = control.faults.at(-1);
    const technique = sim.contactTechnique(selection);
    const perfectLock = sim.perfectLock(selection);
    const contact = sim.limbs[selection].contact;
    const reading = sim.support?.limbs[selection];
    text(get('control-trace'), [
      `${sim.bodyState} · 直接 ${control.direct ?? '—'} · 对齐 ${control.dock ?? '—'} · 蓄力 ${control.charge ?? '—'} · 动作 ${control.motion ?? control.dynamic ?? '—'} · 姿态 ${control.manual ?? '—'}`,
      `最近控制异常 ${recentFault ? `${recentFault.time.toFixed(2)} s · ${recentFault.limb ?? recentFault.owner} · ${recentFault.reason}` : '—'}`,
      ...(contact && technique ? [
        `${contact.hold.id} · ${technique.grade ?? '普通'} · 位置 ${pct(technique.positionQuality)} · 朝向 ${pct(technique.gripOrientationQuality)} · 受力方向 ${pct(technique.directionQuality)}`,
        `PositionPerfect ${technique.positionPerfect} · GripPerfect ${technique.gripPerfect} · ${technique.reason ?? '—'} · 方向 ${deg(technique.directionAngle).toFixed(1)}°／${deg(technique.angleLimit).toFixed(1)}° · ${technique.directionSource}`,
        `承载 ${reading?.gripCapacity.toFixed(1) ?? '—'} · 负荷 ${reading ? pct(reading.ratio) : '—'} · PERFECT 锁定 ${Math.round((perfectLock?.seconds ?? 0) * 1000)} ms${perfectLock?.needsNeutral ? ' · 等待摇杆回中' : ''}`,
      ] : ['所选肢体当前没有 Contact。']),
    ].join('\n'));
    const stageNames = { input: '输入', search: '识别', failure: '拒绝', created: '接触已建立', cleared: '接触已解除' };
    text(get('contact-audit'), sim.contactAudit.slice(-7).map(({ time, limb, stage, reason, data }) =>
      `${time.toFixed(2)} s · ${LIMB_LABELS[limb]} · ${stageNames[stage]} · ${data.target?.holdId ?? '—'} · ${reason}${data.tipError === undefined ? '' : ` · 锚点差 ${(data.tipError * 1000).toFixed(3)} mm`}`).join('\n'));
    text(dynoMetrics, [
      `重心速度 抓前 ${coords(capture?.before)} · 抓后 ${coords(capture?.after)} m/s · 末端 ${coords(capture?.endpointVelocity)} m/s`,
      `实际蓄力 ${dyno?.trigger?.heldMs.toFixed(0) ?? '—'} ms / ${pct(dyno?.charge ?? 0)} · 上划 ${dyno?.trigger?.rise?.toFixed(0) ?? '—'} px · 冲量 ${coords(dyno?.impulse)} N·s · 腾空 ${dyno?.elapsedAir.toFixed(2) ?? '—'} s`,
      `抓点 ${coords(capture?.point)} m · 力臂 ${coords(capture?.lever)} m · 冲击 ${capture?.impact.toFixed(1) ?? '—'} / 缓冲能力 ${capture?.capacity.toFixed(1) ?? '—'} N`,
      `摆角 ${deg(swing?.angle ?? 0).toFixed(1)}° · 抓前/后角速度 ${capture?.angularBefore.toFixed(2) ?? '—'} / ${capture?.angularAfter.toFixed(2) ?? '—'} · 当前 ${sim.angularVelocity.toFixed(2)} / 侧转 ${swing?.yawSpeed.toFixed(2) ?? '—'} rad/s`,
      `支撑 ${swing?.supports.map((id) => LIMB_LABELS[id]).join('、') || '—'} · 自然悬挂 ${swing?.relaxing ? '执行中' : '—'} · 累计负荷目标变化 ${swing?.loadDelta?.toFixed(3) ?? '—'}`,
      `MATCH ${match?.pending ? '已缓存' : match?.available ? '可用' : '关闭'} · 剩余 ${(match?.remaining ?? 0).toFixed(2)} s · 候选 ${coords(match?.candidate)} m · ${match?.reason || '—'}`,
      `并手区域 ${spot ? `${spot.x.toFixed(0)}, ${spot.y.toFixed(0)} px` : '—'} · 反应 ${match?.reaction?.toFixed(2) ?? '—'} s · 最大摆角 ${deg(dyno?.maximumSwing ?? 0).toFixed(1)}°`,
      `核心 ${pct(strain.core)} · 暗角 ${pct(strain.vignette)} · 呼吸 ${sound.breathingStatus.state} / ${sound.breathingStatus.file ?? '—'} ×${sound.breathingStatus.voices}`,
      `呼吸切换 ${sound.breathingStatus.reason} · 请求 ${pct(sound.breathingStatus.request?.level ?? 0)} / 危险 ${pct(sound.breathingStatus.request?.danger ?? 0)} · 停 ${sound.breathingStatus.stop?.toFixed(2) ?? '—'}s / 启 ${sound.breathingStatus.start?.toFixed(2) ?? '—'}s`,
    ].join('\n'));
    refreshAssistDebug(aim);
    refreshHoldOccupancy();
  }
}

let preview: Preview | null = null;
let last: number | undefined;
let fps = 0;
let uiTime = 0;
let previewTime = 0;
const clock = new FixedClock();
function suspendTiming(): void {
  replayLab = undefined;
  last = undefined;
  clock.clear();
  input.clearGestures();
  matchTouch = null;
  sound.stopBreathing();
  matchButton.hidden = true;
  preview = null;
  previewDirty = true;
  hud.input(input, performance.now());
  updateInterface(preview, fps);
}
document.addEventListener('visibilitychange', suspendTiming);
window.addEventListener('blur', suspendTiming);
window.addEventListener('pagehide', suspendTiming);
let restorePauseMenu = false;
new ViewportManager(game, get('rotate-prompt'), (blocked) => {
  portraitBlocked = blocked;
  if (blocked && dialog.open) dialog.close();
  if (blocked && settingsPanel.open) settingsPanel.close();
  if (blocked && pauseMenu.open) { restorePauseMenu = true; pauseMenu.close(); }
  if (!blocked && restorePauseMenu) {
    restorePauseMenu = false;
    if (sim.paused && gameplay.canInput) pauseMenu.showModal();
  }
  suspendTiming();
}, () => renderer.resize(), [canvas, routeCanvas]);

function frame(now: number): void {
  const elapsed = (now - (last ?? now)) / 1000;
  last = now;
  if (document.hidden) { requestAnimationFrame(frame); return; }
  if (elapsed > 0 && elapsed < 0.21) fps = fps ? fps * 0.91 + (1 / elapsed) * 0.09 : 1 / elapsed;
  if (!portraitBlocked && !dialog.open && !settingsPanel.open && !pauseMenu.open && !['RouteSelection', 'RoutePreview', 'Result'].includes(gameplay.state)) {
    clock.advance(elapsed, (seconds) => {
      const inputBefore = gameplayAllowed();
      if (inputBefore) input.prepare(now);
      if (replayLab && !replayLab(seconds)) replayLab = undefined;
      gameplay.step(seconds);
      hud.syncContacts(sim.limbs, now);
      if (inputBefore && gameplayAllowed()) input.step();
      else if (inputBefore) input.clearGestures();
    });
    reflectGameplay();
  }
  const playing = gameplayAllowed() && sim.canOperate && sim.phase !== 'Ground' && sim.bodyState !== 'Landed';
  reflectMatch(now);
  strain.step(sim, elapsed, playing || dialog.open && sim.phase === 'Climbing');
  const recoveredBreath = strain.takeRecovery() && playing;
  const visual = settings.visual.valueAsNumber / 100;
  const darkness = settings.vignette.valueAsNumber / 100;
  vignette.hidden = (!playing && strain.vignette < .01) || darkness === 0;
  const amplitude = darkness * (reducedMotion.matches ? .65 : 1);
  const opacity = (strain.vignette * amplitude).toFixed(3);
  if (vignette.style.opacity !== opacity) vignette.style.opacity = opacity;
  renderer.strainVisual = reducedMotion.matches ? 0 : visual;
  renderer.feedbackVisual = visual;
  previewTime += elapsed;
  uiTime += elapsed;
  if (uiTime > .055 || recoveredBreath) sound.updateBreathing(strain.breath, playing && sim.phase === 'Climbing' && document.hasFocus(), strain.breathDanger, recoveredBreath);
  if (!input.activeLimb) preview = null;
  else if (!input.charging || previewDirty || previewTime > 0.036) {
    preview = input.preview(now);
    previewDirty = false;
    previewTime = 0;
  }
  const view = devMode ? { ...Object.fromEntries(Object.entries(overlays).map(([key, node]) => [key, node.checked])), ids: true } as Overlays
    : { bones: false, targets: !!preview, com: false, gravity: false, mass: false, contacts: false, range: false };
  const showStage = gameplay.state !== 'RouteSelection' && gameplay.state !== 'Result';
  if (showStage && !canvas.hidden) {
    renderer.track(sim, elapsed, false, input.selectedTarget, preview);
    renderer.draw(sim, input.selected, preview, view, overviewMode, input.selectedTarget, input.poseMode ? input.selected : undefined);
  }
  else if (overviewMode && !portraitBlocked && !dialog.open) routePreview?.render();
  hud.input(input, now);
  hud.syncContacts(sim.limbs, now);
  reflectPosture();
  if (uiTime > 0.055) { updateInterface(preview, fps); uiTime = 0; }
  if (devMode && dialog.open) text(characterMetrics, renderer.characterMetrics);
  requestAnimationFrame(frame);
}

updateInterface(preview, fps);
reflectDevMode();
if (requestedRoute && gameplay.select()) reflectGameplay();
showRouteSurface();
void mountRoutePreview();
requestAnimationFrame(frame);

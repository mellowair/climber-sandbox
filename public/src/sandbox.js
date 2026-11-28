import { ACTIONS } from './actions.js';
import { ClimberController } from './climber.js';
import { InputController } from './input.js';
import { deg } from './math.js';
import { drawDebug, PixelRenderer } from './pixel-renderer.js';
import { CHAINS, LIMBS, WORLD } from './rig-config.js';
import { TEST_WALL } from './test-wall.js';

const $ = (id) => document.getElementById(id);
const canvas = $('wall');
const frame = $('canvas-frame');
const climber = new ClimberController(TEST_WALL);
const matchHolds = climber.holds.holds.filter((hold) => hold.allowHands && hold.allowMatch);
const view = { selection: 'rightHand', match: false, bones: false, hover: null };
const renderer = new PixelRenderer(canvas, climber.holds.holds);
const buttons = Array.from(document.querySelectorAll('[data-select]'));
const lean = $('lean');
const overlay = $('skeleton');
const drop = $('drop');
const reset = $('reset');
const match = $('match');
const lock = $('lock');
const release = $('release');
const lifecycle = $('lifecycle');
const phaseLabel = $('phase');
const feedback = $('feedback');
const metrics = Object.fromEntries(['action', 'contacts', 'pelvis-pos', 'mass-pos', 'angle', 'stability', 'fps', 'lean-value'].map((id) => [id, $(id)]));
const rowClasses = ['left-hand', 'right-hand', 'left-foot', 'right-foot'];
const rows = Object.fromEntries(LIMBS.map((id, index) => {
  const row = document.createElement('tr');
  row.dataset.limb = id;
  const label = document.createElement('th');
  label.scope = 'row';
  const dot = document.createElement('i');
  dot.className = `dot ${rowClasses[index]}`;
  label.append(dot, CHAINS[id].label);
  row.append(label);
  const cells = Array.from({ length: 6 }, () => document.createElement('td'));
  row.append(...cells);
  $('limb-rows').append(row);
  return [id, { row, cells }];
}));

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function select(id, announce = true) {
  view.selection = id;
  view.match = false;
  view.hover = null;
  if (announce) {
    if (id === 'pelvis') climber.notify('拖动人物骨盆，观察已绑定肢体。');
    else climber.notify(`${CHAINS[id].label}已选中。点岩点换点，松开后可自由拖动。`);
  }
}

const input = new InputController(canvas, climber, view, select);
buttons.forEach((button) => button.addEventListener('click', () => { input.stop(); select(button.dataset.select); }));
let adjustingLean = false;
lean.addEventListener('pointerdown', () => { adjustingLean = true; });
window.addEventListener('pointerup', () => { adjustingLean = false; });
window.addEventListener('pointercancel', () => { adjustingLean = false; });
window.addEventListener('blur', () => { adjustingLean = false; });
lean.addEventListener('input', () => climber.lean(lean.valueAsNumber));
overlay.addEventListener('change', () => { view.bones = overlay.checked; });
release.addEventListener('click', () => { view.match = false; climber.release(view.selection); });
drop.addEventListener('click', () => { input.stop(); view.match = false; climber.drop(); });
lock.addEventListener('click', () => { view.match = false; climber.lockOff(); });
lifecycle.addEventListener('click', () => {
  input.stop();
  view.match = false;
  if (climber.state.phase === 'ground') climber.startClimb();
  else if (climber.state.phase === 'wall') climber.ground();
});
match.addEventListener('click', () => {
  input.stop();
  view.match = !view.match;
  const target = matchHolds.length === 1 ? `岩点 ${matchHolds[0].id}` : '支持合点的岩点';
  climber.notify(view.match ? `点选${target}，让双手分别抓住两个锚点。` : '已退出双手合点。');
});
reset.addEventListener('click', () => { input.stop(); select('rightHand', false); climber.reset(); });

new ResizeObserver(() => {
  const scale = Math.floor(frame.clientWidth / WORLD.width);
  canvas.style.width = scale >= 2 ? `${scale * WORLD.width}px` : '100%';
}).observe(frame);

const positionText = ({ x, y }) => `${x.toFixed(1)}, ${y.toFixed(1)}`;
const angleText = (radians) => `${Math.round(deg(radians))}°`;
const phaseText = { ground: '地面待机', starting: '起步上墙', falling: '掉落中' };
const counts = ['零', '单', '双', '三', '四'];

function updateControls() {
  const { phase } = climber.state;
  const count = climber.contacts.count;
  const onWall = phase === 'wall';
  const chooseLimb = view.selection !== 'pelvis';
  phaseLabel.dataset.phase = phase;
  setText(phaseLabel, onWall ? `${counts[count]}点支撑` : phaseText[phase]);
  feedback.dataset.severity = climber.notice.severity;
  setText(feedback, climber.notice.message);
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.select === view.selection));
  match.setAttribute('aria-pressed', String(view.match));
  match.disabled = drop.disabled = lock.disabled = lean.disabled = !onWall;
  release.disabled = !onWall || !chooseLimb || !(climber.contacts.bound[view.selection] || climber.contacts.pending[view.selection]);
  lifecycle.disabled = phase === 'starting' || phase === 'falling';
  setText(lifecycle, phase === 'ground' ? '起步上墙' : '地面待机');
  if (!adjustingLean) lean.value = Math.round(deg(climber.pose.rotation));
  setText(metrics['lean-value'], angleText(climber.pose.rotation));
}

function updateDebug(fps) {
  const { action } = climber.state;
  setText(metrics.action, action);
  metrics.action.title = ACTIONS[action];
  setText(metrics.contacts, `${climber.contacts.count} / 4`);
  setText(metrics['pelvis-pos'], positionText(climber.pose.position));
  setText(metrics['mass-pos'], positionText(climber.centerOfMass));
  setText(metrics.angle, angleText(climber.pose.rotation));
  setText(metrics.stability, `${Math.round(climber.stability * 100)}%`);
  setText(metrics.fps, fps > 0 ? `${Math.round(fps)} FPS` : '— FPS');
  for (const id of LIMBS) {
    const { target, actual, contact, pending, reachable, error, angles } = climber.limbStatus(id);
    const values = [contact ? contact.holdId ?? '坐标' : pending ? `→ ${pending.anchor.holdId ?? '坐标'}` : '—',
      positionText(target), positionText(actual), reachable ? '可达' : '超出', error.toFixed(3), angles.map(angleText).join(' / ')];
    const { row, cells } = rows[id];
    row.dataset.selected = String(id === view.selection);
    cells[3].dataset.reachable = String(reachable);
    cells.forEach((cell, index) => setText(cell, values[index]));
  }
}

let previous;
let fps = 0;
let reportElapsed = 1;
function tick(now) {
  const elapsed = (now - (previous ?? now)) / 1000;
  previous = now;
  if (elapsed > 0 && elapsed < 0.2) fps = fps ? fps * 0.92 + (1 / elapsed) * 0.08 : 1 / elapsed;
  climber.step(elapsed);
  renderer.draw(climber, view);
  drawDebug(renderer.ctx, climber, view);
  updateControls();
  reportElapsed += elapsed;
  if (reportElapsed > 0.07) { updateDebug(fps); reportElapsed = 0; }
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);

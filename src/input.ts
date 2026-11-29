import { MOVE } from './config.ts';
import { clamp01, unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import { LIMBS } from './model.ts';
import type { Limb, PlayerIntent } from './model.ts';
import type { Renderer } from './renderer.ts';
import type { Simulation } from './simulation.ts';

const keys: Record<string, Vec2> = { ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 } };
type Nodes = { stick: HTMLDivElement; range: HTMLInputElement; charge: HTMLButtonElement; canvas: HTMLCanvasElement };
type Hooks = { enabled: () => boolean; changed: () => void; confirm: (intent: PlayerIntent, fromCharge: boolean) => boolean };

export class InputController {
  selected: Limb = 'rightHand';
  direction: Vec2 = { x: 0.56, y: 0.83 };
  force = 0.45;
  adjust = false;
  private sim: Simulation;
  private nodes: Nodes;
  private hooks: Hooks;
  private chargeState: { key: 'space' | number; previous: number; time: number } | null = null;
  private arrows = new Set<string>();
  private aiming: number | null = null;
  private dragging: { id: number; start: Vec2; previous: Vec2 } | null = null;

  constructor(sim: Simulation, renderer: Renderer, nodes: Nodes, hooks: Hooks) {
    this.sim = sim;
    this.nodes = nodes;
    this.hooks = hooks;
    const { canvas, stick, charge, range } = nodes;
    range.addEventListener('input', () => {
      this.cancelCharge();
      this.force = clamp01(range.valueAsNumber / 100);
      this.changed();
    });
    stick.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.aiming !== null || !this.hooks.enabled()) return;
      event.preventDefault();
      this.aiming = event.pointerId;
      stick.setPointerCapture(event.pointerId);
      this.aimStick(event);
    });
    stick.addEventListener('pointermove', (event) => { if (event.pointerId === this.aiming) this.aimStick(event); });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) stick.addEventListener(name, (event) => {
      if (event.pointerId === this.aiming) this.aiming = null;
    });

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.dragging || !this.hooks.enabled()) return;
      event.preventDefault();
      this.dragging = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, previous: this.direction };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (this.dragging?.id !== event.pointerId) return;
      this.aim(event.clientX - this.dragging.start.x, this.dragging.start.y - event.clientY, 5);
    });
    canvas.addEventListener('pointerup', (event) => {
      if (this.dragging?.id !== event.pointerId) return;
      const dx = event.clientX - this.dragging.start.x;
      const dy = this.dragging.start.y - event.clientY;
      if (Math.hypot(dx, dy) <= 5) {
        const point = renderer.unproject(event.clientX, event.clientY);
        const end = sim.rig.limbs[this.selected].end;
        this.aim(point.x - end.x, point.y - end.y, 0.025);
      } else this.aim(dx, dy, 5);
      this.dragging = null;
    });
    for (const name of ['pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(name, (event) => {
      if (event.pointerId !== this.dragging?.id) return;
      this.direction = this.dragging.previous;
      this.dragging = null;
      this.changed();
    });

    charge.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.beginCharge(event.pointerId)) return;
      event.preventDefault();
      charge.setPointerCapture(event.pointerId);
    });
    charge.addEventListener('pointerup', (event) => { this.finishCharge(event.pointerId); });
    for (const name of ['pointercancel', 'lostpointercapture'] as const) charge.addEventListener(name, (event) => {
      if (this.chargeState?.key === event.pointerId) this.cancelCharge();
    });
    charge.addEventListener('click', (event) => { if (event.detail === 0) this.fire(true); });

    window.addEventListener('keydown', (event) => this.keydown(event));
    window.addEventListener('keyup', (event) => this.keyup(event));
    window.addEventListener('blur', () => this.clearGestures());
  }

  intent(): PlayerIntent { return { limb: this.selected, direction: this.direction, force: this.force, adjust: this.adjust }; }
  get charging(): boolean { return this.chargeState !== null; }

  select(limb: Limb): void {
    this.cancelCharge();
    this.selected = limb;
    this.adjust = false;
    this.changed();
  }

  toggleAdjust(): void {
    if (!this.sim.limbs[this.selected].contact) { this.sim.say('当前肢体没有可微调的接触。', 'warn'); this.changed(); return; }
    this.adjust = !this.adjust;
    this.sim.say(this.adjust ? '微调模式下移动距离缩短，调整期间支撑降低。' : '已切回普通出手。');
    this.changed();
  }

  fire(fromCharge = false): boolean {
    if (!this.hooks.enabled()) return false;
    const worked = this.hooks.confirm(this.intent(), fromCharge);
    this.changed();
    return worked;
  }

  update(now: number): void {
    if (!this.chargeState) return;
    if (!this.hooks.enabled() || this.sim.paused || this.sim.phase !== 'Climbing') { this.cancelCharge(); return; }
    const next = clamp01((now - this.chargeState.time) / (MOVE.chargeSeconds * 1000));
    if (Math.abs(next - this.force) < 0.009) return;
    this.force = next;
    this.changed();
  }

  cancelCharge(): void {
    if (!this.chargeState) return;
    this.force = this.chargeState.previous;
    this.chargeState = null;
    this.changed();
  }

  clearGestures(): void {
    const held = this.chargeState?.key;
    this.cancelCharge();
    this.arrows.clear();
    const aim = this.aiming;
    const drag = this.dragging;
    this.aiming = null;
    this.dragging = null;
    if (typeof held === 'number' && this.nodes.charge.hasPointerCapture(held)) this.nodes.charge.releasePointerCapture(held);
    if (aim !== null && this.nodes.stick.hasPointerCapture(aim)) this.nodes.stick.releasePointerCapture(aim);
    if (drag && this.nodes.canvas.hasPointerCapture(drag.id)) this.nodes.canvas.releasePointerCapture(drag.id);
  }

  private changed(): void { this.hooks.changed(); }

  private aim(x: number, y: number, deadzone: number): void {
    if (Math.hypot(x, y) < deadzone) return;
    this.direction = unit(v(x, y));
    this.changed();
  }

  private aimStick(event: PointerEvent): void {
    const box = this.nodes.stick.getBoundingClientRect();
    const radius = Math.min(box.width, box.height) / 2;
    this.aim((event.clientX - box.x - box.width / 2) / radius, (box.y + box.height / 2 - event.clientY) / radius, MOVE.stickDeadzone);
  }

  private beginCharge(key: 'space' | number): boolean {
    if (!this.hooks.enabled() || this.sim.paused || this.sim.phase !== 'Climbing' || this.sim.motion || this.chargeState) return false;
    this.chargeState = { previous: this.force, key, time: performance.now() };
    this.force = 0;
    this.changed();
    return true;
  }

  private finishCharge(key: 'space' | number): void {
    if (this.chargeState?.key !== key) return;
    this.update(performance.now());
    if (!this.chargeState) return;
    this.chargeState = null;
    this.fire(true);
  }

  private aimKeys(): void {
    let x = 0;
    let y = 0;
    for (const key of this.arrows) { x += keys[key].x; y += keys[key].y; }
    this.aim(x, y, 0.25);
  }

  private keydown(event: KeyboardEvent): void {
    if (!this.hooks.enabled()) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || event.target instanceof HTMLElement && event.target.isContentEditable) return;
    const buttonAction = event.target instanceof HTMLButtonElement && !event.target.matches('[data-limb]');
    if (keys[event.key]) {
      event.preventDefault();
      this.arrows.add(event.key);
      this.aimKeys();
    } else if (/^[1-4]$/.test(event.key)) {
      event.preventDefault();
      this.select(LIMBS[Number(event.key) - 1]);
    } else if (event.code === 'Space' && !buttonAction) {
      event.preventDefault();
      if (!event.repeat) this.beginCharge('space');
    } else if (event.key === 'Enter' && !buttonAction && !event.repeat && !(event.target instanceof HTMLElement && event.target.tagName === 'SUMMARY')) {
      event.preventDefault();
      this.fire();
    }
  }

  private keyup(event: KeyboardEvent): void {
    this.arrows.delete(event.key);
    if (event.code === 'Space' && this.chargeState?.key === 'space') {
      event.preventDefault();
      this.finishCharge('space');
    }
  }
}

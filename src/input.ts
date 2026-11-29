import { CLIMB_INPUT, MOVE } from './config.ts';
import { LimbGestures } from './limb-gestures.ts';
import { unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import { LIMBS } from './model.ts';
import type { Limb } from './model.ts';
import type { Renderer } from './renderer.ts';
import type { Simulation } from './simulation.ts';

const keys: Record<string, Vec2> = { ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 } };
type Nodes = { stick: HTMLDivElement; canvas: HTMLCanvasElement; buttons: readonly HTMLButtonElement[] };
type Hooks = { enabled: () => boolean; changed: () => void };

export class InputController {
  readonly gestures = new LimbGestures();
  direction: Vec2 = { x: 0.56, y: 0.83 };
  private sim: Simulation;
  private nodes: Nodes;
  private hooks: Hooks;
  private renderer: Renderer;
  private arrows = new Set<string>();
  private aiming: number | null = null;
  private dragging: { id: number; start: Vec2; previous: Vec2 } | null = null;
  private heldButton: { node: HTMLButtonElement; pointer: number } | null = null;

  constructor(sim: Simulation, renderer: Renderer, nodes: Nodes, hooks: Hooks) {
    this.sim = sim;
    this.nodes = nodes;
    this.hooks = hooks;
    this.renderer = renderer;
    const { canvas, stick, buttons } = nodes;

    stick.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.aiming !== null || !hooks.enabled()) return;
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
      if (event.button !== 0 || this.dragging || !hooks.enabled()) return;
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
        const end = sim.rig.limbs[this.gestures.active?.limb ?? this.selected].end;
        const direction = renderer.aimAt(event.clientX, event.clientY, end);
        this.aim(direction.x, direction.y, 0.025);
      } else this.aim(dx, dy, 5);
      this.dragging = null;
    });
    for (const name of ['pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(name, (event) => {
      if (event.pointerId !== this.dragging?.id) return;
      this.direction = this.dragging.previous;
      this.dragging = null;
      hooks.changed();
    });

    for (const button of buttons) this.bindButton(button);
    window.addEventListener('keydown', (event) => this.keydown(event));
    window.addEventListener('keyup', (event) => this.keyup(event));
    window.addEventListener('blur', () => this.clearGestures());
  }

  get selected(): Limb { return this.gestures.selected; }
  get activeLimb(): Limb | null { return this.gestures.active?.limb ?? null; }
  get pendingLimb(): Limb | null { return this.gestures.pendingLimb; }
  chargeProgress(now: number): number { return this.gestures.progress(now); }
  preview(now: number) { return this.gestures.preview(this.sim, this.renderer.toWallDirection(this.direction), now); }

  prepare(now: number): void {
    const limb = this.activeLimb;
    const direction = this.renderer.toWallDirection(this.direction);
    this.sim.setCharge(limb ? { limb, direction: v(direction.x, direction.y), amount: this.chargeProgress(now) } : null);
  }

  step(): void {
    if (this.sim.phase !== 'Climbing') {
      if (this.activeLimb || this.pendingLimb) this.clearGestures();
      return;
    }
    this.gestures.step(this.sim);
  }

  clearGestures(): void {
    const { stick, canvas } = this.nodes;
    const held = this.heldButton;
    const aiming = this.aiming;
    const drag = this.dragging;
    this.gestures.clear();
    this.sim.setCharge(null);
    this.heldButton = null;
    this.aiming = null;
    this.dragging = null;
    this.arrows.clear();
    if (held?.node.hasPointerCapture(held.pointer)) held.node.releasePointerCapture(held.pointer);
    if (aiming !== null && stick.hasPointerCapture(aiming)) stick.releasePointerCapture(aiming);
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    this.hooks.changed();
  }

  private bindButton(node: HTMLButtonElement): void {
    const limb = node.dataset.limb as Limb;
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.begin(limb, event.pointerId)) return;
      event.preventDefault();
      this.heldButton = { node, pointer: event.pointerId };
      node.setPointerCapture(event.pointerId);
    });
    node.addEventListener('pointermove', (event) => {
      if (this.heldButton?.pointer !== event.pointerId) return;
      if (!insideButton(node, event, CLIMB_INPUT.slideTolerancePx)) this.finishPointer(event, false);
    });
    node.addEventListener('pointerup', (event) => this.finishPointer(event, insideButton(node, event)));
    for (const name of ['pointercancel', 'lostpointercapture'] as const) node.addEventListener(name, (event) => this.finishPointer(event, false));
    node.addEventListener('click', (event) => {
      if (event.detail !== 0 || event instanceof PointerEvent && event.pointerType) return;
      if (this.begin(limb, 'accessibility')) this.finish('accessibility');
    });
    node.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  private finishPointer(event: PointerEvent, release: boolean): void {
    const held = this.heldButton;
    if (held?.pointer !== event.pointerId) return;
    this.heldButton = null;
    if (release) this.finish(event.pointerId);
    else {
      this.gestures.cancel(event.pointerId);
      this.hooks.changed();
    }
    if (held.node.hasPointerCapture(held.pointer)) held.node.releasePointerCapture(held.pointer);
  }

  private begin(limb: Limb, source: number | string): boolean {
    if (!this.hooks.enabled() || this.sim.phase !== 'Climbing') return false;
    if (!this.gestures.begin(limb, source, performance.now())) return false;
    this.hooks.changed();
    return true;
  }

  private finish(source: number | string): void {
    if (this.hooks.enabled()) this.gestures.finish(this.sim, source, this.renderer.toWallDirection(this.direction), performance.now());
    else this.gestures.cancel(source);
    this.sim.setCharge(null);
    this.hooks.changed();
  }

  private aim(x: number, y: number, deadzone: number): void {
    if (Math.hypot(x, y) < deadzone) return;
    this.direction = unit(v(x, y));
    this.hooks.changed();
  }

  private aimStick(event: PointerEvent): void {
    const box = this.nodes.stick.getBoundingClientRect();
    const radius = Math.min(box.width, box.height) / 2;
    this.aim((event.clientX - box.x - box.width / 2) / radius, (box.y + box.height / 2 - event.clientY) / radius, MOVE.stickDeadzone);
  }

  private keydown(event: KeyboardEvent): void {
    if (!this.hooks.enabled() || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target instanceof HTMLElement && target.isContentEditable) return;
    if (keys[event.key]) {
      event.preventDefault();
      this.arrows.add(event.key);
      let x = 0;
      let y = 0;
      for (const key of this.arrows) { x += keys[key].x; y += keys[key].y; }
      this.aim(x, y, 0.25);
      return;
    }
    const limb = /^[1-4]$/.test(event.key) ? LIMBS[Number(event.key) - 1]
      : (event.code === 'Space' || event.code === 'Enter') && target instanceof HTMLButtonElement ? target.dataset.limb as Limb | undefined : undefined;
    if (!limb) return;
    event.preventDefault();
    if (!event.repeat) this.begin(limb, event.code);
  }

  private keyup(event: KeyboardEvent): void {
    this.arrows.delete(event.key);
    if (this.gestures.active?.source !== event.code) return;
    event.preventDefault();
    this.finish(event.code);
  }
}

function insideButton(node: HTMLButtonElement, event: PointerEvent, slop = 0): boolean {
  const box = node.getBoundingClientRect();
  const x = (event.clientX - box.x - box.width / 2) / (box.width / 2 + slop);
  const y = (event.clientY - box.y - box.height / 2) / (box.height / 2 + slop);
  return Math.hypot(x, y) <= 1;
}

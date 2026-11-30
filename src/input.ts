import { CLIMB_INPUT } from './config.ts';
import { PlayControls } from './play-controls.ts';
import { scale, unit, v } from './math.ts';
import type { Vec2 } from './math.ts';
import { isHand, LIMBS } from './model.ts';
import type { Limb, WorldTarget } from './model.ts';
import type { Renderer } from './renderer.ts';
import type { Simulation } from './simulation.ts';

const keys: Record<string, Vec2> = { ArrowUp: v(0, 1), ArrowDown: v(0, -1), ArrowLeft: v(-1), ArrowRight: v(1) };
type Nodes = { stick: HTMLDivElement; canvas: HTMLCanvasElement; buttons: readonly HTMLButtonElement[]; power: HTMLButtonElement };
type Hooks = { enabled: () => boolean; changed: () => void };
type Source = string | number;
type LimbPress = { limb: Limb; source: Source; node?: HTMLButtonElement };

export class InputController {
  private readonly controls: PlayControls;
  direction: Vec2 = v();
  heading: Vec2 = v(0, 1);
  private sim: Simulation;
  private renderer: Renderer;
  private nodes: Nodes;
  private hooks: Hooks;
  private arrows = new Set<string>();
  private aiming: number | null = null;
  private dragging: { id: number; start: Vec2 } | null = null;
  private limbPress: LimbPress | null = null;
  private powerSource: Source | null = null;
  private target: WorldTarget | null = null;

  constructor(sim: Simulation, renderer: Renderer, nodes: Nodes, hooks: Hooks) {
    this.sim = sim;
    this.nodes = nodes;
    this.renderer = renderer;
    this.hooks = hooks;
    this.controls = new PlayControls(sim, () => this.hooks.changed());
    sim.events.subscribe(({ type }) => {
      if (type === 'HandSwap' || type === 'FootSwap') {
        this.clearTarget();
        this.releaseLimbPointer();
      }
    });
    this.mountStick();
    this.mountCanvas();
    for (const button of nodes.buttons) this.mountLimb(button);
    this.mountPower();
    window.addEventListener('keydown', (event) => this.keydown(event));
    window.addEventListener('keyup', (event) => this.keyup(event));
    window.addEventListener('blur', () => this.clearGestures());
  }

  get selected(): Limb { return this.controls.selected; }
  get activeLimb(): Limb | null { return this.controls.activeLimb; }
  get pendingLimb(): Limb | null { return this.controls.pendingLimb; }
  get powerArmed(): boolean { return this.controls.armed; }
  get charging(): boolean { return this.controls.isCharging(performance.now()); }
  get mode() { return this.controls.mode(performance.now()); }
  get waitNeutral(): boolean { return this.controls.waitNeutral; }
  get lastSwap() { return this.controls.lastSwap; }
  get selectedTarget(): WorldTarget | null { return this.target; }
  chargeProgress(now: number): number { return this.controls.progress(now); }

  private directionFor(limb: Limb, screen: Vec2): Vec2 {
    return this.renderer.toWallDirection(screen, this.sim.rig.limbs[limb].end, this.sim.inputPanel(limb));
  }

  preview(now: number) {
    const limb = this.controls.press?.limb ?? this.selected;
    return this.controls.preview(now, this.aimDirection(limb), this.target ?? undefined);
  }

  private aimDirection(limb: Limb): Vec2 {
    return this.target ? this.sim.directionToTarget(limb, this.target) : this.directionFor(limb, this.heading);
  }

  private supportsTarget(limb: Limb, target: WorldTarget): boolean {
    const hold = this.sim.wall.holds.find(({ id }) => id === target.holdId);
    return !!hold && (isHand(limb) ? hold.hands : hold.feet);
  }

  private setTarget(target: WorldTarget | null): void {
    if (target === this.target) return;
    this.target = target;
    this.nodes.canvas.dataset.targetHold = target?.holdId ?? '';
    this.hooks.changed();
  }

  clearTarget(): void { this.setTarget(null); }

  prepare(now: number): void {
    const magnitude = Math.hypot(this.direction.x, this.direction.y);
    const wall = this.directionFor(this.selected, this.direction);
    this.controls.prepare(now, scale(v(wall.x, wall.y), magnitude), this.aimDirection(this.controls.press?.limb ?? this.selected));
  }

  step(): void { this.controls.next(); }

  reset(): void {
    this.clearGestures();
    this.clearTarget();
    this.controls.reset();
  }

  private releaseLimbPointer(): void {
    const limb = this.limbPress;
    this.limbPress = null;
    if (typeof limb?.source === 'number' && limb.node?.hasPointerCapture(limb.source)) limb.node.releasePointerCapture(limb.source);
  }

  clearGestures(): void {
    const { stick, canvas, power } = this.nodes;
    const aim = this.aiming, drag = this.dragging, powerSource = this.powerSource;
    this.aiming = null;
    this.dragging = null;
    this.powerSource = null;
    this.arrows.clear();
    this.direction = v();
    this.controls.clear();
    this.releaseLimbPointer();
    if (aim !== null && stick.hasPointerCapture(aim)) stick.releasePointerCapture(aim);
    if (drag && canvas.hasPointerCapture(drag.id)) canvas.releasePointerCapture(drag.id);
    if (typeof powerSource === 'number' && power.hasPointerCapture(powerSource)) power.releasePointerCapture(powerSource);
    this.hooks.changed();
  }

  private mountStick(): void {
    const { stick } = this.nodes;
    const aim = (event: PointerEvent) => {
      const box = stick.getBoundingClientRect();
      const radius = Math.min(box.width, box.height) / 2;
      this.aim((event.clientX - box.x - box.width / 2) / radius, (box.y + box.height / 2 - event.clientY) / radius);
    };
    stick.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.aiming !== null || !this.hooks.enabled()) return;
      event.preventDefault();
      this.aiming = event.pointerId;
      stick.setPointerCapture(event.pointerId);
      aim(event);
    });
    stick.addEventListener('pointermove', (event) => { if (event.pointerId === this.aiming) aim(event); });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) stick.addEventListener(name, (event) => {
      if (event.pointerId !== this.aiming) return;
      this.aiming = null;
      if (name !== 'pointerup') this.controls.stopDirect(false);
      this.keyboardAim();
    });
  }

  private mountCanvas(): void {
    const { canvas } = this.nodes;
    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.dragging || !this.hooks.enabled()) return;
      event.preventDefault();
      this.dragging = { id: event.pointerId, start: v(event.clientX, event.clientY) };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (this.dragging?.id !== event.pointerId) return;
      if (this.aiming === null) this.aim((event.clientX - this.dragging.start.x) / 38, (this.dragging.start.y - event.clientY) / 38, false);
    });
    const end = (event: PointerEvent, released: boolean) => {
      if (this.dragging?.id !== event.pointerId) return;
      const { start } = this.dragging;
      this.dragging = null;
      if (released && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) {
        const limb = this.controls.press?.limb ?? this.selected;
        const pick = this.renderer.pickAt(event.clientX, event.clientY);
        this.setTarget(pick && this.supportsTarget(limb, pick) ? pick : null);
        if (!this.target) {
          const origin = this.sim.rig.limbs[limb].end;
          const direction = this.renderer.aimAt(event.clientX, event.clientY, origin, this.sim.inputPanel(limb));
          if (Math.hypot(direction.x, direction.y) > .015) this.heading = unit(v(direction.x, direction.y));
        }
      }
      this.keyboardAim();
    };
    canvas.addEventListener('pointerup', (event) => end(event, true));
    canvas.addEventListener('pointercancel', (event) => end(event, false));
    canvas.addEventListener('lostpointercapture', (event) => end(event, false));
  }

  private mountLimb(node: HTMLButtonElement): void {
    const limb = node.dataset.limb as Limb;
    node.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.beginLimb(limb, event.pointerId, node, event.timeStamp)) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
    });
    node.addEventListener('pointermove', (event) => {
      if (this.limbPress?.source === event.pointerId && !inside(node, event, CLIMB_INPUT.slideTolerancePx)) this.endLimb(event.pointerId, false);
    });
    node.addEventListener('pointerup', (event) => this.endLimb(event.pointerId, inside(node, event), event.timeStamp));
    node.addEventListener('pointercancel', (event) => this.endLimb(event.pointerId, false));
    node.addEventListener('lostpointercapture', (event) => this.endLimb(event.pointerId, false));
    node.addEventListener('contextmenu', (event) => event.preventDefault());
    node.addEventListener('click', (event) => {
      if (event.detail === 0 && !(event instanceof PointerEvent && event.pointerType)) this.select(limb);
    });
  }

  private mountPower(): void {
    const { power } = this.nodes;
    power.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.beginPower(event.pointerId)) return;
      event.preventDefault();
      power.setPointerCapture(event.pointerId);
    });
    power.addEventListener('pointermove', (event) => {
      if (this.powerSource === event.pointerId && !inside(power, event, CLIMB_INPUT.slideTolerancePx)) this.endPower(event.pointerId, false);
    });
    power.addEventListener('pointerup', (event) => this.endPower(event.pointerId, inside(power, event)));
    power.addEventListener('pointercancel', (event) => this.endPower(event.pointerId, false));
    power.addEventListener('lostpointercapture', (event) => this.endPower(event.pointerId, false));
    power.addEventListener('contextmenu', (event) => event.preventDefault());
    power.addEventListener('click', (event) => {
      if (event.detail === 0 && !(event instanceof PointerEvent && event.pointerType) && this.beginPower('power-button')) this.endPower('power-button', true);
    });
  }

  private select(limb: Limb): void {
    this.controls.select(limb);
    if (this.target && !this.supportsTarget(limb, this.target)) this.clearTarget();
  }

  private beginLimb(limb: Limb, source: Source, node?: HTMLButtonElement, now = performance.now()): boolean {
    if (!this.hooks.enabled() || this.limbPress || this.powerSource !== null) return false;
    if (!this.controls.begin(limb, source, now)) return false;
    this.limbPress = { limb, source, node };
    return true;
  }

  private endLimb(source: Source, released: boolean, now = performance.now()): void {
    const press = this.limbPress;
    if (press?.source !== source) return;
    const target = this.target && this.supportsTarget(press.limb, this.target) ? this.target : undefined;
    this.controls.finish(source, released && this.hooks.enabled(), now,
      target ? this.sim.directionToTarget(press.limb, target) : this.directionFor(press.limb, this.heading), target);
    if (released && this.target && !this.supportsTarget(this.selected, this.target)) this.clearTarget();
    this.releaseLimbPointer();
    this.hooks.changed();
  }

  private beginPower(source: Source): boolean {
    if (!this.hooks.enabled() || !this.sim.canOperate || this.powerSource !== null || this.limbPress) return false;
    this.powerSource = source;
    return true;
  }

  private endPower(source: Source, released: boolean): void {
    if (source !== this.powerSource) return;
    this.powerSource = null;
    if (released && this.hooks.enabled()) this.controls.togglePower();
    if (typeof source === 'number' && this.nodes.power.hasPointerCapture(source)) this.nodes.power.releasePointerCapture(source);
    this.hooks.changed();
  }

  private aim(x: number, y: number, drive = true): void {
    const magnitude = Math.hypot(x, y);
    if (magnitude > CLIMB_INPUT.neutral) {
      this.clearTarget();
      this.heading = unit(v(x, y));
    }
    if (drive) {
      this.direction = magnitude <= CLIMB_INPUT.neutral ? v() : scale(v(this.heading.x, this.heading.y), Math.min(1, magnitude));
      this.controls.setMagnitude(Math.hypot(this.direction.x, this.direction.y));
    }
    this.hooks.changed();
  }

  private keyboardAim(): void {
    if (this.aiming !== null) return;
    let x = 0, y = 0;
    for (const key of this.arrows) { x += keys[key].x; y += keys[key].y; }
    this.aim(x, y);
  }

  private keydown(event: KeyboardEvent): void {
    if (!this.hooks.enabled() || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target instanceof HTMLElement && target.isContentEditable) return;
    if (keys[event.key]) {
      event.preventDefault();
      this.arrows.add(event.key);
      this.keyboardAim();
      return;
    }
    if (event.code === 'KeyP' || target === this.nodes.power && (event.code === 'Space' || event.code === 'Enter')) {
      event.preventDefault();
      if (!event.repeat) this.beginPower(event.code);
      return;
    }
    const limb = /^[1-4]$/.test(event.key) ? LIMBS[Number(event.key) - 1]
      : (event.code === 'Space' || event.code === 'Enter') && target instanceof HTMLButtonElement ? target.dataset.limb as Limb | undefined : undefined;
    if (!limb) return;
    event.preventDefault();
    if (!event.repeat) this.beginLimb(limb, event.code);
  }

  private keyup(event: KeyboardEvent): void {
    if (this.arrows.delete(event.key)) this.keyboardAim();
    if (event.code === this.powerSource) { event.preventDefault(); this.endPower(event.code, true); }
    if (event.code === this.limbPress?.source) { event.preventDefault(); this.endLimb(event.code, true); }
  }
}

function inside(node: HTMLElement, event: PointerEvent, slop = 0): boolean {
  const box = node.getBoundingClientRect();
  return event.clientX >= box.left - slop && event.clientX <= box.right + slop && event.clientY >= box.top - slop && event.clientY <= box.bottom + slop;
}

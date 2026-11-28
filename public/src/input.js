import { add, clamp, distance, subtract } from './math.js';
import { LIMBS, WORLD } from './rig-config.js';

const pointerDrift = 4;

export class InputController {
  constructor(canvas, climber, view, select) {
    this.canvas = canvas;
    this.climber = climber;
    this.view = view;
    this.select = select;
    this.drag = null;
    canvas.addEventListener('pointerdown', (event) => this.down(event));
    canvas.addEventListener('pointermove', (event) => this.move(event));
    canvas.addEventListener('pointerup', (event) => this.end(event, false));
    canvas.addEventListener('pointercancel', (event) => this.end(event, true));
    canvas.addEventListener('lostpointercapture', (event) => this.end(event, true));
    canvas.addEventListener('pointerleave', () => { if (!this.drag) this.view.hover = null; });
    window.addEventListener('blur', () => this.stop());
  }

  world(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * WORLD.width / rect.width, y: (event.clientY - rect.top) * WORLD.height / rect.height };
  }

  tolerance(event) {
    const width = this.canvas.getBoundingClientRect().width;
    return (event.pointerType === 'touch' ? 8 : 3) * WORLD.width / width;
  }

  partAt(point, tolerance) {
    const { solved } = this.climber;
    const spots = [['pelvis', solved.pelvis], ...LIMBS.map((id) => [id, solved.limbs[id].end])];
    const hits = spots.map(([id, spot]) => ({ id, spot, distance: distance(point, spot) })).sort((a, b) => a.distance - b.distance);
    return hits[0].distance <= 4.5 + tolerance ? hits[0] : null;
  }

  down(event) {
    if (this.drag || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    const point = this.world(event);
    const part = this.partAt(point, this.tolerance(event));
    this.drag = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, part, moved: false,
      selected: part?.id ?? this.view.selection,
      offset: part ? subtract(part.spot, point) : { x: 0, y: 0 } };
    this.canvas.setPointerCapture(event.pointerId);
    this.highlight(point, this.tolerance(event));
  }

  move(event) {
    const point = this.world(event);
    if (!this.drag) {
      if (event.pointerType !== 'touch') this.highlight(point, this.tolerance(event));
      return;
    }
    const drag = this.drag;
    if (event.pointerId !== drag.id) return;
    if (!drag.moved && distance(drag.start, { x: event.clientX, y: event.clientY }) < pointerDrift) return;
    if (!drag.moved && drag.part && !this.view.match) this.select(drag.selected);
    drag.moved = true;
    this.canvas.dataset.dragging = 'true';
    this.view.hover = null;
    if (this.view.match || (!drag.part && drag.selected === 'pelvis')) return;
    const target = add(point, drag.offset);
    if (drag.selected === 'pelvis') this.climber.move(target);
    else this.climber.aim(drag.selected, { x: clamp(target.x, 0, WORLD.width - 1), y: clamp(target.y, 0, WORLD.height - 1) });
  }

  end(event, cancelled) {
    const drag = this.drag;
    if (!drag || drag.id !== event.pointerId) return;
    this.stop();
    if (cancelled || drag.moved) return;
    const point = this.world(event);
    const hold = this.climber.holds.hit(point, this.tolerance(event));
    if (hold && this.view.match) {
      if (this.climber.match(hold.id)) this.view.match = false;
    } else if (hold && this.view.selection !== 'pelvis') {
      this.climber.bindHold(this.view.selection, hold.id);
    } else if (drag.part) this.select(drag.part.id);
    else if (this.view.match) this.climber.notify('请点选支持双手合点的岩点。');
    if (hold) this.highlight(point, this.tolerance(event));
  }

  stop() {
    const drag = this.drag;
    this.drag = null;
    this.canvas.dataset.dragging = 'false';
    this.view.hover = null;
    if (drag && this.canvas.hasPointerCapture(drag.id)) this.canvas.releasePointerCapture(drag.id);
  }

  highlight(point, tolerance) {
    const hold = this.climber.holds.hit(point, tolerance);
    if (!hold) { this.view.hover = null; return; }
    const result = this.view.match ? this.climber.inspectMatch(hold.id) : this.view.selection === 'pelvis'
      ? { ok: true } : this.climber.inspectHold(this.view.selection, hold.id);
    this.view.hover = { id: hold.id, ok: result.ok };
  }
}

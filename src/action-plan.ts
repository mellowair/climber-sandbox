import type { PlayerIntent } from './model.ts';
import { LIMB_LABELS } from './simulation.ts';
import type { Simulation } from './simulation.ts';

export type ActionMode = 'single' | 'sync' | 'sequence';

export class ActionPlan {
  mode: ActionMode = 'single';
  readonly entries: PlayerIntent[] = [];
  private next: PlayerIntent | null = null;

  get ready(): boolean { return this.entries.length === 2; }
  get running(): boolean { return this.next !== null; }

  setMode(mode: ActionMode): void {
    if (mode !== this.mode) this.clear();
    this.mode = mode;
  }

  clear(): void { this.entries.length = 0; this.next = null; }

  record(sim: Simulation, intent: PlayerIntent): boolean {
    if (this.mode === 'single' || this.running || sim.motion || sim.phase !== 'Climbing') return false;
    const index = this.entries.findIndex(({ limb }) => limb === intent.limb);
    if (index < 0 && this.ready) { sim.say('已记录两个肢体。可清空计划或重录其中一项。', 'warn'); return false; }
    const entry = { ...intent, direction: { ...intent.direction } };
    if (index < 0) this.entries.push(entry);
    else this.entries[index] = entry;
    sim.say(`已${index < 0 ? '录入' : '更新'}${LIMB_LABELS[intent.limb]}的方向与力度。`, 'ok');
    return true;
  }

  execute(sim: Simulation, intent: PlayerIntent): boolean {
    if (this.mode === 'single') return sim.execute(intent);
    if (!this.ready || this.running || sim.motion) return false;
    if (this.mode === 'sync') return sim.executeTogether(this.entries);
    if (!sim.execute(this.entries[0])) return false;
    this.next = this.entries[1];
    return true;
  }

  step(sim: Simulation): void {
    if (!this.next || sim.paused) return;
    if (sim.phase !== 'Climbing') { this.next = null; return; }
    if (sim.motion) return;
    const next = this.next;
    this.next = null;
    sim.execute(next);
  }
}

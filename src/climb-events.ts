import type { Vec3 } from './math.ts';
import type { Limb } from './model.ts';

export type ClimbEvent = {
  type: 'grip' | 'step' | 'regrip' | 'push' | 'burst' | 'impact' | 'foot-slip' | 'hand-slip' | 'fall' | 'finish';
  point: Vec3;
  limb?: Limb;
  holdId?: string;
  intensity?: number;
};

export class ClimbEvents {
  private listeners = new Set<(event: ClimbEvent) => void>();

  subscribe(listener: (event: ClimbEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: ClimbEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

import type { Vec3 } from './math.ts';
import type { Limb } from './model.ts';

export type ClimbEvent = {
  type: 'grip' | 'step' | 'regrip' | 'push' | 'burst' | 'impact' | 'foot-slip' | 'hand-slip' | 'fall' | 'finish' | 'land'
    | 'ContactGood' | 'ContactPerfect' | 'HandMatch' | 'FootMatch' | 'HandSwap' | 'FootSwap';
  point: Vec3;
  limb?: Limb;
  holdId?: string;
  intensity?: number;
  quality?: number;
  otherLimb?: Limb;
  cause?: 'constraint' | 'load' | 'impact' | 'push';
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

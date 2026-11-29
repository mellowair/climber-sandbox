import { CLOCK } from './config.ts';

export class FixedClock {
  readonly stepSeconds = 1 / CLOCK.stepsPerSecond;
  private carried = 0;

  advance(elapsed: number, step: (seconds: number) => void): void {
    if (!Number.isFinite(elapsed) || elapsed <= 0) return;
    this.carried += Math.min(elapsed, this.stepSeconds * CLOCK.maxStepsPerFrame);
    const count = Math.floor((this.carried + 1e-10) / this.stepSeconds);
    this.carried = Math.max(0, this.carried - count * this.stepSeconds);
    for (let i = 0; i < count; i++) step(this.stepSeconds);
  }

  clear(): void { this.carried = 0; }
}

import { STABILITY } from './config.ts';
import { clamp01, mix } from './math.ts';
import { LIMBS, limbMap } from './model.ts';
import type { Simulation } from './simulation.ts';

export const STRAIN_FEEDBACK = {
  coreLight: .60, coreMedium: .80, coreHeavy: 1.00, coreMax: 1.36,
  attack: .16, recovery: .46, maxVignette: .75,
};

const ramp = (value: number, low: number, high: number) => clamp01((Number.isFinite(value) ? value - low : 0) / Math.max(.001, high - low));

export class StrainFeedback {
  core = 0;
  fatigue = 0;
  tension = 0;
  vignette = 0;
  breath = 0;
  breathDanger = 0;
  tremor = limbMap(() => 0);
  torso = 0;
  private tense = false;
  private recovered = false;
  get breathing() { return this.breath > .72 ? '喘息' : this.breath > .32 ? '持续发力' : this.breath > .07 ? '平稳' : '休息'; }

  reset(): void {
    this.core = this.fatigue = this.tension = this.vignette = this.breath = this.breathDanger = this.torso = 0;
    this.tremor = limbMap(() => 0);
    this.tense = this.recovered = false;
  }

  takeRecovery(): boolean {
    const result = this.recovered;
    this.recovered = false;
    return result;
  }

  step(sim: Simulation, seconds: number, active: boolean): void {
    const C = STRAIN_FEEDBACK;
    const support = active ? sim.support : null;
    const core = support?.core.ratio ?? 0;
    const held = support ? LIMBS.filter((id) => !!sim.limbs[id].contact) : [];
    const fatigue = Math.max(0, ...held.map((id) => {
      const state = sim.limbs[id];
      const load = support!.limbs[id];
      return Math.max(ramp(1 - state.stamina / Math.max(1, state.maxStamina), .44, .93),
        ramp(state.accumulatedFatigue, 12, 65)) * (.55 + .45 * clamp01(load.ratio));
    }));
    const tension = support ? Math.max(ramp(support.tension / Math.max(1, support.core.capacity), .78, 1.45) * ramp(core, .72, 1.25),
      ramp(sim.unstable, STABILITY.response, STABILITY.max)) : 0;
    const smooth = (current: number, target: number) => mix(current, target,
      1 - Math.exp(-Math.max(0, Math.min(Number.isFinite(seconds) ? seconds : 0, .1)) / (target > current ? C.attack : C.recovery)));
    const level = core < C.coreMedium ? .24 * ramp(core, C.coreLight, C.coreMedium)
      : core < C.coreHeavy ? mix(.24, .58, ramp(core, C.coreMedium, C.coreHeavy))
      : mix(.58, 1, ramp(core, C.coreHeavy, C.coreMax));
    const peak = Math.max(0, ...LIMBS.map((id) => Math.max(support?.limbs[id].muscleRatio ?? 0, support?.limbs[id].gripRatio ?? 0)));
    this.breathDanger = Math.max(ramp(active ? sim.unstable : 0, STABILITY.response, STABILITY.max),
      ...held.map((id) => ramp(sim.limbs[id].instability, STABILITY.response, STABILITY.max)));
    this.core = core;
    this.fatigue = fatigue;
    this.tension = tension;
    this.vignette = smooth(this.vignette, C.maxVignette * Math.max(level, .67 * fatigue, .92 * tension));
    this.breath = smooth(this.breath, active ? Math.max(level, .75 * fatigue, .55 * ramp(peak, .48, 1.35), .8 * tension) : 0);
    if (!active) this.tense = this.recovered = false;
    else if (this.breath >= .42) this.tense = true;
    else if (this.tense && this.breath <= .21) {
      this.tense = false;
      this.recovered = true;
    }
    this.torso = smooth(this.torso, Math.max(level, tension));
    for (const id of LIMBS) {
      const load = support?.limbs[id];
      const instability = support ? sim.limbs[id].instability : 0;
      const strain = load ? Math.max(ramp(Math.max(load.gripRatio, load.muscleRatio), .82, 1.40),
        ramp(instability, 10, STABILITY.max)) * (sim.limbs[id].contact ? 1 : .6) : 0;
      this.tremor[id] = smooth(this.tremor[id], strain);
    }
  }
}

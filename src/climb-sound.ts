import type { ClimbEvent } from './climb-events.ts';

const cues: Partial<Record<ClimbEvent['type'], readonly [start: number, end: number, gain: number, seconds: number]>> = {
  grip: [310,160,.032,.065], step: [154,68,.036,.092], regrip: [258,176,.014,.05],
  push: [126,57,.043,.13], burst: [192,88,.036,.14], impact: [119,51,.037,.11],
  'foot-slip': [155,54,.028,.12], 'hand-slip': [223,79,.029,.10], fall: [120,38,.06,.22], finish: [440,660,.042,.20],
  land: [94,38,.052,.17],
};

export class ClimbSound {
  private audio?: AudioContext;
  muted = false;

  enable(): void {
    if (this.muted || typeof AudioContext === 'undefined') return;
    try { this.audio ??= new AudioContext(); } catch { return; }
    if (this.audio.state !== 'running') void this.audio.resume().catch(() => {});
  }

  play(event: ClimbEvent): void {
    const audio = this.audio;
    if (this.muted || audio?.state !== 'running') return;
    const cue = cues[event.type];
    if (!cue) return;
    const [start, end, level, duration] = cue;
    const time = audio.currentTime;
    const gain = audio.createGain();
    const tone = audio.createOscillator();
    tone.type = event.type === 'finish' ? 'sine' : 'triangle';
    tone.frequency.setValueAtTime(start, time);
    tone.frequency.exponentialRampToValueAtTime(end, time + duration * .7);
    gain.gain.setValueAtTime(.0001, time);
    gain.gain.exponentialRampToValueAtTime(level, time + .008);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    tone.connect(gain).connect(audio.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(time);
    tone.stop(time + duration + .01);
  }
}

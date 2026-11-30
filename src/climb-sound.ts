import type { ClimbEvent } from './climb-events.ts';

const cues: Partial<Record<ClimbEvent['type'], readonly [start: number, end: number, gain: number, seconds: number]>> = {
  grip: [310,160,.032,.065], step: [154,68,.036,.092], regrip: [258,176,.014,.05],
  push: [126,57,.043,.13], burst: [192,88,.036,.14], impact: [119,51,.037,.11],
  'dynamic-ready': [540,780,.043,.11], ContactPerfect: [870,1190,.048,.10], 'foot-friction': [164,74,.023,.17],
  'foot-slip': [155,54,.028,.12], 'hand-slip': [223,79,.029,.10], fall: [120,38,.06,.22], finish: [440,660,.042,.20],
  land: [94,38,.052,.17],
};

const files = {
  grip: 'hand_grip', regrip: 'hand_grip', ContactPerfect: 'perfect_grip', step: 'foot_step', 'foot-friction': 'foot_friction',
  burst: 'dyno', impact: 'grip_impact', 'foot-slip': 'slip', 'hand-slip': 'slip', land: 'landing',
} as const;
type Sample = typeof files[keyof typeof files];
export function soundCue(event: ClimbEvent): { sample?: Sample; priority: number; level: number; contact: boolean } | null {
  const sample = files[event.type as keyof typeof files];
  if (!sample && !cues[event.type]) return null;
  const contact = ['grip', 'step', 'regrip', 'ContactPerfect', 'impact'].includes(event.type);
  const meaningfulImpact = event.type === 'impact' && (event.intensity ?? 0) >= 15;
  const priority = meaningfulImpact ? 3 : event.type === 'ContactPerfect' ? 2 : event.type === 'impact' ? 0 : 1;
  const level = event.type === 'impact' ? Math.min(.9, .11 + Math.sqrt(Math.max(0, event.intensity ?? 0) / 850) * .72)
    : event.type === 'foot-friction' ? .15 + .34 * Math.max(0, Math.min(1, event.intensity ?? 0)) : .62;
  return { sample, priority, level, contact };
}

export class ClimbSound {
  private audio?: AudioContext;
  private master?: GainNode;
  private buffers = new Map<Sample, AudioBuffer>();
  private pending = new Map<string, { event: ClimbEvent; priority: number }>();
  private volume = .66;
  muted = false;
  latest = '—';

  setVolume(value: number): void {
    if (!Number.isFinite(value)) return;
    this.volume = Math.max(0, Math.min(1, value));
    if (this.master) this.master.gain.value = this.volume;
  }

  enable(): void {
    if (this.muted || typeof AudioContext === 'undefined') return;
    try {
      if (!this.audio) {
        const audio = this.audio = new AudioContext();
        this.master = audio.createGain();
        this.master.connect(audio.destination);
        this.setVolume(this.volume);
        for (const file of new Set(Object.values(files))) {
          void fetch(import.meta.env.BASE_URL + 'audio/' + file + '.wav')
            .then((response) => { if (!response.ok) throw new Error('Audio unavailable'); return response.arrayBuffer(); })
            .then((data) => audio.decodeAudioData(data)).then((buffer) => this.buffers.set(file, buffer)).catch(() => undefined);
        }
      }
    } catch { return; }
    if (this.audio.state !== 'running') void this.audio.resume().catch(() => {});
  }

  play(event: ClimbEvent): void {
    const cue = soundCue(event);
    if (!cue) return;
    if (!cue.contact || !event.limb) { this.output(event); return; }
    const key = event.limb + ':' + (event.holdId ?? '');
    const current = this.pending.get(key);
    if (!current) queueMicrotask(() => {
      const entry = this.pending.get(key);
      this.pending.delete(key);
      if (entry) this.output(entry.event);
    });
    if (!current || cue.priority > current.priority) this.pending.set(key, { event, priority: cue.priority });
  }

  private output(event: ClimbEvent) {
    const sound = soundCue(event)!;
    this.latest = (sound.sample ?? event.type) + (event.limb ? ' · ' + event.limb : '');
    const audio = this.audio;
    if (this.muted || audio?.state !== 'running' || !this.master) return;
    const buffer = sound.sample && this.buffers.get(sound.sample);
    if (buffer) {
      const source = audio.createBufferSource();
      const gain = audio.createGain();
      source.buffer = buffer;
      gain.gain.value = sound.level;
      source.connect(gain).connect(this.master);
      source.onended = () => { source.disconnect(); gain.disconnect(); };
      source.start();
      return;
    }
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
    gain.gain.exponentialRampToValueAtTime(Math.max(.0002, level * sound.level), time + .008);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    tone.connect(gain).connect(this.master);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(time);
    tone.stop(time + duration + .01);
  }
}

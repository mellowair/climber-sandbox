import type { ClimbEvent } from './climb-events.ts';
import { clamp01 } from './math.ts';
import { BREATH_FILES } from './strain-feedback.ts';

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
const VOICE_FILES = ['effort_light', 'effort_heavy', 'dyno_effort', 'catch_effort', 'recovery', 'fall_effort'] as const;
type Voice = typeof VOICE_FILES[number];
export function voiceCue(event: ClimbEvent): Voice | undefined {
  switch (event.type) {
    case 'effort-light': return 'effort_light';
    case 'cooperative-drive': return (event.intensity ?? 0) >= .44 ? 'effort_heavy' : 'effort_light';
    case 'burst': return (event.intensity ?? 0) > .09 ? 'dyno_effort' : undefined;
    case 'impact': return (event.intensity ?? 0) >= 28 ? 'catch_effort' : undefined;
    case 'cooperative-catch': return (event.intensity ?? 0) > .09 ? 'catch_effort' : undefined;
    case 'fall': return 'fall_effort';
    case 'recovery': return 'recovery';
  }
}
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
  private breathVoices: { source: AudioBufferSourceNode; gain: GainNode; index: number }[] = [];
  private breathSamples: (AudioBuffer | undefined)[] = [];
  private breathNoise?: AudioBuffer;
  private voiceBuffers = new Map<Voice, AudioBuffer>();
  private voiceTime = new Map<Voice, number>();
  private breathChanged = false;
  muted = false;
  breathingEnabled = true;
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
        for (const file of VOICE_FILES) {
          void fetch(import.meta.env.BASE_URL + 'audio/' + file + '.wav')
            .then((result) => result.ok ? result.arrayBuffer() : undefined)
            .then((bytes) => bytes ? audio.decodeAudioData(bytes) : undefined)
            .then((buffer) => { if (buffer) this.voiceBuffers.set(file, buffer); }).catch(() => undefined);
        }
        BREATH_FILES.forEach((file, i) => {
          void fetch(import.meta.env.BASE_URL + 'audio/' + file + '.wav')
            .then((result) => { if (!result.ok) return; return result.arrayBuffer(); })
            .then((bytes) => bytes ? audio.decodeAudioData(bytes) : undefined)
            .then((buffer) => { if (buffer) { this.breathSamples[i] = buffer; this.breathChanged = true; } }).catch(() => undefined);
        });
        for (const file of new Set(Object.values(files))) {
          void fetch(import.meta.env.BASE_URL + 'audio/' + file + '.wav')
            .then((response) => { if (!response.ok) throw new Error('Audio unavailable'); return response.arrayBuffer(); })
            .then((data) => audio.decodeAudioData(data)).then((buffer) => this.buffers.set(file, buffer)).catch(() => undefined);
        }
      }
    } catch { return; }
    if (this.audio.state !== 'running') void this.audio.resume().catch(() => {});
  }

  private noise(audio: AudioContext, seconds: number): AudioBuffer {
    const buffer = audio.createBuffer(1, Math.floor(audio.sampleRate * seconds), audio.sampleRate);
    const samples = buffer.getChannelData(0);
    let seed = 74825;
    let smooth = 0;
    let low = 0;
    for (let i = 0; i < samples.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      smooth += ((seed / 0x80000000 - 1) - smooth) * .22;
      low += (smooth - low) * .037;
      const t = i / samples.length;
      const envelope = Math.sin(Math.PI * t) ** 2 * (.56 + .44 * Math.sin(Math.PI * t * 2) ** 2);
      samples[i] = (smooth - low * .72) * envelope;
    }
    return buffer;
  }

  updateBreathing(level: number, active: boolean): void {
    const ready = active && this.breathingEnabled && !this.muted;
    const audio = this.audio;
    if (!audio || audio.state !== 'running' || !this.master) return;
    const t = audio.currentTime;
    if (!ready || this.breathChanged) {
      for (const { source, gain } of this.breathVoices) {
        gain.gain.cancelScheduledValues(t);
        gain.gain.setTargetAtTime(0, t, .07);
        source.onended = () => { source.disconnect(); gain.disconnect(); };
        source.stop(t + .34);
      }
      this.breathVoices = [];
      this.breathChanged = false;
    }
    if (!ready) return;
    if (!this.breathVoices.length) {
      this.breathNoise ??= this.noise(audio, 2.15);
      this.breathVoices = BREATH_FILES.map((_, i) => {
        const source = audio.createBufferSource();
        const gain = audio.createGain();
        source.buffer = this.breathSamples[i] ?? this.breathNoise!;
        source.loop = true;
        gain.gain.value = 0;
        source.connect(gain).connect(this.master!);
        source.start(t, .12 * i);
        return { source, gain, index: i };
      });
    }
    const intensity = clamp01(level);
    this.breathVoices.forEach(({ source, gain, index }) => {
      const weight = Math.max(0, 1 - Math.abs(intensity * 2 - index));
      gain.gain.setTargetAtTime(weight * (.06 + .38 * intensity), t, .14);
      source.playbackRate.setTargetAtTime(.94 + .30 * intensity + .05 * index, t, .19);
    });
  }

  private voice(file: Voice): void {
    const audio = this.audio;
    if (!audio || audio.state !== 'running' || !this.master || !this.breathingEnabled || this.muted) return;
    const t = audio.currentTime;
    const buffer = this.voiceBuffers.get(file);
    if (!buffer || t - (this.voiceTime.get(file) ?? -1) < .20) return;
    this.voiceTime.set(file, t);
    this.latest = file;
    const source = audio.createBufferSource();
    const gain = audio.createGain();
    source.buffer = buffer;
    gain.gain.value = file === 'recovery' ? .28 : file === 'dyno_effort' || file === 'effort_heavy' ? .65 : .44;
    source.connect(gain).connect(this.master);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start(t);
  }

  play(event: ClimbEvent): void {
    const file = voiceCue(event);
    if (file) this.voice(file);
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

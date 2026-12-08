import { clamp01 } from './math.ts';

const samples = {
  normal: 'breathing_idle', effort: 'breathing_medium', heavy: 'breathing_medium',
  critical: 'breathing_heavy', recovery: 'recovery',
} as const;
export const BREATH_FILES = [...new Set(Object.values(samples))];
type Breath = keyof typeof samples;
type Sample = typeof samples[Breath];
type Request = { level: number; danger?: number; recovery?: boolean };
type Voice = { source: AudioBufferSourceNode; gain: GainNode; file: Sample; fadeUntil?: number };

export class BreathingAudio {
  readonly buffers = new Map<Sample, AudioBuffer>();
  private voice?: Voice;
  private state: Breath = 'normal';
  private intensity = 0;
  private updatedAt?: number;
  private stoppedAt?: number;
  private startedAt?: number;
  private recoveryUntil = 0;
  private reason = '未启动';
  private request?: Request;

  get status() {
    return { state: this.updatedAt === undefined ? 'off' : this.state, file: this.voice?.file,
      voices: Number(!!this.voice), reason: this.reason, stop: this.stoppedAt, start: this.startedAt,
      request: this.request, intensity: this.intensity };
  }

  stop(now: number, reason: string): void {
    this.endVoice(now);
    this.updatedAt = undefined;
    this.state = 'normal';
    this.intensity = this.recoveryUntil = 0;
    this.request = undefined;
    this.reason = reason;
  }

  update(audio: AudioContext, output: AudioNode, request: Request, volume: number): void {
    const time = audio.currentTime;
    if (audio.state !== 'running') { this.stop(time, '音频上下文暂停'); return; }
    const level = clamp01(Number.isFinite(request.level) ? request.level : 0);
    const danger = clamp01(Number.isFinite(request.danger) ? request.danger! : 0);
    this.request = { ...request, level, danger };
    const dt = Math.min(.20, Math.max(0, time - (this.updatedAt ?? time)));
    this.updatedAt = time;
    this.intensity += (level - this.intensity) * -Math.expm1(-dt / (level > this.intensity ? 1.10 : .62));
    if (request.recovery) this.recoveryUntil = time + .95;
    const prior = this.state;
    const state: Breath = danger >= (prior === 'critical' ? .46 : .64) ? 'critical'
      : this.intensity >= (prior === 'heavy' ? .61 : .72) ? 'heavy'
      : this.intensity >= (prior === 'effort' || prior === 'heavy' ? .27 : .38) ? 'effort'
      : this.intensity < .23 && level < .30 && time < this.recoveryUntil && this.buffers.has('recovery') ? 'recovery' : 'normal';
    this.state = state;
    if (state !== prior) this.reason = state === 'critical' ? '接触或身体即将失稳' : `${prior} → ${state}`;
    const file = samples[state];
    const buffer = this.buffers.get(file);
    const amplitude = (.06 + .37 * this.intensity + (state === 'critical' ? .12 : 0)) * volume;
    const rate = state === 'critical' ? .77 : state === 'heavy' ? .88 + .09 * this.intensity
      : state === 'effort' ? .82 + .06 * this.intensity : .94 + .06 * this.intensity;
    if (this.voice && this.voice.file !== file && (buffer || state === 'critical')) {
      if (state !== 'critical') {
        if (this.voice.fadeUntil === undefined) {
          this.voice.fadeUntil = time + .045;
          this.voice.gain.gain.cancelScheduledValues(time);
          this.voice.gain.gain.setTargetAtTime(0, time, .012);
        }
        if (time < this.voice.fadeUntil) return;
      }
      this.endVoice(time);
    }
    if (!this.voice && buffer) {
      const source = audio.createBufferSource();
      const gain = audio.createGain();
      source.buffer = buffer;
      source.loop = state !== 'recovery';
      source.playbackRate.value = rate;
      gain.gain.value = 0;
      source.connect(gain).connect(output);
      this.voice = { source, gain, file };
      source.onended = () => {
        if (this.voice?.source !== source) return;
        this.recoveryUntil = 0;
        this.endVoice(audio.currentTime, false);
      };
      source.start(time);
      this.startedAt = time;
    }
    if (this.voice) {
      this.voice.fadeUntil = undefined;
      this.voice.gain.gain.setTargetAtTime(amplitude, time, state === 'critical' ? .035 : .16);
      this.voice.source.playbackRate.setTargetAtTime(rate, time, .24);
    }
  }

  private endVoice(now: number, stop = true): void {
    if (!this.voice) return;
    const { source, gain } = this.voice;
    this.voice = undefined;
    source.onended = null;
    if (stop) source.stop();
    source.disconnect();
    gain.disconnect();
    this.stoppedAt = now;
  }
}

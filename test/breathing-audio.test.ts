import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BREATH_FILES, BreathingAudio } from '../src/breathing-audio.ts';

function playback(load = true) {
  type FakeSource = { buffer: unknown; playbackRate: typeof parameter; onended: (() => void) | null;
    loop: boolean; connect: (value: unknown) => unknown; disconnect: () => void; start: () => void; stop: () => void };
  const parameter = { value: 0, cancelScheduledValues() {}, setTargetAtTime() {} };
  const active = new Set<FakeSource>();
  const changes: string[] = [];
  const gain = { gain: parameter, connect: (value: unknown) => value, disconnect() {} };
  const audio = { currentTime: 0, state: 'running', createGain: () => gain, createBufferSource(): FakeSource {
    const source: FakeSource = { buffer: null, loop: false, playbackRate: { ...parameter }, onended: null,
      connect: gain.connect, disconnect: gain.disconnect,
      start() { active.add(source); assert.equal(active.size, 1); changes.push('start ' + source.buffer); },
      stop() { assert.ok(active.delete(source)); changes.push('stop ' + source.buffer); },
    };
    return source;
  } };
  const breath = new BreathingAudio();
  const addFiles = () => BREATH_FILES.forEach((name) => breath.buffers.set(name, name as unknown as AudioBuffer));
  if (load) addFiles();
  const tick = (level: number, danger = 0, count = 1, recovery = false) => {
    for (let i = 0; i < count; i++) {
      audio.currentTime += .06;
      breath.update(audio as unknown as AudioContext, gain as unknown as AudioNode, { level, danger, recovery }, 1);
    }
    assert.equal(breath.status.voices, active.size);
  };
  return { breath, audio, active, changes, tick, addFiles };
}

test('breathing changes gradually, interrupts for critical and returns to normal with one exclusive voice', () => {
  const { breath, tick, active, changes } = playback();
  tick(0);
  assert.equal(breath.status.file, 'breathing_idle');
  tick(1, 0, 4);
  assert.equal(breath.status.state, 'normal');
  tick(1, 0, 37);
  assert.equal(breath.status.state, 'heavy');
  assert.equal(breath.status.file, 'breathing_medium');
  tick(1, .9);
  assert.equal(breath.status.state, 'critical');
  assert.equal(breath.status.file, 'breathing_heavy');
  assert.equal(breath.status.start, breath.status.stop);
  assert.deepEqual(changes.slice(-2), ['stop breathing_medium', 'start breathing_heavy']);
  tick(1, .55, 5);
  assert.equal(breath.status.state, 'critical');
  tick(0, 0, 40);
  assert.equal(breath.status.file, 'breathing_idle');
  assert.equal(active.size, 1);
});

test('lifecycle stops expire pending fades, and late decoded files cannot restart a voice', () => {
  const { breath, audio, active, tick, addFiles } = playback(false);
  tick(1, 1);
  assert.equal(active.size, 0);
  breath.stop(audio.currentTime, 'blur');
  addFiles();
  assert.equal(active.size, 0);
  tick(0);
  tick(1, 0, 9);
  breath.stop(audio.currentTime, 'retry');
  assert.equal(active.size, 0);
  assert.equal(breath.status.state, 'off');
  tick(0);
  assert.equal(breath.status.file, 'breathing_idle');
  audio.state = 'suspended';
  tick(1);
  assert.equal(active.size, 0);
});

test('recovery owns the same single source slot and critical cancels it', () => {
  const { breath, tick, changes } = playback();
  tick(0);
  tick(0, 0, 1, true);
  tick(0);
  assert.equal(breath.status.file, 'recovery');
  tick(0, 1);
  assert.deepEqual(changes.slice(-2), ['stop recovery', 'start breathing_heavy']);
});

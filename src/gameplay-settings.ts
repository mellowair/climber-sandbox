import type { ClimbSound } from './climb-sound.ts';
import type { Renderer } from './renderer.ts';
import { hudStyle } from './gameplay-hud.ts';

export function mountGameplaySettings(panel: HTMLDialogElement, game: HTMLElement, sound: ClimbSound, renderer: Renderer) {
  const control = <T extends HTMLElement = HTMLInputElement>(id: string) => panel.querySelector<T>('#' + id)!;
  const inputs = {
    master: control('master-volume'), breathVolume: control('breathing-volume'), opacity: control('hud-opacity'),
    vignette: control('vignette-intensity'), visual: control('strain-intensity'),
  };
  const pixel = control<HTMLSelectElement>('pixel-detail');
  const breathing = control('breathing-toggle');
  const mute = control<HTMLButtonElement>('sound-toggle');
  const storageKey = 'climber.strain-feedback';
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    for (const [key, input] of Object.entries(inputs)) {
      if (typeof saved?.[key] === 'number' && Number.isFinite(saved[key])) input.value = String(saved[key]);
    }
    if (typeof saved?.breathing === 'boolean') breathing.checked = saved.breathing;
    if (typeof saved?.muted === 'boolean') sound.muted = saved.muted;
    if ([...pixel.options].some((option) => option.value === saved?.pixel)) pixel.value = saved.pixel;
  } catch { /* Apply the markup defaults if storage is unavailable. */ }

  function apply(): void {
    sound.breathingEnabled = breathing.checked;
    sound.setVolume(inputs.master.valueAsNumber / 100);
    sound.setBreathingVolume(inputs.breathVolume.valueAsNumber / 100);
    const opacity = inputs.opacity.valueAsNumber / 100;
    hudStyle(game, '--hud-alpha', String(opacity));
    mute.setAttribute('aria-pressed', String(sound.muted));
    mute.textContent = sound.muted ? '取消静音' : '静音';
  }
  function save(): void {
    apply();
    try {
      const values = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.valueAsNumber]));
      localStorage.setItem(storageKey, JSON.stringify({ ...values, breathing: breathing.checked, muted: sound.muted, pixel: pixel.value }));
    } catch { /* Live settings still apply. */ }
  }
  const debugDensity = document.querySelector<HTMLInputElement>('#character-density')!;
  const debugDensityReadout = document.getElementById('character-density-value')!;
  function setPixelDetail(): void {
    renderer.setScenePixelHeight(Number(pixel.value));
    renderer.setCharacterPixelHeight(Number(pixel.value));
    debugDensity.value = pixel.value;
    debugDensityReadout.textContent = pixel.value + ' px';
  }
  for (const input of Object.values(inputs)) input.addEventListener('input', save);
  breathing.addEventListener('change', () => { save(); if (breathing.checked) sound.enable(); });
  pixel.addEventListener('change', () => { setPixelDetail(); save(); });
  mute.addEventListener('click', () => { sound.muted = !sound.muted; save(); if (!sound.muted) sound.enable(); });
  apply();
  setPixelDetail();
  return inputs;
}

export function wireLandscape(game: HTMLElement, prompt: HTMLElement, attempt: HTMLButtonElement, help: HTMLElement, changed: (blocked: boolean) => void): void {
  const portrait = matchMedia('(orientation: portrait)');
  const touch = matchMedia('(any-pointer: coarse) and (hover: none)');
  let last = false;
  function refresh(): void {
    const blocked = touch.matches && portrait.matches;
    if (blocked === last) return;
    last = blocked;
    game.inert = blocked;
    prompt.hidden = !blocked;
    document.body.dataset.portrait = String(blocked);
    changed(blocked);
    if (blocked) attempt.focus({ preventScroll: true });
  }
  portrait.addEventListener('change', refresh);
  touch.addEventListener('change', refresh);
  attempt.addEventListener('click', async () => {
    const orientation = screen.orientation as (ScreenOrientation & { lock?: (value: 'landscape') => Promise<void> }) | undefined;
    let entered = false;
    try {
      if (!orientation?.lock) throw new Error('Screen orientation lock is unavailable');
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
        entered = true;
      }
      await orientation.lock('landscape');
    } catch {
      if (entered && document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      help.textContent = '请解除设备的竖屏锁定，再手动横过手机。';
    }
    refresh();
  });
  refresh();
}

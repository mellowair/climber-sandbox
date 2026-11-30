export class ViewportManager {
  private pending = false;
  private blocked = false;
  private readonly portrait = matchMedia('(orientation: portrait)');
  private readonly touch = matchMedia('(any-pointer: coarse)');
  private readonly legacyMobile = /iPhone|iPod|iPad|Android/i.test(navigator.userAgent);
  private readonly game: HTMLElement;
  private readonly prompt: HTMLElement;
  private readonly changed: (blocked: boolean) => void;
  private readonly resize: () => void;

  constructor(
    game: HTMLElement, prompt: HTMLElement, changed: (blocked: boolean) => void, resize: () => void, surfaces: readonly HTMLElement[],
  ) {
    this.game = game;
    this.prompt = prompt;
    this.changed = changed;
    this.resize = resize;
    const schedule = () => {
      if (this.pending) return;
      this.pending = true;
      requestAnimationFrame(() => { this.pending = false; this.update(); });
    };
    for (const event of ['resize', 'orientationchange', 'pageshow']) window.addEventListener(event, schedule);
    for (const event of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(event, schedule);
    for (const event of ['resize', 'scroll']) window.visualViewport?.addEventListener(event, schedule);
    for (const media of [this.portrait, this.touch]) {
      if (media.addEventListener) media.addEventListener('change', schedule);
      else media.addListener(schedule);
    }
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(schedule);
      for (const element of surfaces) observer.observe(element);
    }
    const monitorPixelRatio = () => {
      const media = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onChange = () => { media.removeEventListener('change', onChange); monitorPixelRatio(); schedule(); };
      media.addEventListener?.('change', onChange);
    };
    monitorPixelRatio();
    this.update();
  }

  private update(): void {
    const viewport = window.visualViewport;
    const height = Math.round(viewport && Math.abs(viewport.scale - 1) < .01 ? viewport.height : window.innerHeight);
    if (height > 0) document.documentElement.style.setProperty('--viewport-height', `${height}px`);
    const blocked = (this.touch.matches || this.legacyMobile) && this.portrait.matches;
    if (blocked !== this.blocked) {
      this.blocked = blocked;
      this.game.inert = blocked;
      this.prompt.hidden = !blocked;
      document.body.dataset.portrait = String(blocked);
      this.changed(blocked);
      if (blocked) this.prompt.focus({ preventScroll: true });
    }
    this.resize();
  }
}

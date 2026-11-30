type FullscreenDocument = Document & {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void };
type LockableOrientation = ScreenOrientation & { lock?: (orientation: 'landscape') => Promise<void> };

export class FullscreenManager {
  private readonly doc: FullscreenDocument = document;
  private readonly root: FullscreenElement = document.documentElement;
  private readonly orientation: LockableOrientation | undefined = screen.orientation;

  get active(): boolean { return !!(this.doc.fullscreenElement ?? this.doc.webkitFullscreenElement); }
  get supported(): boolean {
    return !!this.request;
  }
  private get request() {
    return (this.doc.fullscreenEnabled !== false ? this.root.requestFullscreen : undefined)
      ?? (this.doc.webkitFullscreenEnabled !== false ? this.root.webkitRequestFullscreen : undefined);
  }

  constructor(toggle: HTMLButtonElement, rotate: HTMLButtonElement, help: HTMLElement) {
    const refresh = () => {
      toggle.hidden = !this.supported && !this.active;
      toggle.textContent = this.active ? '退出全屏' : '全屏';
      toggle.setAttribute('aria-pressed', String(this.active));
      rotate.hidden = !this.supported;
    };
    for (const event of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(event, refresh);
    toggle.addEventListener('click', async () => {
      if (this.active) {
        const exit = this.doc.fullscreenElement ? this.doc.exitFullscreen : this.doc.webkitExitFullscreen;
        try { await exit?.call(this.doc); }
        catch { /* The browser keeps its current fullscreen state. */ }
      } else if (!await this.enter()) toggle.title = '浏览器拒绝全屏，仍可在网页中游玩';
      refresh();
    });
    rotate.addEventListener('click', async () => {
      const entered = this.active || await this.enter();
      if (!entered || screen.orientation?.type.startsWith('portrait')) help.textContent = '请解除设备的竖屏锁定，再手动横过手机。';
      refresh();
    });
    refresh();
  }

  private async enter(): Promise<boolean> {
    if (!this.supported) return false;
    try { await this.request?.call(this.root); }
    catch { return false; }
    if (this.active) {
      try { await this.orientation?.lock?.('landscape'); }
      catch { /* Fullscreen can remain active when orientation lock is unavailable. */ }
    }
    return this.active;
  }
}

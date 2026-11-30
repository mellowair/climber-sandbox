type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export function standaloneApp(): boolean {
  return matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function mountAppInstallation(button: HTMLButtonElement, help: HTMLElement): void {
  let pending: InstallPrompt | undefined;
  const installed = () => {
    pending = undefined;
    button.hidden = true;
    help.textContent = '当前可从主屏幕或应用列表启动游戏。';
  };
  if (standaloneApp()) installed();
  else if (/MicroMessenger|QQ\/|Weibo/i.test(navigator.userAgent)) {
    help.textContent = '在 Safari 或其他系统浏览器打开本页，即可使用浏览器提供的安装方式。';
  } else if (/iPhone|iPod|iPad/i.test(navigator.userAgent) || ('ontouchend' in document && /Mac/i.test(navigator.platform))) {
    help.textContent = '在 Safari 中选择「分享」→「添加到主屏幕」。如有「作为网页 App 打开」选项，请将它开启。';
  }
  window.addEventListener('appinstalled', installed);
  window.addEventListener('beforeinstallprompt', (event) => {
    if (standaloneApp()) return;
    event.preventDefault();
    pending = event as InstallPrompt;
    button.hidden = false;
  });
  button.addEventListener('click', async () => {
    const prompt = pending;
    if (!prompt) return;
    pending = undefined;
    button.hidden = true;
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === 'accepted') installed();
    } catch { /* Browser-menu help remains available. */ }
  });
}

export function protectGameGestures(surfaces: NodeListOf<HTMLElement>): void {
  const cssHandlesTouch = CSS.supports('touch-action', 'none');
  for (const surface of surfaces) {
    const prevent = (event: Event) => { if (event.cancelable) event.preventDefault(); };
    for (const event of ['contextmenu', 'selectstart', 'dragstart']) surface.addEventListener(event, prevent);
    if (!cssHandlesTouch) surface.addEventListener('touchmove', prevent, { passive: false });
  }
}

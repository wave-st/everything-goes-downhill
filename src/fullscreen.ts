/** Wires up the fullscreen button. It stays hidden where the browser can't do it, as on iPhones. */
export function setUpFullscreen(button: HTMLElement) {
  if (!document.fullscreenEnabled) return;
  // The whole page, not just the canvas, so that the HUD and the tuning panel stay visible.
  const page = document.documentElement;

  // The back gesture and Esc also leave fullscreen, so follow the browser, not the taps.
  const show = () => {
    const on = document.fullscreenElement !== null;
    button.classList.toggle('on', on);
    button.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
  };
  document.addEventListener('fullscreenchange', show);
  show();
  button.hidden = false;

  button.addEventListener('click', () => {
    const change = document.fullscreenElement
      ? document.exitFullscreen()
      : page.requestFullscreen({ navigationUI: 'hide' });
    // Refused by the browser: nothing changed, and the game goes on.
    change.catch(() => {});
  });
}

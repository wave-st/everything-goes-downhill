import { sendLogs } from '../diagnostics/share';
import { MAX_NAME } from './playerName';

type Child = Node | string | null | false;

/** Makes an element. Strings become text, never HTML. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child !== null && child !== false) node.append(child);
  return node;
}

export const button = (text: string, onclick: () => void, className = '') =>
  el('button', { type: 'button', className: `button ${className}`, onclick }, text);

/** Hands the diagnostic log to an app of the player's choice. */
export function logsButton() {
  const node = button('Send logs', async () => {
    const outcome = await sendLogs();
    if (outcome === 'cancelled') return;
    node.textContent = outcome === 'shared' ? 'Thank you!' : 'Saved in downloads';
    setTimeout(() => (node.textContent = 'Send logs'), 3000);
  }, 'plain logs');
  return node;
}

/** Sets text only when it changes, so that screen readers don't repeat it. */
export function setText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

/** The jacket's colour, as shown beside names. */
export function swatch(color: number) {
  const dot = el('i', { className: 'swatch' });
  dot.style.background = `#${color.toString(16).padStart(6, '0')}`;
  return dot;
}

const root = document.getElementById('ui')!;
// The map builder has no such element. Typing a name must not steer the skier, and text fields need their usual gestures.
for (const type of ['keydown', 'contextmenu', 'selectstart']) root?.addEventListener(type, (e) => e.stopPropagation());

/** Shows one screen over the game, or none. */
export function showScreen(screen: HTMLElement | null) {
  if (root.firstChild !== screen) root.replaceChildren(...(screen ? [screen] : []));
  root.hidden = screen === null;
  root.scrollTop = 0;
  document.body.classList.toggle('menu', screen !== null);
}

export const isShown = (screen: HTMLElement) => root.firstChild === screen;

/** A small screen with a headline, some text and buttons. Where there are buttons, logs can be sent too. */
export const messageScreen = (headline: string, text: string, ...buttons: HTMLElement[]) =>
  el('div', { className: 'screen' }, el('div', { className: 'card' }, el('h2', {}, headline), el('p', {}, text), ...buttons,
    buttons.length > 0 && logsButton()));

/** The field for the player's name. Calls back when a name is complete. */
export function nameField(value: string, onName: (name: string) => string) {
  const input = el('input', { value, maxLength: MAX_NAME, autocomplete: 'off', spellcheck: false, enterKeyHint: 'done' });
  input.addEventListener('change', () => (input.value = onName(input.value)));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
  return el('label', { className: 'name' }, 'Your name', input);
}

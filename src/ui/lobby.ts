import { MAX_PLAYERS } from '../net/messages';
import { OUTFITS } from '../render/skierModel';
import { lengthChoice } from './lengthChoice';
import { avalanches, elastic, itemSwitches, ravines, twisty } from './switches';
import { button, el, logsButton, nameField, setText, swatch } from './dom';

export interface LobbyRow {
  name: string;
  isHost: boolean;
  isMe: boolean;
  /** Empty when all is well. */
  problem: string;
}

export interface LobbyState {
  rows: LobbyRow[];
  isHost: boolean;
  canStart: boolean;
  /** What is going on, in plain words. */
  status: string;
}

export interface LobbyActions {
  name: string;
  rename(name: string): string;
  start(): void;
  leave(): void;
}

/** Create a room, or type a friend's code. `join` returns false for a code that can't be right. */
export function joinScreen(create: () => void, join: (code: string) => boolean, back: () => void) {
  const input = el('input', {
    placeholder: 'Code', maxLength: 6, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false,
    enterKeyHint: 'go', ariaLabel: 'Room code',
  });
  const error = el('p', { className: 'note' });
  const form = el('form', { className: 'row code' }, input, el('button', { className: 'button' }, 'Join'));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!join(input.value)) setText(error, 'That code does not look right. Codes have 6 letters and digits.');
  });
  return el('div', { className: 'screen' }, el('div', { className: 'card' },
    el('h2', {}, 'Multiplayer'),
    el('p', {}, `Race with up to ${MAX_PLAYERS - 1} friends.`),
    button('Create room', create, 'primary'),
    el('p', {}, 'Or join a friend\'s room:'),
    form, error,
    el('div', { className: 'row' }, button('Back', back, 'plain'), logsButton())));
}

/** The room before and between races. */
export class Lobby {
  readonly node: HTMLElement;
  private readonly list = el('ol', { className: 'players' });
  private readonly status = el('p', { className: 'status' });
  private readonly startButton;
  private readonly options = el('div', { className: 'options' }, lengthChoice(), twisty.node(), elastic.node(), avalanches.node(), ravines.node(), itemSwitches());
  private shown = '';

  constructor(code: string, link: string, actions: LobbyActions) {
    this.status.setAttribute('aria-live', 'polite');
    this.startButton = button('Start race', actions.start, 'primary');
    const qr = el('div', { className: 'qr' });
    void drawQr(qr, link);

    const copy = button('Copy link', async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = 'Copied!';
        setTimeout(() => (copy.textContent = 'Copy link'), 1500);
      } catch {
        prompt('Copy this link:', link);
      }
    });
    // Closing the share sheet rejects the promise; that is fine.
    const share = 'share' in navigator
      && button('Share', () => void navigator.share({ title: 'Race me!', url: link }).catch(() => {}));

    this.node = el('div', { className: 'screen lobby' },
      el('div', { className: 'card invite' },
        el('p', {}, 'Room code'), el('h2', { className: 'roomcode' }, code),
        qr, el('div', { className: 'row' }, share, copy)),
      el('div', { className: 'card' },
        this.list, this.status, this.options, this.startButton,
        nameField(actions.name, actions.rename),
        el('div', { className: 'row' }, button('Leave', actions.leave, 'plain'), logsButton())));
  }

  update(state: LobbyState) {
    setText(this.status, state.status);
    this.startButton.hidden = this.options.hidden = !state.isHost;
    this.startButton.disabled = !state.canStart;
    const key = JSON.stringify(state.rows);
    if (key === this.shown) return;
    this.shown = key;
    this.list.replaceChildren(...state.rows.map((row, i) => el('li', { className: row.isMe ? 'me' : '' },
      swatch(OUTFITS[i % OUTFITS.length].jacket),
      el('span', { className: 'player' }, row.name),
      row.isMe && el('small', {}, 'you'),
      row.isHost && el('small', { className: 'badge' }, 'host'),
      el('small', { className: `link ${row.problem ? 'bad' : ''}` }, row.problem || (row.isMe ? '' : 'connected')))));
  }
}

async function drawQr(box: HTMLElement, link: string) {
  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  // The link has nothing in it but this page's own address and the checked code.
  box.innerHTML = qr.createSvgTag({ scalable: true, margin: 2 });
}

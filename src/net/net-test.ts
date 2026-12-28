import type { RoomError } from 'trystero';
import { Connection, relayCounts } from './connection';
import { LinkStats } from './linkStats';

const SEND_HZ = 15;
/** Without letters and digits that are easily confused. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const show = (id: string, visible: boolean) => (get(id).hidden = !visible);

type State = 'searching' | 'waiting' | 'connected' | 'failed';

function setStatus(state: State, headline: string, detail: string) {
  const box = get('status');
  box.hidden = false;
  // Only on change, so that screen readers do not repeat it.
  if (box.dataset.state === state && get('headline').textContent === headline && get('detail').textContent === detail) return;
  box.dataset.state = state;
  get('headline').textContent = headline;
  get('detail').textContent = detail;
}

function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function cleanCode(text: string) {
  const code = text.toUpperCase().trim();
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

const codeFromHash = () => cleanCode(new URLSearchParams(location.hash.slice(1)).get('room') ?? '');

// ---------------------------------------------------------------- lobby

function openLobby() {
  show('lobby', true);
  get('create').addEventListener('click', () => (location.hash = `room=${makeCode()}`));
  get<HTMLFormElement>('join').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = cleanCode(get<HTMLInputElement>('code').value);
    if (code) location.hash = `room=${code}`;
    else setStatus('failed', 'That code does not look right', `Codes have ${CODE_LENGTH} letters and digits.`);
  });
}

async function openInvite(code: string) {
  const link = location.href;
  get('room').textContent = code;
  const field = get<HTMLInputElement>('link');
  field.value = link;
  field.addEventListener('focus', () => field.select());
  show('invite', true);

  const share = get('share');
  share.hidden = !navigator.share;
  // Closing the share sheet rejects the promise; that is fine.
  share.addEventListener('click', () => void navigator.share({ url: link }).catch(() => {}));
  const copy = get('copy');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      copy.textContent = 'Copied';
      setTimeout(() => (copy.textContent = 'Copy link'), 1500);
    } catch {
      field.focus();
    }
  });

  const { default: qrcode } = await import('qrcode-generator');
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  get('qr').innerHTML = qr.createSvgTag({ scalable: true, margin: 3 });
}

// ---------------------------------------------------------------- room

function openRoom(code: string) {
  void openInvite(code);
  const startedAt = performance.now();
  let connected = false;
  let met = false;
  let relaysFailed = false;
  let failure: { headline: string; detail: string } | null = null;

  let stats = new LinkStats();
  const me = { x: 0.3 + Math.random() * 0.4, y: 0.3 + Math.random() * 0.4 };
  const friend = { x: 0.5, y: 0.5, seen: false };
  let newest = -1;

  const connection = new Connection(code, {
    onFriend: () => {
      connected = met = true;
      failure = null;
      stats = new LinkStats();
      newest = -1;
      show('invite', false);
      show('live', true);
      update();
    },
    onFriendGone: () => {
      connected = false;
      friend.seen = false;
      show('live', false);
      show('invite', true);
      update();
    },
    onError: (error) => {
      // Relays are retried in the background, so this one is not final.
      if (error.code === 'relay-failed') relaysFailed = true;
      else failure = explain(error);
      update();
    },
    onPacket: (data) => {
      const packet = stats.read(data, performance.now());
      // Packets may arrive out of order: never step back.
      if (!packet || packet.seq <= newest) return;
      newest = packet.seq;
      friend.x = packet.x;
      friend.y = packet.y;
      friend.seen = true;
    },
  });

  function update() {
    const relays = relayCounts();
    get('relays').textContent = `Meeting points reached: ${relays.open} of ${relays.total}`;
    const waited = (performance.now() - startedAt) / 1000;
    if (connected) {
      setStatus('connected', 'Connected!', 'Your phones are talking directly to each other.');
    } else if (failure) {
      setStatus('failed', failure.headline, failure.detail);
    } else if (relays.open === 0) {
      if (waited < 15 && !relaysFailed) {
        setStatus('searching', 'Looking for a meeting point...', 'Public relays introduce the phones to each other.');
      } else {
        setStatus('failed', 'No meeting point reachable', 'Still trying. Check your internet connection, or try another Wi-Fi or mobile data: some networks block this.');
      }
    } else if (met) {
      setStatus('waiting', 'Your friend left', 'Waiting for them to come back...');
    } else {
      setStatus(
        'waiting',
        'Waiting for your friend...',
        waited < 45
          ? 'Open the link on the other phone and keep both screens on.'
          : 'Nobody yet. Check that both show the same code. If they do, try both on the same Wi-Fi.',
      );
    }
  }

  update();
  setInterval(update, 500);
  setInterval(() => {
    if (connected) connection.send(stats.write(me.x, me.y, performance.now()));
  }, 1000 / SEND_HZ);
  setInterval(() => void showNumbers(), 500);

  async function showNumbers() {
    if (!connected) return;
    const recent = stats.recent(performance.now());
    const ms = (v: number | null | undefined) => (v == null ? '-' : `${Math.round(v)} ms`);
    get('ping').textContent = ms(stats.ping);
    get('jitter').textContent = ms(stats.jitter);
    get('gap').textContent = ms(recent?.gap);
    get('loss').textContent = recent ? `${(Math.max(0, recent.loss) * 100).toFixed(1)}%` : '-';
    const route = await connection.route();
    const names = {
      direct: 'Direct',
      local: 'Direct, same network',
      internet: 'Direct, over the internet',
      relayed: 'Relayed through a server',
    };
    get('route').textContent = route ? `${names[route.kind]} (${route.types})` : 'Unknown';
  }

  drawPad(me, friend);
}

function explain(error: RoomError) {
  switch (error.code) {
    case 'peer-connect-failed':
      return { headline: 'Found your friend, but could not connect', detail: 'One of the networks blocks direct connections. Try both phones on the same Wi-Fi, then reload this page on both.' };
    default:
      return { headline: 'The connection failed', detail: `Reload this page on both phones to try again. (${error.code})` };
  }
}

function drawPad(me: { x: number; y: number }, friend: { x: number; y: number; seen: boolean }) {
  const pad = get<HTMLCanvasElement>('pad');
  const ctx = pad.getContext('2d')!;
  const smooth = { x: 0.5, y: 0.5 };
  const move = (e: PointerEvent) => {
    if (e.type === 'pointermove' && !pad.hasPointerCapture(e.pointerId)) return;
    if (e.type === 'pointerdown') pad.setPointerCapture(e.pointerId);
    const box = pad.getBoundingClientRect();
    me.x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    me.y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
  };
  pad.addEventListener('pointerdown', move);
  pad.addEventListener('pointermove', move);

  const dot = (x: number, y: number, color: string, label: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x * pad.width, y * pad.height, 20 * devicePixelRatio, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#12284d';
    ctx.font = `800 ${11 * devicePixelRatio}px system-ui`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x * pad.width, y * pad.height);
  };
  const frame = () => {
    requestAnimationFrame(frame);
    const width = Math.round(pad.clientWidth * devicePixelRatio);
    const height = Math.round(pad.clientHeight * devicePixelRatio);
    if (!width) return;
    if (pad.width !== width || pad.height !== height) {
      pad.width = width;
      pad.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    smooth.x += (friend.x - smooth.x) * 0.3;
    smooth.y += (friend.y - smooth.y) * 0.3;
    if (friend.seen) dot(smooth.x, smooth.y, '#ff7a6b', 'friend');
    dot(me.x, me.y, '#ffcb2e', 'you');
  };
  frame();
}

// ---------------------------------------------------------------- start

if (!isSecureContext || !crypto.subtle || typeof RTCPeerConnection === 'undefined') {
  setStatus(
    'failed',
    'This page cannot connect from here',
    isSecureContext ? 'This browser does not support direct connections. Try Chrome.' : 'Direct connections need a secure address: open the page over https.',
  );
} else {
  const code = codeFromHash();
  if (code) openRoom(code);
  else openLobby();
  // A new code in the address bar means a new room: start afresh.
  addEventListener('hashchange', () => location.reload());
}

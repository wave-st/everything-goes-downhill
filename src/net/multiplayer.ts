import type { RaceSetup } from '../contracts';
import { log } from '../diagnostics/log';
import { COUNTDOWN } from '../race/flow';
import type { App } from '../ui/app';
import { button, isShown, messageScreen, showScreen } from '../ui/dom';
import { loadLength } from '../ui/lengthChoice';
import { avalanches, chosenItems, elastic, ravines, twisty, wild } from '../ui/switches';
import { Lobby, joinScreen } from '../ui/lobby';
import { Results, watchRace } from '../ui/raceScreen';
import { relayCounts } from './connection';
import { Mesh } from './mesh';
import { MAX_PLAYERS, type RacePlan } from './messages';
import { Room, type Closed } from './room';
import { RaceSync } from './sync';

/** Without letters and digits that are easily confused. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
/** Which room this tab created. Survives a reload, but is not shared with other tabs. */
const HOST_STORAGE = 'downhill-host';
const TICK_MS = 200;
const LOG_ROUTES_MS = 15_000;

const CLOSED: Record<Closed, [string, string]> = {
  full: ['This room is full', `${MAX_PLAYERS} players is the limit. Ask the host for a new room.`],
  version: ['Different versions', 'You and the host have different versions of the game. Both of you should reload the page.'],
  'host-left': ['The host left', 'The room is closed. Create a new one, or join another.'],
};

/** All of multiplayer: joining, the lobby, races and results. Loaded only when needed. */
export function openMultiplayer(app: App, linkCode: string | null) {
  const code = linkCode && cleanCode(linkCode);
  if (!isSecureContext || !crypto.subtle || typeof RTCPeerConnection === 'undefined') {
    return showScreen(messageScreen('Multiplayer does not work here',
      isSecureContext ? 'This browser can\'t connect to others directly. Try Chrome.' : 'Open the game over https.',
      button('Menu', app.menu, 'primary')));
  }
  if (code) void enter(app, code, hostKeyFor(code));
  else choose(app);
}

function choose(app: App) {
  const create = () => {
    const code = randomText(CODE_LENGTH);
    const key = randomText(16);
    try {
      sessionStorage.setItem(HOST_STORAGE, JSON.stringify({ code, key }));
    } catch {
      // Then reloading this page makes the host a guest.
    }
    void enter(app, code, key);
  };
  const join = (text: string) => {
    const code = cleanCode(text);
    if (code) void enter(app, code, hostKeyFor(code));
    return code !== null;
  };
  showScreen(joinScreen(create, join, () => {
    clearAddress();
    app.menu();
  }));
}

async function enter(app: App, code: string, hostKey: string | null) {
  const { game } = app;
  const enteredAt = Date.now();
  let relays = -1;
  let routesAt = enteredAt;
  log('net entering', { asHost: hostKey !== null });
  // The address leads back here after a reload. Test settings stay, everything else goes.
  const relay = new URLSearchParams(location.search).get('relay');
  const address = new URL(`${location.pathname}${relay ? `?relay=${encodeURIComponent(relay)}` : ''}#room=${code}`, location.href);
  history.replaceState(null, '', address);

  let room: Room | null = null;
  let sync: RaceSync | null = null;
  let left = false;
  let closedNote = '';
  let stopWatching = () => {};
  let timer = 0;

  const lobby = new Lobby(code, address.href, {
    name: app.name,
    rename(text) {
      const name = app.rename(text);
      room?.rename(name);
      return name;
    },
    start: () => room?.start({ length: loadLength(), elastic: elastic.isOn, avalanches: avalanches.isOn, ravines: ravines.isOn, twisty: twisty.isOn, wild: wild.isOn, items: chosenItems() }),
    leave,
  });
  showScreen(lobby.node);
  lobby.update({ rows: [], isHost: false, canStart: false, status: 'Connecting...' });

  const mesh = await Mesh.open(code).catch((error: unknown) => {
    log('net ERROR', { opening: String(error) });
    return null;
  });
  if (left) return mesh?.close();
  if (!mesh) {
    left = true;
    return message('No connection', 'Something went wrong while connecting. Please try again.');
  }

  room = new Room(mesh, {
    name: app.name,
    hostKey,
    events: {
      onChange: showLobby,
      onRace: prepare,
      onRaceMessage: (from, m) => sync?.receive(from, m),
      onArrival: (id) => sync?.greet(id),
      onClosed: closed,
    },
  });
  mesh.onFast((from, data) => sync?.receiveFast(from, data));
  timer = window.setInterval(() => {
    room?.tick();
    showLobby();
    logNetwork();
  }, TICK_MS);
  document.addEventListener('visibilitychange', noticeHiding);
  showLobby();

  function logNetwork() {
    const { open, total } = relayCounts();
    if (open !== relays) log('net relays', { open: (relays = open), total });
    if (Date.now() - routesAt < LOG_ROUTES_MS) return;
    routesAt = Date.now();
    void mesh!.logRoutes();
  }

  // ---------------------------------------------------------------- lobby

  function showLobby() {
    if (!room || !isShown(lobby.node)) return;
    const { isHost, members, race, isIn } = room;
    lobby.update({
      rows: isIn ? members.map((m) => ({
        name: m.name,
        isHost: m.id === room!.host,
        isMe: m.id === mesh!.selfId,
        problem: !room!.isHere(m.id) ? 'no connection to you' : room!.isAway(m.id) ? 'away' : '',
      })) : [],
      isHost,
      canStart: race === null,
      status: status(),
    });
  }

  function status(): string {
    const { isHost, members, race, isIn, hostMissing, strangers } = room!;
    if (strangers) return 'Someone here has a different version of the game. Everyone should reload the page.';
    if (isIn && !hostMissing) {
      if (race) return race.players.some((p) => p.id === mesh!.selfId) ? 'The race is still running...' : 'A race is on. You are in the next one!';
      if (!isHost) return 'Waiting for the host to start';
      const { open } = relayCounts();
      if (open === 0) return Date.now() - enteredAt < 10_000 ? 'Opening the room...' : 'No connection to the internet meeting points. Friends can\'t join right now.';
      if (mesh!.blocked) return 'Someone found the room, but one of the networks blocks direct connections. Try the same Wi-Fi.';
      return members.length > 1 ? 'Everybody here? Off you go!' : 'Waiting for friends. You can also start alone.';
    }
    if (hostMissing) return 'Lost the host. Waiting for them to come back...';
    if (mesh!.blocked) return 'Found the room, but one of the networks blocks direct connections. Try the same Wi-Fi.';
    const waited = Date.now() - enteredAt;
    if (relayCounts().open === 0) return waited < 10_000 ? 'Connecting...' : 'No connection. Check your internet, or try another network.';
    return waited < 20_000 ? 'Looking for the room...' : 'Nobody found yet. Check the code, and that the host has the game open.';
  }

  // ---------------------------------------------------------------- race

  function prepare(plan: RacePlan) {
    stopWatching();
    sync = null;
    room!.busy = true;
    showScreen(messageScreen('Get ready!', 'Building the mountain...'));
    // Building takes a moment, so first let that message appear.
    setTimeout(() => {
      if (!left) race(plan);
    }, 50);
  }

  function race(plan: RacePlan) {
    const current = room!;
    const { players } = plan;
    const localId = players.findIndex((p) => p.id === mesh!.selfId);
    const setup: RaceSetup = {
      seed: plan.seed,
      length: plan.length,
      elastic: plan.elastic,
      avalanches: plan.avalanches,
      ravines: plan.ravines,
      twisty: plan.twisty,
      wild: plan.wild,
      items: plan.items,
      localId,
      racers: players.map((p, i) => ({ name: p.name, kind: 'ski', hat: 'none', control: i === localId ? 'local' : 'remote' })),
    };
    game.startRace(setup, {
      countdown: COUNTDOWN,
      clock: current.raceTime,
      managed: true,
      noRestart: true,
      remotes: (r) => (sync = new RaceSync({
        race: r, raceId: plan.id, players,
        sendFast: (data) => mesh!.sendFast(data),
        tell: (m, to) => current.tell(m, to),
        isHere: (id) => current.isHere(id),
        isAway: (id) => current.isAway(id),
        raceTime: current.raceTime,
      })),
    });
    showScreen(null);
    app.onPause = () => showScreen(pauseScreen);
    game.onceDrawn(() => current.ready());

    const here = new Set(players.map((p) => p.id));
    const results = new Results(toLobby, leaveButton());
    stopWatching = watchRace(game, {
      results,
      isCovered: () => isShown(pauseScreen) || isShown(lobby.node),
      note: () => closedNote,
      onRefresh: (flow) => {
        // Losing the host must not take the race or its results away.
        current.busy = !flow.over && !isShown(results.node);
        if (flow.over) current.endRace();
        for (const { id, name } of players) {
          if (current.isHere(id) || !here.delete(id) || left) continue;
          game.say(`${name} left`);
        }
      },
    });
  }

  const toLobby = button('Back to lobby', () => {
    showScreen(lobby.node);
    showLobby();
  }, 'primary');
  const leaveButton = () => button('Leave', leave);
  const pauseScreen = messageScreen('The race goes on!', '',
    button('Keep racing', () => showScreen(null), 'primary'), leaveButton());

  /** Behind another app or a locked screen, the game stands still. The others shouldn't wait. */
  function noticeHiding() {
    room?.setAway(document.hidden);
    if (!document.hidden) sync?.resume();
  }

  // ---------------------------------------------------------------- the end

  function stop() {
    left = true;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', noticeHiding);
    clearAddress();
  }

  function closed(reason: Closed) {
    stop();
    // Whoever is looking at the results may finish reading them.
    if (reason === 'host-left' && toLobby.isConnected) {
      closedNote = 'The host left, so the room is closed.';
      toLobby.remove();
      return;
    }
    message(...CLOSED[reason]);
  }

  function leave() {
    stop();
    stopWatching();
    room?.leave();
    try {
      sessionStorage.removeItem(HOST_STORAGE);
    } catch {
      // Nothing was stored then.
    }
    app.menu();
  }

  function message(headline: string, text: string) {
    stopWatching();
    clearAddress();
    showScreen(messageScreen(headline, text, button('Menu', app.menu, 'primary')));
  }
}

function clearAddress() {
  history.replaceState(null, '', location.pathname + location.search);
}

function randomText(length: number) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

function cleanCode(text: string) {
  const code = text.toUpperCase().trim();
  return code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) ? code : null;
}

function hostKeyFor(code: string): string | null {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(HOST_STORAGE) ?? 'null');
    if (typeof saved !== 'object' || saved === null || !('key' in saved) || !('code' in saved)) return null;
    return saved.code === code && typeof saved.key === 'string' ? saved.key : null;
  } catch {
    return null;
  }
}

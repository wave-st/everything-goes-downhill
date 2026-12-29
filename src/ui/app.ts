import type { RaceSetup } from '../contracts';
import { log } from '../diagnostics/log';
import { COUNTDOWN } from '../race/flow';
import { botName } from '../sim/bots';
import { button, el, isShown, logsButton, messageScreen, nameField, showScreen } from './dom';
import type { Game } from './game';
import { lengthChoice, loadLength } from './lengthChoice';
import { cleanName, loadName, saveName } from './playerName';
import { avalanches, chosenItems, itemSwitches, ravines, twisty } from './switches';
import { Results, watchRace } from './raceScreen';

const BOTS = 5;
const MAX_SEED = 0x7fffffff;

/** What the multiplayer screens need from the menu. */
export interface App {
  readonly game: Game;
  readonly name: string;
  rename(name: string): string;
  /** Back to the main menu. */
  menu(): void;
  /** What the pause button does during a race. */
  onPause: () => void;
}

/** The main menu and single player. Multiplayer is loaded when somebody opens it. */
export function openApp(game: Game) {
  let setup: RaceSetup;
  let stopWatching = () => {};

  const app: App = {
    game,
    name: loadName(),
    rename(text) {
      const name = cleanName(text);
      saveName(name);
      return ((this as { name: string }).name = name);
    },
    menu,
    onPause: () => {},
  };

  document.getElementById('pause')!.addEventListener('click', () => app.onPause());
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && isSolo) pause();
  });
  // Another room's link was opened in this tab.
  addEventListener('hashchange', () => location.reload());

  // ---------------------------------------------------------------- main menu

  function menu() {
    stopWatching();
    isSolo = false;
    showScreen(el('div', { className: 'screen main' },
      el('h1', {}, 'Everything Goes Downhill'),
      el('div', { className: 'card' },
        nameField(app.name, (name) => app.rename(name)),
        lengthChoice(),
        twisty.node(),
        avalanches.node(),
        ravines.node(),
        itemSwitches(),
        button('Single player', solo, 'primary'),
        button('Multiplayer', () => multiplayer(null)),
        el('div', { className: 'row' }, el('a', { href: 'net-test.html', className: 'button plain' }, 'Connection test'),
          el('a', { href: 'map.html', className: 'button plain' }, 'Map builder'), logsButton()))));
    setup = newSetup();
    // The mountain behind the menu is the one that a single player gets. After the menu is on screen.
    setTimeout(() => {
      if (!isSolo && document.body.classList.contains('menu')) {
        game.startRace(setup, { countdown: COUNTDOWN, clock: () => null, managed: true, noRestart: true });
      }
    }, 50);
  }

  const newSetup = (): RaceSetup => {
    const seed = 1 + Math.floor(Math.random() * MAX_SEED);
    return {
      seed,
      length: loadLength(),
      avalanches: avalanches.isOn,
      ravines: ravines.isOn,
      twisty: twisty.isOn,
      items: chosenItems(),
      localId: 0,
      racers: Array.from({ length: BOTS + 1 }, (_, i) => ({
        name: i === 0 ? app.name : botName(seed, i), kind: 'ski', hat: 'none', control: i === 0 ? 'local' : 'bot',
      })),
    };
  };

  // ---------------------------------------------------------------- single player

  let isSolo = false;
  const pauseScreen = messageScreen('Paused', '',
    button('Continue', resume, 'primary'), button('Restart', again), button('Menu', menu));

  function solo() {
    setup.racers[0].name = app.name;
    setup.length = loadLength();
    setup.avalanches = avalanches.isOn;
    setup.ravines = ravines.isOn;
    setup.twisty = twisty.isOn;
    setup.items = chosenItems();
    isSolo = true;
    stopWatching();
    app.onPause = pause;
    showScreen(null);
    game.startRace(setup, { countdown: COUNTDOWN, managed: true });
    stopWatching = watchRace(game, {
      results: new Results(button('Race again', another, 'primary'), button('Menu', menu)),
      isCovered: () => isShown(pauseScreen),
    });
  }

  function again() {
    showScreen(null);
    game.restart();
  }

  /** The next race is on a new mountain. The restart button keeps the old one. */
  function another() {
    setup = newSetup();
    solo();
  }

  function pause() {
    if (document.body.classList.contains('menu')) return;
    game.paused = true;
    showScreen(pauseScreen);
  }

  function resume() {
    showScreen(null);
    game.paused = false;
  }

  // ---------------------------------------------------------------- multiplayer

  async function multiplayer(code: string | null) {
    showScreen(messageScreen('Multiplayer', 'Loading...'));
    try {
      const { openMultiplayer } = await import('../net/multiplayer');
      openMultiplayer(app, code);
    } catch (error) {
      log('ERROR loading multiplayer', { error: String(error) });
      showScreen(messageScreen('Could not load multiplayer', 'Check your internet connection and try again.',
        button('Try again', () => void multiplayer(code), 'primary'), button('Menu', menu)));
    }
  }

  menu();
  const code = new URLSearchParams(location.hash.slice(1)).get('room');
  if (code) void multiplayer(code);
}

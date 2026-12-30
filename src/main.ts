import * as THREE from 'three';
import type { CrashCause, GameEvent, RacerId, RaceSetup } from './contracts';
import { openDebugPanel } from './debugPanel';
import { FrameWatch, log } from './diagnostics/log';
import { startLogging } from './diagnostics/share';
import { setUpFullscreen } from './fullscreen';
import { Hud } from './hud';
import { Input } from './input';
import { Race } from './race/race';
import { makeBot, systems, viewParts } from './race/registry';
import { RaceFlow } from './race/flow';
import { isNightSeed } from './render/atmosphere';
import { RaceView } from './render/raceView';
import { botName, type BotLevel } from './sim/bots';
import { Items, isGameItem, makeThreat } from './sim/items';
import { clamp } from './sim/math';
import { FIRST_SLOPE_SEED, createTrack } from './sim/track';
import { isMode, modeMix, readMix } from './sim/trackMix';
import { COMBO, Tricks, trickPoints } from './sim/tricks';
import { openApp } from './ui/app';
import type { Game, RaceRules } from './ui/game';
import { formatTime } from './ui/raceScreen';

const MAX_PIXEL_RATIO = 2;
const MIN_PIXEL_RATIO = 1;
const CRASH_WORDS = ['YARD SALE!', 'Nailed it!', 'Snow angel!', 'Meant to do that!'];
const SNOWBALL_WORDS = ['SNOWBALLED!', 'Steamrolled!', 'Strike!'];
const BANANA_WORDS = ['BANANA!', 'Slippery!', 'Peeled!'];
const MISSILE_WORDS = ['KABOOM!', 'Direct hit!', 'Boom goes the skier!'];
const TREE_WORDS = ['TIMBER!', 'Hug a tree!', 'SPLAT!'];
const RAVINE_WORDS = ['MIND THE GAP!', 'Going down!', 'Long way down!'];

startLogging();
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const params = new URLSearchParams(location.search);
const debug = params.has('debug');
if (debug) openDebugPanel();

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NeutralToneMapping; // see docs/ART.md
const hud = new Hud(tryRestart);
const input = new Input(canvas, tryRestart, document.querySelector<HTMLElement>('#item')!);
setUpFullscreen(document.querySelector<HTMLElement>('#fullscreen')!);

/** `?level=easy`, `normal` or `hard`. Otherwise it depends on the kind of race. */
const botLevel = (['easy', 'normal', 'hard'] as BotLevel[]).find((l) => l === params.get('level'));

/** From the map builder. Only its test rides use this, so it never changes while the page is open. */
const mapText = params.get('map');
const mapMix = mapText === null ? undefined : readMix(mapText);

let setup: RaceSetup;
let view: RaceView | null = null;
/** What the track of `view` was made from. */
let built = '';
let race: Race | null = null;
let flow: RaceFlow | null = null;
let rules: RaceRules = {};
let paused = false;
/** Called once after the next frame is drawn. */
let onDrawn: (() => void) | null = null;

let pixelRatio = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
/** Set when the canvas needs a new size. Resizing clears it, so that waits until just before drawing. */
let resizeNeeded = true;
/** Counts down to the automatic restart; null while riding. */
let restartIn: number | null = null;
let offTrack = false;
/** The end of this race is in the log. */
let ended = false;

/** Builds the track and everything to draw it with, and starts racing. */
function startRace(next: RaceSetup, nextRules: RaceRules = {}) {
  const began = performance.now();
  race?.dispose();
  race = null;
  setup = next;
  rules = nextRules;
  document.body.classList.toggle('managed', !!rules.managed);
  document.body.classList.toggle('no-restart', !!rules.noRestart);
  const { seed, length, avalanches, ravines, twisty, wild } = setup;
  // Which items there are makes no difference to the track.
  const wanted = JSON.stringify([seed, length, avalanches, ravines, twisty, wild, !!setup.items?.length, setup.racers.length]);
  if (!view || built !== wanted) {
    view?.dispose();
    built = wanted;
    const mix = mapMix ?? (length && modeMix(length, setup));
    const isNight = params.has('night') || (!!wild && isNightSeed(seed));
    view = new RaceView(createTrack(seed, length, mix), setup.racers.length, viewParts, isNight);
    resize();
  }
  restart();
  const { racers, items, localId, ...options } = setup;
  log('race built', { ...options, items: items?.join(','), me: localId, racers: racers.map((r) => r.control).join(','), tookMs: Math.round(performance.now() - began) });
}

/** The restart button and key. The pause screen has a button of its own. */
function tryRestart() {
  if (!rules.noRestart && !paused) restart();
}

/** Starts the same race again, at once. */
function restart() {
  if (!view) return;
  race?.dispose();
  race = new Race(setup, {
    track: view.track, localDriver: () => input.state, makeBot: (seed, id) => makeBot(seed, id, botLevel ?? (setup.length === 'hard' ? 'hard' : 'normal')), systems,
    countdown: rules.countdown, putBack: rules.remotes ? true : undefined,
  });
  flow = new RaceFlow(race, { ...rules, length: setup.length, remotes: rules.remotes?.(race) });
  race.events.on(announce);
  race.events.on(writeDown);
  ended = false;
  view.start(race);
  restartIn = null;
  offTrack = paused = false;
  stillFrames = 0;
  hud.hush();
  hud.clearWrecks();
}

function resize() {
  resizeNeeded = false;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  view?.resize(width, height);
}

/** Racers appear in the log by their slot, never by name. */
function writeDown(e: GameEvent) {
  if (!('racer' in e) || e.type === 'jump' || e.type === 'trick') return;
  if (e.type === 'land' && e.quality === 'clean') return;
  // Everybody's crashes and finishes tell whether two phones saw the same race.
  const important = e.type === 'crash' || e.type === 'finish' || e.type === 'respawn';
  if (!important && e.racer !== setup.localId) return;
  const { type, ...details } = e;
  log(`event ${type}`, { t: race?.time, ...details });
}

function announce(e: GameEvent) {
  if (e.type === 'countdown') hud.say(e.left > 0 ? String(e.left) : 'GO!');
  if (e.type === 'crash' && e.by !== undefined) announceWreck(e.racer, e.by, e.cause);
  if (!('racer' in e) || e.racer !== setup.localId) return;
  if (e.type === 'land') {
    // A bad landing is a crash, which has its own message.
    if (e.quality === 'sketchy') hud.say('Whoa!');
    else if (e.airtime > 1) hud.say(`${e.airtime.toFixed(1)}s air!`);
  } else if (e.type === 'trick') {
    // Comes right after the landing, and takes the place of its message.
    const half = e.points < trickPoints(e.spins, e.flips);
    hud.say(trickName(e.spins, e.flips), false, half ? 'Half boost' : e.spins && e.flips ? `Combo x${COMBO}` : '');
  } else if (e.type === 'bump') {
    hud.say('BONK!');
  } else if (e.type === 'crash') {
    const words = e.cause === 'obstacle' ? TREE_WORDS : e.cause === 'avalanche' || e.cause === 'snowball' ? SNOWBALL_WORDS
      : e.cause === 'banana' ? BANANA_WORDS : e.cause === 'missile' ? MISSILE_WORDS : e.cause === 'ravine' ? RAVINE_WORDS : CRASH_WORDS;
    const word = words[Math.floor(Math.random() * words.length)];
    const by = e.by === undefined ? '' : `by ${race!.racers[e.by].name}`;
    hud.say(word, false, by || (race?.system(Tricks)?.atStake(e.racer) ? 'No boost' : ''));
  } else if (e.type === 'itemGone') {
    // Without a shield a crash follows, which has its own message.
    if (race && race.local.shieldFor > 0) hud.say('BLOCKED!');
  } else if (e.type === 'finish' && restartIn === null) {
    hud.say(`${formatTime(e.time)}!`, true);
    if (!rules.managed) restartIn = 2.5;
  } else if (e.type === 'respawn') {
    hud.hush();
  }
}

/** Everybody reads who wrecked whom; whoever did it gets a message of their own. */
function announceWreck(victim: RacerId, by: RacerId, cause: CrashCause) {
  if (!race || !isGameItem(cause)) return;
  const { racers, local } = race;
  const name = (id: RacerId) => (id === local.id ? 'You' : racers[id].name);
  hud.showWreck(name(by), cause, name(victim), victim === local.id || by === local.id);
  // Not in place of one's own crash or finish time.
  if (by === local.id && !local.crashed && local.finishTime === null) hud.say('GOTCHA!', false, `You wrecked ${racers[victim].name}`);
}

const TIMES = ['', '', 'Double ', 'Triple '];
function trickName(spins: number, flips: number) {
  const spin = spins ? `${spins * 360}` : '';
  const flip = flips ? `${TIMES[flips] ?? `${flips}x `}${spins ? 'flip' : 'backflip'}` : '';
  const name = [flip, spin].filter(Boolean).join(' + ');
  return `${name[0].toUpperCase()}${name.slice(1)}!`;
}

/** Alone, leaving the track restarts the run. With others, the race puts the racer back. */
function watchTheEdge(isOff: boolean) {
  if (isOff && !offTrack && restartIn === null) {
    hud.say('Wrong way!', true);
    if (setup.racers.length === 1 && !rules.managed) restartIn = 0.6;
  }
  offTrack = isOff;
}

/** Lowers the resolution when frames keep taking too long. */
let slowTime = 0;
function adaptResolution(frame: number) {
  slowTime = Math.max(0, slowTime + (frame > 1 / 48 ? frame : -frame));
  if (slowTime < 2 || pixelRatio <= MIN_PIXEL_RATIO) return;
  slowTime = 0;
  log('lower resolution', { from: pixelRatio });
  pixelRatio = Math.max(MIN_PIXEL_RATIO, pixelRatio - 0.25);
  resizeNeeded = true;
}

const threat = makeThreat();

const frameWatch = new FrameWatch();
const frameState = () => ({
  t: race?.time, d: race?.local.distance, place: flow?.place(setup.localId), kmh: race && Math.round(race.local.sim.speed * 3.6),
  behindMs: flow && Math.round(flow.behind * 1000), size: `${canvas.width}x${canvas.height}`,
});
canvas.addEventListener('webglcontextlost', () => log('ERROR graphics lost'));

let last = performance.now();
let stillFrames = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  // After a pause or a long hitch, continue instead of catching up.
  const elapsed = Math.max(0, (now - last) / 1000);
  const dt = Math.min(elapsed, 0.1);
  last = now;
  if (!race || !flow || !view) return;
  // Nothing moves behind the menu and the lobby. Drawing it once saves battery, and time for the network.
  if (!flow.waiting || resizeNeeded) stillFrames = 0;
  else if (stillFrames++ > 2) return;

  for (let due = paused ? 0 : flow.advance(dt); due > 0; due--) {
    flow.tick();
    input.consumed();
  }

  if (resizeNeeded) resize();
  watchTheEdge(race.local.sim.outOfBounds);
  if (restartIn !== null && (restartIn -= dt) <= 0) restart();
  if (input.used) hud.hideHint();

  view.frame(flow.blend, dt);
  hud.update(race.local.sim, elapsed, race.time > 0);
  hud.showItem(race.local.item);
  hud.warn(race.system(Items)?.threat(race, race.local, threat) ? threat : null);
  hud.showBoost(race.local.boostMeter);
  renderer.render(view.scene, view.camera);
  if (elapsed < 0.25) adaptResolution(elapsed);
  if (flow.over && !ended) {
    ended = true;
    const order = flow.standings().map((r) => `${r.id}:${r.time?.toFixed(2) ?? 'DNF'}`).join(' ');
    log('race over', { t: race.time, order });
  }
  frameWatch.add(elapsed, frameState);
  const drawn = onDrawn;
  onDrawn = null;
  drawn?.();
}

/** One local skier. `?racers=6` adds bots, `?seed=7` and `?length=quick`, `normal` or `hard` pick another track, `?wild` and `?night` change the mountain, for testing. */
function defaultSetup(): RaceSetup {
  const count = clamp(Math.floor(Number(params.get('racers'))) || 1, 1, 6);
  const mode = params.get('length');
  const length = isMode(mode) ? mode : undefined;
  const seed = Math.trunc(Number(params.get('seed'))) || FIRST_SLOPE_SEED;
  return {
    seed,
    length,
    // Without a length it is a plain test track.
    avalanches: !!length,
    ravines: !!length,
    wild: params.has('wild'),
    localId: 0,
    racers: Array.from({ length: count }, (_, i) => ({
      name: i === 0 ? 'You' : botName(seed, i), kind: 'ski', hat: 'none', control: i === 0 ? 'local' : 'bot',
    })),
  };
}

// Follows the canvas itself: entering fullscreen and rotating change the window in several steps.
new ResizeObserver(() => (resizeNeeded = true)).observe(canvas);
if (mapMix) {
  const back = document.createElement('a');
  Object.assign(back, { id: 'editmap', href: './map.html', textContent: 'Edit map' });
  document.body.append(back);
}
const game: Game = {
  startRace,
  restart,
  say: (text) => hud.say(text),
  get flow() { return flow; },
  get paused() { return paused; },
  set paused(on) {
    paused = on;
    // A key pressed on the pause screen must not use the item afterwards.
    input.state.item = false;
  },
  onceDrawn: (then) => void (onDrawn = then),
};
// These addresses are for testing and start riding at once.
if (debug || params.has('racers') || params.has('seed') || mapMix) startRace(defaultSetup());
else openApp(game);
// For tuning and automated checks from the console. `?relay=` is for multiplayer tests on one computer.
if (debug || params.has('relay')) {
  Object.assign(window, {
    game: { renderer, restart, startRace, get race() { return race; }, get flow() { return flow; }, get sim() { return race?.local.sim; } },
  });
}
requestAnimationFrame(frame);

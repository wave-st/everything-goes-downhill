import * as THREE from 'three';
import type { Driver, RaceSetup } from '../contracts';
import { Input } from '../input';
import { Race } from '../race/race';
import { makeBot, systems, viewParts } from '../race/registry';
import { RaceView } from '../render/raceView';
import { TICK } from '../sim/skier';
import { createTrack } from '../sim/track';
import { modeMix } from '../sim/trackMix';
import { TUNING, TUNING_RANGES } from '../tuning';

/** The page for trying out the camera's height and angle. The settings stay on the device; the game does not use them. */

const STORAGE = 'downhill-camera';
const SEED = 7;
/** Seconds at the finish before the next run. */
const REST = 2;
const SETTINGS = [
  { id: 'height', key: 'camHeight', step: 0.1, show: (v: number) => `${v.toFixed(1)} m` },
  { id: 'angle', key: 'camTilt', step: 0.5, show: (v: number) => (v === 0 ? 'standard' : `${Math.abs(v)}° further ${v > 0 ? 'down' : 'up'}`) },
] as const;
const standard = { ...TUNING };

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = get<HTMLCanvasElement>('view');
const panel = get('panel');
const note = get('note');

// ---------------------------------------------------------------- sliders

load();
const refreshers = SETTINGS.map(({ id, key, step, show }) => {
  const slider = get<HTMLInputElement>(id);
  const value = get(`${id}-value`);
  const [min, max] = TUNING_RANGES[key]!;
  Object.assign(slider, { min: String(min), max: String(max), step: String(step) });
  const refresh = () => {
    slider.value = String(TUNING[key]);
    value.textContent = show(TUNING[key]);
    value.className = TUNING[key] === standard[key] ? '' : 'changed';
  };
  slider.oninput = () => {
    TUNING[key] = Number(slider.value);
    note.hidden = true;
    refresh();
    save();
  };
  refresh();
  return refresh;
});

get('reset').onclick = () => {
  for (const { key } of SETTINGS) TUNING[key] = standard[key];
  note.hidden = true;
  for (const refresh of refreshers) refresh();
  save();
};
get('copy').onclick = async () => {
  const text = `Camera settings: ${SETTINGS.map(({ key }) => `${key} ${TUNING[key]}`).join(', ')}`;
  note.hidden = false;
  try {
    await navigator.clipboard.writeText(text);
    note.textContent = `Copied! ${text}`;
  } catch {
    note.textContent = text;
  }
};

// ---------------------------------------------------------------- skiing

let riding = false;
function setRiding(on: boolean) {
  riding = on;
  panel.hidden = on;
  get('back').hidden = !on;
  // Or keys would go to a button that is no longer there.
  (document.activeElement as HTMLElement | null)?.blur();
}
get('ride').onclick = () => {
  setRiding(true);
  start();
};
get('back').onclick = () => setRiding(false);
// The game takes the arrow keys and space for itself; here sliders and buttons need them.
for (const element of [panel, get('back')]) element.addEventListener('keydown', (e) => e.stopPropagation());

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const input = new Input(canvas, () => start(), document.createElement('button'));
const track = createTrack(SEED, 'quick', modeMix('quick'));
const view = new RaceView(track, 1, viewParts);
const setup: RaceSetup = {
  seed: SEED, length: 'quick', localId: 0, racers: [{ name: 'You', kind: 'ski', hat: 'none', control: 'local' }],
};

let race: Race;
/** Time not yet covered by a tick. */
let owed = 0;
let restFor = 0;
function start() {
  race?.dispose();
  const bot = makeBot(SEED, 0);
  const driver: Driver = (ctx, id, dt) => (riding ? input.state : bot(ctx, id, dt));
  race = new Race(setup, { track, localDriver: driver, makeBot, systems, putBack: true });
  view.start(race);
  owed = restFor = 0;
}
start();

let resizeNeeded = true;
new ResizeObserver(() => (resizeNeeded = true)).observe(canvas);

let last = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(Math.max(0, (now - last) / 1000), 0.1);
  last = now;
  if (race.local.finishTime !== null && (restFor += dt) > REST) start();
  for (owed += dt; owed >= TICK; owed -= TICK) {
    race.tick();
    input.consumed();
  }
  if (resizeNeeded && canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    resizeNeeded = false;
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    view.resize(canvas.clientWidth, canvas.clientHeight);
  }
  view.frame(owed / TICK, dt);
  renderer.render(view.scene, view.camera);
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------- saved settings

function save() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(Object.fromEntries(SETTINGS.map(({ key }) => [key, TUNING[key]]))));
  } catch {
    // Then they last until the page is closed.
  }
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) ?? '{}') as Record<string, unknown>;
    for (const { key } of SETTINGS) {
      const value = saved[key];
      const [min, max] = TUNING_RANGES[key]!;
      if (typeof value === 'number' && value >= min && value <= max) TUNING[key] = value;
    }
  } catch {
    // Start with the standard.
  }
}

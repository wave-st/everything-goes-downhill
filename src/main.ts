import * as THREE from 'three';
import { openDebugPanel } from './debugPanel';
import { setUpFullscreen } from './fullscreen';
import { Hud } from './hud';
import { Input } from './input';
import { Character } from './render/character';
import { ChaseCamera } from './render/chaseCamera';
import { Effects } from './render/effects';
import { buildWorld } from './render/world';
import { lerp } from './sim/math';
import { SkierSim, TICK, type SkierPose } from './sim/skier';
import { createTrack } from './sim/track';

const MAX_PIXEL_RATIO = 2;
const MIN_PIXEL_RATIO = 1;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const debug = new URLSearchParams(location.search).has('debug');
if (debug) openDebugPanel();

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const scene = new THREE.Scene();
const track = createTrack(1);
const moveSky = buildWorld(scene, track);
const chase = new ChaseCamera(track);
const character = new Character();
scene.add(character.root);
const effects = new Effects(scene, track);

const sim = new SkierSim(track);
const pose: SkierPose = { ...sim.pose };
const hud = new Hud(restart);
const input = new Input(canvas, restart);
setUpFullscreen(document.querySelector<HTMLElement>('#fullscreen')!);

let pixelRatio = Math.min(devicePixelRatio, MAX_PIXEL_RATIO);
let landings = 0;
let bumps = 0;
/** Counts down to the automatic restart; null while riding. */
let restartIn: number | null = null;

function restart() {
  sim.reset();
  Object.assign(pose, sim.pose);
  chase.reset(sim);
  character.reset(sim);
  effects.reset(sim);
  landings = sim.landings;
  bumps = sim.bumps;
  restartIn = null;
  hud.hush();
}

/** Set when the canvas needs a new size. Resizing clears it, so that waits until just before drawing. */
let resizeNeeded = true;

function resize() {
  resizeNeeded = false;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width === 0 || height === 0) return;
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(width, height, false);
  chase.resize(width, height);
}

function announce() {
  if (sim.landings !== landings) {
    landings = sim.landings;
    if (sim.lastLanding === 'bad') hud.say('OOF!');
    else if (sim.lastLanding === 'sketchy') hud.say('Whoa!');
    else if (sim.airtime > 1) hud.say(`${sim.airtime.toFixed(1)}s air!`);
  }
  if (sim.bumps !== bumps) {
    bumps = sim.bumps;
    hud.say('BONK!');
  }
  if (restartIn === null && sim.finished) {
    hud.say(`Down in ${sim.runTime.toFixed(1)}s!`, true);
    restartIn = 2.5;
  } else if (restartIn === null && sim.outOfBounds) {
    hud.say('Wrong way!', true);
    restartIn = 0.6;
  }
}

/** Lowers the resolution when frames keep taking too long. */
let slowTime = 0;
function adaptResolution(frame: number) {
  slowTime = Math.max(0, slowTime + (frame > 1 / 48 ? frame : -frame));
  if (slowTime < 2 || pixelRatio <= MIN_PIXEL_RATIO) return;
  slowTime = 0;
  pixelRatio = Math.max(MIN_PIXEL_RATIO, pixelRatio - 0.25);
  resizeNeeded = true;
}

let last = performance.now();
let owed = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  // After a pause or a long hitch, continue instead of catching up.
  const elapsed = Math.max(0, (now - last) / 1000);
  const dt = Math.min(elapsed, 0.1);
  last = now;

  owed += dt;
  while (owed >= TICK) {
    owed -= TICK;
    sim.step(input.state);
    input.consumed();
  }
  const blend = owed / TICK;
  for (const key in pose) {
    const k = key as keyof SkierPose;
    pose[k] = lerp(sim.prev[k], sim.pose[k], blend);
  }

  if (resizeNeeded) resize();
  announce();
  if (restartIn !== null && (restartIn -= dt) <= 0) restart();
  if (input.used) hud.hideHint();

  character.update(pose, sim, dt);
  chase.update(pose, sim, dt);
  effects.update(pose, sim, chase.camera, dt);
  moveSky(chase.camera);
  hud.update(sim, elapsed);
  renderer.render(scene, chase.camera);
  if (elapsed < 0.25) adaptResolution(elapsed);
}

// Follows the canvas itself: entering fullscreen and rotating change the window in several steps.
new ResizeObserver(() => (resizeNeeded = true)).observe(canvas);
resize();
restart();
// For tuning and automated checks from the console.
if (debug) Object.assign(window, { game: { sim, renderer, restart } });
requestAnimationFrame(frame);

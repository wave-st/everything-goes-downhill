import type { Obstacle, Track } from '../contracts';
import { clamp, makeRandom, smoothstep } from './math';
import { makeObstacle } from './obstacles';
import { RUN_OUT, RUN_UP, kickerHeights, makeKicker, surfaceNormal } from './terrain';

/** The hand-made slope of the first playtest. The same for every seed. */
const LENGTH = 2300;
const HALF_WIDTH = 13;

const rollers = [
  { from: 235, to: 400, amp: 1.0, wave: 44 },
  { from: 790, to: 960, amp: 1.4, wave: 54 },
  { from: 1290, to: 1420, amp: 0.75, wave: 33 },
  { from: 1720, to: 1900, amp: 1.6, wave: 60 },
];

function centerX(d: number): number {
  const fadeIn = smoothstep(0, 160, d);
  return fadeIn * (42 * Math.sin(d / 165) + 15 * Math.sin(d / 71 + 1));
}

const kickers = [
  makeKicker(centerX, 135, 0, 1.7, 10, 4),
  makeKicker(centerX, 470, -3, 2.2, 11, 4),
  makeKicker(centerX, 580, 4, 2.2, 11, 4),
  makeKicker(centerX, 720, 0, 2.8, 13, 5),
  makeKicker(centerX, 1030, 0, 3.4, 15, 5.5),
  makeKicker(centerX, 1175, -6, 2.3, 11, 3.5),
  makeKicker(centerX, 1175, 6, 2.3, 11, 3.5),
  makeKicker(centerX, 1500, 0, 3.6, 15, 5.5),
  makeKicker(centerX, 1640, 3, 2.4, 11, 4),
  makeKicker(centerX, 1990, -2, 2.6, 12, 4.5),
  makeKicker(centerX, 2150, 0, 4.4, 17, 6.5),
];
const kickerHeight = kickerHeights(kickers);

function baseHeight(x: number, z: number): number {
  const d = -z;
  let y = -0.36 * d - 9 * Math.sin(d / 130);

  for (const r of rollers) {
    if (d > r.from && d < r.to) {
      const window = smoothstep(r.from, r.from + 30, d) * (1 - smoothstep(r.to - 30, r.to, d));
      y += r.amp * window * Math.sin(((d - r.from) * Math.PI * 2) / r.wave);
    }
  }

  const c = centerX(d);
  const u = x - c;
  // Banked turns: the outside of a bend is higher.
  const bend = (centerX(d + 6) - 2 * c + centerX(d - 6)) / 36;
  y -= clamp(bend * 28, -0.22, 0.22) * 20 * Math.tanh(u / 20);
  // Valley walls: flat track, then a smooth quarter pipe that becomes a hillside.
  const wall = Math.abs(u) - HALF_WIDTH;
  if (wall > 0) y += (0.85 * wall * wall) / (wall + 14);
  return y;
}

const height = (x: number, z: number) => baseHeight(x, z) + kickerHeight(x, z);

function makeObstacles(): Obstacle[] {
  const obstacles: Obstacle[] = [];
  const end = LENGTH + RUN_OUT;
  const add = (kind: Obstacle['kind'], d: number, u: number, scale: number, turn: number) => {
    const x = centerX(d) + u;
    obstacles.push(makeObstacle(kind, x, baseHeight(x, -d), -d, scale, turn));
  };

  const random = makeRandom(20240);
  for (let d = -RUN_UP; d < end; d += 5) {
    for (const side of [-1, 1]) {
      // Trees thicken away from the track.
      if (random() < 0.75) {
        const u = HALF_WIDTH + 5 + 44 * random() ** 0.8;
        add('tree', d + random() * 5, side * u, 0.8 + random() * 0.9, random() * 6.3);
      }
    }
  }
  for (let d = 200; d < end; d += 55) {
    const at = d + random() * 20;
    const u = (random() < 0.5 ? -1 : 1) * (9.5 + random() * 5);
    const nearKicker = kickers.some((k) => at > k.d - 30 && at < k.d + 75);
    if (!nearKicker) add('rock', at, u, 0.7 + random() * 0.7, random() * 6.3);
  }
  return obstacles;
}

export const firstSlope = (seed: number): Track => ({
  seed,
  length: LENGTH,
  obstacles: makeObstacles(),
  kickers,
  itemBoxes: [],
  avalanches: [],
  ravines: [],
  ice: [],
  centerX,
  halfWidth: () => HALF_WIDTH,
  height,
  baseHeight,
  normalAt: (x, z, out) => surfaceNormal(height, x, z, out),
});

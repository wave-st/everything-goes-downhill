import { makeRandom } from './math';
import { COURSE_END, COURSE_START, KICKERS, TRACK_HALF_WIDTH, baseHeight, centerX } from './terrain';

export interface Obstacle {
  kind: 'tree' | 'rock';
  x: number;
  y: number;
  z: number;
  scale: number;
  /** Visual rotation. */
  turn: number;
  /** Collision cylinder. */
  radius: number;
  top: number;
}

const BUCKET = 20;
const buckets = new Map<number, Obstacle[]>();
export const OBSTACLES: Obstacle[] = [];

function add(kind: Obstacle['kind'], d: number, u: number, scale: number, turn: number) {
  const x = centerX(d) + u;
  const y = baseHeight(x, -d);
  const tree = kind === 'tree';
  const o: Obstacle = {
    kind, x, y, z: -d, scale, turn,
    radius: (tree ? 0.45 : 0.9) * scale,
    top: y + (tree ? 3.2 : 0.8) * scale,
  };
  OBSTACLES.push(o);
  const key = Math.floor(d / BUCKET);
  const list = buckets.get(key);
  if (list) list.push(o);
  else buckets.set(key, [o]);
}

const random = makeRandom(20240);
for (let d = COURSE_START; d < COURSE_END; d += 5) {
  for (const side of [-1, 1]) {
    // Trees thicken away from the track.
    if (random() < 0.75) {
      const u = TRACK_HALF_WIDTH + 5 + 44 * random() ** 0.8;
      add('tree', d + random() * 5, side * u, 0.8 + random() * 0.9, random() * 6.3);
    }
  }
}
for (let d = 200; d < COURSE_END; d += 55) {
  const at = d + random() * 20;
  const u = (random() < 0.5 ? -1 : 1) * (9.5 + random() * 5);
  const nearKicker = KICKERS.some((k) => at > k.d - 30 && at < k.d + 75);
  if (!nearKicker) add('rock', at, u, 0.7 + random() * 0.7, random() * 6.3);
}

/** Returns the obstacle that a skier at this point is touching, if any. */
export function hitObstacle(x: number, y: number, z: number, skierRadius: number): Obstacle | null {
  const key = Math.floor(-z / BUCKET);
  for (let k = key - 1; k <= key + 1; k++) {
    const list = buckets.get(k);
    if (!list) continue;
    for (const o of list) {
      if (y > o.top) continue;
      const dx = x - o.x;
      const dz = z - o.z;
      const r = o.radius + skierRadius;
      if (dx * dx + dz * dz < r * r) return o;
    }
  }
  return null;
}

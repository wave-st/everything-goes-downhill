import type { Track } from '../contracts';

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

export function makeObstacle(
  kind: Obstacle['kind'], x: number, y: number, z: number, scale: number, turn: number,
): Obstacle {
  const tree = kind === 'tree';
  return { kind, x, y, z, scale, turn, radius: (tree ? 0.45 : 0.9) * scale, top: y + (tree ? 3.2 : 0.8) * scale };
}

const BUCKET = 20;
/** Obstacles of each track, filed by distance on first use. */
const filed = new WeakMap<Track, Map<number, Obstacle[]>>();

function bucketsOf(track: Track) {
  let buckets = filed.get(track);
  if (buckets) return buckets;
  buckets = new Map();
  for (const o of track.obstacles) {
    const key = Math.floor(-o.z / BUCKET);
    const list = buckets.get(key);
    if (list) list.push(o);
    else buckets.set(key, [o]);
  }
  filed.set(track, buckets);
  return buckets;
}

/** All obstacles from one distance down the course to another. */
export function obstaclesBetween(track: Track, from: number, to: number): Obstacle[] {
  const buckets = bucketsOf(track);
  const found: Obstacle[] = [];
  for (let k = Math.floor(from / BUCKET); k <= Math.floor(to / BUCKET); k++) {
    for (const o of buckets.get(k) ?? []) if (-o.z >= from && -o.z < to) found.push(o);
  }
  return found;
}

/** Returns the obstacle that a skier at this point is touching, if any. */
export function hitObstacle(track: Track, x: number, y: number, z: number, skierRadius: number): Obstacle | null {
  const buckets = bucketsOf(track);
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

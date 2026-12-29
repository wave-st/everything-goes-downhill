import type { AvalancheZone, IcePatch, Track } from '../contracts';
import { clamp, makeRandom } from './math';

/**
 * Patches of ice on the piste: free speed for whoever goes straight, and hardly
 * any grip for whoever wants to turn. There is always snow beside them.
 */
export const ICE = {
  /** Shares of the usual grip and of the usual turning. */
  grip: 0.2,
  turn: 0.5,
  /** Extra downhill pull. */
  pull: 0.35,
  /** Seconds in which it takes hold, and lets go. */
  fade: 0.15,
} as const;

/** Metres of piste for one patch of the standard amount. */
const SPACING = 500;
/** From the middle of one patch to the middle of the next, at least. */
const APART = 110;
const HALF_LENGTH = [12.5, 22.5] as const;
const HALF_WIDTH = [2.5, 4] as const;
/** Snow (m) that stays free on one side of every patch. */
export const WAY_AROUND = 6;
/** Nothing to run into on a patch, and this far (m) after it, where nobody has turned yet. */
const CLEAR_AFTER = 20;
const CLEAR_BESIDE = 1.5;

/** Metres inside the edge of the nearest patch, roughly; negative on snow, and never below -5. */
export function iceDepth(track: Pick<Track, 'ice'>, d: number, u: number): number {
  let depth = -5;
  for (let i = 0; i < track.ice.length; i++) {
    const patch = track.ice[i];
    if (d > patch.d + patch.halfLength * 2) continue;
    if (d < patch.d - patch.halfLength * 2) break;
    // Blunter at both ends than an ellipse.
    const along = Math.abs(d - patch.d) / patch.halfLength;
    const across = Math.abs(u - patch.u) / patch.halfWidth;
    const inside = (1 - Math.cbrt(along * along * along + across * across * across)) * patch.halfWidth;
    if (inside > depth) depth = inside;
  }
  return depth;
}

export const iceAt = (track: Track, x: number, z: number) =>
  track.ice.length > 0 && iceDepth(track, -z, x - track.centerX(-z)) > 0;

/** Would a tree or rock of this size be in the way of somebody on the ice, or just off it? */
export const isByIce = (patches: readonly IcePatch[], d: number, u: number, radius: number) => patches.some((p) => (
  d > p.d - p.halfLength - 3 && d < p.d + p.halfLength + CLEAR_AFTER && Math.abs(u - p.u) < p.halfWidth + radius + CLEAR_BESIDE
));

interface Shape extends Pick<Track, 'halfWidth' | 'length'> {
  avalanches: readonly AvalancheZone[];
  /** Distances of the rows of item boxes. */
  boxes: readonly number[];
}

/** Picks the patches. `isFree` tells whether riders are on the snow at this distance and offset, give or take `halfWidth`. */
export function planIce(
  seed: number, shape: Shape, amount: number, isFree: (d: number, u: number, halfWidth: number) => boolean,
): IcePatch[] {
  if (amount <= 0) return [];
  // A stream of its own: the rest of the track stays as it is.
  const random = makeRandom(Math.imul(seed, 0x6c8e9cf5) ^ 0x1ce);
  const between = ([a, b]: readonly [number, number]) => a + random() * (b - a);
  const [first, last] = [200, shape.length - 150];
  const count = Math.max(1, Math.round((shape.length / SPACING) * amount));
  const isGood = ({ d, u, halfLength, halfWidth }: IcePatch) => {
    const [from, to] = [d - halfLength, d + halfLength];
    if (shape.avalanches.some((zone) => to > zone.from - 10 && from < zone.to + 10)) return false;
    if (shape.boxes.some((box) => box > from - 10 && box < to + 10)) return false;
    for (let at = from; at < to + 5; at += 5) {
      const edge = shape.halfWidth(at) - halfWidth;
      if (edge < Math.abs(u) || edge + Math.abs(u) < WAY_AROUND || !isFree(at, u, halfWidth)) return false;
    }
    return true;
  };

  const patches: IcePatch[] = [];
  // Most places are taken, by jumps for example, so try until there are enough.
  for (let i = 0; i < count * 60 && patches.length < count; i++) {
    const halfLength = between(HALF_LENGTH);
    const halfWidth = between(HALF_WIDTH);
    const d = between([first, last]);
    const room = Math.max(0, shape.halfWidth(d) - halfWidth);
    const patch = { d, u: clamp((random() * 2 - 1) * 9, -room, room), halfLength, halfWidth };
    if (patches.some((p) => Math.abs(p.d - d) < APART) || !isGood(patch)) continue;
    patches.push(patch);
  }
  return patches.sort((a, b) => a.d - b.d);
}

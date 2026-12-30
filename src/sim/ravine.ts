import type { RaceContext, RaceSystem, RavineZone, Track, Vec3 } from '../contracts';
import { smoothstep } from './math';

/**
 * Ridges: a narrow path with a ravine on both sides instead of the valley walls.
 * Whoever slides off falls in, and the race puts them back where they left the path.
 */

/** Everywhere the same (m), whatever the width of the piste. */
export const RIDGE_HALF_WIDTH = 4;
/** From the edge of the path to the top of the far side. */
export const RAVINE_WIDTH = 52.5;
/** So deep that nobody reaches the bottom before they are put back. It is drawn as darkness: see snow.ts. */
const DEPTH = 112.5;
/** The first metres down are a round edge; below it the side is much steeper. */
const EDGE = { depth: 30, width: 9 };
const NEAR_SIDE = { from: 3, to: 17.5 };
/** The far side starts here. */
const FAR_SIDE = 30;
/** This far below the path there is no way back. */
const TOO_LOW = 5;

/** Metres below the path, `out` metres beyond its edge. */
export const ravineDepth = (out: number) => (
  EDGE.depth * smoothstep(0, EDGE.width, out) + (DEPTH - EDGE.depth) * smoothstep(NEAR_SIDE.from, NEAR_SIDE.to, out)
) * (1 - ravineWall(out));
/** Share of the usual hillside, which begins again on the far side. */
export const ravineWall = (out: number) => smoothstep(FAR_SIDE, RAVINE_WIDTH, out);

export function ravineAt(track: Pick<Track, 'ravines'>, d: number): RavineZone | null {
  for (let i = 0; i < track.ravines.length; i++) {
    const zone = track.ravines[i];
    if (d > zone.from && d < zone.to) return zone;
  }
  return null;
}

/** Beside the path of a ridge, on the way down or not. */
export const isOffPath = (track: Track, x: number, z: number) =>
  ravineAt(track, -z) !== null && Math.abs(x - track.centerX(-z)) > track.halfWidth(-z);

export const hasFallen = (track: Track, { x, y, z }: Readonly<Vec3>) =>
  isOffPath(track, x, z) && y < track.baseHeight(track.centerX(-z), z) - TOO_LOW;

/** Height of the snow as if the ravines were filled up to the path. For the camera, which stays out of them. */
export function filledHeight(track: Track, x: number, z: number): number {
  const y = track.height(x, z);
  return isOffPath(track, x, z) ? Math.max(y, track.baseHeight(track.centerX(-z), z)) : y;
}

/** Ends the ride of everybody who falls into a ravine. */
export class Ravines implements RaceSystem {
  start() {}

  tick(ctx: RaceContext) {
    if (ctx.track.ravines.length === 0) return;
    for (const racer of ctx.racers) {
      if (racer.control === 'remote' || racer.crashed || racer.protectedFor > 0 || !hasFallen(ctx.track, racer.pose)) continue;
      ctx.actions.crash(racer.id, 'ravine');
    }
  }
}

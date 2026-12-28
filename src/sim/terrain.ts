import type { Track } from '../contracts';
import { clamp } from './math';

/**
 * Helpers that work for any `Track`, and building blocks for making one.
 *
 * World axes: x = right, y = up, downhill = -z. `d` is the distance down the
 * course (d = -z) and `u` is the sideways offset from the winding centre line.
 */

/** Snow before the start and after the finish line, where the terrain is still drawn. */
export const RUN_UP = 60;
export const RUN_OUT = 320;
/** How far beyond the edge of the track a racer may go. */
const OFF_TRACK = 45;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Kicker {
  /** Distance of the lip down the course, and its offset from the centre line. */
  d: number;
  u: number;
  halfWidth: number;
  length: number;
  height: number;
  /** Derived: lip position and unit direction of travel in the xz plane. */
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** Drop-off behind the lip, and the sloped shoulder on each side. */
export const KICKER_BACK = 0.5;
export const KICKER_SHOULDER = 1.4;

/** Heading of the course (0 = straight down -z, positive = right). */
export const courseYaw = (track: Pick<Track, 'centerX'>, d: number) =>
  Math.atan(track.centerX(d + 0.5) - track.centerX(d - 0.5));

export const isOutOfBounds = (track: Track, x: number, z: number) =>
  Math.abs(x - track.centerX(-z)) > track.halfWidth(-z) + OFF_TRACK;

export function makeKicker(
  centerX: Track['centerX'], d: number, u: number, height: number, length: number, halfWidth: number,
): Kicker {
  const yaw = courseYaw({ centerX }, d);
  return { d, u, height, length, halfWidth, x: centerX(d) + u, z: -d, dirX: Math.sin(yaw), dirZ: -Math.cos(yaw) };
}

/** Extra height of one kicker at a point given in its own axes. */
function kickerShape(k: Kicker, along: number, across: number): number {
  if (along < -k.length || along > KICKER_BACK) return 0;
  const side = 1 - clamp((Math.abs(across) - k.halfWidth) / KICKER_SHOULDER, 0, 1);
  if (side <= 0) return 0;
  const t = 1 + along / k.length;
  const ramp = along <= 0 ? t * t : 1 - along / KICKER_BACK;
  return k.height * ramp * side;
}

/**
 * Extra height of all kickers together. They are filed by stretch of course, as
 * this runs dozens of times per racer per tick and most of the course has none.
 */
export function kickerHeights(kickers: readonly Kicker[]): (x: number, z: number) => number {
  const stretch = 32;
  const filed = new Map<number, Kicker[]>();
  for (const k of kickers) {
    const reach = Math.hypot(k.length, k.halfWidth + KICKER_SHOULDER);
    for (let i = Math.floor((k.z - reach) / stretch); i <= Math.floor((k.z + reach) / stretch); i++) {
      const list = filed.get(i);
      if (list) list.push(k);
      else filed.set(i, [k]);
    }
  }
  return (x, z) => {
    const near = filed.get(Math.floor(z / stretch));
    if (!near) return 0;
    let y = 0;
    for (const k of near) {
      const dx = x - k.x;
      const dz = z - k.z;
      y += kickerShape(k, dx * k.dirX + dz * k.dirZ, -dx * k.dirZ + dz * k.dirX);
    }
    return y;
  };
}

/** Writes the unit normal of a height function into `out`. */
export function surfaceNormal(height: Track['height'], x: number, z: number, out: Vec3): Vec3 {
  const e = 0.08;
  const gx = (height(x + e, z) - height(x - e, z)) / (2 * e);
  const gz = (height(x, z + e) - height(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1);
  out.x = -gx * inv;
  out.y = inv;
  out.z = -gz * inv;
  return out;
}

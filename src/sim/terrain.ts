import { clamp, smoothstep } from './math';

/**
 * The slope is a pure function of position, shared by physics and meshes.
 *
 * World axes: x = right, y = up, downhill = -z. `d` is the distance down the
 * course (d = -z) and `u` is the sideways offset from the winding centre line.
 */
export const COURSE_LENGTH = 2300;
export const COURSE_START = -60;
export const COURSE_END = COURSE_LENGTH + 320;
export const TRACK_HALF_WIDTH = 13;
export const OUT_OF_BOUNDS = 58;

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

const rollers = [
  { from: 235, to: 400, amp: 1.0, wave: 44 },
  { from: 790, to: 960, amp: 1.4, wave: 54 },
  { from: 1290, to: 1420, amp: 0.75, wave: 33 },
  { from: 1720, to: 1900, amp: 1.6, wave: 60 },
];

export function centerX(d: number): number {
  const fadeIn = smoothstep(0, 160, d);
  return fadeIn * (42 * Math.sin(d / 165) + 15 * Math.sin(d / 71 + 1));
}

/** Heading of the course (0 = straight down -z, positive = right). */
export const courseYaw = (d: number) => Math.atan(centerX(d + 0.5) - centerX(d - 0.5));

function makeKicker(d: number, u: number, height: number, length: number, halfWidth: number): Kicker {
  const yaw = courseYaw(d);
  return { d, u, height, length, halfWidth, x: centerX(d) + u, z: -d, dirX: Math.sin(yaw), dirZ: -Math.cos(yaw) };
}

export const KICKERS: readonly Kicker[] = [
  makeKicker(135, 0, 1.7, 10, 4),
  makeKicker(470, -3, 2.2, 11, 4),
  makeKicker(580, 4, 2.2, 11, 4),
  makeKicker(720, 0, 2.8, 13, 5),
  makeKicker(1030, 0, 3.4, 15, 5.5),
  makeKicker(1175, -6, 2.3, 11, 3.5),
  makeKicker(1175, 6, 2.3, 11, 3.5),
  makeKicker(1500, 0, 3.6, 15, 5.5),
  makeKicker(1640, 3, 2.4, 11, 4),
  makeKicker(1990, -2, 2.6, 12, 4.5),
  makeKicker(2150, 0, 4.4, 17, 6.5),
];

/** Slope height without the kickers. */
export function baseHeight(x: number, z: number): number {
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
  const wall = Math.abs(u) - TRACK_HALF_WIDTH;
  if (wall > 0) y += (0.85 * wall * wall) / (wall + 14);
  return y;
}

/** Extra height of one kicker at a point given in its own axes. */
export function kickerShape(k: Kicker, along: number, across: number): number {
  if (along < -k.length || along > KICKER_BACK) return 0;
  const side = 1 - clamp((Math.abs(across) - k.halfWidth) / KICKER_SHOULDER, 0, 1);
  if (side <= 0) return 0;
  const t = 1 + along / k.length;
  const ramp = along <= 0 ? t * t : 1 - along / KICKER_BACK;
  return k.height * ramp * side;
}

export function height(x: number, z: number): number {
  let y = baseHeight(x, z);
  for (const k of KICKERS) {
    const dx = x - k.x;
    const dz = z - k.z;
    if (dz > 24 || dz < -24) continue;
    y += kickerShape(k, dx * k.dirX + dz * k.dirZ, -dx * k.dirZ + dz * k.dirX);
  }
  return y;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Writes the unit surface normal into `out`. */
export function normalAt(x: number, z: number, out: Vec3): Vec3 {
  const e = 0.08;
  const gx = (height(x + e, z) - height(x - e, z)) / (2 * e);
  const gz = (height(x, z + e) - height(x, z - e)) / (2 * e);
  const inv = 1 / Math.sqrt(gx * gx + gz * gz + 1);
  out.x = -gx * inv;
  out.y = inv;
  out.z = -gz * inv;
  return out;
}

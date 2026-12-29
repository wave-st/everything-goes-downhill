import type { RacerId, RacerView, Track, Vec3 } from '../contracts';
import { clamp } from './math';

/**
 * The missile chases whoever was first when it was launched. It follows the piste and aims
 * at where that racer is about to be, but in the last second it can hardly correct itself:
 * a sudden turn or a big jump gets away from it. It passes over everybody else, and does
 * harm only by its explosion.
 */

/** Metres around the explosion in which racers are knocked over. */
export const BLAST_RADIUS = 4;
/** Things on their way at once, for each racer. One more replaces the oldest. */
export const MOST_MISSILES = 2;

/** m/s faster than its target: far away, and at the end, so that there is time to dodge. */
const CLOSING_FAR = 80;
const CLOSING_NEAR = 30;
/** Seconds until it is up to speed, and in which it does not go off yet. */
const SET_OFF = 1;
/** Seconds before it arrives from which it can hardly steer. */
const LOCK = 1;
/** Metres per second sideways, before and after that. */
const STEER = 16;
const STEER_LOCKED = 2;
/** Metres above the snow on the way and at the end, and m/s between them. */
const CRUISE = 7;
const LOW = 0.9;
const CLIMB = 9;
/** Without anybody ahead it flies straight on: m/s, and seconds until it goes off. */
const FREE_SPEED = 80;
const FREE_TIME = 2.5;
const SET_OFF_AHEAD = 2;

export interface Missile extends Vec3 {
  id: number;
  live: boolean;
  target: RacerId | null;
  /** Distance down the course, offset from its middle, and metres above the snow. */
  d: number;
  u: number;
  up: number;
  /** m/s down the course. */
  speed: number;
  age: number;
  /** Seconds until it arrives, about. */
  left: number;
  /** Seconds since it arrived, while another browser has not told yet where it went off. */
  waited: number;
  /** Race time of the explosion, which was at x, y, z. */
  blastAt: number;
}

export const makeMissile = (): Missile => ({
  id: 0, live: false, target: null, x: 0, y: 0, z: 0, d: 0, u: 0, up: 0, speed: 0, age: 0, left: 0, waited: 0, blastAt: -Infinity,
});

export function launch(track: Track, m: Missile, id: number, target: RacerId | null, distance: number, side: number) {
  m.id = id;
  m.live = true;
  m.target = target;
  m.d = distance + SET_OFF_AHEAD;
  m.u = side;
  m.up = 1.2;
  m.speed = m.age = m.waited = 0;
  m.left = FREE_TIME;
  m.blastAt = -Infinity;
  place(track, m);
}

/** Moves a missile on. True once it is where it goes off. */
export function fly(track: Track, m: Missile, target: RacerView | null, dt: number): boolean {
  m.age += dt;
  if (target) {
    const gap = target.distance - m.d;
    const closing = clamp(gap, CLOSING_NEAR, CLOSING_FAR) * Math.min(1, 0.3 + m.age / SET_OFF);
    m.speed = Math.max(15, -target.vel.z) + closing;
    // Close to its target at once, it stays right behind for a moment.
    m.d = Math.min(m.d + m.speed * dt, target.distance - (m.age < SET_OFF ? 2 : 0));
    m.left = Math.max(gap / closing, SET_OFF - m.age, 0);
    // Where the target will be if it goes on like this; following a bend is no way out.
    const d = target.distance;
    const drift = target.vel.x + target.vel.z * (track.centerX(d + 1) - track.centerX(d));
    const room = track.halfWidth(d);
    const aim = clamp(target.pose.x - track.centerX(d) + drift * Math.min(m.left, 1), -room, room);
    const reach = (m.left > LOCK ? STEER : STEER_LOCKED) * dt;
    m.u += clamp(aim - m.u, -reach, reach);
  } else {
    m.speed = FREE_SPEED * Math.min(1, 0.5 + m.age);
    m.d += m.speed * dt;
    m.left = Math.max(0, FREE_TIME - m.age);
  }
  const reach = CLIMB * dt;
  m.up += clamp((m.left < LOCK ? LOW : CRUISE) - m.up, -reach, reach);
  place(track, m);
  return target ? m.age >= SET_OFF && m.d >= target.distance : m.left === 0;
}

function place(track: Track, m: Missile) {
  m.x = track.centerX(m.d) + m.u;
  m.z = -m.d;
  // Beside a ridge the snow is far below.
  m.y = Math.max(track.height(m.x, m.z), track.height(track.centerX(m.d), m.z)) + m.up;
}

/** Puts the explosion where the browser that decides about it says. */
export function explode(track: Track, m: Missile, x: number, z: number, time: number) {
  m.live = false;
  m.blastAt = time;
  m.x = x;
  m.z = z;
  m.y = track.height(x, z) + LOW;
}

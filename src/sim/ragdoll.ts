import type {
  CrashCause, GameEvent, RaceContext, RaceSystem, RacerId, RacerView, SkierPose, Track, Vec3,
} from '../contracts';
import { TUNING as T } from '../tuning';
import { lerp, makeRandom, wrapAngle } from './math';
import { hitObstacle } from './obstacles';
import { TICK } from './skier';

/**
 * Speed straight into a tree or rock (m/s) that ends in a crash. Softer bumps only bonk.
 * Every bad landing is a crash too; see `badAngle` in tuning.ts.
 */
const CRASH_BUMP = 9;

// --- How bodies move ---
const SOLVER_ROUNDS = 6;
/** Share of the speed into the snow, or into an obstacle, that bounces back. */
const SNOW_BOUNCE = 0.42;
const OBSTACLE_BOUNCE = 0.45;
/** Slower than this (m/s) nothing bounces. */
const SOFT_HIT = 1.5;
/** Friction on snow. It also makes a fast body roll. */
const SNOW_GRIP = 0.3;
const AIR_KEEP = 0.9985;
/** Seconds after which the snow slows the body down, more and more, and when it lies still at the earliest. */
const DIG_IN = 1.2;
export const TUMBLE_TIME = 2.5;
/** How fast the braking grows (1/s for every second), and a speed that is as good as none (m/s). */
const DIG = 5.7;
const STILL = 1.5;
/** No part moves faster than this compared with the whole body (m/s). */
const MAX_FLAIL = 15;
/** The body never gets faster than at the crash by more than this (m/s). */
const MAX_GAIN = 6;
/** A knock this hard (m/s) counts as a hit, for snow and sound. */
const HARD_HIT = 4;
const HIT_PAUSE = 0.12;
/** Every hard knock on snow sends the body head over heels again: rad/s for every m/s, and at most. */
const ROLL_PER_SPEED = 0.42;
const MAX_ROLL = 11;

/** The figure is drawn this much larger than it is modelled. */
export const BODY_SCALE = 1.2;

/** Points of the body. Left and right of a pair are neighbours. */
export const P = {
  hipL: 0, hipR: 1, shoulderL: 2, shoulderR: 3, pack: 4, head: 5,
  elbowL: 6, elbowR: 7, handL: 8, handR: 9, kneeL: 10, kneeR: 11, bootL: 12, bootR: 13,
} as const;
export const POINTS = 14;

/** Standing relaxed: x, y, z, radius and lightness of every point, before scaling. Faces -z. */
const FIGURE: readonly (readonly [number, number, number, number, number])[] = [
  [-0.135, 0.8, 0, 0.19, 0.6], [0.135, 0.8, 0, 0.19, 0.6],
  [-0.285, 1.27, 0, 0.17, 0.6], [0.285, 1.27, 0, 0.17, 0.6],
  [0, 1.0, 0.33, 0.15, 0.7],
  [0, 1.64, 0, 0.27, 0.6],
  [-0.42, 1.08, 0.05, 0.1, 1], [0.42, 1.08, 0.05, 0.1, 1],
  [-0.5, 1.0, -0.17, 0.1, 1.2], [0.5, 1.0, -0.17, 0.1, 1.2],
  [-0.16, 0.56, -0.12, 0.13, 1], [0.16, 0.56, -0.12, 0.13, 1],
  [-0.185, 0.15, 0.02, 0.14, 0.9], [0.185, 0.15, 0.02, 0.14, 0.9],
];
const RADIUS = FIGURE.map((f) => f[3] * BODY_SCALE);
const LIGHTNESS = FIGURE.map((f) => f[4]);
/** Flips turn around the middle of the body, and so do tumbles. */
const WAIST = 0.95;

interface Stick {
  a: number;
  b: number;
  length: number;
  /** Only keeps its ends apart, so that a joint can't fold up completely. */
  loose: boolean;
}
const distance = (a: number, b: number) =>
  Math.hypot(FIGURE[a][0] - FIGURE[b][0], FIGURE[a][1] - FIGURE[b][1], FIGURE[a][2] - FIGURE[b][2]);
const STICKS: readonly Stick[] = [
  // A stiff chest with a backpack, a head on two sticks, and limbs like string.
  ...[[0, 1], [2, 3], [0, 2], [1, 3], [0, 3], [1, 2], [4, 0], [4, 1], [4, 2], [4, 3], [5, 2], [5, 3],
    [2, 6], [3, 7], [6, 8], [7, 9], [0, 10], [1, 11], [10, 12], [11, 13],
  ].map(([a, b]) => ({ a, b, length: distance(a, b) * BODY_SCALE, loose: false })),
  ...[[5, 0, 0.68], [5, 1, 0.68], [5, 4, 0.5], [2, 8, 0.22], [3, 9, 0.22], [0, 12, 0.32], [1, 13, 0.32],
    [12, 13, 0.27], [10, 11, 0.24], [4, 6, 0.32], [4, 7, 0.32], [4, 12, 0.45], [4, 13, 0.45],
  ].map(([a, b, length]) => ({ a, b, length: length * BODY_SCALE, loose: true })),
];

/** What a racer was doing: enough to start a body from. */
interface Motion {
  readonly pose: SkierPose;
  readonly vel: Vec3;
  grounded: boolean;
  /** Turning speeds of yaw and pitch (rad/s). */
  spin: number;
  flip: number;
}

const makeMotion = (): Motion => ({
  pose: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, steer: 0, tuck: 0, wobble: 0 },
  vel: { x: 0, y: 0, z: 0 },
  grounded: true, spin: 0, flip: 0,
});

const n: Vec3 = { x: 0, y: 1, z: 0 };

/** A floppy body of points and sticks (Verlet). Works on any track and never needs a reset. */
export class Ragdoll {
  active = false;
  cause: CrashCause = 'landing';
  /** Three numbers for every point, in metres. */
  readonly points = new Float64Array(POINTS * 3);
  /** Middle of the body, and how fast it moves. */
  readonly center: Vec3 = { x: 0, y: 0, z: 0 };
  readonly vel: Vec3 = { x: 0, y: 0, z: 0 };
  /** Hard knocks so far, and the speed of the last one. */
  hits = 0;
  lastHit = 0;

  /** Where every point was a tick ago: the difference is its velocity. */
  private readonly old = new Float64Array(POINTS * 3);
  private topSpeed = 0;
  private age = 0;
  private hitPause = 0;

  constructor(private readonly track: Track) {}

  /** `random` makes every crash a little different. */
  start(from: Readonly<Motion>, cause: CrashCause, random: () => number) {
    const { pose, vel } = from;
    this.active = true;
    this.age = 0;
    this.cause = cause;
    this.hitPause = 0;

    // The same upright direction as the drawn skier: standing on the slope, halfway up from it in the air.
    this.track.normalAt(pose.x, pose.z, n);
    const rise = from.grounded ? 0 : 0.35;
    let ux = lerp(n.x, 0, rise);
    let uy = lerp(n.y, 1, rise);
    let uz = lerp(n.z, 0, rise);
    const inv = 1 / Math.hypot(ux, uy, uz);
    ux *= inv;
    uy *= inv;
    uz *= inv;
    // Axes of the figure: right (r), up (u) and back (b).
    let bx = -Math.sin(pose.yaw);
    let bz = Math.cos(pose.yaw);
    const lift = bx * ux + bz * uz;
    bx -= ux * lift;
    let by = -uy * lift;
    bz -= uz * lift;
    const inb = 1 / Math.hypot(bx, by, bz);
    bx *= inb;
    by *= inb;
    bz *= inb;
    const rx = uy * bz - uz * by;
    const ry = uz * bx - ux * bz;
    const rz = ux * by - uy * bx;

    // --- The motion right after the crash, exaggerated: up into the air and head over heels ---
    let { x: vx, y: vy, z: vz } = vel;
    const speed = Math.hypot(vx, vy, vz);
    const side = random() < 0.5 ? -1 : 1;
    const into = Math.max(0, -(vx * n.x + vy * n.y + vz * n.z));
    let tumble = -(5 + speed * 0.16 + random() * 3);
    let roll = side * random() * 3.5;
    let twist = side * random() * 3;
    let hop: number;
    if (cause === 'landing') {
      hop = into + 2.6 + Math.min(into, 14) * 0.24;
    } else if (cause === 'obstacle') {
      // The trunk itself does most of the work. Arms and legs fly on around it.
      hop = into + 3.2;
      tumble *= 0.35;
      twist = side * (3 + random() * 4);
    } else {
      hop = into + 5.5;
      roll *= 1.6;
      twist *= 2;
    }
    vx += n.x * hop;
    vy += n.y * hop;
    vz += n.z * hop;
    const wx = rx * (tumble + from.flip * 0.4) + ux * (twist - from.spin * 0.6) + bx * roll;
    const wy = ry * (tumble + from.flip * 0.4) + uy * (twist - from.spin * 0.6) + by * roll;
    const wz = rz * (tumble + from.flip * 0.4) + uz * (twist - from.spin * 0.6) + bz * roll;
    this.topSpeed = Math.max(speed, 8) + MAX_GAIN;

    const cos = Math.cos(pose.pitch);
    const sin = Math.sin(pose.pitch);
    for (let i = 0; i < POINTS; i++) {
      const [fx, fy, fz] = FIGURE[i];
      const crouch = (1 - pose.tuck * 0.25) * fy - WAIST;
      const ox = fx * BODY_SCALE;
      const oy = (crouch * cos - fz * sin) * BODY_SCALE;
      const oz = (crouch * sin + fz * cos) * BODY_SCALE;
      const dx = rx * ox + ux * oy + bx * oz;
      const dy = ry * ox + uy * oy + by * oz;
      const dz = rz * ox + uz * oy + bz * oz;
      const k = i * 3;
      this.points[k] = pose.x + ux * WAIST * BODY_SCALE + dx;
      this.points[k + 1] = pose.y + uy * WAIST * BODY_SCALE + dy;
      this.points[k + 2] = pose.z + uz * WAIST * BODY_SCALE + dz;
      // Hands and feet get a kick of their own.
      const kick = i >= P.elbowL ? 5 : 0;
      this.old[k] = this.points[k] - (vx + wy * dz - wz * dy + (random() - 0.5) * kick) * TICK;
      this.old[k + 1] = this.points[k + 1] - (vy + wz * dx - wx * dz + (random() - 0.3) * kick) * TICK;
      this.old[k + 2] = this.points[k + 2] - (vz + wx * dy - wy * dx + (random() - 0.5) * kick) * TICK;
    }
    this.measure();
  }

  /** Knocks the whole body (m/s). */
  push(dx: number, dy: number, dz: number) {
    for (let k = 0; k < POINTS * 3; k += 3) {
      this.old[k] -= dx * TICK;
      this.old[k + 1] -= dy * TICK;
      this.old[k + 2] -= dz * TICK;
    }
    this.topSpeed = Math.max(this.topSpeed, Math.hypot(this.vel.x + dx, this.vel.y + dy, this.vel.z + dz));
  }

  /** Moves the whole body without changing its speed. */
  shift(dx: number, dy: number, dz: number) {
    for (let k = 0; k < POINTS * 3; k += 3) {
      this.points[k] += dx;
      this.points[k + 1] += dy;
      this.points[k + 2] += dz;
      this.old[k] += dx;
      this.old[k + 1] += dy;
      this.old[k + 2] += dz;
    }
  }

  /** Advances one fixed tick. */
  step() {
    const { points: p, old } = this;
    this.age += TICK;
    // Exhausted: nothing moves any more, until somebody else knocks it.
    if (this.age > TUMBLE_TIME && Math.hypot(this.vel.x, this.vel.y, this.vel.z) < STILL) {
      old.set(p);
      this.vel.x = this.vel.y = this.vel.z = 0;
      return;
    }
    const slide = 1 - Math.max(0, this.age - DIG_IN) * DIG * TICK;
    const fall = T.gravity * T.airGravity * TICK * TICK;
    for (let k = 0; k < POINTS * 3; k++) {
      const isUp = k % 3 === 1;
      const v = (p[k] - old[k]) * AIR_KEEP * (isUp ? 1 : slide);
      old[k] = p[k];
      p[k] += v - (isUp ? fall : 0);
    }
    for (let round = 0; round < SOLVER_ROUNDS; round++) {
      for (const s of STICKS) {
        const a = s.a * 3;
        const b = s.b * 3;
        const dx = p[b] - p[a];
        const dy = p[b + 1] - p[a + 1];
        const dz = p[b + 2] - p[a + 2];
        const far = Math.hypot(dx, dy, dz) || 1e-6;
        if (s.loose && far >= s.length) continue;
        const wa = LIGHTNESS[s.a];
        const wb = LIGHTNESS[s.b];
        const k = (far - s.length) / far / (wa + wb);
        p[a] += dx * k * wa;
        p[a + 1] += dy * k * wa;
        p[a + 2] += dz * k * wa;
        p[b] -= dx * k * wb;
        p[b + 1] -= dy * k * wb;
        p[b + 2] -= dz * k * wb;
      }
    }

    this.hitPause -= TICK;
    const nearObstacle = hitObstacle(this.track, this.center.x, this.center.y - 2, this.center.z, 2.5) !== null;
    for (let i = 0; i < POINTS; i++) {
      if (nearObstacle) this.meetObstacle(i);
      this.meetSnow(i);
    }
    this.measure();
    if (this.hitPause === HIT_PAUSE && !nearObstacle) this.roll();
    this.calm();
  }

  /** Brings the forward roll up to speed. Real friction would let it fade, which is less funny. */
  private roll() {
    const { points: p, old, center: c, vel: v } = this;
    const speed = Math.hypot(v.x, v.z);
    if (speed < 6) return;
    // Turns around the level axis across the motion, so that the head goes first.
    const ax = v.z / speed;
    const az = -v.x / speed;
    let turning = 0;
    let size = 0;
    for (let k = 0; k < POINTS * 3; k += 3) {
      const dy = p[k + 1] - c.y;
      const along = -(p[k] - c.x) * az + (p[k + 2] - c.z) * ax;
      const vy = (p[k + 1] - old[k + 1]) / TICK - v.y;
      const va = -((p[k] - old[k]) / TICK - v.x) * az + ((p[k + 2] - old[k + 2]) / TICK - v.z) * ax;
      turning += dy * va - along * vy;
      size += dy * dy + along * along;
    }
    const missing = Math.min(MAX_ROLL, speed * ROLL_PER_SPEED) - turning / (size || 1);
    if (missing <= 0) return;
    for (let k = 0; k < POINTS * 3; k += 3) {
      const dy = p[k + 1] - c.y;
      const along = -(p[k] - c.x) * az + (p[k + 2] - c.z) * ax;
      old[k] += dy * missing * az * TICK;
      old[k + 1] += along * missing * TICK;
      old[k + 2] -= dy * missing * ax * TICK;
    }
  }

  private meetObstacle(i: number) {
    const { points: p } = this;
    const k = i * 3;
    const r = RADIUS[i];
    const o = hitObstacle(this.track, p[k], p[k + 1] - r, p[k + 2], r);
    if (!o) return;
    const dx = p[k] - o.x;
    const dz = p[k + 2] - o.z;
    const far = Math.hypot(dx, dz) || 1e-6;
    const depth = o.radius + r - far;
    const above = o.top - (p[k + 1] - r);
    // Low rocks are also hit from above.
    if (above < depth) this.bounce(k, 0, 1, 0, above, OBSTACLE_BOUNCE, SNOW_GRIP);
    else this.bounce(k, dx / far, 0, dz / far, depth, OBSTACLE_BOUNCE, 0.15);
  }

  private meetSnow(i: number) {
    const { points: p, old, track } = this;
    const k = i * 3;
    const r = RADIUS[i];
    const gap = p[k + 1] - track.height(p[k], p[k + 2]);
    if (gap > r * 2) return;
    track.normalAt(p[k], p[k + 2], n);
    const depth = r - gap * n.y;
    if (depth > 0) this.bounce(k, n.x, n.y, n.z, depth, SNOW_BOUNCE, SNOW_GRIP);
    // Where the snow bends, that was not quite enough.
    const missing = track.height(p[k], p[k + 2]) + r * 0.5 - p[k + 1];
    if (missing <= 0) return;
    p[k + 1] += missing;
    old[k + 1] += missing;
  }

  /** Moves a point out of a surface with this normal. Only the bounce changes its speed, not the move. */
  private bounce(k: number, x: number, y: number, z: number, depth: number, keep: number, grip: number) {
    const { points: p, old } = this;
    let vx = p[k] - old[k];
    let vy = p[k + 1] - old[k + 1];
    let vz = p[k + 2] - old[k + 2];
    const into = -(vx * x + vy * y + vz * z);
    if (into > 0) {
      const hard = into / TICK;
      const back = into * (hard > SOFT_HIT ? 1 + keep : 1);
      vx += x * into;
      vy += y * into;
      vz += z * into;
      // What is left runs along the surface.
      const along = Math.hypot(vx, vy, vz) || 1e-9;
      const slide = Math.max(0, 1 - (grip * back) / along);
      vx = vx * slide + x * (back - into);
      vy = vy * slide + y * (back - into);
      vz = vz * slide + z * (back - into);
      if (hard > HARD_HIT && this.hitPause <= 0) {
        this.hitPause = HIT_PAUSE;
        this.hits++;
        this.lastHit = hard;
      }
    }
    p[k] += x * depth;
    p[k + 1] += y * depth;
    p[k + 2] += z * depth;
    old[k] = p[k] - vx;
    old[k + 1] = p[k + 1] - vy;
    old[k + 2] = p[k + 2] - vz;
  }

  private measure() {
    const { points: p, old, center: c, vel: v } = this;
    c.x = c.y = c.z = v.x = v.y = v.z = 0;
    for (let i = 0; i < POINTS; i++) {
      const k = i * 3;
      v.x += (p[k] - old[k]) / TICK / POINTS;
      v.y += (p[k + 1] - old[k + 1]) / TICK / POINTS;
      v.z += (p[k + 2] - old[k + 2]) / TICK / POINTS;
      if (i > P.pack) continue;
      c.x += p[k] / 5;
      c.y += p[k + 1] / 5;
      c.z += p[k + 2] / 5;
    }
  }

  /** Whatever happens, no part may run away. */
  private calm() {
    const { points: p, old, vel: v } = this;
    const speed = Math.hypot(v.x, v.y, v.z);
    const k = speed > this.topSpeed ? this.topSpeed / speed : 1;
    for (let i = 0; i < POINTS * 3; i += 3) {
      const dx = (p[i] - old[i]) / TICK - v.x;
      const dy = (p[i + 1] - old[i + 1]) / TICK - v.y;
      const dz = (p[i + 2] - old[i + 2]) / TICK - v.z;
      const flail = Math.hypot(dx, dy, dz);
      if (flail <= MAX_FLAIL && k === 1) continue;
      const less = flail > MAX_FLAIL ? MAX_FLAIL / flail : 1;
      old[i] = p[i] - (v.x * k + dx * less) * TICK;
      old[i + 1] = p[i + 1] - (v.y * k + dy * less) * TICK;
      old[i + 2] = p[i + 2] - (v.z * k + dz * less) * TICK;
    }
    v.x *= k;
    v.y *= k;
    v.z *= k;
  }
}

/** Everything the system remembers about one racer. */
interface Rider {
  readonly body: Ragdoll;
  /** The racer at the end of the last tick, before whatever made them crash slowed them down. */
  readonly before: Motion;
  /** The racer's place at the end of this tick; the body belongs to it. */
  readonly pose: SkierPose;
  /** What the ragdoll last gave the racer, to notice pushes. */
  readonly given: Vec3;
  /** Height of the body's middle above the racer's feet: high at first, then lying down. */
  lift: number;
  crashes: number;
  /** A mistake in this tick that is bad enough to crash. */
  mistake: CrashCause | null;
  cause: CrashCause;
}

/** Decides who crashes, and tumbles everyone who did. Views find the bodies in `riders`. */
export class Crashes implements RaceSystem {
  riders: readonly Rider[] = [];

  start(ctx: RaceContext) {
    this.riders = ctx.racers.map((racer) => {
      const rider: Rider = {
        body: new Ragdoll(ctx.track),
        before: makeMotion(), pose: { ...racer.pose }, given: { x: 0, y: 0, z: 0 },
        lift: 0, crashes: 0, mistake: null, cause: 'landing',
      };
      remember(rider.before, racer);
      return rider;
    });
    ctx.events.on((e) => this.hear(ctx, e));
  }

  private hear(ctx: RaceContext, e: GameEvent) {
    if (e.type === 'land') {
      if (e.quality === 'bad') this.riders[e.racer].mistake = 'landing';
    } else if (e.type === 'bump') {
      if (e.impact >= CRASH_BUMP) this.riders[e.racer].mistake = 'obstacle';
    } else if (e.type === 'crash') {
      const rider = this.riders[e.racer];
      rider.cause = e.cause;
      // A shove just before the crash counts. A landing or a tree has already taken the speed away.
      const racer = ctx.racers[e.racer];
      if (racer.control !== 'remote' && e.cause !== 'landing' && e.cause !== 'obstacle') {
        Object.assign(rider.before.vel, racer.vel);
      }
    }
  }

  tick(ctx: RaceContext) {
    for (const racer of ctx.racers) {
      const rider = this.riders[racer.id];
      const { body, mistake } = rider;
      rider.mistake = null;
      // Told now and not in the event, so that everyone hears of the landing first. After the finish
      // it does not matter any more.
      if (mistake && racer.control !== 'remote' && racer.finishTime === null) ctx.actions.crash(racer.id, mistake);
      if (racer.crashed) {
        if (!body.active) this.fall(ctx, racer.id);
        this.tumble(ctx, racer);
      } else {
        body.active = false;
        remember(rider.before, racer);
      }
      copyPose(rider.pose, racer.pose);
    }
  }

  private fall(ctx: RaceContext, id: RacerId) {
    const rider = this.riders[id];
    const { body, before, given } = rider;
    const random = makeRandom(ctx.track.seed * 7919 + id * 101 + rider.crashes++);
    body.start(before, rider.cause, random);
    rider.lift = body.center.y - before.pose.y;
    // The race stops whoever crashes.
    given.x = given.y = given.z = 0;
    copyPose(rider.pose, before.pose);
  }

  private tumble(ctx: RaceContext, racer: RacerView) {
    const rider = this.riders[racer.id];
    const { body, given, pose } = rider;
    if (racer.control === 'remote') {
      // Only for show: stay with the place that the owner sends.
      body.step();
      const dx = racer.pose.x - body.center.x;
      const dz = racer.pose.z - body.center.z;
      const far = Math.hypot(dx, dz) > 12;
      if (far) body.shift(dx, racer.pose.y + 1 - body.center.y, dz);
      else body.shift(dx * 0.06, 0, dz * 0.06);
      return;
    }
    // Someone else changed the speed since the last tick: hit again while down.
    const { x, y, z } = racer.vel;
    if (x !== given.x || y !== given.y || z !== given.z) body.push(x - given.x, y - given.y, z - given.z);
    body.step();

    const { center, vel } = body;
    rider.lift += (0.3 - rider.lift) * 0.04;
    pose.x = center.x;
    pose.z = center.z;
    pose.y = Math.max(ctx.track.height(center.x, center.z), center.y - rider.lift);
    pose.pitch = pose.steer = pose.tuck = pose.wobble = 0;
    ctx.actions.place(racer.id, pose, vel);
    given.x = vel.x;
    given.y = vel.y;
    given.z = vel.z;
  }
}

function copyPose(to: SkierPose, from: Readonly<SkierPose>) {
  to.x = from.x;
  to.y = from.y;
  to.z = from.z;
  to.yaw = from.yaw;
  to.pitch = from.pitch;
  to.steer = from.steer;
  to.tuck = from.tuck;
  to.wobble = from.wobble;
}

function remember(motion: Motion, racer: RacerView) {
  motion.spin = wrapAngle(racer.pose.yaw - motion.pose.yaw) / TICK;
  motion.flip = wrapAngle(racer.pose.pitch - motion.pose.pitch) / TICK;
  motion.grounded = racer.grounded;
  copyPose(motion.pose, racer.pose);
  motion.vel.x = racer.vel.x;
  motion.vel.y = racer.vel.y;
  motion.vel.z = racer.vel.z;
}

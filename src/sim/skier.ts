import type { EventBus, RacerId, Track } from '../contracts';
import { TUNING as T } from '../tuning';
import { Controls, type RawInput } from './controls';
import { clamp, ease, lerp, smoothstep, wrapAngle } from './math';
import { ICE, iceAt } from './ice';
import { hitObstacle } from './obstacles';
import { courseYaw, isOutOfBounds, type Vec3 } from './terrain';

export const TICK = 1 / 120;
const SKIER_RADIUS = 0.45;
const TAU = Math.PI * 2;
/** This far (m) beyond the edge of the track the snow is deep. It takes hold and lets go within these times (s). */
const WILD_FROM = 0.5;
const SINK_TIME = 0.5;
const CLIMB_TIME = 1.5;
/** Extra downhill pull while boosting. */
const BOOST_PULL = 0.7;
/** Push for whoever is far behind (m/s²), and the speeds between which it fades: ramps are not made for more. */
const HELP_PULL = 6;
const HELP_FADE = [40, 50] as const;
/** Extra air drag for whoever is far ahead. */
const HOLD_DRAG = 0.8;
/** Loss of climb speed within one tick (m/s) that means an edge, not a smooth crest. */
const LIP_BREAK = 1;

export type Landing = 'clean' | 'sketchy' | 'bad';

/** Everything needed to draw the skier. Plain numbers so it copies cheaply. */
export interface SkierPose {
  x: number;
  y: number;
  z: number;
  /** Ski heading: 0 = -z (downhill), positive = right. Not wrapped while spinning. */
  yaw: number;
  /** Backflip angle. */
  pitch: number;
  /** Smoothed steering, -1..1. */
  steer: number;
  /** Smoothed tuck, 0..1. */
  tuck: number;
  /** 1 right after a bad landing or a bump, fading to 0. */
  wobble: number;
}

export class SkierSim {
  readonly controls = new Controls();
  readonly pose: SkierPose = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, steer: 0, tuck: 0, wobble: 0 };
  readonly prev: SkierPose = { ...this.pose };
  readonly vel: Vec3 = { x: 0, y: 0, z: 0 };
  readonly normal: Vec3 = { x: 0, y: 1, z: 0 };

  grounded = true;
  /** Time since leaving the ground; keeps the last value after landing. */
  airtime = 0;
  /** Angle between the skis and the motion, for spray and lean. */
  slip = 0;
  runTime = 0;
  finished = false;
  outOfBounds = false;
  boosting = false;
  /** From -1, far ahead of the others and held back, to 1, far behind and pushed. */
  elastic = 0;

  // Counters that the renderer watches for one-off effects. The same moments are also events.
  jumps = 0;
  landings = 0;
  bumps = 0;
  lastLanding: Landing = 'clean';
  lastImpact = 0;
  /** Length of the last flight; `airtime` restarts when a jump follows the landing at once. */
  private lastAirtime = 0;
  private lastBump = 0;

  private landingIn = 0;
  /** Direction of the spin in progress; chosen when steering starts in the air. */
  private spin = 0;
  private spinSpeed = 0;
  private flipSpeed = 0;
  /** True once this airtime has used its jump. */
  private jumped = false;
  private buffer = 0;
  private bufferCharge = 0;
  private bumpCooldown = 0;
  /** How deep in the snow beside the track, 0..1. */
  private sunk = 0;
  /** How much of the skis is on ice, 0..1. */
  private icy = 0;

  constructor(
    readonly track: Track,
    private readonly events: EventBus | null = null,
    private readonly id: RacerId = 0,
  ) {
    this.reset();
  }

  get speed() {
    return Math.hypot(this.vel.x, this.vel.y, this.vel.z);
  }

  /** Distance travelled down the course. */
  get distance() {
    return -this.pose.z;
  }

  /** Back to the start: `distance` down the course and `offset` to the right of its centre. */
  reset(distance = 0, offset = 0) {
    this.standAt(distance, offset, 0, -1);
    this.runTime = 0;
    this.finished = false;
  }

  /** Puts the skier back on the track near where they are now, and the run goes on. */
  respawn() {
    const track = this.track;
    let d = Math.max(0, this.distance);
    while (d > 0 && hitObstacle(track, track.centerX(d), -Infinity, -d, 2)) d = Math.max(0, d - 5);
    const yaw = courseYaw(track, d);
    this.standAt(d, 0, Math.sin(yaw), -Math.cos(yaw));
  }

  /**
   * Back on the skis after a tumble: on the track, next to where the body ended,
   * heading down the course as slowly as at the start. Or at a given distance and offset.
   */
  recover(distance = this.distance, offset = this.pose.x - this.track.centerX(distance)) {
    const track = this.track;
    const from = Math.max(0, distance);
    const room = track.halfWidth(from) * 0.85;
    const side = clamp(offset, -room, room);
    for (let d = from; d > 0 && d > from - 60; d -= 3) {
      for (let u = side; ; u = Math.abs(u) > 2 ? u / 2 : 0) {
        if (this.isClear(d, u)) {
          const yaw = courseYaw(track, d);
          this.standAt(d, u, Math.sin(yaw), -Math.cos(yaw));
          return;
        }
        if (u === 0) break;
      }
    }
    this.respawn();
  }

  /** No tree or rock here or right ahead, and not on a kicker. */
  private isClear(d: number, u: number) {
    const track = this.track;
    for (let ahead = 0; ahead <= 18; ahead += 3) {
      if (hitObstacle(track, track.centerX(d + ahead) + u, -Infinity, -d - ahead, 1.2)) return false;
    }
    for (let ahead = -2; ahead <= 2; ahead += 2) {
      const x = track.centerX(d + ahead) + u;
      if (track.height(x, -d - ahead) - track.baseHeight(x, -d - ahead) > 0.05) return false;
    }
    return true;
  }

  /** Changes the velocity. On the snow, sideways and forward pushes follow the slope. */
  push(dx: number, dy: number, dz: number) {
    const n = this.normal;
    this.vel.x += dx;
    this.vel.y += dy;
    this.vel.z += dz;
    if (this.grounded) this.vel.y -= (n.x * dx + n.z * dz) / n.y;
  }

  /** Stands still on the snow. */
  stop() {
    const p = this.pose;
    this.vel.x = this.vel.y = this.vel.z = 0;
    p.y = this.track.height(p.x, p.z);
    p.pitch = p.tuck = p.steer = this.slip = 0;
    this.grounded = true;
  }

  /** A tick without moving. */
  rest() {
    Object.assign(this.prev, this.pose);
  }

  /** Takes over a position that was worked out elsewhere, such as by a ragdoll. */
  place(pose: Readonly<SkierPose>, vel: Readonly<Vec3>) {
    const p = this.pose;
    Object.assign(p, pose);
    Object.assign(this.vel, vel);
    this.grounded = p.y - this.track.height(p.x, p.z) < 0.05;
    this.track.normalAt(p.x, p.z, this.normal);
  }

  /** One tick of a skier that another browser simulates. Keeps what the drawing needs up to date. */
  follow(pose: Readonly<SkierPose>, vel: Readonly<Vec3>, grounded: boolean) {
    const p = this.pose;
    const v = this.vel;
    const n = this.normal;
    const fall = -(v.x * n.x + v.y * n.y + v.z * n.z);
    this.rest();
    Object.assign(p, pose);
    Object.assign(v, vel);
    this.track.normalAt(p.x, p.z, n);
    if (grounded) {
      this.slip = wrapAngle(Math.atan2(v.x, -v.z) - p.yaw);
      if (!this.grounded) {
        this.landings++;
        this.lastImpact = Math.max(0, fall);
      }
    } else {
      this.airtime = this.grounded ? 0 : this.airtime + TICK;
    }
    this.grounded = grounded;
  }

  /** Stands on the snow, moving at starting speed in a direction. */
  private standAt(d: number, u: number, dirX: number, dirZ: number) {
    const p = this.pose;
    const n = this.normal;
    const v = this.vel;
    p.x = this.track.centerX(d) + u;
    p.z = 0 - d;
    p.y = this.track.height(p.x, p.z);
    p.yaw = courseYaw(this.track, d);
    p.pitch = p.steer = p.tuck = p.wobble = 0;
    this.track.normalAt(p.x, p.z, n);
    v.x = dirX * T.startSpeed;
    v.z = dirZ * T.startSpeed;
    v.y = -(n.x * v.x + n.z * v.z) / n.y;
    this.controls.reset();
    this.grounded = true;
    this.airtime = this.slip = this.sunk = this.icy = 0;
    this.spinSpeed = this.flipSpeed = this.buffer = this.bumpCooldown = 0;
    this.outOfBounds = this.jumped = false;
    Object.assign(this.prev, p);
  }

  /** Advances one fixed tick. */
  step(input: RawInput) {
    const dt = TICK;
    const p = this.pose;
    const c = this.controls;
    const { jumps, landings, bumps } = this;
    Object.assign(this.prev, p);

    this.landingIn = this.grounded ? 0 : this.timeToLanding();
    c.update(input, this.landingIn, dt);
    p.steer += (c.steer - p.steer) * ease(c.steer === 0 ? T.carveRamp * 1.6 : T.carveRamp, dt);
    p.tuck += ((c.tuck && !c.flip ? 1 : 0) - p.tuck) * ease(12, dt);
    p.wobble = Math.max(0, p.wobble - dt / T.wobbleTime);
    this.buffer = Math.max(0, this.buffer - dt);
    this.bumpCooldown = Math.max(0, this.bumpCooldown - dt);

    if (c.jump !== null) {
      if (this.grounded || (!this.jumped && this.airtime <= T.coyote)) {
        this.jump(c.jump);
      } else if (!c.jumpWasFlip) {
        this.buffer = T.jumpBuffer;
        this.bufferCharge = c.jump;
      }
    }

    if (this.grounded) this.stepGround(dt);
    else this.stepAir(dt);
    this.collide();

    if (!this.finished) this.runTime += dt;
    if (this.distance >= this.track.length) this.finished = true;
    if (isOutOfBounds(this.track, p.x, p.z)) this.outOfBounds = true;

    // Told at the end of the step, so that a listener may change the racer.
    if (this.events === null) return;
    if (this.landings !== landings) {
      this.events.emit({
        type: 'land', racer: this.id, quality: this.lastLanding, airtime: this.lastAirtime, impact: this.lastImpact,
      });
    }
    if (this.jumps !== jumps) this.events.emit({ type: 'jump', racer: this.id });
    if (this.bumps !== bumps) this.events.emit({ type: 'bump', racer: this.id, impact: this.lastBump });
  }

  private jump(charge: number) {
    this.vel.y += lerp(T.jumpMin, T.jumpMax, charge);
    this.buffer = 0;
    this.jumps++;
    if (this.grounded) this.leaveGround();
    this.jumped = true;
  }

  private leaveGround() {
    this.grounded = false;
    this.jumped = false;
    this.airtime = 0;
    this.spin = this.spinSpeed = this.flipSpeed = 0;
  }

  private stepGround(dt: number) {
    const p = this.pose;
    const v = this.vel;
    const n = this.track.normalAt(p.x, p.z, this.normal);

    // Right at a kicker's lip the normal is a blend of the ramp and the drop
    // behind it. Following it would swallow the jump, so take off instead.
    const followed = -(n.x * v.x + n.z * v.z) / n.y;
    if (v.y - followed > LIP_BREAK) {
      this.leaveGround();
      this.stepAir(dt);
      return;
    }

    this.icy = clamp(this.icy + (iceAt(this.track, p.x, p.z) ? dt : -dt) / ICE.fade, 0, 1);
    const { icy } = this;

    // --- Heading ---
    const course = courseYaw(this.track, -p.z);
    if (Math.abs(p.steer) > 0.001) {
      const away = wrapAngle(p.yaw - course) * Math.sign(p.steer);
      const room = 1 - smoothstep(T.maxTurn * 0.6, T.maxTurn, away);
      p.yaw += (p.steer * T.carveRate * lerp(1, ICE.turn, icy) * room * dt) / (1 + this.speed / 90);
    }
    // The skis go where they are pointed. Only when nearly stopped do they swing
    // downhill by themselves, so that nobody gets stuck against a valley wall.
    const stalled = 1 - smoothstep(T.stallSpeed * 0.4, T.stallSpeed, this.speed);
    const pull = T.carveRate * 2.5 * stalled;
    const fallLine = Math.atan2(n.x, -n.z);
    p.yaw += clamp(wrapAngle(fallLine - p.yaw), -1, 1) * pull * dt;
    p.yaw += Math.sin(p.wobble * 22) * p.wobble * 1.2 * dt;
    p.pitch *= 1 - ease(9, dt);

    // --- Motion along the ski (f) and across it (s), within the snow surface ---
    let fx = Math.sin(p.yaw);
    let fz = -Math.cos(p.yaw);
    const fDotN = fx * n.x + fz * n.z;
    fx -= n.x * fDotN;
    let fy = -n.y * fDotN;
    fz -= n.z * fDotN;
    const inv = 1 / Math.hypot(fx, fy, fz);
    fx *= inv;
    fy *= inv;
    fz *= inv;
    const sx = fy * n.z - fz * n.y;
    const sy = fz * n.x - fx * n.z;
    const sz = fx * n.y - fy * n.x;

    let along = v.x * fx + v.y * fy + v.z * fz;
    let across = v.x * sx + v.y * sy + v.z * sz;
    this.slip = Math.atan2(across, Math.max(along, 0.1));

    // Gravity pulls down the slope; the edges mostly resist being pushed sideways.
    along -= T.gravity * fy * dt;
    if (this.elastic > 0 && fy < 0) along += HELP_PULL * this.elastic * (1 - smoothstep(HELP_FADE[0], HELP_FADE[1], this.speed)) * dt;
    if (this.boosting && fy < 0) along -= T.gravity * BOOST_PULL * fy * dt;
    if (icy > 0 && fy < 0) along -= T.gravity * ICE.pull * icy * fy * dt;
    across -= T.gravity * sy * 0.5 * dt;

    const before = Math.hypot(along, across);
    across *= Math.exp(-T.grip * lerp(1, ICE.grip, icy) * dt);
    const regained = Math.sqrt(Math.max(0, before * before - across * across));
    if (along > 0) along = lerp(along, regained, T.slideKeep);

    // Beside the track: the speed itself sinks at once, and drag keeps the top speed just as much lower.
    const isWild = Math.abs(p.x - this.track.centerX(-p.z)) > this.track.halfWidth(-p.z) + WILD_FROM;
    const sunk = clamp(this.sunk + (isWild ? dt / SINK_TIME : -dt / CLIMB_TIME), 0, 1);
    if (sunk > this.sunk) along *= T.wildKeep ** (sunk - this.sunk);
    this.sunk = sunk;
    const deep = lerp(1, 1 / (T.wildKeep * T.wildKeep), sunk);

    const drag = deep * lerp(T.drag, T.tuckDrag, p.tuck) * (1 + HOLD_DRAG * Math.max(0, -this.elastic)) * before * before;
    const brake = this.finished ? 9 : 0;
    const slowdown = drag + (T.snowFriction + T.carveFriction * Math.abs(Math.sin(this.slip))) * (1 - icy) + brake;
    // Friction never stops the skier completely.
    along = Math.max(along - slowdown * dt, Math.min(along, 2));

    v.x = fx * along + sx * across;
    v.y = fy * along + sy * across;
    v.z = fz * along + sz * across;

    // --- Move, and leave the ground if it falls away faster than gravity can follow ---
    const nx = p.x + v.x * dt;
    const nz = p.z + v.z * dt;
    const ground = this.track.height(nx, nz);
    const flying = p.y + v.y * dt - 0.5 * T.gravity * dt * dt;
    const e = 0.05;
    const h = Math.hypot(v.x, v.z) || 1;
    const ax = (v.x / h) * e;
    const az = (v.z / h) * e;
    const nextClimb = ((this.track.height(nx + ax, nz + az) - this.track.height(nx - ax, nz - az)) / (2 * e)) * h;
    const crest = (v.y - nextClimb) / dt;
    p.x = nx;
    p.z = nz;
    if (flying - ground > 0.06 || (flying > ground && crest > T.gravity * T.stick)) {
      p.y = flying;
      this.leaveGround();
    } else {
      p.y = ground;
    }
  }

  private stepAir(dt: number) {
    const p = this.pose;
    const v = this.vel;
    const c = this.controls;
    this.airtime += dt;

    // --- Tricks: spin or flip while held, then finish upright when released ---
    const motionYaw = Math.atan2(v.x, -v.z);
    // Small hops, and steering just before touchdown, only aim the skis.
    if (c.steer === 0) this.spin = 0;
    else if (this.spin !== c.steer && this.landingIn > T.trickLockout) this.spin = c.steer;
    const aim = this.spin === 0 ? c.steer * 0.35 : 0;
    const spinTarget = this.spin !== 0
      ? this.spin * T.spinRate
      : this.upright(p.yaw - motionYaw - aim, this.spinSpeed, T.spinRate);
    const flipTarget = c.flip ? T.flipRate : this.upright(p.pitch, this.flipSpeed, T.flipRate);
    this.spinSpeed += (spinTarget - this.spinSpeed) * ease(T.airSpinUp, dt);
    this.flipSpeed += (flipTarget - this.flipSpeed) * ease(T.airSpinUp, dt);
    p.yaw += this.spinSpeed * dt;
    p.pitch += this.flipSpeed * dt;

    // --- Flight ---
    v.y -= T.gravity * T.airGravity * dt;
    v.x += Math.cos(motionYaw) * p.steer * T.airSteer * dt;
    v.z += Math.sin(motionYaw) * p.steer * T.airSteer * dt;
    const drag = 1 - T.airDrag * this.speed * dt;
    v.x *= drag;
    v.z *= drag;
    p.x += v.x * dt;
    p.y += v.y * dt;
    p.z += v.z * dt;

    const ground = this.track.height(p.x, p.z);
    if (p.y <= ground) this.land(ground);
  }

  /** Estimated seconds until touchdown, treating the slope below as a plane. */
  private timeToLanding() {
    const p = this.pose;
    const v = this.vel;
    const gap = Math.max(0, p.y - this.track.height(p.x, p.z));
    // Measured over a stretch ahead, so that a kicker's edge does not count as the slope.
    const ahead = 0.4;
    const fall = (this.track.height(p.x + v.x * ahead, p.z + v.z * ahead) - this.track.height(p.x, p.z)) / ahead;
    const rise = v.y - fall;
    const g = T.gravity * T.airGravity;
    return (rise + Math.sqrt(rise * rise + 2 * g * gap)) / g;
  }

  /** Rotation speed that settles an angle at the nearest full turn. */
  private upright(angle: number, speed: number, maxSpeed: number) {
    const nearest = Math.round((angle + speed * 0.2) / TAU) * TAU;
    return clamp((nearest - angle) * T.airAssist, -maxSpeed, maxSpeed);
  }

  private land(ground: number) {
    const p = this.pose;
    const v = this.vel;
    p.y = ground;
    this.grounded = true;
    this.landings++;
    this.lastAirtime = this.airtime;

    const n = this.track.normalAt(p.x, p.z, this.normal);
    const into = v.x * n.x + v.y * n.y + v.z * n.z;
    this.lastImpact = Math.max(0, -into);
    if (into < 0) {
      v.x -= n.x * into;
      v.y -= n.y * into;
      v.z -= n.z * into;
    }

    const motionYaw = Math.atan2(v.x, -v.z);
    const twist = wrapAngle(p.yaw - motionYaw);
    const tilt = wrapAngle(p.pitch);
    const error = Math.max(Math.abs(twist), Math.abs(tilt));
    this.lastLanding = error > T.badAngle ? 'bad' : error > T.sketchyAngle ? 'sketchy' : 'clean';
    if (this.lastLanding !== 'clean') {
      const bad = this.lastLanding === 'bad';
      this.scaleVelocity(bad ? T.badKeep : T.sketchyKeep);
      p.wobble = bad ? 1 : 0.55;
    }
    // Drop whole turns, in both poses so that interpolation does not unwind them.
    this.shift('pitch', tilt - p.pitch);
    this.shift('yaw', twist + motionYaw - p.yaw);
    // On snow the skis may only be so sideways to the motion.
    p.yaw = motionYaw + clamp(twist, -0.7, 0.7);

    if (this.buffer > 0) this.jump(this.bufferCharge);
  }

  private shift(key: 'pitch' | 'yaw', by: number) {
    this.pose[key] += by;
    this.prev[key] += by;
  }

  private scaleVelocity(k: number) {
    this.vel.x *= k;
    this.vel.y *= k;
    this.vel.z *= k;
  }

  private collide() {
    const p = this.pose;
    const o = hitObstacle(this.track, p.x, p.y, p.z, SKIER_RADIUS);
    if (!o) return;
    // Slide around the obstacle, on the side the skier is already on.
    let ox = p.x - o.x;
    let oz = p.z - o.z;
    const len = Math.hypot(ox, oz) || 1;
    ox /= len;
    oz /= len;
    const r = o.radius + SKIER_RADIUS;
    p.x = o.x + ox * r;
    p.z = o.z + oz * r;
    const ground = this.track.height(p.x, p.z);
    if (this.grounded || p.y < ground) p.y = ground;
    const into = this.vel.x * ox + this.vel.z * oz;
    if (into < 0) {
      this.vel.x -= ox * into * 1.2;
      this.vel.z -= oz * into * 1.2;
    }
    if (this.bumpCooldown > 0) return;
    this.bumpCooldown = 0.5;
    this.lastBump = Math.max(0, -into);
    this.scaleVelocity(T.bumpKeep);
    p.wobble = 1;
    this.bumps++;
  }
}

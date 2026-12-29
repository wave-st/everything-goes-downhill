import type { AvalancheLane, AvalancheZone, RaceContext, RaceSystem, Track, Vec3 } from '../contracts';
import { clamp, makeRandom } from './math';

/**
 * Zones where big snowballs roll across the piste. Every lane sends one ball after
 * another down the same straight path, always from the same side and equally fast,
 * so that riders can see what is coming. Where a ball is follows from the track and
 * the time of the race alone: all browsers agree without a message.
 */

/** Metres of piste for one zone of the standard amount. */
const SPACING = 1300;
/** 5 to 8 seconds at the usual 35 m/s, so less than 10 for slow riders too. */
const SHORTEST = 170;
const LONGEST = 280;
/** Snow between the first signs and the first ball, and after the last one. */
const LEAD_IN = 35;
const LEAD_OUT = 12;
/** Metres between two lanes. */
const LANE_GAP = [21, 30] as const;
const FEWEST = 5;
/** Seconds from one ball to the next in the same lane. */
const PERIOD = [3.2, 4.4] as const;
/** Balls start this far up the hillside, and break up this far beyond the other edge. */
export const HILLSIDE = 32;
const BEYOND = 8;
/** Metres downhill for every metre across. */
const DRIFT = 0.22;
/** Seconds in which a ball gets up to speed. */
const SET_OFF = 1;
/** Seconds in which a ball grows at the start, and falls apart at the end. */
const GROW = 0.6;
const BREAK_UP = 0.25;
/** Radius of a rider, and height of their middle. */
const RIDER = 0.45;
const MIDDLE = 0.8;

export interface Ball {
  x: number;
  y: number;
  z: number;
  /** Offset from the middle of the course. */
  u: number;
  vx: number;
  vz: number;
  radius: number;
  /** Metres rolled so far. */
  rolled: number;
}
export const makeBall = (): Ball => ({ x: 0, y: 0, z: 0, u: 0, vx: 0, vz: 0, radius: 0, rolled: 0 });

const timeFor = (lane: Pick<AvalancheLane, 'across' | 'speed'>) => {
  // Solves `rolledAfter(t) = across`; the last term is tiny by then.
  let t = lane.across / lane.speed + SET_OFF;
  t -= SET_OFF * Math.exp(-t / SET_OFF);
  return t;
};
const rolledAfter = (lane: AvalancheLane, t: number) => lane.speed * (t - SET_OFF * (1 - Math.exp(-t / SET_OFF)));

/** Where a ball of a lane is; the first is the latest one that set off. False if there is none. */
export function ballAt(track: Track, lane: AvalancheLane, time: number, out: Ball, which = 0): boolean {
  const t = time + lane.phase - Math.floor((time + lane.phase) / lane.period) * lane.period + which * lane.period;
  if (t >= lane.lasts) return false;
  const s = rolledAfter(lane, t);
  const d = lane.d + DRIFT * s;
  out.u = lane.side * (lane.start - s);
  out.x = track.centerX(d) + out.u;
  out.z = -d;
  const speed = lane.speed * (1 - Math.exp(-t / SET_OFF));
  out.vx = -lane.side * speed;
  out.vz = -DRIFT * speed;
  out.radius = lane.radius * Math.min(0.3 + (0.7 * t) / GROW, 1, 0.2 + (lane.lasts - t) / BREAK_UP);
  out.y = track.height(out.x, out.z) + out.radius * 0.9;
  out.rolled = s;
  return true;
}

/** Distance down the course at which a lane passes this offset from the middle. */
export const laneAt = (lane: AvalancheLane, u: number) => lane.d + DRIFT * clamp(lane.start - lane.side * u, 0, lane.across);

/** Does a ball come within `room` metres of this point? */
export function isInLane(zones: readonly AvalancheZone[], d: number, u: number, room: number): boolean {
  for (const zone of zones) {
    if (d < zone.from || d > zone.to) continue;
    for (const lane of zone.lanes) {
      const s = lane.start - lane.side * u;
      if (s < -room || s > lane.across + room) continue;
      if (Math.abs(laneAt(lane, u) - d) < lane.radius + room) return true;
    }
  }
  return false;
}

type Shape = Pick<Track, 'halfWidth' | 'length'>;

/**
 * Picks the zones. `isFree` tells whether riders are on the snow at this distance and
 * can see what is ahead: nobody can dodge in the air. Lanes only go there.
 */
export function planAvalanches(
  seed: number, shape: Shape, amount: number, snowballs: number, isFree: (d: number) => boolean,
): AvalancheZone[] {
  if (amount <= 0) return [];
  const random = makeRandom(Math.imul(seed, 0x2545f491) ^ 0x19);
  const between = (a: number, b: number) => a + random() * (b - a);
  const [first, last] = [300, shape.length - 150];
  const count = Math.max(1, Math.round((shape.length / SPACING) * amount));
  const slice = (last - first) / count;
  const free = new Map<number, boolean>();
  const isOpen = (d: number) => {
    const key = Math.round(d / 3);
    let is = free.get(key);
    if (is === undefined) free.set(key, is = isFree(key * 3));
    return is;
  };

  const zones: AvalancheZone[] = [];
  for (let i = 0; i < count; i++) {
    let best: AvalancheZone | null = null;
    let bestShare = 0;
    for (let attempt = 0; attempt < 40 && bestShare < 0.8; attempt++) {
      const long = between(SHORTEST, LONGEST);
      const from = first + i * slice + random() * Math.max(0, slice - long);
      const zone = { from, to: from + long, lanes: [] as AvalancheLane[] };
      let side = random() < 0.5 ? -1 : 1;
      for (let d = from + LEAD_IN; ;) {
        const start = shape.halfWidth(d) + HILLSIDE;
        const across = start + shape.halfWidth(d) + BEYOND;
        // `d` is where the ball enters the piste, or leaves it: check the way between.
        const enters = d - DRIFT * HILLSIDE;
        if (enters + DRIFT * across > zone.to - LEAD_OUT) break;
        const leaves = enters + DRIFT * (across - BEYOND);
        // A little beyond both edges too, as the width changes on the way.
        if (![-0.25, 0, 0.25, 0.5, 0.75, 1, 1.25].every((share) => isOpen(d + (leaves - d) * share))) {
          d += 4;
          continue;
        }
        const lane = {
          d: enters, side, start, across, radius: between(1.7, 2.6), speed: between(13, 17), lasts: 0, period: between(...PERIOD) / snowballs, balls: 0, phase: 0,
        };
        lane.lasts = timeFor(lane);
        lane.balls = Math.ceil(lane.lasts / lane.period);
        lane.phase = random() * lane.period;
        zone.lanes.push(lane);
        if (random() < 0.6) side = -side;
        d += between(...LANE_GAP);
      }
      const share = zone.lanes.length / ((long - LEAD_IN - LEAD_OUT) / 26);
      if (zone.lanes.length >= FEWEST && share > bestShare) [best, bestShare] = [zone, share];
    }
    // The last lanes may be missing: nobody should look out for nothing.
    if (best) {
      const { lanes } = best;
      const end = lanes[lanes.length - 1];
      zones.push({
        from: Math.max(best.from, lanes[0].d + DRIFT * HILLSIDE - LEAD_IN), lanes,
        to: Math.min(best.to, end.d + DRIFT * end.across + LEAD_OUT),
      });
    }
  }
  return zones;
}

/** Knocks over whoever is hit by a ball. */
export class Avalanches implements RaceSystem {
  private readonly ball = makeBall();

  start() {}

  tick(ctx: RaceContext) {
    const { ball } = this;
    const zones = ctx.track.avalanches;
    for (let z = 0; z < zones.length; z++) {
      const zone = zones[z];
      for (const racer of ctx.racers) {
        const d = racer.distance;
        if (d < zone.from || d > zone.to || racer.control === 'remote' || racer.crashed || racer.protectedFor > 0) continue;
        for (let i = 0; i < zone.lanes.length; i++) {
          const lane = zone.lanes[i];
          if (d < lane.d - 5 || d > lane.d + DRIFT * lane.across + 5 || !this.isHit(ctx, lane, racer.pose)) continue;
          ctx.actions.push(racer.id, ball.vx * 0.7, 4, ball.vz * 0.7);
          ctx.actions.crash(racer.id, 'avalanche');
          break;
        }
      }
    }
  }

  /** Leaves the ball in `this.ball`. */
  private isHit(ctx: RaceContext, lane: AvalancheLane, rider: Readonly<Vec3>) {
    for (let which = 0; which < lane.balls; which++) {
      if (ballAt(ctx.track, lane, ctx.time, this.ball, which) && touches(this.ball, rider)) return true;
    }
    return false;
  }
}

export function touches(ball: Ball, rider: Readonly<Vec3>) {
  const reach = ball.radius + RIDER;
  return (ball.x - rider.x) ** 2 + (ball.y - rider.y - MIDDLE) ** 2 + (ball.z - rider.z) ** 2 < reach * reach;
}

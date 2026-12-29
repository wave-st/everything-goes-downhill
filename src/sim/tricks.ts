import type { RaceContext, RacerId, RaceSystem, RacerView } from '../contracts';
import { wrapAngle } from './math';

/** Points for a full turn of any kind. */
const TURN_POINTS = 100;
/** A jump with both spins and flips is worth this many times as much. */
export const COMBO = 1.5;
/** Share of the points that is kept. */
const KEPT = { clean: 1, sketchy: 0.5, bad: 0 };
/** This much may be missing from the last turn (rad). Whoever lands so short of it lands badly anyway. */
const ALLOWANCE = 1.2;
/** Turning back this far is a new trick the other way. Settling upright turns back less. */
const REVERSAL = Math.PI;

/** Boost for every point, and its limits (s). Boosts add up to the longest one. */
const BOOST_PER_POINT = 0.015;
const SHORTEST_BOOST = 0.8;
export const LONGEST_BOOST = 6;

/** What a jump is worth when landed cleanly. */
export const trickPoints = (spins: number, flips: number) =>
  (spins + flips) * TURN_POINTS * (spins > 0 && flips > 0 ? COMBO : 1);

/** Counts whole turns around one axis during a jump. */
class Turns {
  private angle = 0;
  /** The furthest point in the present direction. */
  private furthest = 0;
  private done = 0;

  reset() {
    this.angle = this.furthest = this.done = 0;
  }

  add(by: number) {
    this.angle += by;
    if (Math.abs(this.angle) > Math.abs(this.furthest)) this.furthest = this.angle;
    if (Math.abs(this.furthest - this.angle) <= REVERSAL) return;
    this.done += whole(this.furthest);
    this.furthest = this.angle -= this.furthest;
  }

  get count() {
    return this.done + whole(this.angle);
  }
}

const whole = (angle: number) => Math.floor((Math.abs(angle) + ALLOWANCE) / (Math.PI * 2));

class Rider {
  readonly spin = new Turns();
  readonly flip = new Turns();
  yaw = 0;
  pitch = 0;
  /** A landed trick that is still waiting to be banked. */
  spins = 0;
  flips = 0;
  keep = 0;
  /** Ticks since that landing, or -1. */
  waited = -1;

  /** Starts counting from here. */
  startFlight(r: RacerView) {
    this.spin.reset();
    this.flip.reset();
    this.look(r);
  }

  look(r: RacerView) {
    this.yaw = r.pose.yaw;
    this.pitch = r.pose.pitch;
  }

  forget() {
    this.spins = this.flips = 0;
    this.waited = -1;
  }
}

/**
 * Counts tricks and turns their points into a boost: the more points, the longer.
 * The boost meter shows how much boost is left.
 *
 * Turns are read from the pose, tick by tick, because a landing drops whole turns.
 * So everything that is seen to turn counts, also what the sim adds to finish a
 * trick upright; turning back to upright takes away again.
 *
 * A landing is banked one tick later, so that a crash caused by it, by any system
 * and in any order, still loses the points.
 */
export class Tricks implements RaceSystem {
  private riders: Rider[] = [];

  start(ctx: RaceContext) {
    this.riders = ctx.racers.map((r) => {
      const rider = new Rider();
      rider.look(r);
      return rider;
    });
    ctx.events.on((e) => {
      if (e.type !== 'land') return;
      const r = ctx.racers[e.racer];
      if (!isPlaying(r)) return;
      const rider = this.riders[e.racer];
      if (rider.waited >= 0) this.bank(ctx, r, rider);
      rider.spins = rider.spin.count;
      rider.flips = rider.flip.count;
      rider.keep = KEPT[e.quality];
      rider.waited = 0;
      // The next jump may have begun already.
      rider.startFlight(r);
    });
  }

  tick(ctx: RaceContext) {
    for (const r of ctx.racers) {
      // Ignored for remote racers, whose owner sends it.
      ctx.actions.setBoostMeter(r.id, r.boostFor / LONGEST_BOOST);
      const rider = this.riders[r.id];
      if (!isPlaying(r) || r.crashed) {
        rider.startFlight(r);
        rider.forget();
        continue;
      }
      if (r.grounded) {
        rider.startFlight(r);
      } else {
        rider.spin.add(wrapAngle(r.pose.yaw - rider.yaw));
        rider.flip.add(wrapAngle(r.pose.pitch - rider.pitch));
        rider.look(r);
      }
      if (rider.waited >= 0 && rider.waited++ > 0) this.bank(ctx, r, rider);
    }
  }

  /**
   * True while there is a trick that is not banked: in the air, and until listeners
   * have heard of the `land` or `crash` that ends it.
   */
  atStake(id: RacerId) {
    const rider = this.riders[id];
    return rider.spins + rider.flips + rider.spin.count + rider.flip.count > 0;
  }

  private bank(ctx: RaceContext, r: RacerView, rider: Rider) {
    const { spins, flips, keep } = rider;
    const points = Math.round(trickPoints(spins, flips) * keep);
    rider.forget();
    if (points === 0) return;
    ctx.events.emit({ type: 'trick', racer: r.id, spins, flips, points });
    ctx.events.emit({ type: 'style', racer: r.id, points });
    const seconds = Math.max(SHORTEST_BOOST, points * BOOST_PER_POINT);
    ctx.actions.boost(r.id, Math.min(LONGEST_BOOST, r.boostFor + seconds));
  }
}

/** Whether this browser counts for the racer, and the race is still on for them. */
const isPlaying = (r: RacerView) => r.control !== 'remote' && r.finishTime === null;

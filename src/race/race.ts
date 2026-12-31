import type {
  Driver, ItemId, RaceContext, RaceSetup, RaceSystem, RacerActions, RacerId, Track,
} from '../contracts';
import { smoothstep } from '../sim/math';
import { TUMBLE_TIME } from '../sim/ragdoll';
import { TICK } from '../sim/skier';
import { Bus } from './eventBus';
import { Racer, type RemoteState } from './racer';

/** A crashed racer tumbles until they lie still, and then stays down for this long. */
const REST_TIME = 0.5;
const CRASH_TIME = TUMBLE_TIME + REST_TIME;
/** A fall into a ravine costs less: the climb back is not shown. */
const FALL_TIME = 2.5;
/** Racers side by side at the start. */
const START_ROW = 6;
/** With `RaceSetup.elastic`: gaps (m) from which it can be felt, and at which it is strongest. */
const ELASTIC_FROM = 10;
const ELASTIC_FULL = 150;
/** Safe time after coming back. */
const PROTECTION = 1.5;
/** Time beyond the edge of the course before being put back. */
const OFF_TRACK_TIME = 0.6;
/** Time held up below this speed (m/s), such as wedged between trees, before being put back. */
const STUCK_TIME = 3;
const STUCK_SPEED = 4;

export interface RaceOptions {
  track: Track;
  /** Input for the racer with `control: 'local'`. */
  localDriver: Driver;
  /** Called once for every other racer, with the race's seed and the racer's slot. */
  makeBot: (seed: number, id: RacerId) => Driver;
  /** Run every tick, in this order. */
  systems?: readonly (new () => RaceSystem)[];
  /** Seconds before go. Until then nobody moves, but drivers and systems do run. */
  countdown?: number;
  /** Puts a racer who leaves the track back on it even when riding alone. */
  putBack?: boolean;
}

/**
 * One race from start to finish, without any drawing. Make a new one to restart.
 *
 * Who emits what: the skier sims emit jump, land and bump; this class emits crash,
 * respawn, boost, itemPickup, itemUse and finish; systems emit the rest. That is for
 * racers owned by this browser. Events of remote racers come from the network code.
 */
export class Race implements RaceContext {
  readonly track: Track;
  readonly racers: readonly Racer[];
  readonly localId: RacerId;
  readonly items: readonly ItemId[];
  readonly events = new Bus();
  time: number;

  private ticks = 0;
  private readonly countdown: number;
  private readonly putBack: boolean;
  private readonly drivers: readonly Driver[];
  private readonly systems: readonly RaceSystem[];

  private readonly isElastic: boolean;

  constructor(setup: RaceSetup, options: RaceOptions) {
    this.isElastic = !!setup.elastic && setup.racers.length > 1;
    this.track = options.track;
    this.items = setup.items ?? [];
    this.localId = setup.localId;
    this.countdown = options.countdown ?? 0;
    this.putBack = options.putBack ?? setup.racers.length > 1;
    this.time = 0 - this.countdown;
    this.racers = setup.racers.map((r, id) => {
      const racer = new Racer(id, r, this.track, this.events);
      const spot = startSpot(id, setup.racers.length);
      racer.sim.reset(spot.distance, spot.offset);
      if (r.control === 'remote') racer.setRemote(racer);
      return racer;
    });
    this.drivers = setup.racers.map((r, id) => (
      r.control === 'local' ? options.localDriver : options.makeBot(setup.seed, id)
    ));
    this.systems = (options.systems ?? []).map((System) => new System());
    // Nobody else is listening yet, so systems should not emit anything in `start`.
    for (const system of this.systems) system.start(this);
  }

  get local(): Racer {
    return this.racers[this.localId];
  }

  readonly actions: RacerActions = {
    push: (id, dx, dy, dz) => this.owned(id)?.sim.push(dx, dy, dz),
    crash: (id, cause, by) => {
      const racer = this.owned(id);
      if (!racer || racer.crashed || racer.protectedFor > 0) return;
      if (racer.shieldFor > 0 && (cause === 'banana' || cause === 'snowball' || cause === 'missile')) return;
      racer.crashed = true;
      racer.crashFor = cause === 'ravine' ? FALL_TIME : CRASH_TIME;
      racer.tumbled = false;
      racer.boostFor = racer.shieldFor = 0;
      // Listeners still see the speed of the crash. After that the racer stands still, unless placed.
      this.events.emit({ type: 'crash', racer: id, cause, by });
      racer.sim.stop();
    },
    place: (id, pose, vel) => {
      const racer = this.owned(id);
      if (!racer?.crashed) return;
      racer.tumbled = true;
      racer.sim.place(pose, vel);
    },
    boost: (id, seconds) => {
      const racer = this.owned(id);
      if (!racer || racer.crashed) return;
      racer.boostFor = Math.max(racer.boostFor, seconds);
      this.events.emit({ type: 'boost', racer: id });
    },
    setBoostMeter: (id, amount) => {
      const racer = this.owned(id);
      if (racer) racer.boostMeter = Math.min(1, Math.max(0, amount));
    },
    giveItem: (id, item) => {
      const racer = this.owned(id);
      if (!racer) return;
      racer.item = item;
      if (item) this.events.emit({ type: 'itemPickup', racer: id, item });
    },
    shield: (id, seconds) => {
      const racer = this.owned(id);
      if (racer && !racer.crashed) racer.shieldFor = Math.max(racer.shieldFor, seconds);
    },
  };

  system<T extends RaceSystem>(type: new () => T): T | null {
    for (const system of this.systems) if (system instanceof type) return system;
    return null;
  }

  /** For remote racers: call this whenever there is news. It is copied, and used from the next tick on. */
  setRemote(id: RacerId, state: RemoteState) {
    const racer = this.racers[id];
    if (racer?.control === 'remote') racer.setRemote(state);
  }

  /** Advances one fixed tick. */
  tick() {
    this.time = ++this.ticks * TICK - this.countdown;
    const started = this.time > TICK / 2;
    for (const racer of this.racers) {
      if (racer.control === 'remote') racer.followRemote();
      else this.tickOwned(racer, started);
    }
    for (const system of this.systems) system.tick(this, TICK);
  }

  /** Lets time pass while nobody moves, to catch up after this browser stood still. */
  skip(seconds: number) {
    this.ticks += Math.max(0, Math.round(seconds / TICK));
    this.time = this.ticks * TICK - this.countdown;
  }

  dispose() {
    this.events.clear();
  }

  private tickOwned(racer: Racer, started: boolean) {
    const input = this.drivers[racer.id](this, racer.id, TICK);
    if (!started) return;
    racer.watchPath();
    if (racer.crashed) {
      racer.sim.rest();
      racer.crashFor -= TICK;
      // Sliding over the line on your back counts.
      this.checkFinish(racer);
      if (racer.crashFor <= 0) this.respawn(racer);
      return;
    }
    if (input.item && racer.item && racer.finishTime === null) {
      const item = racer.item;
      racer.item = null;
      this.events.emit({ type: 'itemUse', racer: racer.id, item });
      // Using it may have ended in a crash.
      if (racer.crashed) return;
    }
    if (this.isElastic) racer.sim.elastic = this.elasticity(racer);
    racer.step(input, TICK);
    this.checkFinish(racer);
    racer.stuckFor = racer.finishTime === null && racer.sim.speed < STUCK_SPEED ? racer.stuckFor + TICK : 0;
    // Riding alone, leaving the track ends the run: main.ts restarts it.
    if ((racer.offTrackFor > OFF_TRACK_TIME || racer.stuckFor > STUCK_TIME) && this.putBack) this.respawn(racer);
  }

  /** Behind the leader: a push. Ahead of the others: held back. The further, the more. */
  private elasticity(racer: Racer) {
    let first = 0;
    let sum = 0;
    let count = 0;
    for (const other of this.racers) {
      const distance = Math.min(other.distance, this.track.length);
      first = Math.max(first, distance);
      // Whoever left the race, or lies in the snow, holds nobody back.
      if (other === racer || (other.finishTime === null && other.sim.speed < STUCK_SPEED)) continue;
      sum += distance;
      count++;
    }
    const behind = smoothstep(ELASTIC_FROM, ELASTIC_FULL, first - racer.distance);
    const ahead = count === 0 ? 0 : smoothstep(ELASTIC_FROM, ELASTIC_FULL, racer.distance - sum / count);
    return behind - ahead;
  }

  private checkFinish(racer: Racer) {
    if (racer.finishTime !== null || racer.distance < this.track.length) return;
    racer.sim.finished = true;
    racer.finishTime = this.time;
    let place = 0;
    for (const other of this.racers) if (other.finishTime !== null) place++;
    this.events.emit({ type: 'finish', racer: racer.id, place, time: this.time });
  }

  private respawn(racer: Racer) {
    const tumbled = racer.crashed && racer.tumbled;
    racer.crashed = false;
    racer.offTrackFor = racer.stuckFor = 0;
    racer.protectedFor = PROTECTION;
    if (racer.fellIn) racer.sim.recover(racer.safeDistance, 0);
    else if (tumbled) racer.sim.recover();
    else racer.sim.respawn();
    racer.fellIn = false;
    this.events.emit({ type: 'respawn', racer: racer.id });
  }

  /** The racer, if this browser decides about it. */
  private owned(id: RacerId): Racer | null {
    const racer = this.racers[id];
    return racer && racer.control !== 'remote' ? racer : null;
  }
}

/** One racer starts in the middle; more of them side by side, every second one a little behind. The rest in a second row. */
function startSpot(id: RacerId, count: number) {
  const row = Math.floor(id / START_ROW);
  const beside = Math.min(START_ROW, count - row * START_ROW);
  return { distance: count > 1 ? (id % 2) * -3 - row * 9 : 0, offset: ((id % START_ROW) - (beside - 1) / 2) * 3 };
}

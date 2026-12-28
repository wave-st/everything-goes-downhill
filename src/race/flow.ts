import type { RaceResult, RacerId, TrackLength } from '../contracts';
import { clamp } from '../sim/math';
import { TICK } from '../sim/skier';
import type { Race } from './race';

/** Seconds of 3-2-1 before go. */
export const COUNTDOWN = 3;
/** The first racer down starts this countdown. Whoever isn't down when it ends did not finish. */
export const FINISH_WAIT: Readonly<Record<TrackLength, number>> = { quick: 30, normal: 60, hard: 45 };
/** Once the third racer is down, no more than this is left. */
export const THIRD_WAIT = 10;
/** And after this in any case. A normal track takes about 4 minutes. */
export const TIME_LIMIT = 900;
/** A browser that fell further behind than this skips the time instead of simulating it. */
const MAX_CATCH_UP = 0.5;
/** Up to this far, differences to a shared clock are smoothed away. */
const SMOOTH = 0.25;

/** Whoever supplies the remote racers. Called around every tick. */
export interface Remotes {
  before(): void;
  after(): void;
  /** True for racers nobody should wait for: they left, or stopped answering. */
  isGone(id: RacerId): boolean;
  /** Our own racer did not finish, and got this far. */
  ranOut?(distance: number): void;
  /** How far a racer who did not finish got, in their own words. */
  finalDistance?(id: RacerId): number | null;
}

export interface FlowOptions {
  countdown?: number;
  /** Decides how long the finish stays open. */
  length?: TrackLength;
  /** Seconds since go on a clock shared with others, or null while the start is not decided. */
  clock?: () => number | null;
  remotes?: Remotes;
}

export interface Standing {
  id: RacerId;
  name: string;
  /** Null without a time that counts. */
  time: number | null;
  style: number;
  state: 'racing' | 'finished' | 'out';
}

/** Runs a race against the clock: countdown, places, style points, the end and the result. */
export class RaceFlow {
  /** Where the race should be by now, in seconds since go. `race.time` follows it tick by tick. */
  private clock: number;
  private readonly style: number[];
  private readonly countdown: number;
  private readonly finishWait: number;
  private first = Infinity;
  private third = Infinity;
  /** The number counted last. */
  private count: number;
  /** How far everybody was when the race ended. Later riding doesn't change the order. */
  private ended: number[] | null = null;

  constructor(readonly race: Race, private readonly options: FlowOptions = {}) {
    this.countdown = options.countdown ?? 0;
    this.finishWait = FINISH_WAIT[options.length ?? 'quick'];
    this.clock = race.time;
    this.count = Math.ceil(this.countdown) + 1;
    this.style = race.racers.map(() => 0);
    race.events.on((e) => {
      if (e.type !== 'style') return;
      // Tricks after the finish or the end don't count. News of others may come late, but they follow the same rule.
      const { control, finishTime } = race.racers[e.racer];
      if (control === 'remote' || (finishTime === null && !this.ended)) this.style[e.racer] += e.points;
    });
  }

  /** Moves the clock on and returns how many ticks are due now. */
  advance(dt: number): number {
    const { race } = this;
    const shared = this.options.clock;
    if (shared) {
      if (this.waiting) return 0;
      const now = shared();
      this.clock += dt;
      const off = (now ?? this.clock) - this.clock;
      if (Math.abs(off) < SMOOTH) this.clock += off * 0.1;
      else if (off > 0) this.clock += off;
      const behind = this.clock - race.time;
      if (behind > MAX_CATCH_UP) race.skip(behind);
    } else {
      this.clock += dt;
    }
    return Math.max(0, Math.floor((this.clock - race.time) / TICK + 1e-6));
  }

  /** True until a shared clock says that the countdown begins. After that, time never stands still again. */
  get waiting(): boolean {
    const { clock } = this.options;
    if (!clock || this.race.time > -this.countdown) return false;
    const now = clock();
    return now === null || now < this.race.time;
  }

  /** Seconds the race lags behind its clock. More than a tick means that this device can't keep up. */
  get behind() {
    return this.clock - this.race.time;
  }

  /** How far the present lies between the last two ticks, 0..1. */
  get blend() {
    return clamp((this.clock - this.race.time) / TICK, 0, 1);
  }

  tick() {
    const { race } = this;
    const { remotes } = this.options;
    remotes?.before();
    race.tick();
    remotes?.after();
    // Now, not when somebody asks: the distances at the end count.
    if (race.time > this.deadline) void this.over;
    if (this.countdown > 0 && this.count > 0) {
      const left = Math.max(0, Math.ceil(-race.time - TICK / 2));
      if (left < this.count) race.events.emit({ type: 'countdown', left: (this.count = left) });
    }
  }

  /** 1 for the leader. Racers on the course are placed by distance, behind those who finished. */
  place(id: RacerId): number {
    let place = 1;
    for (const other of this.race.racers) if (other.id !== id && this.isAhead(other.id, id)) place++;
    return place;
  }

  /** True when everybody is down or gone, or time is up. Stays true. */
  get over(): boolean {
    if (this.ended) return true;
    const { race } = this;
    if (race.time > this.deadline) return this.end();
    if (race.time <= 0) return false;
    for (const r of race.racers) if (r.finishTime === null && !this.options.remotes?.isGone(r.id)) return false;
    return this.end();
  }

  private end(): true {
    const { racers, local } = this.race;
    this.ended = racers.map((r) => r.distance);
    if (this.time(local.id) === null) this.options.remotes?.ranOut?.(local.distance);
    return true;
  }

  /** Seconds left to reach the finish, once somebody has. Null before that and after the race. */
  get closing(): number | null {
    const { deadline } = this;
    return this.first === Infinity || this.over ? null : Math.max(0, deadline - this.race.time);
  }

  private distance(id: RacerId) {
    if (!this.ended) return this.race.racers[id].distance;
    return this.options.remotes?.finalDistance?.(id) ?? this.ended[id];
  }

  /** Everybody in order of arrival. Times may still come in while others are racing. */
  standings(): Standing[] {
    const { race, over } = this;
    return race.racers
      .map((r): Standing => {
        const time = this.time(r.id);
        const out = over || this.options.remotes?.isGone(r.id);
        return {
          id: r.id, name: r.name, time, style: this.style[r.id],
          state: time !== null ? 'finished' : out ? 'out' : 'racing',
        };
      })
      .sort((a, b) => (this.isAhead(a.id, b.id) ? -1 : 1));
  }

  result(): RaceResult {
    return {
      seed: this.race.track.seed,
      order: this.standings().map(({ id, name, time, style }) => ({ id, name, time, style })),
    };
  }

  /** A finish after the deadline doesn't count, wherever and whenever it is heard of. */
  private time(id: RacerId): number | null {
    const time = this.race.racers[id].finishTime;
    return time !== null && time <= this.deadline ? time : null;
  }

  /** Follows from the finish times alone, so it is the same for everybody, whenever they hear of them. */
  private get deadline() {
    this.findFinishes();
    return Math.min(TIME_LIMIT, this.first + this.finishWait, this.third + THIRD_WAIT);
  }

  /** When the first and the third racer finished, or Infinity. Asked in every tick, so without sorting a list. */
  private findFinishes() {
    let first = Infinity;
    let second = Infinity;
    let third = Infinity;
    for (const { finishTime } of this.race.racers) {
      if (finishTime === null || finishTime >= third) continue;
      third = finishTime;
      if (third < second) [second, third] = [third, second];
      if (second < first) [first, second] = [second, first];
    }
    this.first = first;
    this.third = third;
  }

  private isAhead(a: RacerId, b: RacerId): boolean {
    const timeA = this.time(a);
    const timeB = this.time(b);
    if (timeA !== timeB) return timeB === null || (timeA !== null && timeA < timeB);
    if (timeA === null) {
      const lead = this.distance(a) - this.distance(b);
      if (lead !== 0) return lead > 0;
    }
    return a < b;
  }
}

/** Who had the most style, or null when nobody has any. The better place wins a tie. */
export function mostStylish(rows: readonly { id: RacerId; style: number }[]): RacerId | null {
  let best: RacerId | null = null;
  let most = 0;
  for (const { id, style } of rows) {
    if (style <= most) continue;
    most = style;
    best = id;
  }
  return best;
}

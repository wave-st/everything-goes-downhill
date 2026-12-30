import { log } from '../diagnostics/log';
import type { CrashCause, GameEvent, Landing, RacerId, Track } from '../contracts';
import type { Remotes } from '../race/flow';
import type { Race } from '../race/race';
import type { RemoteState } from '../race/racer';
import { clamp, lerp, wrapAngle } from '../sim/math';
import { TICK } from '../sim/skier';
import { TUNING as T } from '../tuning';
import { tag } from './mesh';
import {
  PACKET_BYTES, makeSnapshot, readSnapshot, writeSnapshot, type RaceMessage, type Snapshot,
} from './messages';

/** 15 packets a second. */
const SEND_EVERY = Math.round(1 / 15 / TICK);
/** How far in the past others are shown, on top of the time their packets take. */
const BUFFER = 0.12;
/** Without news, racers go straight on for this long, and then stop. */
const PREDICT = 0.3;
/** Nobody waits for a racer who has been silent for this long. */
const SILENCE_MS = 3000;
/** Seconds between two entries about every racer's packets. */
const LOG_EVERY = 10;
/** Packets kept per racer: more than a second. */
const KEEP = 20;
/** How fast a wrong guess is corrected, and the largest one that glides instead of jumping. */
const CORRECT = 9;
const MAX_GLIDE = 8;
/** No packet may be further ahead of our race time than this. */
const MAX_AHEAD = 3;
/** Metres beyond the course, and above or below the snow, that are still believed. */
const MARGIN = 150;
/** Nobody gets down faster than this, in m/s on average. */
const TOO_FAST = 90;
/**
 * One player's items: a few at any time, and one more for every so many seconds of the race.
 * Two may follow each other at once: one used just before a box, the next right after it.
 */
const ITEMS_AT_ONCE = 3;
const ITEM_EVERY = 5;
/** Metres beside the piste, and seconds in the past, where items still count. */
const ITEM_MARGIN = 30;
const ITEM_OLD = 12;
/** Explosions of one player that wait to be shown, at most. */
const MOST_BLASTS = 8;
const AXES = ['x', 'y', 'z'] as const;
type ItemMessage = Extract<RaceMessage, { t: 'banana' | 'snowball' | 'missile' | 'blast' | 'itemGone' }>;
type Blast = Extract<RaceMessage, { t: 'blast' }>;
const LANDINGS: readonly Landing[] = ['clean', 'sketchy', 'bad'];

export interface SyncOptions {
  race: Race;
  /** The race's id, as the host chose it. */
  raceId: number;
  /** The player in every slot. */
  players: readonly { id: string }[];
  sendFast(data: ArrayBuffer): void;
  /** To everyone, or to one player. */
  tell(message: RaceMessage, to?: string): void;
  isHere(player: string): boolean;
  isAway(player: string): boolean;
  /** The exact race time, between ticks too. */
  raceTime(): number | null;
  /** Milliseconds, going on while a phone sleeps. */
  now?: () => number;
}

/** Sends our own racer to the others and moves theirs here. One for every race. */
export class RaceSync implements Remotes {
  private readonly race: Race;
  private readonly now: () => number;
  private readonly remotes = new Map<string, Remote>();
  private readonly byRacer: (Remote | null)[];
  private readonly view = new DataView(new ArrayBuffer(PACKET_BYTES));
  private readonly mine = makeSnapshot();
  private readonly scratch = makeSnapshot();
  private ticks = 0;
  private style = 0;
  /** The end of our own race: a finish, or not. */
  private last: RaceMessage | null = null;

  constructor(private readonly options: SyncOptions) {
    const { race } = options;
    this.race = race;
    this.now = options.now ?? Date.now;
    this.byRacer = race.racers.map((r) => (r.control === 'remote' ? new Remote(race, r.id, this.now()) : null));
    this.byRacer.forEach((remote, id) => remote && this.remotes.set(options.players[id].id, remote));
    race.events.on((e) => this.report(e));
  }

  // ---------------------------------------------------------------- our own racer

  /** Things that must not get lost. */
  private report(e: GameEvent) {
    if (!('racer' in e) || e.racer !== this.race.localId) return;
    const race = this.options.raceId;
    if (e.type === 'crash') {
      this.options.tell({ t: 'crash', race, cause: e.cause, by: e.by ?? null });
    } else if (e.type === 'style') {
      // Tricks after the finish or the end don't count.
      if (this.last) return;
      this.style += e.points;
      this.options.tell({ t: 'style', race, total: this.style });
    } else if (e.type === 'banana') {
      this.options.tell({ t: 'banana', race, id: e.id, x: e.x, z: e.z });
    } else if (e.type === 'snowball') {
      this.options.tell({ t: 'snowball', race, id: e.id, distance: e.distance, side: e.side, time: e.time });
    } else if (e.type === 'missile') {
      this.options.tell({ t: 'missile', race, id: e.id, target: e.target, distance: e.distance, side: e.side });
    } else if (e.type === 'blast') {
      this.options.tell({ t: 'blast', race, owner: e.owner, id: e.id, x: e.x, z: e.z, time: this.race.time });
    } else if (e.type === 'itemGone') {
      this.options.tell({ t: 'itemGone', race, owner: e.owner, item: e.item, id: e.id });
    } else if (e.type === 'finish') {
      this.last = { t: 'finish', race, time: e.time, style: this.style };
      this.options.tell(this.last);
    }
  }

  ranOut(distance: number) {
    this.last = { t: 'out', race: this.options.raceId, distance };
    this.options.tell(this.last);
  }

  finalDistance(id: RacerId) {
    return this.byRacer[id]?.finalDistance ?? null;
  }

  /** Someone's connection came back: they may have missed what was said meanwhile. */
  greet(player: string) {
    if (!this.remotes.has(player)) return;
    if (this.last) this.options.tell(this.last, player);
    else if (this.style > 0) this.options.tell({ t: 'style', race: this.options.raceId, total: this.style }, player);
  }

  private send() {
    const { mine } = this;
    const { sim, crashed, protectedFor, shieldFor, boostFor, boostMeter } = this.race.local;
    mine.race = this.options.raceId;
    mine.seq++;
    mine.time = this.race.time;
    Object.assign(mine.pose, sim.pose);
    Object.assign(mine.vel, sim.vel);
    // In the countdown the sim already has its starting speed, but nobody moves.
    if (this.race.time <= 0) mine.vel.x = mine.vel.y = mine.vel.z = 0;
    mine.grounded = sim.grounded;
    mine.landing = LANDINGS.indexOf(sim.lastLanding);
    mine.jumps = sim.jumps;
    mine.crashed = crashed;
    mine.protectedFor = protectedFor;
    mine.shieldFor = shieldFor;
    mine.boostFor = boostFor;
    mine.boostMeter = boostMeter;
    writeSnapshot(this.view, mine);
    this.options.sendFast(this.view.buffer as ArrayBuffer);
  }

  // ---------------------------------------------------------------- the others

  receiveFast(from: string, data: ArrayBuffer) {
    const remote = this.remotes.get(from);
    const s = this.scratch;
    if (!remote || !readSnapshot(data, s) || s.race !== (this.options.raceId & 0xffff)) return void (remote && remote.traffic.refused++);
    const time = this.options.raceTime() ?? this.race.time;
    if (s.time - time > MAX_AHEAD || !isPlausible(this.race.track, s)) return void remote.traffic.refused++;
    remote.traffic.gap = Math.max(remote.traffic.gap, this.now() - remote.heardAt);
    remote.heardAt = this.now();
    remote.add(s, time);
  }

  receive(from: string, m: RaceMessage) {
    const remote = this.remotes.get(from);
    if (!remote || m.race !== this.options.raceId || remote.finishTime !== null) return;
    if (m.t === 'crash') {
      remote.cause = m.cause;
      remote.by = m.by !== null && m.by < this.race.racers.length && m.by !== remote.id ? m.by : undefined;
      return;
    }
    if (m.t === 'out') {
      // Not finished, so never beyond the line.
      remote.finalDistance = Math.min(m.distance, this.race.track.length);
      return;
    }
    if (m.t === 'banana' || m.t === 'snowball' || m.t === 'missile' || m.t === 'blast' || m.t === 'itemGone') return this.receiveItem(remote, m);
    const total = m.t === 'style' ? m.total : m.style;
    if (m.t === 'finish') {
      const time = this.options.raceTime() ?? this.race.time;
      if (m.time - time > MAX_AHEAD || this.race.track.length / m.time > TOO_FAST) return;
      remote.finishTime = m.time;
    }
    // Totals only grow, so repeats and mix-ups do no harm.
    remote.style = Math.max(remote.style, total);
  }

  /** Items of others come into being by the same events as our own. */
  private receiveItem(remote: Remote, m: ItemMessage) {
    const { events, items, racers, track } = this.race;
    const racer = remote.id;
    if (m.t === 'itemGone') {
      if (m.owner < racers.length) events.emit({ type: 'itemGone', racer, owner: m.owner, item: m.item, id: m.id });
      return;
    }
    const d = 'z' in m ? -m.z : m.distance;
    const side = 'z' in m ? m.x - track.centerX(d) : m.side;
    if (d < -ITEM_MARGIN || d > track.length + ITEM_MARGIN || Math.abs(side) > track.halfWidth(d) + ITEM_MARGIN) return;
    if (m.t === 'blast') {
      if (remote.blasts.length < MOST_BLASTS && m.owner < racers.length) remote.blasts.push(m);
      return;
    }
    if (!items.includes(m.t) || remote.itemCount + 1 > ITEMS_AT_ONCE + Math.max(0, this.race.time) / ITEM_EVERY) return;
    if (m.t === 'snowball') {
      const age = (this.options.raceTime() ?? this.race.time) - m.time;
      if (age < -MAX_AHEAD || age > ITEM_OLD) return;
      events.emit({ type: 'snowball', racer, id: m.id, distance: m.distance, side: m.side, time: m.time });
    } else if (m.t === 'missile') {
      if (m.target !== null && (m.target >= racers.length || m.target === racer)) return;
      events.emit({ type: 'missile', racer, id: m.id, target: m.target, distance: m.distance, side: m.side });
    } else {
      events.emit({ type: 'banana', racer, id: m.id, x: m.x, z: m.z });
    }
    remote.itemCount++;
  }

  /** After this browser stood still: give everyone else a moment to be heard again. */
  resume() {
    for (const remote of this.remotes.values()) remote.heardAt = this.now();
  }

  isGone(id: RacerId) {
    const remote = this.byRacer[id];
    if (!remote) return false;
    const player = this.options.players[id].id;
    return !this.options.isHere(player) || this.options.isAway(player) || this.now() - remote.heardAt > SILENCE_MS;
  }

  private logTraffic() {
    for (const [player, remote] of this.remotes) {
      const { traffic } = remote;
      log('race packets', {
        t: this.race.time, from: tag(player), got: traffic.got, late: traffic.late, refused: traffic.refused, longestGapMs: traffic.gap,
        silentMs: this.now() - remote.heardAt, behindMs: remote.delay, gone: this.isGone(remote.id),
      });
      traffic.got = traffic.late = traffic.refused = traffic.gap = 0;
    }
  }

  // ---------------------------------------------------------------- every tick

  before() {
    for (const remote of this.byRacer) remote?.before(this.isGone(remote.id));
  }

  after() {
    for (const remote of this.byRacer) remote?.after();
    if (this.ticks++ % SEND_EVERY === 0) this.send();
    if (this.ticks % Math.round(LOG_EVERY / TICK) === 0) this.logTraffic();
  }
}

function isPlausible(track: Track, { pose }: Snapshot) {
  const d = -pose.z;
  return d > -MARGIN && d < track.length + 3 * MARGIN
    && Math.abs(pose.x - track.centerX(d)) < track.halfWidth(d) + MARGIN
    && Math.abs(pose.y - track.height(pose.x, pose.z)) < MARGIN;
}

/** One remote racer: the last packets, and what is shown of them. */
class Remote {
  heardAt: number;
  /** Items they used so far. */
  itemCount = 0;
  /** Of the crash that comes next. */
  cause: CrashCause = 'landing';
  by: RacerId | undefined;
  style = 0;
  finishTime: number | null = null;
  finalDistance: number | null = null;
  /** Explosions that this racer told about. */
  readonly blasts: Blast[] = [];
  /** Since the last entry in the log. */
  readonly traffic = { got: 0, late: 0, refused: 0, gap: 0 };

  private readonly packets = Array.from({ length: KEEP }, makeSnapshot);
  private received = 0;
  /** How old packets are when they arrive, by our race clock. Includes any difference between the clocks. */
  private transit: number | null = null;

  /** What is shown right now; handed to the race every tick. */
  private readonly shown: { -readonly [K in keyof RemoteState]: RemoteState[K] };
  private readonly pose = makeSnapshot().pose;
  private readonly vel = makeSnapshot().vel;
  /** Leftover of a wrong guess, fading away. */
  private readonly error = { x: 0, y: 0, z: 0 };
  private guessing = false;
  private jumps = 0;
  private landing = 0;
  // As they were after the last tick, to notice changes.
  private wasGrounded = true;
  private wasCrashed = false;
  private lastBoost = 0;
  private lastJumps = 0;
  private toldStyle = 0;
  private toldFinish = false;

  constructor(private readonly race: Race, readonly id: RacerId, now: number) {
    this.heardAt = now;
    const racer = race.racers[id];
    Object.assign(this.pose, racer.pose);
    Object.assign(this.vel, racer.vel);
    this.shown = {
      pose: this.pose, vel: this.vel, grounded: true, crashed: false,
      protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime: null,
    };
  }

  add(s: Snapshot, raceTime: number) {
    if (this.received > 0) {
      const newest = this.packet(0);
      // Late packets are dropped: the news is already out.
      if (s.seq <= newest.seq || s.time <= newest.time) return void this.traffic.late++;
    } else {
      this.jumps = this.lastJumps = s.jumps;
    }
    this.traffic.got++;
    const slot = this.packets[this.received++ % KEEP];
    const { pose, vel } = slot;
    Object.assign(slot, s);
    slot.pose = Object.assign(pose, s.pose);
    slot.vel = Object.assign(vel, s.vel);
    // Follow the quickest packets. The slower ones are what the buffer is for.
    const transit = raceTime - s.time;
    this.transit = this.transit === null ? transit
      : this.transit + (transit - this.transit) * (transit < this.transit ? 0.3 : 0.02);
  }

  /** How far in the past this racer is shown, in ms. */
  get delay() {
    return this.transit === null ? null : Math.round((this.transit + BUFFER) * 1000);
  }

  /** The packet that is `back` older than the newest one. */
  private packet(back: number) {
    return this.packets[(this.received - 1 - back + KEEP) % KEEP];
  }

  before(isGone: boolean) {
    const { race, shown } = this;
    this.move(race.time + TICK, isGone);
    if (shown.crashed && !this.wasCrashed) {
      race.events.emit({ type: 'crash', racer: this.id, cause: this.cause, by: this.by });
      // Nobody gets the blame for a later crash.
      this.by = undefined;
    }
    // Shown as late as the racer, so that both are in the same place.
    while (this.blasts.length > 0 && race.time - (this.transit ?? 0) - BUFFER >= this.blasts[0].time) {
      const { owner, id, x, z } = this.blasts.shift()!;
      race.events.emit({ type: 'blast', racer: this.id, owner, id, x, z });
    }
    shown.finishTime = this.finishTime;
    race.setRemote(this.id, shown);
  }

  /** Tells everybody here what happened to this racer in the tick that just ran. */
  after() {
    const { race, id, shown } = this;
    const { events } = race;
    if (this.jumps !== this.lastJumps) events.emit({ type: 'jump', racer: id });
    if (shown.grounded && !this.wasGrounded) {
      const { airtime, lastImpact } = race.racers[id].sim;
      events.emit({ type: 'land', racer: id, quality: LANDINGS[this.landing], airtime, impact: lastImpact });
    }
    if (shown.boostFor > this.lastBoost + 0.2) events.emit({ type: 'boost', racer: id });
    if (this.wasCrashed && !shown.crashed) events.emit({ type: 'respawn', racer: id });
    if (this.style > this.toldStyle) {
      events.emit({ type: 'style', racer: id, points: this.style - this.toldStyle });
      this.toldStyle = this.style;
    }
    if (this.finishTime !== null && !this.toldFinish) {
      this.toldFinish = true;
      let place = 1;
      for (const r of race.racers) if (r.finishTime !== null && r.finishTime < this.finishTime) place++;
      events.emit({ type: 'finish', racer: id, place, time: this.finishTime });
    }
    this.wasGrounded = shown.grounded;
    this.wasCrashed = shown.crashed;
    this.lastBoost = shown.boostFor;
    this.lastJumps = this.jumps;
  }

  /** Works out what to show at a race time. */
  private move(time: number, isGone: boolean) {
    if (this.received === 0 || this.transit === null) return;
    const { shown, error } = this;
    const at = time - this.transit - BUFFER;
    // Where the racer would be now if nothing had changed.
    const x = this.pose.x + this.vel.x * TICK;
    const y = this.pose.y + this.vel.y * TICK;
    const z = this.pose.z + this.vel.z * TICK;

    let back = 0;
    const oldest = Math.min(this.received, KEEP) - 1;
    while (back < oldest && this.packet(back).time > at) back++;
    const a = this.packet(back);
    const guess = back === 0;
    if (guess) this.predict(a, Math.max(0, at - a.time), isGone);
    else this.between(a, this.packet(back - 1), at);

    // A guess that turned out wrong fades into the truth.
    if (this.guessing && !guess) {
      error.x = x - this.pose.x;
      error.y = y - this.pose.y;
      error.z = z - this.pose.z;
      if (Math.hypot(error.x, error.y, error.z) > MAX_GLIDE) error.x = error.y = error.z = 0;
    } else {
      const keep = 1 - CORRECT * TICK;
      error.x *= keep;
      error.y *= keep;
      error.z *= keep;
    }
    this.guessing = guess;
    this.pose.x += error.x;
    this.pose.z += error.z;
    const ground = this.race.track.height(this.pose.x, this.pose.z);
    this.pose.y = shown.grounded && !shown.crashed ? ground : Math.max(ground, this.pose.y + error.y);
    this.jumps = a.jumps;
  }

  private between(a: Snapshot, b: Snapshot, at: number) {
    const { pose, vel, shown } = this;
    const gap = b.time - a.time;
    const t = clamp((at - a.time) / gap, 0, 1);
    const far = Math.hypot(b.pose.x - a.pose.x, b.pose.y - a.pose.y, b.pose.z - a.pose.z);
    const speed = Math.max(Math.hypot(a.vel.x, a.vel.y, a.vel.z), Math.hypot(b.vel.x, b.vel.y, b.vel.z));
    // Put back on the track: wait here, then be there.
    if (far > (speed + 5) * gap + 3) {
      this.copy(a);
      return;
    }
    for (const axis of AXES) {
      pose[axis] = curve(a.pose[axis], a.vel[axis] * gap, b.pose[axis], b.vel[axis] * gap, t);
      vel[axis] = lerp(a.vel[axis], b.vel[axis], t);
    }
    this.turn(a.pose.yaw + wrapAngle(b.pose.yaw - a.pose.yaw) * t, a.pose.pitch + wrapAngle(b.pose.pitch - a.pose.pitch) * t);
    pose.steer = lerp(a.pose.steer, b.pose.steer, t);
    pose.tuck = lerp(a.pose.tuck, b.pose.tuck, t);
    pose.wobble = lerp(a.pose.wobble, b.pose.wobble, t);
    // At the very start, the oldest packet may still lie ahead.
    this.setState(a, Math.max(0, at - a.time));
    // The fall starts from the last pose before it, not from halfway to lying down.
    shown.crashed ||= b.crashed;
    if (b.grounded) this.landing = b.landing;
  }

  /** No news: go on as before for a moment, and then stand still. */
  private predict(a: Snapshot, late: number, isGone: boolean) {
    const { pose, vel, shown } = this;
    const h = Math.min(late, PREDICT);
    this.copy(a);
    this.setState(a, late);
    pose.x += vel.x * h;
    pose.y += vel.y * h - (a.grounded ? 0 : 0.5 * T.gravity * T.airGravity * h * h);
    pose.z += vel.z * h;
    if (!isGone && late < PREDICT * 3) return;
    vel.x = vel.y = vel.z = 0;
    pose.y = -Infinity; // down on the snow
    this.turn(pose.yaw, 0);
    shown.grounded = true;
    shown.crashed = false;
    shown.boostFor = 0;
  }

  private copy(a: Snapshot) {
    const { pose, vel } = this;
    pose.x = a.pose.x;
    pose.y = a.pose.y;
    pose.z = a.pose.z;
    this.turn(a.pose.yaw, a.pose.pitch);
    pose.steer = a.pose.steer;
    pose.tuck = a.pose.tuck;
    pose.wobble = a.pose.wobble;
    vel.x = a.vel.x;
    vel.y = a.vel.y;
    vel.z = a.vel.z;
    this.setState(a, 0);
  }

  /** The owner drops whole turns after a trick. Here angles go on, so that nothing unwinds. */
  private turn(yaw: number, pitch: number) {
    this.pose.yaw += wrapAngle(yaw - this.pose.yaw);
    this.pose.pitch += wrapAngle(pitch - this.pose.pitch);
  }

  private setState(a: Snapshot, age: number) {
    const { shown } = this;
    shown.grounded = a.grounded;
    shown.crashed = a.crashed;
    shown.protectedFor = Math.max(0, a.protectedFor - age);
    shown.shieldFor = Math.max(0, a.shieldFor - age);
    shown.boostFor = Math.max(0, a.boostFor - age);
    shown.boostMeter = a.boostMeter;
  }
}

/** From `a` to `b`, leaving and arriving at the given speeds (per whole step). */
function curve(a: number, speedA: number, b: number, speedB: number, t: number) {
  const s = 1 - t;
  return s * s * (1 + 2 * t) * a + t * s * s * speedA + t * t * (3 - 2 * t) * b - t * t * s * speedB;
}

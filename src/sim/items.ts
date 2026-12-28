import type { GameEvent, ItemId, RaceContext, RacerId, RacerView, RaceSystem, Track, Vec3 } from '../contracts';
import { type Ball, makeBall, touches } from './avalanche';
import { clamp, lerp, makeRandom } from './math';

/**
 * Item boxes, and what comes out of them. Bananas and snowballs come into being by an
 * event only, whoever's browser it came from, and every browser decides for its own racers
 * whether they are hit. Where a snowball is follows from its start and the time of the race.
 */

/** The items there are so far, with their chances for the first and the last racer. */
const CHANCES = {
  banana: [50, 10],
  snowball: [0, 70],
  shield: [50, 20],
} satisfies Partial<Record<ItemId, readonly [first: number, last: number]>>;
export type GameItem = keyof typeof CHANCES;
export const GAME_ITEMS = Object.keys(CHANCES) as GameItem[];
export const isGameItem = (value: unknown): value is GameItem => GAME_ITEMS.some((item) => item === value);

/** Seconds until a box is back. */
const BOX_BACK = 4;
const BOX_REACH = 1.6;
const BOX_TOP = 3;

export const SHIELD_TIME = 5;

/** Metres behind the racer. */
const DROP_BEHIND = 3;
const BANANA_REACH = 1.1;
const BANANA_TOP = 0.7;

/** m/s down the course, faster than anybody rides. */
export const SNOWBALL_SPEED = 68;
/** Metres until it breaks up. */
export const SNOWBALL_RANGE = 700;
const SET_OFF_AHEAD = 4;
const SMALLEST = 0.8;
const BIGGEST = 3.5;
/** Metres in which it falls apart. */
const BREAK_UP = 12;
/** Room it keeps to the edge of the piste. */
const EDGE = 1;

/** Things on the snow at once, for each racer. One more replaces the oldest. */
export const MOST_BANANAS = 6;
export const MOST_SNOWBALLS = 3;

/** Seconds before a snowball arrives from which racers are warned. */
const WARN = 3;
/** Metres beside a snowball that still count as in its way. */
const CLOSE = 0.6;

export interface Banana extends Vec3 {
  id: number;
  live: boolean;
}

export interface Rolling {
  id: number;
  live: boolean;
  from: number;
  side: number;
  at: number;
}

/** A snowball that comes up behind a racer. */
export interface Threat {
  /** Seconds until it is there. */
  in: number;
  /** Where it will pass: -1 left, 1 right, 0 right through the racer. */
  side: number;
}
export const makeThreat = (): Threat => ({ in: 0, side: 0 });

/** Where a snowball is at a time. False before its start and after its end. */
export function snowballAt(track: Track, s: Readonly<Rolling>, time: number, out: Ball): boolean {
  const rolled = (time - s.at) * SNOWBALL_SPEED;
  const d = s.from + rolled;
  // Behind the finish there is nobody left to hit.
  if (rolled < 0 || rolled >= SNOWBALL_RANGE || d > track.length + 40) return false;
  out.u = sideAt(track, s, d);
  out.x = track.centerX(d) + out.u;
  out.z = -d;
  out.vx = (track.centerX(d + 1) - track.centerX(d)) * SNOWBALL_SPEED;
  out.vz = -SNOWBALL_SPEED;
  out.radius = lerp(SMALLEST, BIGGEST, rolled / SNOWBALL_RANGE) * Math.min(1, 0.2 + (SNOWBALL_RANGE - rolled) / BREAK_UP);
  out.y = track.height(out.x, out.z) + out.radius * 0.9;
  out.rolled = rolled;
  return true;
}

/** It keeps its place beside the middle, as far as the piste is wide enough. */
export function sideAt(track: Track, s: Readonly<Rolling>, d: number) {
  const room = track.halfWidth(d) - EDGE;
  return clamp(s.side, -room, room);
}

/** Draws an item for a racer: `behind` is 0 for the first and 1 for the last. */
export function drawItem(items: readonly ItemId[], behind: number, random: number): GameItem | null {
  let sum = 0;
  let count = 0;
  for (const item of GAME_ITEMS) {
    if (!items.includes(item)) continue;
    sum += lerp(CHANCES[item][0], CHANCES[item][1], behind);
    count++;
  }
  let left = random * (sum || count);
  let last: GameItem | null = null;
  for (const item of GAME_ITEMS) {
    if (!items.includes(item)) continue;
    const chance = sum ? lerp(CHANCES[item][0], CHANCES[item][1], behind) : 1;
    if (chance === 0) continue;
    last = item;
    if ((left -= chance) < 0) break;
  }
  return last;
}

export class Items implements RaceSystem {
  /** `MOST_BANANAS` and `MOST_SNOWBALLS` for every racer, one after another. */
  readonly bananas: Banana[] = [];
  readonly snowballs: Rolling[] = [];
  /** For every box of the track, the time from which it is there. */
  readonly boxFrom: number[] = [];

  private ctx!: RaceContext;
  private random!: () => number;
  /** For every racer, the first box that is not behind them. */
  private readonly nextBox: number[] = [];
  private readonly made: number[] = [];
  private readonly ball = makeBall();

  start(ctx: RaceContext) {
    this.ctx = ctx;
    if (ctx.items.length === 0) return;
    // Everybody's browser draws for its own racers, so not all with the same luck.
    this.random = makeRandom(Math.imul(ctx.track.seed + 1, 48271) ^ (ctx.localId * 7907));
    for (const _ of ctx.racers) {
      for (let i = 0; i < MOST_BANANAS; i++) this.bananas.push({ id: 0, live: false, x: 0, y: 0, z: 0 });
      for (let i = 0; i < MOST_SNOWBALLS; i++) this.snowballs.push({ id: 0, live: false, from: 0, side: 0, at: 0 });
      this.nextBox.push(0);
      this.made.push(0);
    }
    for (const _ of ctx.track.itemBoxes) this.boxFrom.push(-Infinity);
    ctx.events.on((e) => this.hear(e));
  }

  tick(ctx: RaceContext) {
    if (ctx.items.length === 0) return;
    for (const s of this.snowballs) if (s.live && (ctx.time - s.at) * SNOWBALL_SPEED >= SNOWBALL_RANGE) s.live = false;
    for (const racer of ctx.racers) {
      if (racer.crashed || racer.finishTime !== null) continue;
      this.takeBoxes(ctx, racer);
      if (racer.control === 'remote' || racer.protectedFor > 0) continue;
      this.touchBananas(ctx, racer);
      if (!racer.crashed) this.touchSnowballs(ctx, racer);
    }
  }

  /** The next snowball that comes up behind a racer. False if none does within a few seconds. */
  threat(ctx: RaceContext, racer: RacerView, out: Threat): boolean {
    out.in = WARN;
    let found = false;
    if (racer.crashed || racer.finishTime !== null) return false;
    const d = racer.distance;
    const u = racer.pose.x - ctx.track.centerX(d);
    for (let i = 0; i < this.snowballs.length; i++) {
      const s = this.snowballs[i];
      if (!s.live || Math.floor(i / MOST_SNOWBALLS) === racer.id || !snowballAt(ctx.track, s, ctx.time, this.ball)) continue;
      const gap = d + this.ball.z;
      // `vel.z` is negative on the way down.
      const time = Math.max(0, gap) / Math.max(5, SNOWBALL_SPEED + racer.vel.z);
      if (gap < -1 || time >= out.in || this.ball.rolled + time * SNOWBALL_SPEED >= SNOWBALL_RANGE) continue;
      const beside = sideAt(ctx.track, s, d) - u;
      out.in = time;
      const radius = lerp(SMALLEST, BIGGEST, (this.ball.rolled + time * SNOWBALL_SPEED) / SNOWBALL_RANGE);
      out.side = Math.abs(beside) < radius + CLOSE ? 0 : Math.sign(beside);
      found = true;
    }
    return found;
  }

  private hear(e: GameEvent) {
    const { ctx } = this;
    if (e.type === 'itemUse') {
      const racer = ctx.racers[e.racer];
      if (racer.control !== 'remote') this.use(ctx, racer, e.item);
    } else if (e.type === 'banana') {
      const banana = this.bananas[slotOf(e.racer, e.id, MOST_BANANAS)];
      if (!banana) return;
      banana.id = e.id;
      banana.x = e.x;
      banana.y = ctx.track.height(e.x, e.z);
      banana.z = e.z;
      banana.live = true;
    } else if (e.type === 'snowball') {
      const s = this.snowballs[slotOf(e.racer, e.id, MOST_SNOWBALLS)];
      if (!s) return;
      s.id = e.id;
      s.from = e.distance;
      s.side = e.side;
      s.at = e.time;
      s.live = true;
    } else if (e.type === 'itemGone') {
      const thing = e.item === 'banana' ? this.bananas[slotOf(e.owner, e.id, MOST_BANANAS)]
        : this.snowballs[slotOf(e.owner, e.id, MOST_SNOWBALLS)];
      if (thing?.id === e.id) thing.live = false;
    }
  }

  private use(ctx: RaceContext, racer: RacerView, item: ItemId) {
    const d = racer.distance;
    const { track, events } = ctx;
    const side = racer.pose.x - track.centerX(d);
    if (item === 'shield') {
      ctx.actions.shield(racer.id, SHIELD_TIME);
    } else if (item === 'banana') {
      const at = d - DROP_BEHIND;
      events.emit({ type: 'banana', racer: racer.id, id: this.made[racer.id]++, x: track.centerX(at) + side, z: -at });
    } else if (item === 'snowball') {
      events.emit({ type: 'snowball', racer: racer.id, id: this.made[racer.id]++, distance: d + SET_OFF_AHEAD, side, time: ctx.time });
    }
  }

  /** Whoever touches a box breaks it, but nobody holds two items. */
  private takeBoxes(ctx: RaceContext, racer: RacerView) {
    const { itemBoxes } = ctx.track;
    const { x, y, z } = racer.pose;
    let i = this.nextBox[racer.id];
    while (i > 0 && itemBoxes[i - 1].z < z + BOX_REACH) i--;
    while (i < itemBoxes.length && itemBoxes[i].z > z + BOX_REACH) i++;
    this.nextBox[racer.id] = i;
    for (; i < itemBoxes.length && itemBoxes[i].z > z - BOX_REACH; i++) {
      const box = itemBoxes[i];
      if (ctx.time < this.boxFrom[i] || (box.x - x) ** 2 + (box.z - z) ** 2 > BOX_REACH * BOX_REACH) continue;
      if (y > ctx.track.height(box.x, box.z) + BOX_TOP) continue;
      this.boxFrom[i] = ctx.time + BOX_BACK;
      if (racer.control === 'remote' || racer.item !== null) continue;
      ctx.actions.giveItem(racer.id, drawItem(ctx.items, behind(ctx, racer), this.random()));
    }
  }

  private touchBananas(ctx: RaceContext, racer: RacerView) {
    const { x, y, z } = racer.pose;
    for (let i = 0; i < this.bananas.length; i++) {
      const b = this.bananas[i];
      const owner = Math.floor(i / MOST_BANANAS);
      if (!b.live || owner === racer.id || Math.abs(b.z - z) > BANANA_REACH) continue;
      if ((b.x - x) ** 2 + (b.z - z) ** 2 > BANANA_REACH * BANANA_REACH || y > b.y + BANANA_TOP) continue;
      ctx.events.emit({ type: 'itemGone', racer: racer.id, owner, item: 'banana', id: b.id });
      if (racer.shieldFor > 0) continue;
      ctx.actions.push(racer.id, 0, 4, 0);
      ctx.actions.crash(racer.id, 'banana');
      return;
    }
  }

  private touchSnowballs(ctx: RaceContext, racer: RacerView) {
    const { ball } = this;
    for (let i = 0; i < this.snowballs.length; i++) {
      const s = this.snowballs[i];
      const owner = Math.floor(i / MOST_SNOWBALLS);
      if (!s.live || owner === racer.id || !snowballAt(ctx.track, s, ctx.time, ball) || !touches(ball, racer.pose)) continue;
      if (racer.shieldFor > 0) {
        ctx.events.emit({ type: 'itemGone', racer: racer.id, owner, item: 'snowball', id: s.id });
        continue;
      }
      ctx.actions.push(racer.id, ball.vx * 0.2, 5, ball.vz * 0.2);
      ctx.actions.crash(racer.id, 'snowball');
      return;
    }
  }
}

const slotOf = (racer: RacerId, id: number, most: number) => racer * most + (id % most);

/** 0 for the first racer, 1 for the last. */
function behind(ctx: RaceContext, racer: RacerView) {
  if (ctx.racers.length < 2) return 0;
  let ahead = 0;
  for (const other of ctx.racers) if (other.finishTime !== null || other.distance > racer.distance) ahead++;
  return ahead / (ctx.racers.length - 1);
}

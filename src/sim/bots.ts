import type { Driver, RaceContext, RacerId, RacerView, RawInput, Track } from '../contracts';
import { ballAt, laneAt, makeBall } from './avalanche';
import { iceDepth } from './ice';
import { type GameItem, Items, MOST_BANANAS, MOST_SNOWBALLS, SNOWBALL_SPEED, isGameItem, makeThreat, sideAt, snowballAt } from './items';
import { TUNING as T } from '../tuning';
import { clamp, lerp, makeRandom, wrapAngle } from './math';
import { BLAST_RADIUS } from './missile';
import { ravineAt } from './ravine';
import { courseYaw } from './terrain';

/**
 * Computer opponents. A bot sees what a player sees (the track and the racers)
 * and presses what a player can press. It has no other way to go faster.
 *
 * Several times a second it thinks: pick a line, work out where the skis should
 * point, and decide which fingers to put down and for how long. In between, the
 * fingers just carry out that decision.
 */

export type BotLevel = 'easy' | 'normal' | 'hard';

/** 0 is hopeless, 1 is as good as they get. */
const SKILL: Record<BotLevel, number> = { easy: 0.1, normal: 0.48, hard: 0.88 };

/** Ticks between two thoughts: 10 to 15 a second. */
const THINK_TICKS = 9;
const LANES = 9;
/** Catch-up: distance to the nearest human at which it is at its strongest, and how much skill it moves. */
const CATCH_UP_RANGE = 160;
const CATCH_UP_SKILL = 0.15;
/** Between ravines everybody pays attention: skill they have at least, and share of their usual slips. */
const RIDGE_SKILL = 0.4;
const RIDGE_SLIP = 0.45;
/** Fingers stay down, and stay up, at least this long. */
const MIN_HOLD = 0.13;
const MIN_REST = 0.12;
/** Nothing changes faster than this, whatever happens. */
const MIN_TOUCH = 0.1;
/** Lifting both fingers within the jump window jumps, so one lingers this long to leave a tuck. */
const LEAVE_TUCK = 0.26;
/** Radians left in a trick when it is time to let go; the rest comes by itself. */
const TRICK_LEAD = 1.5;
/** Air time a trick needs besides its full turns, and for each of them. */
const TRICK_SETUP = 0.6;
const TURN_TIME = 0.94;
/** Seconds a bot waits for the right moment before using an item anyway. */
const ITEM_PATIENCE = 5;
/** And before giving up on a good moment for one that should hit somebody. */
const AIM_PATIENCE = 15;
/** Metres to somebody ahead who is worth a snowball, and to somebody behind who may meet a banana. */
const SNOWBALL_AIM = 250;
const BANANA_AIM = 60;
const TAU = Math.PI * 2;

interface Personality {
  names: readonly string[];
  /** Added to the skill of the level. */
  skill: number;
  /** How readily it tucks, 0..1. */
  tuck: number;
  /** Pull towards kickers; negative avoids them. */
  kickers: number;
  /** Chance to jump at the lip instead of just rolling over it. */
  pop: number;
  /** Chance of a trick when there is time for one, and of trying one turn too many. */
  tricks: number;
  overdo: number;
  /** Hops for fun, per minute. */
  hops: number;
  /** Weaving: share of the track width, and metres per wave. */
  weave: number;
  wave: number;
  /** How far it leans to the inside of bends, share of the track width. */
  apex: number;
  /** Lapses of attention, per minute. */
  goofs: number;
  /** Speed (m/s) that feels fast enough. Beyond it, the bot slows down with wide turns. */
  nerve: number;
  /** Wish to stay off the ice; negative goes for the free speed. */
  ice: number;
}

const PERSONALITIES: readonly Personality[] = [
  { // Careful: neat turns, goes around the kickers.
    names: ['Gentle Gerda', 'Prudent Pim', 'Slow Mo', 'Nervous Nils', 'Helmet Helga', 'Sensible Sven'],
    skill: 0.05, tuck: 0.12, kickers: -1.5, pop: 0, tricks: 0, overdo: 0, hops: 0,
    weave: 0.34, wave: 125, apex: 0.1, goofs: 0.5, nerve: 12, ice: 3,
  },
  { // Speedster: tucks everything, steers late.
    names: ['Rocket Rita', 'Full Send Fred', 'No Brakes Nora', 'Turbo Tuomas', 'Downhill Dirk', 'Zoom Zelda'],
    skill: 0, tuck: 1, kickers: 0.3, pop: 0.1, tricks: 0, overdo: 0, hops: 0,
    weave: 0, wave: 100, apex: 0.55, goofs: 1, nerve: 21, ice: -0.8,
  },
  { // Show-off: every kicker is a stage.
    names: ['Flip Flop Flo', 'Backflip Bo', 'Look At Me Lee', 'Spinderella', 'Stuntman Stan', 'Tricky Trixie'],
    skill: 0, tuck: 0.5, kickers: 2.5, pop: 0.95, tricks: 0.9, overdo: 0.07, hops: 5,
    weave: 0.1, wave: 150, apex: 0.2, goofs: 0.5, nerve: 15, ice: -0.3,
  },
  { // Beginner: all over the place.
    names: ['Wobbly Wim', 'Oopsie Olga', 'First Day Faye', 'Noodle Legs', 'Whoops Walter', 'Bambi On Ice'],
    skill: -0.15, tuck: 0.25, kickers: 0, pop: 0.25, tricks: 0.08, overdo: 0.3, hops: 1,
    weave: 0.22, wave: 95, apex: 0, goofs: 6, nerve: 12, ice: 0,
  },
  { // Carver: big sweeping turns from edge to edge.
    names: ['Swishy Sasha', 'Carvin Marvin', 'Zigzag Zoe', 'Slalom Sam', 'Swoosh McGee', 'Curvy Kurt'],
    skill: 0.05, tuck: 0.3, kickers: 0.4, pop: 0.6, tricks: 0.25, overdo: 0.1, hops: 0.5,
    weave: 0.62, wave: 150, apex: 0.1, goofs: 0.7, nerve: 14, ice: 2,
  },
];

/** Every personality comes once before one is repeated. */
function characterOf(seed: number, slot: RacerId) {
  const random = makeRandom(seed ^ 0x5b075);
  const order = PERSONALITIES.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const personality = PERSONALITIES[order[slot % order.length]];
  const { names } = personality;
  const name = names[(Math.floor(random() * names.length) + slot) % names.length];
  return { personality, name };
}

/** The name of the bot in a slot. It belongs to the personality that `makeBot` gives that slot. */
export const botName = (seed: number, slot: RacerId): string => characterOf(seed, slot).name;

export function makeBot(seed: number, slot: RacerId, level: BotLevel = 'normal'): Driver {
  const random = makeRandom(Math.imul(seed + 1, 7919) + slot * 104729);
  const bot = new Bot(characterOf(seed, slot).personality, SKILL[level], slot, random);
  return (ctx, id, dt) => bot.drive(ctx, id, dt);
}

/** An obstacle as seen from the course: distance down it, offset from the middle, size. */
interface Hazard {
  d: number;
  u: number;
  r: number;
}
const hazardsOf = new WeakMap<Track, Hazard[]>();

/** Obstacles that a rider could meet, in the order in which they come. Made once per track. */
function hazards(track: Track): Hazard[] {
  let list = hazardsOf.get(track);
  if (!list) {
    list = [];
    for (const o of track.obstacles) {
      const d = -o.z;
      const u = o.x - track.centerX(d);
      if (Math.abs(u) < track.halfWidth(d) + 6) list.push({ d, u, r: o.radius });
    }
    list.sort((a, b) => a.d - b.d);
    hazardsOf.set(track, list);
  }
  return list;
}

const enum Hand { Left = -1, None = 0, Right = 1, Both = 2 }

class Bot {
  private readonly input: RawInput = { left: false, right: false, cancel: false, item: false };

  // --- Fingers ---
  private hand: Hand = Hand.None;
  private handFor = 0;
  /** Seconds until the fingers let go by themselves. */
  private letGoIn = 0;
  /** The last side pressed, and how long ago it was let go. */
  private lastSide = 0;
  private restFor = 1;
  /** The side press began by lifting one finger out of a tuck. */
  private fromTuck = false;
  /** Letting go of this tuck is meant to be a jump. */
  private jumping = false;

  // --- Mind ---
  private thinkIn: number;
  private skill: number;
  /** -1 bored far ahead .. 1 concentrating far behind. */
  private focus = 0;
  /** How long something to react to has been there. */
  private noticed = 0;
  /** Slowly changing errors and moods. */
  private moodFor = 0;
  private yawSlip = 0;
  private timing = 1;
  private home = 0;
  private phase: number;
  private goofFor = 0;
  /** On a ridge, or about to be. */
  private careful = false;

  // --- Line ---
  private targetU = 0;
  private pathU = 0;
  private pathSlope = 0;
  private pathLength = 1;
  private pressure = 0;
  private lipIn = Infinity;
  private pop = false;
  private kickerAt = -1;

  private readonly ball = makeBall();

  // --- Air ---
  private wasGrounded = true;
  private airFor = 0;
  private trick: Hand = Hand.None;
  private trickTurns = 0;
  private trickFrom = 0;
  private trickAsked = false;

  // --- Item ---
  private itemFor = 0;
  private itemDelay = 0;
  /** A snowball or missile is coming, and whether this bot will think of its shield in time. */
  private readonly threat = makeThreat();
  private threatened = false;
  private alert = false;

  constructor(
    private readonly who: Personality,
    private readonly level: number,
    slot: RacerId,
    private readonly random: () => number,
  ) {
    this.skill = level;
    this.phase = random() * TAU;
    this.thinkIn = 1 + ((slot * 2) % THINK_TICKS);
  }

  drive(ctx: RaceContext, id: RacerId, dt: number): Readonly<RawInput> {
    const me = ctx.racers[id];
    const { input } = this;
    input.item = false;
    if (ctx.time <= 0 || me.crashed) {
      this.rest();
      return this.fingers();
    }

    this.handFor += dt;
    this.restFor = this.hand === Hand.None ? this.restFor + dt : 0;
    this.lipIn -= dt;
    this.goofFor -= dt;
    if (me.grounded !== this.wasGrounded) this.changeOfGround(me);
    if (!me.grounded) this.airFor += dt;

    if (--this.thinkIn <= 0) {
      this.thinkIn = THINK_TICKS;
      this.think(ctx, me, THINK_TICKS * dt);
    }

    if (this.hand !== Hand.None && (this.letGoIn -= dt) <= 0) this.letGo();
    if (me.item === null) this.itemFor = 0;
    return this.fingers();
  }

  // ----------------------------------------------------------------- Fingers

  private fingers(): Readonly<RawInput> {
    this.input.left = this.hand === Hand.Left || this.hand === Hand.Both;
    this.input.right = this.hand === Hand.Right || this.hand === Hand.Both;
    return this.input;
  }

  private press(hand: Hand, seconds: number) {
    if (hand !== this.hand) {
      if ((this.hand === Hand.None ? this.restFor : this.handFor) < MIN_TOUCH) return;
      this.fromTuck = this.hand === Hand.Both && hand !== Hand.None;
      if (hand === Hand.Left || hand === Hand.Right) this.lastSide = hand;
      this.hand = hand;
      this.handFor = 0;
      this.noticed = 0;
    }
    this.jumping = false;
    this.letGoIn = seconds;
  }

  private letGo() {
    if (this.handFor < MIN_TOUCH) return;
    this.hand = Hand.None;
    this.handFor = this.noticed = this.restFor = 0;
    this.jumping = this.fromTuck = false;
  }

  /** Waiting for the start, or lying in the snow: begin afresh afterwards. */
  private rest() {
    this.hand = Hand.None;
    this.handFor = this.noticed = 0;
    this.jumping = this.fromTuck = false;
    this.restFor = 1;
    this.wasGrounded = true;
    this.trick = Hand.None;
    this.goofFor = 0;
    this.lipIn = Infinity;
    this.kickerAt = -1;
  }

  // ---------------------------------------------------------------- Thinking

  private think(ctx: RaceContext, me: RacerView, dt: number) {
    this.updateMood(ctx, me, dt);
    if (me.finishTime !== null) {
      // Done: just stay on the track, sliding to a stop.
      if (me.grounded) this.plan(ctx, me, dt);
      if (me.grounded) this.steer(this.yawError(ctx.track, me), me, false, dt);
      else if (this.hand !== Hand.None) this.letGo();
      return;
    }
    if (me.grounded) {
      this.plan(ctx, me, dt);
      this.ride(ctx, me, dt);
    } else {
      this.fly(ctx, me, dt);
    }
    if (me.item !== null) this.considerItem(ctx, me, dt);
  }

  private updateMood(ctx: RaceContext, me: RacerView, dt: number) {
    // Mild catch-up: play around when far ahead of the nearest human, concentrate when far behind.
    let gap = Infinity;
    for (const o of ctx.racers) {
      if (o.control === 'bot' || o === me || o.finishTime !== null) continue;
      const ahead = me.distance - o.distance;
      if (Math.abs(ahead) < Math.abs(gap)) gap = ahead;
    }
    this.focus = gap === Infinity ? 0 : clamp(-gap / CATCH_UP_RANGE, -1, 1);
    this.skill = clamp(this.level + this.who.skill + this.focus * CATCH_UP_SKILL, 0, 1);
    const { track } = ctx;
    const speed = Math.hypot(me.vel.x, me.vel.z);
    this.careful = ravineAt(track, me.distance) !== null || ravineAt(track, me.distance + speed) !== null
      || ravineAt(track, me.distance + speed * 2) !== null;
    if (this.careful) this.skill = Math.max(this.skill, RIDGE_SKILL);

    this.moodFor -= dt;
    if (this.moodFor > 0) return;
    const { random } = this;
    this.moodFor = 0.7 + random() * 1.6;
    const sloppy = 1 - this.skill;
    this.yawSlip = (random() + random() - 1) * lerp(0.03, 0.3, sloppy);
    this.timing = 1 + (random() + random() - 1) * lerp(0.1, 0.65, sloppy);
    if (random() < 0.25) this.home = (random() * 2 - 1) * 0.6;
  }

  /** Chance that something which happens `perMinute` times starts in this thought. */
  private happens(perMinute: number, dt: number) {
    return this.random() < (perMinute * dt) / 60;
  }

  // -------------------------------------------------------------------- Line

  /** Offset from the middle of the track, `s` metres further along the planned path. */
  private pathAt(u: number, slope: number, to: number, length: number, s: number) {
    if (s >= length) return to;
    const t = s / length;
    const rest = 1 - t;
    // A curve that starts in the current direction and ends along the course.
    return u * rest * rest * (1 + 2 * t) + slope * length * t * rest * rest + to * t * t * (3 - 2 * t);
  }

  /** Picks where to be a little further down: the best of a few lanes and the favourite line. */
  private plan(ctx: RaceContext, me: RacerView, dt: number) {
    const { track } = ctx;
    const { who, skill } = this;
    const d = me.distance;
    const speed = Math.max(12, Math.hypot(me.vel.x, me.vel.z));
    const u = me.pose.x - track.centerX(d);
    const slope = clamp(Math.tan(clamp(Math.atan2(me.vel.x, -me.vel.z), -1.2, 1.2) - courseYaw(track, d)), -1.2, 1.2);
    const length = speed * lerp(1, 1.25, skill);
    const horizon = speed * lerp(1.1, 2.4, skill);
    const room = Math.min(track.halfWidth(d + length * 0.5), track.halfWidth(d + length));
    const edge = Math.max(1, room - (this.careful ? 2.2 : 1.6));

    // The favourite line: a place of its own, weaving, and the inside of the next bend.
    const bend = courseYaw(track, d + length * 1.5) - courseYaw(track, d + length * 0.5);
    // Riders who find it too fast slow down the way people do, by turning across the slope.
    const fear = clamp((speed - who.nerve - 42 * skill) / 8, 0, 1);
    this.phase += (speed * dt * TAU) / lerp(who.wave, Math.min(who.wave, 90), fear);
    const swing = this.careful ? 0 : Math.max(who.weave * (1 - 0.6 * Math.max(0, this.focus)), fear * 0.95);
    const weave = swing * Math.sin(this.phase);
    const lean = clamp(bend * 2.5, -1, 1) * who.apex * lerp(0.3, 1, skill);
    const favourite = clamp(this.home * (1 - swing) + weave + lean, -0.95, 0.95) * edge;

    const list = hazards(track);
    let first = 0;
    for (let hi = list.length; first < hi;) {
      const mid = (first + hi) >> 1;
      if (list[mid].d < d + 1) first = mid + 1;
      else hi = mid;
    }

    const items = ctx.items.length > 0 ? ctx.system(Items) : null;
    const box = items && me.item === null && me.finishTime === null ? nextRow(track, d + 2, d + horizon) : -1;

    let best = favourite;
    let bestCost = Infinity;
    let bestPressure = 0;
    for (let lane = -1; lane < LANES; lane++) {
      const to = lane < 0 ? favourite : (lane / (LANES - 1) * 2 - 1) * edge;
      let cost = (Math.abs(to - favourite) / edge) * 1.2 + Math.abs(to - this.targetU) * 0.04;
      let pressure = 0;
      const margin = lerp(0.7, 1.3, skill);
      for (let i = first; i < list.length; i++) {
        const h = list[i];
        const s = h.d - d;
        if (s > horizon) break;
        const gap = Math.abs(this.pathAt(u, slope, to, length, s) - h.u) - h.r - 0.45;
        if (gap < margin) pressure += (1 - Math.max(0, gap) / margin + (gap < 0.2 ? 1 : 0)) * (1.5 - s / horizon);
      }
      pressure += this.snowballs(ctx, d, u, slope, to, length, speed, horizon);
      if (items) pressure += this.thrown(ctx, items, me, u, slope, to, length, speed, horizon);
      cost += pressure * 6;
      if (track.ice.length > 0) cost += this.iceOn(track, d, u, slope, to, length, horizon) * who.ice;
      if (box >= 0) cost -= this.boxes(ctx, box, d, u, slope, to, length);
      for (const o of ctx.racers) {
        const s = o.distance - d;
        if (o === me || s < -2 || s > 22 || o.finishTime !== null) continue;
        if (s > 6 && o.vel.z < me.vel.z + 1) continue; // pulling away
        const gap = Math.abs(this.pathAt(u, slope, to, length, Math.max(4, s)) - (o.pose.x - track.centerX(o.distance)));
        if (gap < 2.2) cost += (1 - gap / 2.2) * 2 * skill;
      }
      for (const k of track.kickers) {
        const s = k.d - d;
        if (s < speed * 0.25 || s > Math.max(horizon, speed * 1.6)) continue;
        const gap = Math.abs(this.pathAt(u, slope, to, length, s) - k.u);
        if (gap < k.halfWidth + 0.5) cost -= who.kickers * (1.2 - gap / (k.halfWidth + 0.5));
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = to;
        bestPressure = pressure;
      }
    }
    this.targetU = best;
    this.pathU = u;
    this.pathSlope = slope;
    this.pathLength = length;
    this.pressure = bestPressure;

    // Is a kicker coming up under the skis?
    for (let i = 0; i < track.kickers.length; i++) {
      const k = track.kickers[i];
      const s = k.d - d;
      if (s < 0 || s > speed * 1.2) continue;
      if (Math.abs(this.pathAt(u, slope, best, length, s) - k.u) > k.halfWidth + 0.3) continue;
      if (this.kickerAt !== i) {
        this.kickerAt = i;
        this.pop = this.random() < who.pop;
      }
      // Misjudging the distance is part of the fun.
      this.lipIn = s / speed + (this.timing - 1) * 0.25;
      return;
    }
    this.kickerAt = -1;
    this.lipIn = Infinity;
  }

  /** Share of the ice ahead that this path crosses: 1 for a whole patch, from end to end. */
  private iceOn(track: Track, d: number, u: number, slope: number, to: number, length: number, horizon: number) {
    let share = 0;
    for (let i = 0; i < track.ice.length; i++) {
      const patch = track.ice[i];
      if (patch.d + patch.halfLength < d || patch.d - patch.halfLength > d + horizon) continue;
      for (let k = -1; k <= 1; k++) {
        const s = patch.d + k * patch.halfLength * 0.6 - d;
        if (s > 0 && s < horizon && iceDepth(track, d + s, this.pathAt(u, slope, to, length, s)) > -0.5) share += 1 / 3;
      }
    }
    return share;
  }

  /** How close this path comes to the snowballs, each at the moment when the bot gets there. */
  private snowballs(
    ctx: RaceContext, d: number, u: number, slope: number, to: number, length: number, speed: number, horizon: number,
  ) {
    const { ball } = this;
    const { track } = ctx;
    const margin = lerp(1, 2.5, this.skill);
    let pressure = 0;
    for (let z = 0; z < track.avalanches.length; z++) {
      const zone = track.avalanches[z];
      if (zone.to < d || zone.from > d + horizon) continue;
      for (let i = 0; i < zone.lanes.length; i++) {
        const s = laneAt(zone.lanes[i], u) - d;
        if (s < 0 || s > horizon) continue;
        const at = this.pathAt(u, slope, to, length, s);
        for (let which = 0; which < zone.lanes[i].balls; which++) {
          if (!ballAt(track, zone.lanes[i], ctx.time + s / speed, ball, which)) continue;
          const gap = Math.abs(at - ball.u) - ball.radius - 0.45;
          if (gap < margin) pressure += (1 - Math.max(0, gap) / margin + (gap < 0.2 ? 1 : 0)) * (1.5 - s / horizon);
        }
      }
    }
    return pressure;
  }

  /** The same for bananas on the way, and for snowballs and missiles of others that catch up. */
  private thrown(
    ctx: RaceContext, items: Items, me: RacerView, u: number, slope: number, to: number, length: number, speed: number, horizon: number,
  ) {
    const { ball } = this;
    const { track } = ctx;
    const d = me.distance;
    let pressure = 0;
    for (let i = 0; i < items.bananas.length; i++) {
      const b = items.bananas[i];
      const s = -b.z - d;
      if (!b.live || s < 0 || s > horizon || Math.floor(i / MOST_BANANAS) === me.id) continue;
      const gap = Math.abs(this.pathAt(u, slope, to, length, s) - (b.x - track.centerX(-b.z))) - 1.1;
      if (gap < 0.8) pressure += (1 - Math.max(0, gap) / 0.8) * (1.5 - s / horizon);
    }
    // Looking back takes practice.
    const notice = lerp(0.1, 0.9, this.skill);
    for (let i = 0; i < items.snowballs.length; i++) {
      const s = items.snowballs[i];
      if (!s.live || Math.floor(i / MOST_SNOWBALLS) === me.id || !snowballAt(track, s, ctx.time, ball)) continue;
      const behind = d + ball.z;
      const time = behind / Math.max(5, SNOWBALL_SPEED - speed);
      if (behind < 0 || time > notice) continue;
      const gap = Math.abs(this.pathAt(u, slope, to, length, time * speed) - sideAt(track, s, d + time * speed)) - ball.radius - 0.45;
      if (gap < 1.5) pressure += 1.5 * (1 - Math.max(0, gap) / 1.5);
    }
    for (const m of items.missiles) {
      if (!m.live || m.target !== me.id || m.left > notice) continue;
      const gap = Math.abs(this.pathAt(u, slope, to, length, m.left * speed) - m.u);
      if (gap < BLAST_RADIUS) pressure += 1.5 * (1 - gap / BLAST_RADIUS);
    }
    return pressure;
  }

  /** How much a path is worth for the box on it, in the row that starts with the box `first`. */
  private boxes(ctx: RaceContext, first: number, d: number, u: number, slope: number, to: number, length: number) {
    const { itemBoxes, centerX } = ctx.track;
    const row = -itemBoxes[first].z;
    const at = this.pathAt(u, slope, to, length, row - d);
    for (let i = first; i < itemBoxes.length && -itemBoxes[i].z === row; i++) {
      if (Math.abs(itemBoxes[i].x - centerX(row) - at) < 1.3) return 0.8;
    }
    return 0;
  }

  /** How far the skis have to turn for the motion to swing onto the planned path. */
  private yawError(track: Track, me: RacerView) {
    const speed = Math.max(12, Math.hypot(me.vel.x, me.vel.z));
    const d = me.distance;
    if (this.careful) {
      // Follow every turn of the path, with a gentle pull to the chosen line.
      const way = courseYaw(track, d + speed * 0.35);
      const drift = wrapAngle(Math.atan2(me.vel.x, -me.vel.z) - way) * 0.4;
      const back = clamp((this.targetU - me.pose.x + track.centerX(d)) / (10 + speed * 0.6), -0.4, 0.4);
      return wrapAngle(way + back - drift + this.yawSlip * RIDGE_SLIP - me.pose.yaw);
    }
    const s = speed * lerp(0.6, 0.75, this.skill);
    const x = track.centerX(d + s) + this.pathAt(this.pathU, this.pathSlope, this.targetU, this.pathLength, s);
    const wanted = Math.atan2(x - me.pose.x, s) + this.yawSlip;
    const motion = Math.atan2(me.vel.x, -me.vel.z);
    // The motion lags behind the skis, so point them beyond the turn, and back before it ends.
    const lead = wrapAngle(wanted - motion) * lerp(0.35, 0.9, this.skill);
    const course = courseYaw(track, d + speed * 0.2);
    const yaw = course + clamp(wrapAngle(wanted + lead - course), -0.8, 0.8);
    return wrapAngle(yaw - me.pose.yaw);
  }

  // ------------------------------------------------------------------ Riding

  private ride(ctx: RaceContext, me: RacerView, dt: number) {
    const { who, skill } = this;
    if (this.jumping || this.goofFor > 0) return;
    const error = this.yawError(ctx.track, me);

    // Take off with straight skis: whatever is held at the lip starts a trick.
    if (this.lipIn < 0.55) {
      if (this.pop && (this.hand === Hand.Both || this.lipIn < 0.5) && Math.abs(error) < 0.6) {
        this.jumpIn(Math.max(0.1, this.lipIn - 0.04));
        return;
      }
      if (this.lipIn < 0.2 && this.hand !== Hand.Both) {
        if (this.hand !== Hand.None && this.handFor >= MIN_HOLD) this.letGo();
        return;
      }
    }

    if (!this.careful && this.happens(who.goofs * lerp(1.5, 0.3, skill), dt)) {
      this.goof();
      return;
    }
    const calm = this.pressure < 0.3 && Math.abs(error) < 0.2;
    if (calm && !this.careful && this.hand === Hand.None && this.lipIn > 2 && me.distance > 60
      && this.happens(who.hops * (1.3 - this.focus), dt)) {
      this.jumpIn(0.25 + this.random() * 0.3);
      return;
    }
    this.steer(error, me, this.wantsTuck(ctx.track, me), dt);
  }

  private jumpIn(seconds: number) {
    this.press(Hand.Both, seconds);
    this.jumping = this.hand === Hand.Both;
  }

  /** A lapse: daydreaming, holding a turn too long, or grabbing both sides in fright. */
  private goof() {
    const what = this.random();
    this.goofFor = 0.4 + this.random() * 0.6;
    if (this.hand === Hand.Left || this.hand === Hand.Right) this.letGoIn = Math.max(this.letGoIn, this.goofFor);
    else if (this.hand === Hand.Both || what < 0.45) return;
    else if (what < 0.7) this.jumpIn(this.goofFor);
    else this.press(this.random() < 0.5 ? Hand.Left : Hand.Right, this.goofFor * 0.7);
  }

  /** Whether the way ahead is straight and clear enough to stop steering for a while. */
  private wantsTuck(track: Track, me: RacerView) {
    const bold = this.who.tuck * lerp(0.2, 1, this.skill) * (1 + 0.25 * this.focus);
    if (this.careful || bold < 0.08 || this.pressure > bold * 1.5) return false;
    const speed = Math.hypot(me.vel.x, me.vel.z);
    const s = speed * 1.1;
    const x = track.centerX(me.distance + s) + this.pathAt(this.pathU, this.pathSlope, this.targetU, this.pathLength, s);
    return Math.abs(wrapAngle(Math.atan2(x - me.pose.x, s) - me.pose.yaw)) < bold * 0.22;
  }

  private steer(error: number, me: RacerView, tuck: boolean, dt: number) {
    const { skill, hand } = this;
    const speed = Math.hypot(me.vel.x, me.vel.y, me.vel.z);
    const rate = T.carveRate / (1 + speed / 90);
    // Steering fades out after letting go, so part of the turn is already on its way.
    const left = error - me.pose.steer * rate * 0.07;
    const side = left < 0 ? Hand.Left : Hand.Right;
    const size = Math.abs(left);
    const reaction = lerp(0.3, 0.03, skill);
    const hold = (size / rate) * this.timing + 0.03;

    if (hand === Hand.Both) {
      // A small slip is accepted for the speed. Short tucks followed by the same side would be a jump.
      const patience = lerp(0.12, 0.09, skill) + this.who.tuck * 0.05;
      this.letGoIn = 1;
      if (size < patience && (tuck || this.handFor < 0.7)) {
        this.noticed = 0;
        return;
      }
      this.noticed += dt;
      if (this.noticed < reaction || this.handFor < T.carveJumpTap + 0.05) return;
      this.press(side, Math.max(LEAVE_TUCK, hold + T.releaseGrace));
      return;
    }

    if (hand !== Hand.None) {
      const least = this.fromTuck ? LEAVE_TUCK : MIN_HOLD;
      const enough = side !== hand || size < 0.02;
      this.letGoIn = Math.max(least - this.handFor, enough ? 0.001 : hold);
      return;
    }

    if (size > lerp(0.13, 0.055, skill)) {
      this.noticed += dt;
      const rested = side === this.lastSide || this.restFor > MIN_REST;
      if (this.noticed >= reaction && rested) this.press(side, Math.max(MIN_HOLD, hold + T.pressGrace));
      return;
    }
    this.noticed = 0;
    if (tuck && this.restFor > MIN_REST) this.press(Hand.Both, 1);
  }

  // --------------------------------------------------------------------- Air

  private changeOfGround(me: RacerView) {
    this.wasGrounded = me.grounded;
    this.airFor = 0;
    this.trick = Hand.None;
    this.trickAsked = false;
    this.noticed = 0;
    // The landing ends whatever was going on, except a tuck.
    if (me.grounded && this.hand !== Hand.Both) this.letGoIn = Math.min(this.letGoIn, 0.2);
    if (me.grounded && this.hand === Hand.Both && !this.jumping) this.letGoIn = 1;
  }

  /** Seconds until touchdown, judged by following the flight. */
  private airLeft(track: Track, me: RacerView) {
    const g = T.gravity * T.airGravity;
    const { pose, vel } = me;
    const step = 0.16;
    let above = pose.y - track.height(pose.x, pose.z);
    for (let t = step; t < 4; t += step) {
      const y = pose.y + vel.y * t - 0.5 * g * t * t;
      const next = y - track.height(pose.x + vel.x * t, pose.z + vel.z * t);
      if (next <= 0) return t - step + (step * above) / (above - next + 1e-6);
      above = next;
    }
    return 4;
  }

  private fly(ctx: RaceContext, me: RacerView, dt: number) {
    const { who, random } = this;
    const airLeft = this.airLeft(ctx.track, me);

    if (this.trick !== Hand.None) {
      const turned = Math.abs((this.trick === Hand.Both ? me.pose.pitch : me.pose.yaw) - this.trickFrom);
      const togo = this.trickTurns * TAU - TRICK_LEAD - turned;
      // Hold on until nearly round.
      this.letGoIn = Math.max(0.001, togo / (this.trick === Hand.Both ? T.flipRate : T.spinRate));
      if (togo > 0) return;
      this.trick = Hand.None;
      this.trickAsked = random() > 0.6;
      return;
    }

    // A tuck held over the edge stays one. Anything else held by accident is let go after a moment.
    if (this.hand === Hand.Both && who.tricks < 0.5 && !this.jumping) {
      this.letGoIn = 1;
      return;
    }
    if (this.hand !== Hand.None && airLeft > 0.3) {
      if (this.airFor > lerp(0.12, 0.03, this.skill)) this.letGo();
      return;
    }

    if (!this.trickAsked && this.restFor > 0.1 && airLeft > 0.6) {
      this.trickAsked = true;
      const fits = Math.floor((airLeft - TRICK_SETUP) / TURN_TIME);
      const playful = 1 - 0.5 * Math.max(0, this.focus);
      const greedy = random() < who.overdo * playful * lerp(1.6, 0.7, this.skill) ? 1 : 0;
      const turns = Math.min(3, fits + greedy);
      if (turns > 0 && random() < who.tricks * playful) {
        this.trick = random() < 0.5 ? Hand.Both : random() < 0.5 ? Hand.Left : Hand.Right;
        this.trickTurns = turns;
        this.trickFrom = this.trick === Hand.Both ? me.pose.pitch : me.pose.yaw;
        this.press(this.trick, 1);
        if (this.hand !== this.trick) this.trick = Hand.None;
      }
      return;
    }

    // Good riders aim the skis into the next turn just before they touch down.
    if (airLeft < 0.25 && this.skill > 0.6 && this.hand === Hand.None && this.airFor > 0.3) {
      this.plan(ctx, me, dt);
      const error = this.yawError(ctx.track, me);
      if (Math.abs(error) > 0.2 && Math.abs(error) < 1) this.press(error < 0 ? Hand.Left : Hand.Right, 0.35);
    }
  }

  // ------------------------------------------------------------------- Items

  /** Uses the item after a while, once there is a quiet moment for it. */
  private considerItem(ctx: RaceContext, me: RacerView, dt: number) {
    if (this.itemFor === 0) this.itemDelay = 1 + this.random() * 4;
    this.itemFor += dt;
    const quiet = me.grounded && this.pressure < 0.3 && this.lipIn > 1;
    if (isGameItem(me.item) && ctx.items.length > 0) {
      if (!this.isWorthIt(ctx, me, me.item, quiet)) return;
    } else if (this.itemFor < this.itemDelay || (!quiet && this.itemFor < this.itemDelay + ITEM_PATIENCE)) return;
    this.input.item = true;
    this.itemFor = 0;
  }

  private isWorthIt(ctx: RaceContext, me: RacerView, item: GameItem, quiet: boolean) {
    if (item === 'shield') {
      const isComing = !!ctx.system(Items)?.threat(ctx, me, this.threat);
      if (isComing && !this.threatened) this.alert = this.random() < lerp(0.3, 0.9, this.skill);
      this.threatened = isComing;
      // Nobody can pick up anything else while they hold on to one.
      if (!isComing && quiet && this.itemFor > AIM_PATIENCE) return true;
      return isComing && this.alert && this.threat.side === 0 && this.threat.in < 1.5;
    }
    if (this.itemFor < this.itemDelay || !me.grounded) return false;
    if (item === 'boost') return !this.careful && ((this.pressure < 0.3 && this.lipIn > 1) || this.itemFor > this.itemDelay + ITEM_PATIENCE);
    const u = me.pose.x - ctx.track.centerX(me.distance);
    let isAnyoneAhead = false;
    for (const o of ctx.racers) {
      if (o === me || o.finishTime !== null) continue;
      const ahead = o.distance - me.distance;
      if (item === 'banana') {
        if (ahead < -5 && ahead > -BANANA_AIM) return true;
      } else if (ahead > 8) {
        isAnyoneAhead = true;
        if (item === 'missile') return true;
        if (ahead < SNOWBALL_AIM && Math.abs(o.pose.x - ctx.track.centerX(o.distance) - u) < 4) return true;
      }
    }
    return this.itemFor > AIM_PATIENCE && (item === 'banana' || isAnyoneAhead);
  }
}

/** The first box of the first row between two distances, or -1. */
function nextRow(track: Track, from: number, to: number) {
  for (let i = 0; i < track.itemBoxes.length; i++) {
    const d = -track.itemBoxes[i].z;
    if (d > from) return d < to ? i : -1;
  }
  return -1;
}

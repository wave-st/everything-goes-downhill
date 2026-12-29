import type { Kicker, Obstacle, RavineZone, Track, TrackLength } from '../contracts';
import { clamp, lerp, makeRandom, smoothstep } from './math';
import { HILLSIDE, isInLane, planAvalanches } from './avalanche';
import { isByIce, planIce } from './ice';
import { makeObstacle } from './obstacles';
import { RAVINE_WIDTH, RIDGE_HALF_WIDTH, ravineDepth, ravineWall } from './ravine';
import { type TrackMix, standardMix } from './trackMix';
import { RUN_OUT, RUN_UP, kickerHeights, makeKicker, surfaceNormal } from './terrain';

/**
 * Turns a seed into a track. In short: pick a character, string sections together
 * by a few rules, sample them into tables, then put trees, rocks and item boxes
 * where they are fair. Everything that is read while racing comes from the tables.
 */

export type Character = 'jumpy' | 'bendy' | 'forest' | 'bumpy' | 'wild';
export type SectionKind =
  | 'start' | 'bend' | 'sharp' | 'sweep' | 'esses' | 'rollers' | 'kicker' | 'double' | 'pair' | 'drop'
  | 'narrows' | 'trees' | 'ridge' | 'rest' | 'finish';

export interface Section {
  kind: SectionKind;
  from: number;
  to: number;
}

/** A stretch with a character of its own, which starts calm and ends with a big jump. */
export interface Chapter {
  character: Character;
  from: number;
  to: number;
}

export interface GeneratedTrack extends Track {
  /** Of the first chapter. */
  readonly character: Character;
  readonly chapters: readonly Chapter[];
  readonly sections: readonly Section[];
  /** Brinks of the natural ledges. */
  readonly drops: readonly number[];
}

/** Seconds of flight are this much gravity: see `airGravity` in tuning.ts. */
const FLIGHT_GRAVITY = 16.3;
const FULL_JUMP = 8.5;
/** Only the last jump of all is higher (m). */
const MIDWAY_HIGHEST = 3.9;
/** Clear snow before a ramp. */
const APPROACH = 35;
const DROP_LENGTH = 16;
/** Clear snow after a drop, for the fastest jump off it. */
const DROP_LANDING = 110;
/** After this many metres without a turn, one comes next. */
const STRAIGHT = 100;
/** The Twisty Mountain Special: a jump after this many metres at the latest, and shorter tracks, because so many turns take time. */
const TWISTY_JUMP = 550;
const TWISTY_GOAL = 0.9;
/** Metres between item rows: about 12 seconds. */
const BOX_SPACING = 410;
/** Between any two obstacles there is this much room for a racer. */
const WAY_THROUGH = 1.7;
/** The same between those that are spread over the piste: enough to steer through at speed. */
const WAY_BETWEEN = 5;
/** Metres of course for one ridge of the standard amount, and none before this. */
const RIDGE_SPACING = 1700;
const FIRST_RIDGE = 420;
/** The piste is narrow this long before the ravines open, and after they have closed. */
const RIDGE_IN = 60;
const RIDGE_OUT = 40;
/** Turns on a ridge, how far they run across the mountain, and their curvature (1/m). */
const RIDGE_TURNS = 4;
const RIDGE_SWING = [0.4, 0.5] as const;
const RIDGE_BEND = 0.02;
/** Metres in which a ravine gets its full depth. */
const RAVINE_OPENS = 30;
const BOX_ROW = [-8, -4, 0, 4, 8];

/** Metres before the last stretch, and chapters, for each length. Without one: about 90 seconds. */
const LENGTHS: Record<TrackLength, { goal: number; chapters: number }> = {
  quick: { goal: 3400, chapters: 2 }, // 2 minutes
  normal: { goal: 6700, chapters: 4 }, // 4 minutes
  hard: { goal: 4600, chapters: 3 }, // 3 minutes, as there is more to steer around
};

type Mix = Partial<Record<SectionKind, number>>;
interface Style {
  mix: Mix;
  halfWidth: number;
  /** Sharpest curvature of a bend, 1/m. */
  bend: number;
  /** Added to the steepness everywhere. */
  steep: number;
  /** Chance of a tree on each side for every 5 m, and the open snow between them and the piste. */
  trees: number;
  margin: number;
}

const STYLES: Record<Character, Style> = {
  jumpy: {
    mix: { bend: 2, sharp: 3, sweep: 3, esses: 0.4, rollers: 0.8, kicker: 4, double: 1.5, pair: 2.5, drop: 1.5, narrows: 0.4, trees: 0.3 },
    halfWidth: 14, bend: 0.0075, steep: 0.012, trees: 0.42, margin: 8,
  },
  bendy: {
    mix: { bend: 3, sharp: 7.5, sweep: 4, esses: 5, rollers: 0.5, kicker: 1.2, double: 0.3, pair: 0.6, drop: 0.8, narrows: 1, trees: 0.4 },
    halfWidth: 12, bend: 0.0115, steep: 0, trees: 0.52, margin: 5,
  },
  forest: {
    mix: { bend: 1.5, sharp: 3.75, sweep: 2.5, esses: 1, rollers: 0.3, kicker: 1.5, double: 0.3, pair: 0.5, drop: 0.4, narrows: 6, trees: 12 },
    halfWidth: 12, bend: 0.009, steep: -0.01, trees: 0.54, margin: 3,
  },
  bumpy: {
    mix: { bend: 1.5, sharp: 3.75, sweep: 3, esses: 0.8, rollers: 5, kicker: 1, double: 0.4, pair: 0.8, drop: 4, narrows: 0.6, trees: 0.4 },
    halfWidth: 13.5, bend: 0.0085, steep: 0, trees: 0.5, margin: 6,
  },
  wild: {
    mix: { bend: 1.5, sharp: 6, sweep: 3, esses: 2, rollers: 1.5, kicker: 2, double: 0.8, pair: 1.5, drop: 2, narrows: 1.5, trees: 1.8 },
    halfWidth: 12.5, bend: 0.0105, steep: 0.02, trees: 0.52, margin: 5,
  },
};

const JUMPS: readonly SectionKind[] = ['kicker', 'double', 'pair'];
const TIGHT: readonly SectionKind[] = ['narrows', 'trees'];
const TURNS: readonly SectionKind[] = ['bend', 'sharp', 'sweep', 'esses'];
const isOneOf = (kinds: readonly SectionKind[], kind: SectionKind) => kinds.includes(kind);

/** Room to recover after a jump; nothing hidden behind bumps; no section twice in a row. */
function mayFollow(before: SectionKind, next: SectionKind): boolean {
  if (before === next) return false;
  if (isOneOf(JUMPS, before)) return isOneOf(TURNS, next) || isOneOf(JUMPS, next);
  if (isOneOf(TIGHT, before)) return !isOneOf(TIGHT, next) && next !== 'rollers';
  if (before === 'rollers' || before === 'drop') return isOneOf(TURNS, next) || isOneOf(JUMPS, next);
  return true;
}

/**
 * How far one flies from a kicker, measured along the course and a little on the
 * long side. The tests compare it with rides of the simulator.
 */
export function flightRange(k: Pick<Kicker, 'height' | 'length'>, speed: number, jump: boolean): number {
  const rise = speed * ((2 * k.height) / k.length + 0.05) + (jump ? FULL_JUMP : 0);
  return (speed * (rise + Math.sqrt(rise * rise + 2 * FLIGHT_GRAVITY * k.height))) / FLIGHT_GRAVITY;
}

const FAST = 46;
const NORMAL = 38;

/** Is this point where racers speed up for a kicker, fly or come down? */
export function inFlightPath(k: Kicker, x: number, z: number): boolean {
  const dx = x - k.x;
  const dz = z - k.z;
  const along = dx * k.dirX + dz * k.dirZ;
  if (along < -k.length - APPROACH || along > flightRange(k, FAST, true) + 5) return false;
  return Math.abs(-dx * k.dirZ + dz * k.dirX) < k.halfWidth + 3.5 + Math.max(0, along) * 0.05;
}

/** Everything the sections ask for, before it becomes a shape. */
interface Plan {
  sections: Section[];
  /** Swings of the course direction (sideways metres per metre), in order. */
  swings: { from: number; to: number; heading: number }[];
  rollers: { from: number; to: number; amp: number; wave: number }[];
  drops: { d: number; height: number }[];
  kickers: { d: number; u: number; height: number; length: number; halfWidth: number }[];
  /** Trees on the piste, each row with a gap around `gap`. */
  rows: { d: number; gap: number }[];
  boxes: number[];
  ravines: RavineZone[];
  length: number;
}

/** Every character comes once before one is repeated. */
function planChapters(first: Character, count: number, goal: number, random: () => number): Chapter[] {
  const rest = (Object.keys(STYLES) as Character[]).filter((c) => c !== first);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  const all = [first, ...rest];
  return Array.from({ length: count }, (_, i) => (
    { character: all[i % all.length], from: (goal * i) / count, to: (goal * (i + 1)) / count }
  ));
}

const chapterAt = (chapters: readonly Chapter[], d: number) => {
  let i = 0;
  while (i < chapters.length - 1 && d >= chapters[i + 1].from) i++;
  return i;
};

/** `chapters` get their final borders here, where one section ends and the next begins. */
function planTrack(random: () => number, chapters: Chapter[], goal: number, mix: TrackMix): Plan {
  const boxSpacing = BOX_SPACING / mix.quiet;
  // Squared, because what was there already becomes less likely: otherwise twice as much would hardly show.
  const amount = (kind: SectionKind) => (isOneOf(JUMPS, kind) ? mix.jumps : isOneOf(TURNS, kind) ? mix.turns * 1.35
    : isOneOf(TIGHT, kind) ? mix.tight : mix.bumps) ** 2;
  const plan: Plan = {
    sections: [], swings: [], rollers: [], drops: [], kickers: [], rows: [], boxes: [], ravines: [], length: 0,
  };
  const between = (a: number, b: number) => a + random() * (b - a);
  let d = 0;
  let heading = 0;
  let side = random() < 0.5 ? -1 : 1;
  let lastJump = 0;
  let lastBox = 0;
  /** Nobody is still in the air from here on. */
  let clearFrom = 0;
  let lastTurn = 0;
  let lastSharp = 0;
  let before: SectionKind = 'start';
  let used: Mix = {};
  let chapter = 0;
  let style = STYLES[chapters[0].character];

  const add = (kind: SectionKind, length: number) => {
    plan.sections.push({ kind, from: d, to: d + length });
    d += length;
    before = kind;
    used[kind] = (used[kind] ?? 0) + 1;
  };
  /** A row of item boxes at the end of a turn, if it is about time and nobody lands there. */
  const maybeBoxes = (before = 22) => {
    const at = d - before;
    if (at - lastBox < boxSpacing - 150 || at < clearFrom) return;
    plan.boxes.push(at);
    lastBox = at;
  };
  const swing = (to: number, sharpness: number, least: number) => {
    const length = Math.max(least, (1.5 * Math.abs(to - heading)) / sharpness);
    plan.swings.push({ from: d, to: d + length, heading: to });
    heading = to;
    return length;
  };
  /** Lets a section without turns of its own bend to the other side on its way. */
  const wind = (length: number) => {
    side = heading > 0 ? -1 : 1;
    return swing(side * between(0.12, 0.24), style.bend * 0.8, length);
  };
  const kicker = (lip: number, u: number, height: number, length: number, halfWidth: number) => {
    const k = { d: lip, u, height, length, halfWidth };
    plan.kickers.push(k);
    lastJump = lip;
    clearFrom = Math.max(clearFrom, lip + flightRange(k, FAST, true));
    return k;
  };

  /** Where the next lip may be: with a run-up, and not where the fastest jump off the last one lands. */
  const liftOff = (runUp: number) => Math.max(d + runUp, clearFrom + 20);
  /** The run-up starts with a curve, and is straight for the last 25 m. */
  const curveIn = (lip: number) => {
    const length = lip - 25 - d;
    if (length < 30) return;
    side = heading > 0 ? -1 : 1;
    swing(heading + side * Math.min(0.6, (length * style.bend * (Math.abs(heading) > 0.5 ? 2 : 0.8)) / 1.5), 1, length);
  };

  const build: Partial<Record<SectionKind, (hard: number) => void>> = {
    bend(hard) {
      // No gentle ones in the Twisty Mountain Special, except while everybody gets up to speed.
      if (mix.twisty && d > 200) return build.sharp!(hard);
      side = heading > 0 ? -1 : 1;
      add('bend', swing(side * between(0.24, 0.34 + hard * 0.1), style.bend * (0.8 + hard * 0.3), 90));
      lastTurn = d;
      maybeBoxes();
    },
    // Right across the slope and back: brake or drift.
    sharp(hard) {
      const start = d;
      // Later on often there and back again.
      // The fastest may still have to come down.
      d = Math.max(d, clearFrom);
      const turns = mix.twisty ? 2 + Math.floor(random() * 1.7) : random() < hard * 0.7 ? 2 : 1;
      for (let i = 0; i < turns; i++) {
        side = heading > 0 ? -1 : 1;
        d += swing(side * between(0.9, 1 + hard * 0.15), 0.026 + hard * 0.006, 50);
      }
      const length = d - start;
      d = start;
      add('sharp', length);
      lastTurn = lastSharp = d;
      maybeBoxes();
    },
    // One curve that goes on and on.
    sweep(hard) {
      side = heading > 0 ? -1 : 1;
      let length = swing(side * between(0.75, 0.9 + hard * 0.1), 0.0095 + hard * 0.0015, 190);
      if (mix.twisty) {
        // It keeps tightening, and carries everybody far across the mountain.
        d += length;
        const more = swing(side * between(1.05, 1.15), 1, between(100, 150));
        d -= length;
        length += more;
      }
      add('sweep', length);
      lastTurn = d;
      maybeBoxes();
    },
    esses(hard) {
      const start = d;
      const turns = 3 + Math.floor(random() * 2);
      side = heading > 0 ? 1 : -1;
      for (let i = 0; i < turns; i++) {
        side = -side;
        const last = i === turns - 1;
        d += swing(side * (last ? between(0.08, 0.2) : between(0.34, 0.42 + hard * 0.14)), style.bend * (0.85 + hard * 0.15), 60);
        if (i === 1) maybeBoxes();
      }
      const length = d - start;
      d = start;
      add('esses', length);
      lastTurn = d;
      maybeBoxes();
    },
    rollers(hard) {
      const wave = between(40, 58);
      const count = 3 + Math.floor(random() * 2);
      const amp = Math.min(1.7, (between(0.017, 0.02 + hard * 0.005) * wave * wave) / (4 * Math.PI ** 2));
      plan.rollers.push({ from: d + 15, to: d + 15 + wave * count, amp, wave });
      add('rollers', wind(15 + wave * count + 30));
    },
    kicker(hard) {
      const height = Math.min(MIDWAY_HIGHEST, lerp(1.8, 3.5, hard) + between(-0.2, 0.3));
      const k = kicker(liftOff(60 + between(0, 15)), between(-3, 3), height, 7 + height * 2.35, between(4.2, 5.5));
      curveIn(k.d);
      add('kicker', k.d - d + flightRange(k, NORMAL, false) + 15);
    },
    double(hard) {
      const height = lerp(1.7, 2.4, hard);
      const at = between(2, 4.5) * (random() < 0.5 ? -1 : 1);
      const first = kicker(liftOff(60), at, height, 11, 4);
      // Far enough that nobody flies into the second ramp, unless they jump at full speed.
      const second = kicker(first.d + flightRange(first, NORMAL, false) + 42, -at, height + 0.2, 11, 4);
      curveIn(first.d);
      add('double', second.d - d + flightRange(second, NORMAL, false) + 15);
    },
    pair(hard) {
      // A choice: the wide one is easy, the narrow one flies further.
      const height = lerp(1.9, 3.1, hard);
      const at = 6 * (random() < 0.5 ? -1 : 1);
      const lip = liftOff(65);
      kicker(lip, at, height * 0.7, 10, 4.4);
      const big = kicker(lip, -at, height, 7 + height * 2.2, 2.8);
      curveIn(lip);
      add('pair', big.d - d + flightRange(big, NORMAL, false) + 15);
    },
    drop(hard) {
      plan.drops.push({ d: d + 25, height: lerp(2.6, 4.4, hard) + between(-0.3, 0.3) });
      add('drop', 25 + DROP_LENGTH + 70);
    },
    narrows() {
      add('narrows', wind(between(85, 105)));
    },
    trees(hard) {
      const count = 4 + Math.floor(random() * (1 + hard * 2.5));
      const step = lerp(31, 26, hard);
      let gap = between(-5, 5);
      for (let i = 0; i < count; i++) {
        plan.rows.push({ d: d + 30 + i * step, gap });
        const move = between(3, 7) * (random() < 0.5 ? -1 : 1);
        gap = Math.abs(gap + move) > 8.5 ? gap - move : gap + move;
      }
      add('trees', wind(30 + count * step));
    },
    ridge() {
      // Nearly straight down the mountain first, so that everybody sees the path ahead.
      side = heading > 0 ? 1 : -1;
      const lean = 0.12 * side;
      if (Math.abs(heading - lean) > 0.08) add('bend', swing(lean, style.bend, 70));
      // Before the piste gets narrow.
      maybeBoxes(40);
      const from = d;
      const opens = Math.max(d + RIDGE_IN, clearFrom + 20);
      // Sharp turns, one after the other, as tight as such a narrow path allows.
      d = opens + RAVINE_OPENS * 0.5;
      for (let i = 0; i < RIDGE_TURNS; i++) {
        side = -side;
        d += swing(side * (i === RIDGE_TURNS - 1 ? 0.15 : between(...RIDGE_SWING)), RIDGE_BEND, 40);
      }
      const closes = d + RAVINE_OPENS * 0.5;
      d = from;
      plan.ravines.push({ from: opens, to: closes });
      add('ridge', closes + RIDGE_OUT - from);
      lastTurn = d;
    },
    rest() {
      // Room to breathe and to pick a box, in a gentle turn.
      lastBox = Math.max(d + 45, clearFrom + 10);
      plan.boxes.push(lastBox);
      side = heading > 0 ? -1 : 1;
      add('rest', Math.max(swing(side * between(0.14, 0.26), style.bend * 0.8, 65), lastBox + 20 - d));
      lastTurn = d;
    },
  };

  // Without ravines this draws no random number, and the course stays as it is.
  const ridges = mix.ravines > 0 ? Math.max(1, Math.round((goal / RIDGE_SPACING) * mix.ravines * (mix.twisty ? 0.5 : 1))) : 0;
  const ridgesAt = Array.from({ length: ridges }, (_, i) => (
    Math.max(FIRST_RIDGE, ((i + between(0.25, 0.75)) / ridges) * (goal - 600))
  ));

  add('start', 95);
  // The first ten seconds: one gentle thing while everybody gets up to speed.
  const opening = random();
  if (opening < 0.4) {
    const k = kicker(d + 45, 0, between(1.6, 1.9), 10, 4.5);
    add('kicker', k.d - d + 60);
  } else if (opening < 0.7) {
    plan.rollers.push({ from: d, to: d + 132, amp: 0.8, wave: 44 });
    add('rollers', 150);
  } else {
    build.bend!(0);
  }

  // Every section is at least 65 m, so this ends long before the limit.
  for (let i = 0; i < goal / 35 && d < goal - 540; i++) {
    const { from, to } = chapters[chapter];
    if (chapter < chapters.length - 1 && d > to - 250) {
      // The end of a chapter: a big jump, and then something different, starting gently again.
      if (d - lastBox > boxSpacing - 160) build.rest!(1);
      if (isOneOf(JUMPS, before)) build.bend!(0.5);
      build.kicker!(1.1);
      chapters[chapter].to = chapters[++chapter].from = d;
      style = STYLES[chapters[chapter].character];
      used = {};
      build.bend!(0);
      continue;
    }
    if (d > ridgesAt[plan.ravines.length]) {
      if (d - lastTurn > STRAIGHT) build.bend!(0.5);
      if (d - lastBox > boxSpacing - 160) build.rest!(0.5);
      build.ridge!(0.5);
      continue;
    }
    // Every chapter is a little wilder than the one before.
    const share = (chapter + 1) / chapters.length;
    const calm = chapter === 0 ? 0 : 0.35 * share;
    const hard = lerp(calm, 0.6 + 0.4 * share, clamp((d - from - 150) / (to - from - 450), 0, 1));
    if (d - lastBox > boxSpacing - 90) {
      build.rest!(hard);
      continue;
    }
    const options = (Object.keys(style.mix) as SectionKind[]).filter((kind) => mayFollow(before, kind)
      && !(isOneOf(TIGHT, kind) && d < 420)
      // Not where the fastest still come down.
      && !(kind === 'sharp' && d < clearFrom && !mix.twisty)
      && !(kind === 'double' && d - lastBox > boxSpacing - 310));
    const jumps = options.filter((kind) => isOneOf(JUMPS, kind));
    const turns = options.filter((kind) => isOneOf(TURNS, kind));
    // A turn after nearly everything, and never long without a jump.
    const wild = mix.twisty ? options.filter((kind) => kind === 'sharp' || (kind === 'sweep' && d - lastSharp > 60)) : [];
    const isJumpDue = d - lastJump > TWISTY_JUMP / mix.jumps && jumps.length > 0;
    const pool = wild.length > 0 && !isJumpDue ? wild : d - lastTurn > STRAIGHT / mix.turns && turns.length > 0 ? turns : d - lastJump > 320 / mix.jumps && jumps.length > 0 ? jumps : options;
    // Tension wants release, and what was not there yet comes first.
    const weights = pool.map((kind) => (style.mix[kind] ?? 0) * amount(kind) * 0.6 ** (used[kind] ?? 0)
      * (mix.twisty && kind === 'sweep' ? 0.6 : 1) * (isOneOf(TIGHT, before) && isOneOf(JUMPS, kind) ? 3 : 1));
    let pick = random() * weights.reduce((a, b) => a + b, 0);
    const at = weights.findIndex((w) => (pick -= w) < 0);
    const next = pool[Math.max(0, at)];
    // Item boxes first, if this would put them off for too long.
    const long = next === 'esses' || isOneOf(JUMPS, next);
    build[long && d - lastBox > boxSpacing - 160 ? 'rest' : next]!(hard);
  }

  // The last stretch: point downhill, then the biggest jump, which lands just before the line.
  if (d - lastBox > boxSpacing - 160) build.rest!(1);
  // Otherwise the bend below would hardly be one.
  if (Math.abs(heading) < 0.25) build[d < clearFrom ? 'bend' : 'sharp']!(0);
  add('bend', swing(0, style.bend * 0.85, 80));
  const height = between(4, 4.6);
  const last = kicker(d + 75, 0, height, height * 3.8, 6.5);
  plan.length = Math.round(last.d + flightRange(last, FAST, true) + 12);
  add('finish', plan.length - d);
  chapters[chapter].to = plan.length;
  return plan;
}

/** Metres between samples, and the columns of every sample. */
const STEP = 2;
const COLUMNS = 6;
/** `STRETCH`: how much longer the course is here than a straight line down. */
const [CENTER, WIDTH, HEIGHT, BANK, STRETCH, RAVINE] = [0, 1, 2, 3, 4, 5];
const BEFORE = RUN_UP + 60;
const AFTER = RUN_OUT + 160;

/** Valley walls: a smooth quarter pipe that becomes a hillside. */
const wall = (out: number) => (out > 0 ? (0.85 * out * out) / (out + 14) : 0);

function blur(values: Float64Array, reach: number): Float64Array {
  const n = values.length;
  const sums = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) sums[i + 1] = sums[i] + values[i];
  return values.map((_, i) => {
    const a = Math.max(0, i - reach);
    const b = Math.min(n, i + reach + 1);
    return (sums[b] - sums[a]) / (b - a);
  });
}

const STEEPNESS: Partial<Record<SectionKind, number>> = {
  ridge: 0.33,
  start: 0.33, kicker: 0.37, double: 0.37, pair: 0.37, drop: 0.32, narrows: 0.34, trees: 0.33, rest: 0.34, finish: 0.38,
};

function sampleTables(plan: Plan, chapters: readonly Chapter[], wider: number) {
  const n = Math.ceil((BEFORE + plan.length + AFTER) / STEP) + 1;
  const table = new Float64Array(n * COLUMNS);
  const width = new Float64Array(n).fill(16);
  const steep = new Float64Array(n).fill(0.33);
  const heading = new Float64Array(n);
  const at = (d: number) => Math.round((d + BEFORE) / STEP);

  width.fill(14.5, 0, at(0));
  for (const s of plan.sections) {
    const middle = (s.from + s.to) / 2;
    const share = middle / plan.length;
    const style = STYLES[chapters[chapterAt(chapters, middle)].character];
    const wide = {
      start: 14.5, finish: 16, trees: 17, narrows: 5.8, pair: 14, rest: 13,
    }[s.kind as string] ?? style.halfWidth;
    width.fill(s.kind === 'ridge' ? RIDGE_HALF_WIDTH : wide * wider, at(s.from), at(s.to));
    steep.fill((STEEPNESS[s.kind] ?? 0.365) + style.steep + 0.03 * (share - 0.5), at(s.from), at(s.to));
  }
  let now = 0;
  for (const s of plan.swings) {
    const end = Math.min(n, at(s.to) + 1);
    for (let i = at(s.from); i < end; i++) heading[i] = lerp(now, s.heading, smoothstep(s.from, s.to, i * STEP - BEFORE));
    heading.fill(lerp(now, s.heading, 1), end);
    now = s.heading;
  }

  const smoothWidth = blur(blur(width, 8), 8);
  const smoothSteep = blur(blur(steep, 8), 8);
  // Tables go straight down the mountain. Where the course runs across, it is longer: keep it as steep and wide.
  const longer = (i: number) => Math.hypot(1, heading[i]);
  // For the hillsides, which are far out and must not change suddenly.
  const stretch = blur(blur(heading.map((_, i) => longer(i)), 12), 12);
  let x = 0;
  let y = 0.33 * BEFORE;
  for (let i = 0; i < n; i++) {
    const d = i * STEP - BEFORE;
    if (i > 0) {
      x += ((heading[i - 1] + heading[i]) / 2) * STEP;
      y -= ((smoothSteep[i - 1] + smoothSteep[i]) / 2) * STEP * longer(i);
    }
    const row = i * COLUMNS;
    table[row + CENTER] = x;
    table[row + WIDTH] = smoothWidth[i] * longer(i);
    table[row + STRETCH] = stretch[i];
    let bumps = 0;
    for (const r of plan.rollers) {
      if (d <= r.from || d >= r.to) continue;
      const window = smoothstep(r.from, r.from + 30, d) * (1 - smoothstep(r.to - 30, r.to, d));
      bumps += r.amp * window * Math.sin(((d - r.from) * Math.PI * 2) / r.wave);
    }
    for (const drop of plan.drops) bumps -= drop.height * smoothstep(drop.d, drop.d + DROP_LENGTH, d);
    table[row + HEIGHT] = y + bumps;
    for (const { from, to } of plan.ravines) {
      if (d > from && d < to) table[row + RAVINE] = smoothstep(from, from + RAVINE_OPENS, d) * (1 - smoothstep(to - RAVINE_OPENS, to, d));
    }
  }
  // Banked turns: the outside of a bend is higher.
  for (let i = 3; i < n - 3; i++) {
    const c = (k: number) => table[(i + k) * COLUMNS + CENTER];
    const bend = (c(3) - 2 * c(0) + c(-3)) / (9 * STEP * STEP);
    table[i * COLUMNS + BANK] = 0.23 * Math.tanh((bend * 28) / 0.23);
  }
  return { table, last: n - 3 };
}

/** Which character a seed has. Neighbouring seeds always differ. */
export function characterOf(seed: number): Character {
  const all = Object.keys(STYLES) as Character[];
  return all[(((seed | 0) % all.length) + all.length) % all.length];
}

export function generateTrack(seed: number, size?: TrackLength, mix: TrackMix = standardMix()): GeneratedTrack {
  const character = characterOf(seed);
  // Separate streams, so that adding a tree does not change the course.
  const random = makeRandom(Math.imul(seed, 0x9e3779b1) ^ 0x51);
  const spread = random();
  const goal = (size ? LENGTHS[size].goal * (0.97 + spread * 0.06) : 2660 + spread * 240) * (mix.twisty ? TWISTY_GOAL : 1);
  const chapters = planChapters(
    character, size ? LENGTHS[size].chapters : 1, goal, makeRandom(Math.imul(seed, 0x27d4eb2f) ^ 0x3c),
  );
  const plan = planTrack(random, chapters, goal, mix);
  const { table, last } = sampleTables(plan, chapters, mix.width);
  const { length } = plan;

  // Reading the tables: cubic B-splines, smooth in slope and in curvature.
  // `find` leaves the row and the four weights here, so that nothing is allocated.
  let row = 0;
  let w0 = 0;
  let w1 = 0;
  let w2 = 0;
  let w3 = 0;
  const find = (d: number) => {
    const at = clamp((d + BEFORE) / STEP, 1, last);
    const i = Math.floor(at);
    const t = at - i;
    const s = 1 - t;
    w0 = (s * s * s) / 6;
    w3 = (t * t * t) / 6;
    w1 = 2 / 3 - t * t * (1 - t / 2);
    w2 = 1 - w0 - w1 - w3;
    row = (i - 1) * COLUMNS;
  };
  const read = (column: number) => {
    const k = row + column;
    return table[k] * w0 + table[k + COLUMNS] * w1 + table[k + 2 * COLUMNS] * w2 + table[k + 3 * COLUMNS] * w3;
  };
  const centerX = (d: number) => {
    find(d);
    return read(CENTER);
  };
  const halfWidth = (d: number) => {
    find(d);
    return read(WIDTH);
  };
  const baseHeight = (x: number, z: number) => {
    find(-z);
    const u = x - read(CENTER);
    const y = read(HEIGHT) - (read(BANK) * u) / Math.sqrt(1 + (u * u) / 400);
    const out = Math.abs(u) - read(WIDTH);
    if (out <= 0) return y;
    const hillside = wall(out / read(STRETCH));
    const ravine = read(RAVINE);
    return ravine > 0 ? y + hillside * (1 - ravine * (1 - ravineWall(out))) - ravine * ravineDepth(out) : y + hillside;
  };

  const kickers = plan.kickers.map((k) => makeKicker(centerX, k.d, k.u, k.height, k.length, k.halfWidth));
  const kickerHeight = kickerHeights(kickers);
  const height = (x: number, z: number) => baseHeight(x, z) + kickerHeight(x, z);

  const itemBoxes = plan.boxes.flatMap((d) => BOX_ROW.map((u) => ({ x: centerX(d) + u, z: -d })));
  const shape: Shape = { centerX, halfWidth, baseHeight, kickers, length };
  const avalanches = planAvalanches(seed, shape, mix.avalanches, mix.snowballs, (d) => canDodge(d, plan, shape));
  /** Avalanches have swept the hillsides bare, so that the snowballs can be seen, and their paths. */
  const isSwept = (o: Obstacle) => {
    const d = -o.z;
    const u = o.x - centerX(d);
    const beside = Math.abs(u) - halfWidth(d);
    return avalanches.some((zone) => d > zone.from && d < zone.to && beside > 0 && beside < HILLSIDE + 4)
      || isInLane(avalanches, d, u, o.radius + 0.7);
  };
  const ice = planIce(seed, { halfWidth, length, avalanches, boxes: plan.boxes }, mix.ice, (d, u, wide) => canBeIcy(d, u, wide, plan, shape));
  return {
    seed,
    character,
    chapters,
    length,
    sections: plan.sections,
    drops: plan.drops.map((drop) => drop.d),
    kickers,
    obstacles: placeObstacles(seed, plan, chapters, shape, mix)
      .filter((o) => !isSwept(o) && !isByIce(ice, -o.z, o.x - centerX(-o.z), o.radius)),
    itemBoxes,
    avalanches,
    ravines: plan.ravines,
    ice,
    centerX,
    halfWidth,
    height,
    baseHeight,
    normalAt: (x, z, out) => surfaceNormal(height, x, z, out),
  };
}

type Shape = Pick<GeneratedTrack, 'centerX' | 'halfWidth' | 'baseHeight' | 'kickers' | 'length'>;

/** Can a racer about two seconds away see the snow around this point over all crests? */
export function isSeenComing(track: Pick<Track, 'centerX' | 'baseHeight'>, x: number, z: number, away = 75): boolean {
  const from = -z - away;
  const eyeX = track.centerX(from);
  const eye = track.baseHeight(eyeX, -from) + 2.6;
  const top = track.baseHeight(x, z) + 0.7;
  for (let t = 0.1; t < 0.97; t += 0.06) {
    if (track.baseHeight(lerp(eyeX, x, t), lerp(-from, z, t)) > lerp(eye, top, t)) return false;
  }
  return true;
}

/** Is everybody on the snow here, with room to move and a view of the whole width? */
function canDodge(d: number, plan: Plan, shape: Shape): boolean {
  const { centerX, halfWidth, kickers } = shape;
  if (plan.sections.some((s) => (TIGHT.includes(s.kind) || s.kind === 'ridge') && d > s.from - 10 && d < s.to + 10)) return false;
  if (plan.drops.some((drop) => d > drop.d - 25 && d < drop.d + DROP_LANDING)) return false;
  if (plan.rollers.some((r) => d > r.from && d < r.to + 45)) return false;
  const edge = halfWidth(d);
  for (let u = -edge; u <= edge; u += edge / 8) {
    const x = centerX(d) + u;
    if (kickers.some((k) => inFlightPath(k, x, -d))) return false;
  }
  return [-0.8, 0, 0.8].every((share) => isSeenComing(shape, centerX(d) + share * edge, -d));
}

/** Is everybody on the snow here who comes this way, and not about to jump? */
function canBeIcy(d: number, u: number, halfWidth: number, plan: Plan, { centerX, kickers }: Shape): boolean {
  if (plan.sections.some((s) => (s.kind === 'ridge' || s.kind === 'trees') && d > s.from - 25 && d < s.to + 10)) return false;
  if (plan.drops.some((drop) => d > drop.d - 25 && d < drop.d + DROP_LANDING)) return false;
  if (plan.rollers.some((r) => d > r.from && d < r.to + 45)) return false;
  const x = centerX(d) + u;
  // That includes the run-up, where everybody aims for the ramp.
  return !kickers.some((k) => [-1, 0, 1].some((side) => inFlightPath(k, x + side * halfWidth, -d)));
}

function placeObstacles(seed: number, plan: Plan, chapters: readonly Chapter[], shape: Shape, mix: TrackMix): Obstacle[] {
  const { centerX, halfWidth, baseHeight, kickers, length } = shape;
  const ridges = plan.sections.filter((s) => s.kind === 'ridge');
  const obstacles: Obstacle[] = [];
  /** The same, filed by distance, to find neighbours quickly. */
  const filed = new Map<number, Obstacle[]>();
  /** Two that nearly touch are a pocket in which a slow racer gets stuck. */
  const nearlyTouches = (o: Obstacle, room: number) => {
    const stretch = Math.floor(o.z / 20);
    for (let i = stretch - 1; i <= stretch + 1; i++) {
      for (const other of filed.get(i) ?? []) {
        if (Math.hypot(other.x - o.x, other.z - o.z) < other.radius + o.radius + room) return true;
      }
    }
    return false;
  };
  /** Puts an obstacle down if that is fair to racers. On the piste the rules are stricter. */
  const add = (kind: Obstacle['kind'], d: number, u: number, scale: number, turn: number, room = WAY_THROUGH) => {
    const x = centerX(d) + u;
    if (kickers.some((k) => inFlightPath(k, x, -d))) return;
    if (Math.abs(u) < halfWidth(d) + 3 && ridges.some((s) => d > s.from - 35 && d < s.to)) return;
    if (Math.abs(u) < halfWidth(d) + RAVINE_WIDTH + 2 && plan.ravines.some((r) => d > r.from - 4 && d < r.to + 4)) return;
    if (Math.abs(u) < halfWidth(d) + 2) {
      if (plan.drops.some((drop) => d > drop.d - 25 && d < drop.d + DROP_LANDING)) return;
      if (plan.rollers.some((r) => d > r.from && d < r.to + 45)) return;
      if (plan.boxes.some((box) => Math.abs(d - box) < 25)) return;
      if (!isSeenComing(shape, x, -d)) return;
    }
    const added = makeObstacle(kind, x, baseHeight(x, -d), -d, scale, turn);
    if (nearlyTouches(added, room)) return;
    obstacles.push(added);
    const list = filed.get(Math.floor(added.z / 20));
    if (list) list.push(added);
    else filed.set(Math.floor(added.z / 20), [added]);
  };

  // On the course: trees with a gap to aim for, then rocks along the edges.
  const course = makeRandom(Math.imul(seed, 0x85ebca6b) ^ 0x0b);
  for (const { d, gap } of plan.rows) {
    for (let u = -15; u <= 15; u += 5) {
      const [spotD, spotU, scale, turn] = [d + (course() - 0.5) * 5, u + (course() - 0.5) * 3, 0.85 + course() * 0.45, course() * 6.3];
      if (Math.abs(spotU - gap) > 5 && course() < 0.85) add('tree', spotD, spotU, scale, turn);
    }
  }
  const bare = plan.sections.filter((s) => TIGHT.includes(s.kind));
  for (let d = 210; d < length - 60; d += 48) {
    const at = d + course() * 20;
    const u = (course() < 0.5 ? -1 : 1) * (halfWidth(at) - 3.5 + course() * 4);
    const [scale, turn] = [0.7 + course() * 0.7, course() * 6.3];
    if (bare.some((s) => at > s.from - 25 && at < s.to + 25)) continue;
    add('rock', at, u, scale, turn);
  }

  // Spread over the piste, if asked for. Many places are taken, such as landings, so try until there are enough.
  const spread = makeRandom(Math.imul(seed, 0x165667b1) ^ 0x2d);
  const wanted = Math.round(((mix.trees + mix.rocks) * length) / 1000);
  const before = obstacles.length;
  let trees = 0;
  for (let i = 0; i < wanted * 25 && obstacles.length < before + wanted; i++) {
    const kind = trees * (mix.trees + mix.rocks) < (obstacles.length - before + 0.5) * mix.trees ? 'tree' : 'rock';
    const count = obstacles.length;
    const [along, across, scale, turn] = [spread(), spread(), spread(), spread()];
    const d = lerp(150, length - 60, along);
    if (bare.some((s) => d > s.from - 10 && d < s.to + 10)) continue;
    add(kind, d, (across * 2 - 1) * (halfWidth(d) - 1), 0.75 + scale * 0.5, turn * 6.3, WAY_BETWEEN);
    if (kind === 'tree') trees += obstacles.length - count;
  }

  // Beside the course: the forest. Thicker where the piste is tight.
  const scenery = makeRandom(Math.imul(seed, 0xc2b2ae35) ^ 0x07);
  for (let from = -RUN_UP; from < length + RUN_OUT; from += 5) {
    const tight = bare.some((s) => from > s.from && from < s.to);
    const style = STYLES[chapters[chapterAt(chapters, from)].character];
    for (const side of [-1, 1]) {
      const [chance, along, across, scale, turn] = [scenery(), scenery(), scenery(), scenery(), scenery()];
      if (chance > (tight ? 0.45 : style.trees) * mix.forest) continue;
      const d = from + along * 5;
      const margin = tight ? 3 : style.margin;
      const u = side * (halfWidth(d) + margin + (59 - halfWidth(d) - margin) * across ** (tight ? 1.4 : 0.85));
      add('tree', d, u, 0.8 + scale * 0.9, turn * 6.3);
    }
  }
  return obstacles;
}

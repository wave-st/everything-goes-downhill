import type { TrackLength } from '../contracts';

/** How much of everything a generated track gets. The standard values add and remove nothing. */
export interface TrackMix {
  /** Times the usual amount. */
  jumps: number;
  bumps: number;
  turns: number;
  tight: number;
  forest: number;
  width: number;
  quiet: number;
  /** Per kilometre, spread over the whole piste, on top of the usual ones. */
  trees: number;
  rocks: number;
  /** Zones with rolling snowballs: 1 for one about every 1300 m. */
  avalanches: number;
  /** Times the usual number of snowballs in every zone. */
  snowballs: number;
  /** Narrow paths between two ravines: 1 for one about every 1700 m. */
  ravines: number;
  /** The Twisty Mountain Special, 0 or 1: sharp turns all the time, and long ones that go far across. */
  twisty: number;
  /** Patches of ice: 1 for one about every 500 m. */
  ice: number;
}

type Range = readonly [min: number, max: number, step: number, standard: number];

export const MIX_RANGES: Readonly<Record<keyof TrackMix, Range>> = {
  trees: [0, 60, 2, 0],
  rocks: [0, 60, 2, 0],
  jumps: [0, 3, 0.25, 1],
  bumps: [0, 4, 0.25, 1],
  turns: [0.25, 4, 0.25, 1],
  tight: [0, 4, 0.25, 1],
  quiet: [0, 1, 0.1, 1],
  width: [0.6, 2, 0.05, 1],
  forest: [0, 1.6, 0.1, 1],
  avalanches: [0, 3, 0.5, 0],
  snowballs: [0.5, 2, 0.25, 1],
  ravines: [0, 3, 0.5, 0],
  twisty: [0, 1, 1, 0],
  ice: [0, 3, 0.5, 0],
};
export const MIX_KEYS = Object.keys(MIX_RANGES) as (keyof TrackMix)[];

export const standardMix = () => Object.fromEntries(MIX_KEYS.map((key) => [key, MIX_RANGES[key][3]])) as unknown as TrackMix;

/** What the game itself uses for each kind of race. */
const MODE_MIX: Readonly<Record<TrackLength, Partial<TrackMix>>> = {
  quick: { trees: 6, rocks: 4, quiet: 0.3, avalanches: 1, ravines: 1 },
  normal: { trees: 6, rocks: 4, quiet: 0.3, avalanches: 1, ravines: 1 },
  hard: { trees: 20, rocks: 12, quiet: 0, tight: 1.5, jumps: 1.25, avalanches: 1.5, snowballs: 1.5, ravines: 1.5 },
};
export const MODES = Object.keys(MODE_MIX) as TrackLength[];
export const isMode = (value: unknown): value is TrackLength => MODES.some((mode) => mode === value);

/** Only on a wild mountain. */
const WILD_ICE: Readonly<Record<TrackLength, number>> = { quick: 1, normal: 1, hard: 1.5 };

/** Items need all of the quiet stretches: that is where their boxes are. */
export function modeMix(
  mode: TrackLength, hasAvalanches = true, hasItems = false, hasRavines = true, isTwisty = false, isWild = false,
): TrackMix {
  const mix = { ...standardMix(), ...MODE_MIX[mode] };
  if (!hasAvalanches) mix.avalanches = 0;
  if (hasItems) mix.quiet = 1;
  if (!hasRavines) mix.ravines = 0;
  if (isTwisty) mix.twisty = 1;
  if (isWild) mix.ice = WILD_ICE[mode];
  return mix;
}

/** `jumps:2,trees:20`: only what differs from the standard. */
export const writeMix = (mix: TrackMix) =>
  MIX_KEYS.filter((key) => mix[key] !== MIX_RANGES[key][3]).map((key) => `${key}:${mix[key]}`).join(',');

/** Reads what `writeMix` wrote. Unknown names and nonsense are ignored, numbers are kept in range. */
export function readMix(text: string): TrackMix {
  const mix = standardMix();
  for (const part of text.split(',')) {
    const [name, value] = part.split(':');
    const key = MIX_KEYS.find((k) => k === name);
    if (!key || !value || !Number.isFinite(Number(value))) continue;
    const [min, max] = MIX_RANGES[key];
    mix[key] = Math.min(max, Math.max(min, Number(value)));
  }
  return mix;
}

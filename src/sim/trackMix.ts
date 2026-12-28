/** How much of everything a generated track gets. The standard values give the normal tracks. */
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
  /** Zones with rolling snowballs: 1 for one about every 1800 m. */
  avalanches: number;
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
};
export const MIX_KEYS = Object.keys(MIX_RANGES) as (keyof TrackMix)[];

export const standardMix = () => Object.fromEntries(MIX_KEYS.map((key) => [key, MIX_RANGES[key][3]])) as unknown as TrackMix;

/** The normal tracks, with avalanches. */
export const avalancheMix = (): TrackMix => ({ ...standardMix(), avalanches: 1 });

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

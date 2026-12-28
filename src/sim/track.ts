import type { Track } from '../contracts';
import { firstSlope } from './firstSlope';
import { generateTrack } from './trackGenerator';

/** The hand-made first slope, which tests and recordings rely on. */
export const FIRST_SLOPE_SEED = 1;

/** The one place that turns a seed into a track. */
export const createTrack = (seed: number): Track =>
  seed === FIRST_SLOPE_SEED ? firstSlope(seed) : generateTrack(seed);

import type { Track, TrackLength } from '../contracts';
import { firstSlope } from './firstSlope';
import { generateTrack } from './trackGenerator';
import type { TrackMix } from './trackMix';

/** The hand-made first slope, which tests and recordings rely on. */
export const FIRST_SLOPE_SEED = 1;

/** The one place that turns a seed into a track. Without a length it takes about 90 seconds. */
export const createTrack = (seed: number, length?: TrackLength, mix?: TrackMix): Track =>
  seed === FIRST_SLOPE_SEED && !length && !mix ? firstSlope(seed) : generateTrack(seed, length, mix);

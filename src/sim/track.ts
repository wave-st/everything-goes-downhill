import type { Track } from '../contracts';
import { firstSlope } from './firstSlope';

/** The one place that turns a seed into a track. */
export const createTrack = (seed: number): Track => firstSlope(seed);

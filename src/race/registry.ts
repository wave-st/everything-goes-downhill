import type { Driver, RaceSystem, RaceViewPart, RawInput } from '../contracts';
import { BoostEffects } from '../render/boostEffects';
import { RagdollView } from '../render/ragdollView';
import type { Stage } from '../render/raceView';
import { Crashes } from '../sim/ragdoll';
import { Tricks } from '../sim/tricks';

/**
 * Where features plug in: one import and one line each.
 *
 * Systems are classes; every race makes new ones and ticks them in this order.
 * View parts are made once per track and start again with every race.
 */
export const systems: (new () => RaceSystem)[] = [
  Crashes,
  Tricks,
];

export const viewParts: ((stage: Stage) => RaceViewPart)[] = [
  (stage) => new RagdollView(stage),
  (stage) => new BoostEffects(stage),
];

const NOTHING: Readonly<RawInput> = { left: false, right: false, cancel: false };
/** Called once per bot per race. This placeholder just lets the skis run. */
export const makeBot = (): Driver => () => NOTHING;

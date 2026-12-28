import type { RaceSystem, RaceViewPart } from '../contracts';
import type { Stage } from '../render/raceView';

/**
 * Where features plug in: one import and one line each.
 *
 * Systems are classes; every race makes new ones and ticks them in this order.
 * View parts are made once per track and start again with every race.
 */
export const systems: (new () => RaceSystem)[] = [];

export const viewParts: ((stage: Stage) => RaceViewPart)[] = [];

/** Called once per bot per race. */
export { makeBot } from '../sim/bots';

import type { RaceSystem, RaceViewPart } from '../contracts';
import { AvalancheView } from '../render/avalancheView';
import { BoostEffects } from '../render/boostEffects';
import { ItemView } from '../render/itemView';
import { MissileView } from '../render/missileView';
import { NameTags } from '../render/nameTags';
import { NightView } from '../render/nightView';
import { RagdollView } from '../render/ragdollView';
import { RavineView } from '../render/ravineView';
import type { Stage } from '../render/raceView';
import { Avalanches } from '../sim/avalanche';
import { Items } from '../sim/items';
import { Ravines } from '../sim/ravine';
import { Crashes } from '../sim/ragdoll';
import { Tricks } from '../sim/tricks';

/**
 * Where features plug in: one import and one line each.
 *
 * Systems are classes; every race makes new ones and ticks them in this order.
 * View parts are made once per track and start again with every race.
 */
export const systems: (new () => RaceSystem)[] = [
  Avalanches,
  Items,
  Ravines,
  Crashes,
  Tricks,
];

export const viewParts: ((stage: Stage) => RaceViewPart)[] = [
  (stage) => new RagdollView(stage),
  (stage) => new BoostEffects(stage),
  (stage) => new AvalancheView(stage),
  (stage) => new ItemView(stage),
  (stage) => new MissileView(stage),
  (stage) => new RavineView(stage),
  (stage) => new NightView(stage),
  (stage) => new NameTags(stage),
];

/** Called once per bot per race. */
export { makeBot } from '../sim/bots';

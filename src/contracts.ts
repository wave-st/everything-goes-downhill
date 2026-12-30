import type { RawInput } from './sim/controls';
import type { Obstacle } from './sim/obstacles';
import type { Landing, SkierPose } from './sim/skier';
import type { Kicker, Vec3 } from './sim/terrain';

/**
 * The types that features share. Explained in docs/PLAN.md, section 3, and frozen:
 * change them only in a small commit of its own, and update the plan with it.
 */
export type { Kicker, Landing, Obstacle, RawInput, SkierPose, Vec3 };

export type RacerId = number; // 0..11, a slot in the race
export type RiderKind = 'ski' | 'board';
export type ItemId = 'rocket' | 'snowball' | 'banana' | 'spring' | 'megaball' | 'goat' | 'shield' | 'missile' | 'boost';
export type CrashCause = 'landing' | 'obstacle' | 'racer' | 'avalanche' | 'ravine' | ItemId;

/** Where a racer is and what state they are in, as every system sees it. */
export interface RacerView {
  readonly id: RacerId;
  readonly name: string;
  readonly kind: RiderKind;
  readonly hat: string; // cosmetic id, 'none' by default
  readonly control: 'local' | 'bot' | 'remote';
  readonly pose: Readonly<SkierPose>; // in RaceViewPart.frame: smoothed between two ticks
  readonly vel: Readonly<Vec3>;
  readonly grounded: boolean;
  readonly distance: number; // metres down the course
  readonly crashed: boolean;
  readonly protectedFor: number; // seconds left
  readonly shieldFor: number; // seconds left; stops bananas, item snowballs and missiles
  readonly boostFor: number; // seconds left
  readonly boostMeter: number; // 0..1
  readonly item: ItemId | null;
  readonly finishTime: number | null;
}

/** Requests to change a racer. Only the browser that owns the racer obeys them. */
export interface RacerActions {
  /** Velocity change in m/s. On the snow, dx and dz follow the slope and dy > 1 lifts off. */
  push(id: RacerId, dx: number, dy: number, dz: number): void;
  /** `by` is whoever caused it, such as with an item. Ignored while crashed or protected. The race puts the racer back on the track. */
  crash(id: RacerId, cause: CrashCause, by?: RacerId): void;
  /** Moves a crashed racer, for the ragdoll. Ignored at any other time. */
  place(id: RacerId, pose: Readonly<SkierPose>, vel: Readonly<Vec3>): void;
  boost(id: RacerId, seconds: number): void;
  setBoostMeter(id: RacerId, amount: number): void; // 0..1
  giveItem(id: RacerId, item: ItemId | null): void;
  shield(id: RacerId, seconds: number): void;
}

/** One path across the piste, down which snowballs roll. See src/sim/avalanche.ts. */
export interface AvalancheLane {
  readonly d: number; // distance down the course where the balls set off
  readonly side: number; // they come from the left (-1) or the right (1)
  readonly start: number; // offset from the middle where they set off
  readonly across: number; // metres they roll
  readonly radius: number;
  readonly speed: number;
  readonly lasts: number; // seconds one ball rolls
  readonly period: number; // seconds from one ball to the next
  readonly balls: number; // rolling at the same time, at most
  readonly phase: number;
}
export interface AvalancheZone {
  readonly from: number; // distance down the course
  readonly to: number;
  readonly lanes: readonly AvalancheLane[];
}

/** Where the course is a narrow path with a ravine on both sides. See src/sim/ravine.ts. */
export interface RavineZone {
  readonly from: number; // distance down the course
  readonly to: number;
}

/** An oval of ice on the piste, which follows the bends of the course. See src/sim/ice.ts. */
export interface IcePatch {
  readonly d: number; // distance down the course to its middle
  readonly u: number; // offset of its middle from the middle of the course
  readonly halfLength: number;
  readonly halfWidth: number;
}

/** A track is a pure function of its seed and `TrackLength`. */
export interface Track {
  readonly seed: number;
  readonly length: number; // finish line distance
  readonly obstacles: readonly Obstacle[];
  readonly kickers: readonly Kicker[];
  readonly itemBoxes: readonly { x: number; z: number }[];
  readonly avalanches: readonly AvalancheZone[];
  readonly ravines: readonly RavineZone[];
  readonly ice: readonly IcePatch[]; // in the order in which they come
  centerX(distance: number): number;
  halfWidth(distance: number): number;
  height(x: number, z: number): number;
  /** Height without the kickers, which have a finer mesh of their own. */
  baseHeight(x: number, z: number): number;
  normalAt(x: number, z: number, out: Vec3): Vec3;
}

/** Things that happened. Sound, HUD, effects and unlocks listen to these. */
export type GameEvent =
  | { type: 'jump' | 'boost' | 'respawn'; racer: RacerId }
  | { type: 'land'; racer: RacerId; quality: Landing; airtime: number; impact: number }
  | { type: 'bump'; racer: RacerId; impact: number } // touched a tree or rock; m/s into it
  | { type: 'trick'; racer: RacerId; spins: number; flips: number; points: number }
  | { type: 'style'; racer: RacerId; points: number } // points banked by one landing, after landing quality
  | { type: 'nearMiss'; racer: RacerId }
  | { type: 'crash'; racer: RacerId; cause: CrashCause; by?: RacerId } // by: whose item it was
  | { type: 'itemPickup' | 'itemUse'; racer: RacerId; item: ItemId }
  | { type: 'banana'; racer: RacerId; id: number; x: number; z: number } // dropped by the racer
  | { type: 'snowball'; racer: RacerId; id: number; distance: number; side: number; time: number } // where and when it set off
  | { type: 'missile'; racer: RacerId; id: number; target: RacerId | null; distance: number; side: number } // launched from there; null: nobody was ahead
  | { type: 'blast'; racer: RacerId; owner: RacerId; id: number; x: number; z: number } // the owner's missile went off; its target tells, or the owner if it has none
  | { type: 'itemGone'; racer: RacerId; owner: RacerId; item: ItemId; id: number } // the racer destroyed the owner's item
  | { type: 'countdown'; left: number } // 3, 2, 1, then 0 for go
  | { type: 'finish'; racer: RacerId; place: number; time: number };

export interface EventBus {
  emit(event: GameEvent): void;
  on(listener: (event: GameEvent) => void): () => void; // returns "stop listening"
}

export interface RaceContext {
  readonly track: Track;
  readonly racers: readonly RacerView[];
  readonly localId: RacerId;
  readonly time: number; // seconds since go; negative in countdown
  readonly items: readonly ItemId[]; // what boxes may give; empty in a race without items
  readonly actions: RacerActions;
  readonly events: EventBus;
  /** The race's own instance of a system, so that views and sync can read its state. */
  system<T extends RaceSystem>(type: new () => T): T | null;
}

/** Gameplay that runs every tick: tricks, collisions, items. A new one is made for every race. */
export interface RaceSystem {
  start(ctx: RaceContext): void;
  tick(ctx: RaceContext, dt: number): void;
}

/** Drawing or sound that runs every frame. A restart calls `start` again with a new context. */
export interface RaceViewPart {
  start(ctx: RaceContext): void;
  frame(ctx: RaceContext, dt: number): void;
  dispose(): void;
}

/** Supplies input for a racer: fingers, a bot, or nothing. Also asked during the countdown. */
export type Driver = (ctx: RaceContext, id: RacerId, dt: number) => Readonly<RawInput>;

/** How long it takes to come down: 2 minutes, 4, or 3 with a lot in the way. */
export type TrackLength = 'quick' | 'normal' | 'hard';

/** What players choose for a race. */
export interface RaceOptions {
  length?: TrackLength; // without one: about 90 seconds
  elastic?: boolean; // pushes those behind and holds the leader back
  avalanches?: boolean; // snowballs roll across parts of the track
  items?: readonly ItemId[]; // what boxes give; without any there are no boxes
  ravines?: boolean; // parts of the track are a narrow path between ravines
  twisty?: boolean; // the Twisty Mountain Special: many more sharp turns
  wild?: boolean; // "wild mountain": ice patches, and some mountains are at night
}

/** What the menu hands over to start a race. */
export interface RaceSetup extends RaceOptions {
  seed: number;
  localId: RacerId;
  racers: { name: string; kind: RiderKind; hat: string; control: RacerView['control'] }[];
}

export interface RaceResult {
  seed: number;
  order: { id: RacerId; name: string; time: number | null; style: number }[]; // null: did not finish
}

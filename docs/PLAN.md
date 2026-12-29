# Everything Goes Downhill: plan and spec

What we are building and the rules that keep separate pieces of work compatible.
Progress is tracked in [TODO.md](TODO.md).

## 1. The game

A lightweight 3D downhill race for skiers and snowboarders, played in Chrome on
Android. Six racers, runs of about 90 seconds, a silly low-poly mountain.
Going fast is easy; staying upright is not. Crashes are funny and cost more
than 4 seconds.

**Core loop:** jump → tricks → clean landing → boost → more speed → bigger jumps.

**Modes**
- Single player against bots, a daily track, and your own ghost.
- Realtime multiplayer for 2 to 6 people in private rooms joined by link or QR
  code. Bots fill empty places. No game server.

**Not in the first version:** accounts, global leaderboards, matchmaking with
strangers, voice chat, tilt steering, ads, payments.

### Controls

| Input | On the ground | In the air |
|---|---|---|
| Hold left or right half of the screen | Carve | Spin |
| Hold both halves | Tuck; release to jump | Flip |
| Item button | Use item | Use item |

Desktop: arrows or A/D, Down or Space for both sides, E for item, R to restart.
Portrait and landscape both work.

### Rules and starting values

These are first guesses to tune by playing, not fixed requirements.

**Tricks and boost**
- Each full 360° of spin or flip scores 100. A second trick type in the same
  jump multiplies that jump by 1.5.
- A clean landing banks the score, a sketchy one banks half, a bad one banks none.
- Banked points become a boost at once, longer for more points: 1.5 s per 100
  points, at least 0.8 s. A boost gives about 70% more acceleration and a higher
  top speed. Another trick while boosting adds to it, up to 6 s.
- The boost meter shows how much boost is left.
- Later, perhaps: a reward for passing a tree or rock closely without touching it.

**Beside the track**
- Deep snow: 15% slower, within half a second and until back on the track.
  Nothing changes in the air.

**Crashes**
- Bad landings, hard obstacle hits and item hits turn the racer into a ragdoll.
- After a tumble of 3.4 s and 1 s of lying still, back in control at starting speed, on the track, with 1.5 s of protection.

**Racer types**
- Skier: about 4% higher top speed.
- Snowboarder: about 15% faster turning and spinning.

**Items.** Hold one at a time. Racers further behind get stronger ones. In the game so far:
`snowball`, `banana`, `shield`, `missile` and `boost`, each with a switch of its own.

| Id | Effect | Mostly given to |
|---|---|---|
| `rocket` | 2 s of strong thrust with weak steering | back |
| `snowball` | Rolls ahead down the piste without steering at anybody, grows, and knocks over everyone in its way | back |
| `banana` | Dropped behind; touching it causes a crash, except for its owner | front |
| `shield` | 5 s in which bananas, item snowballs and missiles do nothing to you; nothing else does | front |
| `missile` | Chases whoever is first and explodes there. It hardly steers in the last second, so a sudden turn or a big jump gets away. The explosion knocks over everybody within 4 m, except for its owner | back |
| `boost` | One boost of 3 s, as from a trick; adds to one that is running, up to 6 s | back |
| `spring` | Instant huge jump | anyone |
| `megaball` | 4 s rolling inside a giant snowball that flattens others | back |
| `goat` | A goat charges down the course, knocking racers over | back |

## 2. Technical choices

| Part | Choice |
|---|---|
| Language and build | TypeScript (strict), Vite, multi-page static build |
| 3D | Three.js |
| Physics | Our own arcade simulation; no physics engine |
| Ragdoll | Small Verlet point-and-stick simulation |
| Multiplayer | WebRTC through Trystero; public relays only make introductions |
| Art and sound | Made in code; no downloaded assets |
| Hosting | GitHub Pages at https://wave-st.github.io/everything-goes-downhill/, deployed from `main` |

**Budgets**
- First load under 1 MB in total, and under about 250 KB gzipped for the game
  without multiplayer. Multiplayer code loads only when someone opens it.
- 60 fps on a mid-range Android phone; never below 30 after quality reduction.
- With six racers: at most 100 draw calls and 150,000 triangles.
- No allocation in per-tick or per-frame code. No real-time shadow maps.

## 3. Architecture

```
src/sim/      Rules and physics. No DOM, no Three.js, runs in Node.
src/render/   Draws what the sim says. Never changes it.
src/race/     Race flow: countdown, placings, results.
src/net/      Connection, rooms, sync. Loaded on demand.
src/ui/       Screens and HUD.
src/audio/    Sound and vibration.
src/save/     Local storage: records, ghosts, unlocks.
src/contracts.ts  Types shared by all of them.
src/main.ts   Wires them together. Holds no game rules.
tests/        Headless tests.
```

**Rules**
- The sim runs at a fixed 120 Hz (`TICK`) and is independent of the frame rate.
- Coordinates: downhill is `-z`, up is `+y`, units are metres. A yaw of 0 faces
  downhill and positive turns right.
- Random numbers in the sim and track come only from `makeRandom(seed)`.
  `Math.random()` is allowed only for visuals and for creating room codes.
- Tunable numbers for skiing live in `src/tuning.ts`; a new feature keeps its
  own constants at the top of its own file.

### Shared contracts

These types live in `src/contracts.ts`. Features depend on this file, not on one
another. **It is frozen.** If a task needs a change, make it a separate small
commit, update the copy below and say so in the task's notes.

It also passes on `RawInput`, `SkierPose`, `Landing`, `Vec3`, `Obstacle` and
`Kicker` from `src/sim`.

```ts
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
  /** Ignored while crashed or protected. The race puts the racer back on the track. */
  crash(id: RacerId, cause: CrashCause): void;
  /** Moves a crashed racer, for the ragdoll. Ignored at any other time. */
  place(id: RacerId, pose: Readonly<SkierPose>, vel: Readonly<Vec3>): void;
  boost(id: RacerId, seconds: number): void;
  setBoostMeter(id: RacerId, amount: number): void; // 0..1
  giveItem(id: RacerId, item: ItemId | null): void;
  shield(id: RacerId, seconds: number): void;
}

/** Where the course is a narrow path with a ravine on both sides. See src/sim/ravine.ts. */
export interface RavineZone {
  readonly from: number; // distance down the course
  readonly to: number;
}

/** A track is a pure function of its seed and `TrackLength`. */
export interface Track {
  readonly seed: number;
  readonly length: number; // finish line distance
  readonly obstacles: readonly Obstacle[];
  readonly kickers: readonly Kicker[];
  readonly itemBoxes: readonly { x: number; z: number }[];
  readonly ravines: readonly RavineZone[];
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
  | { type: 'crash'; racer: RacerId; cause: CrashCause }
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

/** What the menu hands over to start a race. */
export interface RaceSetup {
  seed: number;
  length?: TrackLength; // without one: about 90 seconds
  items?: readonly ItemId[]; // what boxes give; without any there are no boxes
  ravines?: boolean; // parts of the track are a narrow path between ravines
  twisty?: boolean; // the Twisty Mountain Special: many more sharp turns
  localId: RacerId;
  racers: { name: string; kind: RiderKind; hat: string; control: RacerView['control'] }[];
}

export interface RaceResult {
  seed: number;
  order: { id: RacerId; name: string; time: number | null; style: number }[]; // null: did not finish
}
```

`src/race/registry.ts` holds the lists of systems and view parts, and the driver
for bots. Adding a feature means one import and one line there. That is meant to
be the only shared file most tasks touch.

**How a race runs**
- `Race` (`src/race/race.ts`) has no drawing and runs in Node. A restart makes a
  new one, with new systems and a new event bus, so nothing needs a reset.
- `RaceView` (`src/render/raceView.ts`) draws it. A restart reuses it and calls
  `start` on every view part again; a new track or number of racers makes a new
  one. View parts get a `Stage`: the scene, camera and characters.
- Each tick: every racer in order (driver, use item, physics), then every system
  in list order. During the countdown drivers and systems run, but nobody moves.
- **Using an item:** `RawInput.item` is true for one tick per press. The race takes
  the item away and emits `itemUse`; the item system acts on that event. For a
  remote racer the network code emits the same event, so items work the same way.
- **Who emits:** the skier sims emit `jump`, `land` and `bump`; the race emits
  `crash`, `respawn`, `boost`, `itemPickup`, `itemUse` and `finish`; systems emit
  the rest. All of this is only for racers this browser owns. The network code
  emits for remote racers, and moves them with `race.setRemote`.
- **Leaving the track:** the race puts the racer back. Riding alone is the
  exception: there `main.ts` restarts the run.
- `createTrack(seed, length?)` in `src/sim/track.ts` is the one place that picks a track.

### Multiplayer design

- **Joining:** a room code in the link. Public relays introduce the browsers,
  then data goes directly between them. Each player connects to every other.
- **Ownership:** each browser simulates only its own racer, so controls never
  lag. The host also simulates the bots.
- **Host:** whoever created the room. The host decides the seed, slots and start
  time. Each browser decides which boxes its own racer takes, and each browser works out the results from the
  finish messages. If the host leaves, the room closes; takeover comes later.
- **Positions:** sent 15 times a second on an unordered channel that drops lost
  packets. Others are drawn about 120 ms in the past and smoothed.
- **Events** (item use, crashes, finishes): sent reliably, each with an id so a
  repeat is ignored.
- **Being hit:** the browser that owns the victim decides, and tells the others when that
  uses up a banana or a snowball. Where a missile goes off is up to the browser that owns
  its target; everybody else sees it there together with that racer.
- **Same track:** only the seed and the track length are sent. Tiny height differences between
  browsers do no harm, because positions come from each racer's owner.
- **Untrusted data:** other browsers can send anything. Check type, length and
  range of every message, and show names as text, never as HTML.

**Known limits:** introductions depend on public relays. Some mobile networks
block direct connections; a TURN relay would fix most of those later. Cheating
can't really be prevented.

## 4. Order of work

1. **Feel prototype and two-phone connection test.** Playtest on real phones.
2. **F1, the shared foundation.** The only step that blocks everything else.
3. **Feature tasks,** mostly in parallel.
4. **Integration, balance and release checks.**

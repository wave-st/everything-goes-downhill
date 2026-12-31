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
- Realtime multiplayer for up to 12 people in private rooms joined by link or QR
  code, without bots. No game server.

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

**Wild mountain** (a switch, off at first)
- Ice patches: a little extra pull, no friction, 20% of the usual grip and half the turning.
  There is always at least 6 m of snow beside them. Nothing changes in the air.
- One mountain in three is at night, chosen by the seed. Night only changes the looks.

**Crashes**
- Bad landings, hard obstacle hits and item hits turn the racer into a ragdoll.
- After a tumble of 2.5 s and 0.5 s of lying still, back in control at starting speed, on the track, with 1.5 s of protection.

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

All shared types live in [`src/contracts.ts`](../src/contracts.ts): racers, tracks, events,
systems, view parts and race setups. Read it before building a feature. Features depend
on that file, not on one another. **It is frozen.** If a task needs a change, make it a
separate small commit and say so in the task's notes.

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
  lag. Rooms have no bots.
- **Host:** whoever created the room, in one browser tab at a time. The host decides the seed, slots and start
  time. Each browser decides which boxes its own racer takes, and each browser works out the results from the
  finish messages. If the host leaves, the room closes; takeover comes later.
- **Positions:** sent 15 times a second on an unordered channel that drops lost
  packets. Others are drawn about 120 ms in the past and smoothed.
- **Events** (item use, crashes, finishes): sent reliably, each with an id so a
  repeat is ignored.
- **Being hit:** the browser that owns the victim decides, and tells the others when that
  uses up a banana or a snowball. Where a missile goes off is up to the browser that owns
  its target; everybody else sees it there together with that racer.
- **Same track:** only the seed and the chosen options are sent. Tiny height differences between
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

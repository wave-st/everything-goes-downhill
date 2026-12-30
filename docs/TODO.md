# To-do list

Read [PLAN.md](PLAN.md) first: it holds the rules, starting values and shared
contracts these tasks refer to.

## Progress

Status: `todo`, `doing`, `review`, `done`, `blocked`

| Task | Status | Needs | Owner / branch |
|---|---|---|---|
| S1 Feel prototype and connection test | done | – | `claude/inspiring-turing-085ojm` |
| S2 Playtest on real phones | todo | S1 published | a person |
| F1 Shared foundation | done | S1 merged | `claude/inspiring-turing-085ojm` |
| V1 Art pass: models, textures, light | done | S1 merged | merged |
| A1 Tricks and boost | review | F1 | merged |
| A2 Crashes and ragdolls | review | F1 | merged |
| A3 Racers bumping into each other | todo | F1 | |
| A4 Track generator | review | F1 | merged |
| A4b Track lengths | review | A4 | merged |
| A4c Ravines | review | A4 | `claude/funny-goldberg-6hrijw` |
| A4d Wild mountain: ice and night | review | A4 | `claude/amazing-goldberg-gbiqv8` |
| A5 Bots | review | F1 | merged |
| A6 Items | doing: five of the items are live | F1 | `claude/blissful-darwin-2is86e` |
| A7 Race flow and results | doing | F1 | first small version in M1 |
| A8 Yeti | todo | A4d | |
| B1 Menus and HUD | doing | F1 | first small version in M1 |
| B2 Skiers, snowboarders and hats | todo | F1 | |
| B3 Sound and vibration | todo | F1 | |
| B4 Records, ghosts, daily track, unlocks | todo | F1 | |
| C1 Multiplayer rooms | doing | F1 | first small version in M1 |
| C2 Multiplayer race sync | doing | F1 | first small version in M1 |
| D1 Automatic quality and speed | todo | F1 | |
| D2 Install and play offline | todo | S1 merged | |
| M1 Multiplayer prototype | review | F1 | merged; needs a test on real phones |
| Z1 Integration and balance | todo | all above | |
| Z2 Ponytail review | review | owner's go-ahead | `claude/admiring-ritchie-a09xrb` |

## How to work on a task

1. Pick a `todo` task whose needs are `done`. Set it to `doing` with your branch
   name. Change only your own row, so that parallel edits merge cleanly.
2. Use one branch per task, started from the latest `main`.
3. Stay in the files the task owns. Outside them, add only your line in
   `src/race/registry.ts`. If something else has to change, record it under
   the task's **Notes**.
4. If a feature you would like to use isn't there yet, test against
   `src/contracts.ts` with a small fake. Don't wait for it, and don't build it.
5. Before `review`: `npm test` and `npm run build` pass, there are headless tests
   for the rules, and anything visible has been looked at in Chromium with phone
   emulation in portrait and landscape.
6. Tick the boxes and write **Notes**: what was decided, and what is unverified.
   Never tick something that was not checked.
7. Pushing to `main` publishes the game. Merge only with the owner's approval.

---

## Start here

### S1 Feel prototype and connection test
- [x] One slope and one skier: carving, tuck, jump, spin, flip, chase camera
- [x] `?debug` tuning panel
- [x] Connection test page with room link and QR code
- [x] GitHub Pages workflow, merged and deployed

**Notes:**
- Checked with headless tests and in Chromium with phone emulation, not on a phone.
- The connection test worked between two local browsers through a local relay.
  Public relays, real networks and phone-to-phone are untested: see S2.
- `Connection` in `src/net/connection.ts` handles one friend; C1 extends it to six.
- A tuck held through a take-off stays a tuck. A flip needs a fresh press in the air.

### S2 Playtest on real phones (needs a person)
- [x] The slope is fun with no other features
- [ ] Frame rate on a mid-range Android phone (write down the model)
- [ ] Two phones connect on the same Wi-Fi
- [ ] Two phones connect on Wi-Fi and mobile data
- [x] Preferred `?debug` values recorded here

**Notes:**
- The owner played the published build on a phone and judged the slope fun.
- Chosen values, now the defaults in `src/tuning.ts`: `gravity` 20.32, `drag` 0.00457,
  `carveRate` 2.683, `grip` 2.625. `fallLinePull` was set to 0 and has been removed:
  without steering, the skis go straight. The low-speed rescue (`stallSpeed`) stays.
- Also asked for after playing: a closer camera in landscape (`camLandscapeZoom`) and a
  fullscreen button. Both still need a look on a real phone.
- After the art pass the owner reports 60 fps on their phone (model not recorded) and is
  happy with the look.
- Connecting two devices is untested: the owner has only one phone.

### F1 Shared foundation
Turn the one-skier prototype into a race of 1 to 6 racers that features plug into,
with no new gameplay. Blocks the A, B, C and D1 tasks, so keep it small.

**Owns:** `src/contracts.ts`, `src/race/registry.ts`, `src/race/race.ts`, `src/main.ts`, and changes to existing `src/sim` and `src/render` files

- [x] `src/contracts.ts` as written in the plan, plus a simple `EventBus`
- [x] The current slope becomes a `Track` object passed to the sim, obstacles and
      world renderer, instead of values imported directly
- [x] `Race` takes a `RaceSetup`, steps every local and bot racer with its
      `Driver`, runs the systems, and can be created and disposed repeatedly
- [x] `RacerActions` work: push, a placeholder crash (short stop, then respawn),
      boost and give item. A hook lets remote racers' poses be set from outside
- [x] `SkierSim` emits jump and land events; `main.ts` reacts to those events
- [x] One character drawn per racer, sharing geometry
- [x] An item input (button and E key) that reaches systems as "use item"
- [x] Placeholder driver for bots: hold no input
- [x] Single-skier feel unchanged: existing sim tests still pass
- [x] Test: six racers, same seed and inputs, give the same result twice

**Notes:**
- The feel is unchanged: 130 scripted rides, 1.2 million ticks, match the code from
  before this task bit for bit, also when ridden through `Race`.
- To add a feature, see "How a race runs" in the plan. `?racers=6` adds placeholder
  bots; `?debug` exposes `game.race`, `game.restart()` and `game.startRace(setup)`.
- Changes to the planned contracts, each because a feature could not work without it:
  `RawInput.item`; `Track.baseHeight` for the terrain mesh; a `bump` event, as soft
  hits stay; `RaceContext.system` so that views and sync can read a system's state;
  `RacerActions.place` for the ragdoll and `setBoostMeter` for A1.
- `boost` adds 35% downhill pull. Nothing triggers it yet.
- A7: `Race` takes a `countdown` in seconds. `finish` places count who has crossed
  the line; racers crossing in the same tick are placed by id.
- A2: `crash` emits its event while the racer still has their speed, then stops them.
  After that, `place` moves them until the race respawns them 1 s later.
- B2: rider differences need a small change in `src/sim/skier.ts`. Name tags and
  colours go through `Character`; equal characters share geometry and materials.
- Only the local racer has a shadow, tracks and spray so far.
- Six racers: up to 91 draw calls and 90,000 triangles seen in Chromium with phone
  emulation. A character is 9 of those calls, which leaves little room below 100.
- Not checked on a real phone.

### V1 Art pass: models, textures, light
Make the game look polished and professional, still low-poly and cartoon-like,
and still made entirely in code. Runs alongside F1.

**Owns:** the look of everything in `src/render/`. F1 owns how those files get
their data, so V1 keeps exported names, parameters and terrain imports as they are.

- [x] One written art direction: palette, light, shapes, materials
- [x] Skier model and poses
- [x] Snow, terrain, sky, mountains and atmosphere
- [x] Trees, rocks, kickers, flags and gates
- [x] Snow spray, tracks and speed effects
- [x] HUD style that matches
- [x] Within the plan's budgets, with room for six racers

**Notes:** Art direction is in [ART.md](ART.md). With six racers, at most 56 draw
calls and about 141,000 triangles on the current track, so there is little triangle
room left. Outfits per racer are `OUTFITS` in `skierModel.ts`. Not checked on a real
phone: frame rate, and how well snow, haze and the piste edge read in sunlight.

---

## Gameplay

### A1 Tricks and boost
**Owns:** `src/sim/tricks.ts`, `src/render/boostEffects.ts`, `tests/tricks.test.ts`

- [x] Count spins and flips per jump, allowing slight under-rotation
- [x] Score, combine and bank them by landing quality; emit `trick`
- [ ] Near misses, once per obstacle per run
- [x] Boost at once, longer for more points; the meter shows what is left
- [x] Boost trail and speed effect
- [x] Tests: 0, 1 and 2 rotations, just under a full turn, combo, each landing quality

**Notes:**
- The owner chose a boost in proportion to each trick over filling a meter to 300
  points, and a small version first. Near misses are left out for that reason.
- A turn may be 1.2 rad (69°) short, as anything shorter lands badly anyway. What the
  sim adds to finish a trick upright counts, because the player sees a full turn.
- Points are banked one tick after `land`, so a crash caused by the landing loses them
  in any order of systems. `trick` and `style` are emitted only when points are banked.
- Contract change: the new event `style` has the points of one landing, for the results.
- `Tricks.atStake(id)` tells a `land` or `crash` listener that a trick was lost.
- Boost pulls only on the snow and is rather weak: a single trick (1.5 s) gives about
  8 km/h. Proposal for `BOOST_PULL` in `src/sim/skier.ts`: 0.7, which gives about 17.
- All trails share one draw call and about 500 triangles, and none while nobody boosts.
- B1: the meter is `#boost`, fed from `boostMeter` (a share of the longest boost, 6 s).
- Not checked: touch feel and frame rate on a real phone.

### A2 Crashes and ragdolls
**Owns:** `src/sim/ragdoll.ts`, `src/render/ragdollView.ts`, `tests/ragdoll.test.ts`; replaces F1's placeholder crash

- [x] Verlet body that starts with the racer's pose and speed, slides and tumbles
      on the track, and never goes below the ground or explodes
- [x] Skis or board and hat fly off, and are back on respawn
- [x] Respawn on the track within 1.5 s, facing downhill, with 1.5 s of protection
- [x] The camera follows without spinning
- [x] A crash from a jump looks different from one into a tree
- [x] Tests: top-speed crash, crash on a steep edge, crash while already crashed

**Notes:** Every landing the sim calls `bad` crashes, and so does going into a tree or
rock at 9 m/s or more (`CRASH_BUMP`). Protected and finished racers don't crash that way.
- `Crashes` in `src/sim/ragdoll.ts` decides and tumbles; `RagdollView` moves the bones.
  Debug: `?debug`, then `game.race.actions.crash(0, 'landing')` in the console.
- A crash lasts 4.4 s: 3.4 s of tumbling to a stop and 1 s lying still. The racer gets up beside
  where the body ended, at the speed of the start (11 m/s).
  Sliding over the finish line counts as finishing.
- Remote racers tumble locally as soon as their state says `crashed`, kept close to the
  position that is sent. A `crash` event before that only adds the cause.
- Hat and skis have their own bones, so they fly off without extra draw calls. A
  snowboard (B2) needs its own bone and one more `Gear`.
- Left out: loose poles, snow falling from trees, squash and stretch.
- Not checked on a real phone, nor with a real remote player.

### A3 Racers bumping into each other
**Owns:** `src/sim/collisions.ts`, `tests/collisions.test.ts`

- [ ] Racers push each other apart; a much faster one shoves harder
- [ ] A very hard hit crashes the slower racer; protected racers are never crashed
- [ ] In multiplayer each browser applies only its own racer's half
- [ ] Riders in the air can bounce off heads
- [ ] Tests: side hit, rear hit, exact overlap, protected racer

**Notes:**

### A4 Track generator
**Agent:** [track-builder](../.claude/agents/track-builder.md)

**Owns:** `src/sim/trackGenerator.ts`, `src/render/trackDressing.ts`, `tests/trackGenerator.test.ts`, and the one line in `src/sim/track.ts`

- [x] `generateTrack(seed)` returns a `Track` of about 90 s
- [x] Built from sections: bends, rollers, kickers, narrows and tree fields
- [ ] A shortcut that is riskier but faster
- [x] Easier at the start, wilder towards the end, a wide run-out after the finish
- [x] Item boxes in rows across the track, about every 12 s
- [x] Always beatable: no blocked line, no kicker aimed into trees
- [ ] Banners, fences, start gate and finish arch
- [x] Tests: same seed gives the same track; 200 seeds all have a clear path and
      a sensible run time; generation under 200 ms here

**Notes:**
- `?seed=7` picks a track. Seed 1 stays the hand-made first slope, which tests and
  recordings use. `characterOf(seed)` tells jumpy, bendy, forest, bumpy or wild.
- Left out to keep the first version small: the shortcut and new signs, so there is no
  `trackDressing.ts`. Gates, flags and barriers were already there; there are no fences.
- A shortcut needs finer snow columns beside the piste, as those are 6 to 9 m apart there.
- Over 200 seeds: 2.8 to 3.4 km, item rows about 400 m apart, clear landings for a full
  jump at 46 m/s. On 40 seeds a scripted rider takes 71 to 99 s, median 82 s.
- Scenery needs at most 103,000 triangles and 43 draw calls (first slope: 110,000 and 43),
  worked out for 200 seeds without racers and effects.
- Item boxes are positions only; A6 draws them.
- For A3 or Z1: someone who comes to a stop exactly uphill of a rock slides around it
  only slowly, up to 9 s. That is in `skier.ts` and rare.
- Not checked: how fun the tracks are, and loading time, on a real phone.

### A4b Track lengths
**Owns:** `src/sim/trackGenerator.ts`, `src/render/streaming.ts`, `world.ts`, `snow.ts` and `props.ts` next to it, and their tests

- [x] `createTrack(seed, length?)` with `quick` (3 to 4 minutes) and `normal` (5 to 7);
      without a length the tracks of about 90 s, unchanged
- [x] Longer tracks in chapters, each with its own character and a big jump at its end
- [x] Scenery made and reused around the camera, so memory does not grow with length
- [x] No shaking far from the start, no holes after a restart
- [x] Tests for both lengths, with bots, crashes and tricks
- [ ] Choice of length in the menu and lobby (after M1)

**Notes:**
- `?length=quick` or `?length=normal` works next to `?seed=`. This `normal` is a track
  length and has nothing to do with the bots' level of the same name.
- Quick tracks are about 7.4 km in 3 chapters, normal ones 12.8 km in 5.
- One small piece of scenery is made per frame, 110 m before it can be seen.
- Not checked: smoothness, loading time and how fun it stays on a real phone.

### A4c Ravines

Narrow ridges between two ravines, with a switch. Asked for by the owner.

- [x] Ridges in the generator, falling in and coming back, bots, warning signs
- [x] Switch in the menu and the lobby, slider in the map builder
- [ ] Try on a real phone whether 8 m is the right width (`RIDGE_HALF_WIDTH`)
      and the turns are sharp enough (`RIDGE_BEND`)

Notes: `src/contracts.ts` gained `RavineZone`, `Track.ravines`, `RaceSetup.ravines` and
the crash cause `ravine`. The multiplayer protocol is now 14.
The pits were later made 25% wider and deeper (52.5 m and 112.5 m), as the owner asked; the path
stayed 8 m wide. Protocol 20.

### A4d Wild mountain

Ice patches and night races behind one switch, off at first. Asked for by the owner.

- [x] Ice in the generator, the skier's grip, bots, look, map builder slider
- [x] Night: sky, light, torches, headlamp, lamps on rivals
- [x] One switch in the menu and the lobby, sent by the host
- [ ] Try on a real phone: is ice fun, can night be read outdoors, frame rate at night

Notes: `src/contracts.ts` gained `IcePatch`, `Track.ice` and `RaceSetup.wild`. The multiplayer
protocol is now 16. If the headlamp is too slow, replace the spotlight by a glow on the snow.

### A5 Bots
**Owns:** `src/sim/bots.ts`, `tests/bots.test.ts`

- [x] A `Driver` that uses the same inputs as a player, with no speed cheats
- [x] Follows the track, avoids obstacles, jumps on kickers, sometimes does tricks
- [x] Three skill levels and visibly different personalities, including mistakes
- [x] Uses items at sensible moments, when it has any
- [x] Mild catch-up through skill, not extra speed
- [x] Tests: each level finishes on several tracks, and better levels are faster

**Notes:**
- `makeBot(seed, slot, level = 'normal')` and `botName(seed, slot)` in `src/sim/bots.ts`.
  Five personalities, each a row of numbers in one table; every race of five has each once.
- To try them: `?racers=6`, with `&level=easy`, `normal` or `hard`. The default stays one racer.
- Average on the first slope, counting bad landings and hard bumps as crashes: easy 91 s,
  normal 77 s, hard 68 s. A tidy scripted run takes 78 s, a timid one 92 s.
- Catch-up changes only skill, by at most 0.15 of 1, and is strongest 160 m from the nearest human.
- Items: used after 1 to 5 s, at the next quiet moment. Tested with a fake; A6 may want
  something smarter per item.
- Outside the owned files: `RaceOptions.makeBot` gets the seed and slot, and with several
  racers the race puts back anyone who is held up below 4 m/s for 3 s. Without that, a racer
  could stay wedged between two trees for good. Riding alone is unchanged.
- Bots know the track only through `centerX` and `halfWidth`, so they take a shortcut only
  if it lies within the track width.
- Not checked: real tricks, boost, crashes and generated tracks, which were made at the same
  time, and how hard the levels feel to a person.

### A6 Items
**Owns:** `src/sim/items.ts`, `src/sim/missile.ts`, `src/render/itemView.ts`, `src/render/missileView.ts`,
`tests/items.test.ts`

- [x] Boxes that give an item by race position and reappear after 4 seconds
- [x] Banana, snowball and shield, with visuals and a switch for each
- [x] Missile and one-time boost, asked for by the owner
- [ ] Rocket, spring, megaball and goat
- [x] Synced between browsers
- [x] Simple pools: no allocation during a race
- [x] Tests: every item, hits on protected racers, last place gets better items

**Notes:**
- A banana or snowball comes into being by its event only, whether from a local racer, a bot
  or the network. Where a snowball is follows from its start and the race time.
- Pickups are not decided by the host: every browser decides for its own racers. In a close
  call two players can get the same box; nobody has to wait for an answer.
- The contracts got `shield`, `shieldFor`, `items` and three events.
- Missile: a turn 1 s before it arrives gets away, 0.3 s before is too late. About 1 in 3 hits
  its target among bots. Flight in `src/sim/missile.ts`; events `missile` and `blast`; protocol 19.
- Bots dodge late, so that about one snowball in three hits somebody or a shield.

### A7 Race flow and results
**Owns:** `src/race/flow.ts`, `tests/flow.test.ts`

- [ ] 3-2-1-go countdown with input locked, and a small boost for good timing
- [x] Live placings by distance, then by finish time
- [ ] Ends when all finish, or 30 s (quick) or 60 s (normal) after the first racer does,
      and at most 10 s after the third, with a countdown for everybody
- [ ] Produces a `RaceResult`; instant restart works at any point
- [x] Start time can be supplied from outside, for C2
- [ ] Tests: ties, racers who don't finish, restart during countdown and finish

**Notes:**
- The first racer down starts a countdown on every screen: 30 s on quick
  tracks, 60 s on normal ones, and at most 10 s once the third is down. The rest are DNF and
  keep their order, by the distance each browser reports for its own racer.
  Still missing: the boost for good timing, and tests for ties and restarts.

### A8 Yeti
**Owns:** `src/sim/yeti.ts`, `src/render/yetiView.ts`, `tests/yeti.test.ts`

- [ ] Part of the wild mountain: chases whoever is last, and can be outrun
- [ ] Throws whoever it catches forward down the course, which helps them catch up
- [ ] Every browser decides for its own racer only
- [ ] Tests: never throws anybody off the track or into a ravine; leaves protected racers alone

**Notes:**

---

## Look, sound and reasons to come back

### B1 Menus and HUD
**Owns:** `src/ui/`, `index.html`, `src/style.css`; replaces `src/hud.ts`

- [ ] Title → choose rider → race → results → race again, in at most two taps
- [ ] HUD: place, progress, speed, boost meter, item button, trick messages
- [x] Results with placings and times
- [x] Pause, and automatic pause in single player when the tab is hidden
- [ ] Settings: sound, vibration, quality
- [ ] Buttons at least 48 px, clear of notches and of the steering area
- [ ] Entry points for multiplayer and the daily track (hidden until they exist)
- [x] Names shown as text, never as HTML

**Notes:**
- M1: no rider choice, item button, settings or daily track yet.

### B2 Skiers, snowboarders and hats
**Owns:** `src/render/character.ts`, `src/render/hats.ts`, `src/sim/riderKinds.ts`

- [ ] Snowboarder model with sideways stance and its own carve, tuck and air poses
- [ ] Skier and boarder differences as in the plan, applied in one place
- [ ] Six colours that are easy to tell apart, and name tags for other racers
- [ ] At least six silly hats, listed by id
- [ ] A small turntable view for the menu
- [ ] Tests: neither type wins by more than 2% on average with the same scripted input

**Notes:**

### B3 Sound and vibration
**Owns:** `src/audio/`

- [ ] All sound made with Web Audio: wind and carving that follow speed and slip,
      plus jump, landing, crash, boost, item, countdown and finish sounds
- [ ] A light looping tune that speeds up near the finish
- [ ] Starts on the first tap; stops when the tab is hidden
- [ ] Short vibrations for landings and crashes where supported
- [ ] Mute settings, remembered
- [ ] Driven only by events and `RaceContext`; quieter for distant racers

**Notes:**

### B4 Records, ghosts, daily track and unlocks
**Owns:** `src/save/`, `src/render/ghostView.ts`, `tests/save.test.ts`

- [ ] Versioned local storage that survives missing, full or corrupt data
- [ ] Best time per track seed, keeping the most recent 20 tracks
- [ ] Record the local racer about 15 times a second in a compact form; replay the
      best run as a see-through ghost that touches nothing
- [ ] Daily seed from the UTC date
- [ ] Unlock hats for simple goals such as total airtime, wins and crashes
- [ ] Tests: ghost round trip, corrupt data, date change

**Notes:**

---

## Multiplayer

C1 and C2 meet at one small interface, `Transport`. Whoever starts first commits
it exactly like this to `src/net/transport.ts`:

```ts
export interface Transport {
  readonly selfId: string;
  peers(): readonly string[];
  sendFast(data: ArrayBuffer): void;                 // to all; may be lost
  sendReliable(data: object, to?: string): void;     // JSON; to all if `to` is absent
  onFast(cb: (from: string, data: ArrayBuffer) => void): void;
  onReliable(cb: (from: string, data: unknown) => void): void;
  onPeers(cb: (peers: readonly string[]) => void): void;
  close(): void;
}
```

### M1 Multiplayer prototype
The owner's priority: the smallest version of A7, B1, C1 and C2 that friends can
really play. Those tasks keep whatever is left.

- [x] Menu: single player or multiplayer
- [x] Create a room, share by link or QR code, join by link or code
- [x] Lobby that shows who is there; only the host can start
- [ ] Up to 6 people race on the same track, with a shared countdown
- [ ] Everyone sees the others move, jump, crash and finish smoothly
- [x] Results, then back to the same lobby
- [x] A player leaving doesn't break the race; the host leaving ends it with a clear message
- [x] Every message from other browsers is checked
- [x] Not in this version: collisions between players, items, host takeover, chat

**Notes:**
- Tested with three Chromium pages on one computer through a local relay, and
  headless with delay, jitter and loss. Nothing was tested on real networks or
  phones, nor with more than four pages, so those two boxes stay open.
- The host is whoever created the room, also after a reload. Each browser works out
  the results from the finish messages, so a sleeping host can't hold them up.
- There is no TURN relay: two players whose networks refuse direct connections
  can't join each other. The lobby says so.

### C1 Multiplayer rooms
**Owns:** `src/net/transport.ts`, `src/net/room.ts`, `src/net/lobby.ts`, `tests/lobby.test.ts`; builds on `src/net/connection.ts`

- [ ] `Transport` over Trystero for up to 6 people, fully meshed
- [x] Create a room, share by link or QR code, join by link
- [ ] Lobby: names, rider, hat, ready, and the host's start button
- [ ] Host choice and takeover; a full room and a late joiner get a clear message
- [ ] The host sends one `RaceSetup`, with bots filling free slots
- [x] Plain-language connection problems with a useful hint
- [x] Not in the first download: loaded when multiplayer is opened
- [x] Tested with three Chromium pages through a local relay. Real networks
      need a person, so say so in the notes

**Notes:**
- M1: no rider, hat or ready button, bots or host takeover. Six pages at once are untested.

### C2 Multiplayer race sync
Can be built entirely against a fake in-memory `Transport` with delay and loss.

**Owns:** `src/net/sync.ts`, `src/net/messages.ts`, `src/net/clock.ts`, `tests/sync.test.ts`

- [x] Clock sync, so that "go" happens together within about 50 ms
- [x] Compact position packets 15 times a second, with a sequence number
- [x] Smooth remote racers from about 120 ms in the past; brief prediction in gaps
- [x] Reliable events for crashes, items and finishes, with repeats ignored
- [ ] Host decides pickups and results, and simulates bots; a new host takes over
      all three
- [x] A leaver or a hidden tab doesn't stall the race
- [x] Every incoming message is checked; bad ones are dropped
- [ ] Tests: 150 ms delay, 40 ms jitter, 5% loss, a leaver, a host change, garbage data

**Notes:**
- M1: no items, bots or host takeover.

---

## Technical

### D1 Automatic quality and speed
**Owns:** `src/render/quality.ts`, plus performance fixes in render files (note each one)

- [ ] Quality steps: resolution, particles, view distance, tree count
- [ ] Steps down when frames are slow and up only with care, without flickering
- [ ] Manual setting available for B1
- [ ] `?debug` shows draw calls, triangles and frame time
- [ ] Six racers stay within the plan's budgets
- [ ] No steady memory growth over ten restarts

**Notes:**

### D2 Install and play offline
**Owns:** `public/`, `src/pwa.ts`, the service worker, and the needed `vite.config.ts` change

- [ ] Manifest and icons that work under `/everything-goes-downhill/`
- [ ] Single player works offline after one visit
- [ ] New versions arrive on the next visit, never in the middle of a race
- [ ] Screen stays awake during a race where supported
- [ ] Tested in Chromium against the built site under that path, including an update

**Notes:**

---

## Finish

### Z1 Integration and balance
- [ ] All features on together, single player and multiplayer
- [ ] Full race with bots runs in Chromium with no console errors
- [ ] Items, boost, rider types and bots balanced
- [ ] Download size and draw calls within budget
- [ ] README up to date
- [ ] Real-phone session: feel, frame rate, multiplayer over Wi-Fi and mobile data

**Notes:**

### Z2 Ponytail review
Start again only when the owner says so. Follow the `ponytail-review`
instructions from https://github.com/DietrichGebert/ponytail.

- [x] Review done and findings listed
- [x] "Must fix" findings resolved

**Notes:** All "must fix" and "should fix" findings are fixed. Still open: the connection test
is a second multiplayer client without tests, the tuning panel is in everyone's download,
short IPv6 addresses stay in logs, and `result()` and `forget()` are used only by tests.

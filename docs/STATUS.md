# Status

Snapshot of 28 December 2026. [TODO.md](TODO.md) has the live task list, and
[PLAN.md](PLAN.md) the rules and architecture.

## Where things are

- **Live game (`main`):** single player against five bots, multiplayer rooms for up to
  twelve, tricks, boost, crashes, a new mountain for every race.
- **Three kinds of race:** quick (2 minutes, about 3.4 km), normal (4 minutes, 7 km) and
  hard (3 minutes, 5 km, twice the obstacles, more snowballs, harder bots). Chosen in the
  menu or by the host; what each has is in `MODE_MIX` in `src/sim/trackMix.ts`. The
  90-second tracks remain for tests and links with `?seed=`.
- `m1-multiplayer` and `a4-lengths` are merged and no longer needed.

## Map builder

`map.html`, linked in the menu: sliders for trees and rocks in the way, jumps, bumps,
turns, narrow passages, quiet stretches, track width and forest, with a preview, the
real counts and test rides. "Copy settings" gives a line such as `trees:20,jumps:1.5`.
The ordinary game does not use the settings: to make some the standard, change them in
`src/sim/trackMix.ts`. Ramps, landings and crests stay clear whatever is chosen.

## Camera test

`camera.html`, not linked in the game: sliders for camera height and angle on a real quick
track. A bot skis, or you do with "Ride myself". "Copy settings" gives a line such as
`camHeight 3.5, camTilt 3`; to make it the standard, change `src/tuning.ts`. Those two are
the owner's choice and what the game uses now (before: 2.9 and 0).

## Close races

The host's switch "Keep the race close" (on at first) pushes racers who are far behind
and gives the leader more air drag; see `elasticity` in `src/race/race.ts`. With six
bots on quick tracks the field is about 150 m long instead of 900 m, and nobody was DNF.
Single player does not use it.

## Avalanche zones

A switch in the menu and in the host's lobby (on at first), and a slider in the map
builder. Quick tracks get about 2 zones, normal ones 5 and hard ones 4, each up to
280 m (8 seconds), at random where nobody is in the air. Yellow signs on both sides mark
them. Balls follow fixed lanes, seen as grooves in the snow, always from the same side,
one every 3 to 4 seconds (2 to 3 in hard races). They are in sight for over 2 seconds
before they reach the piste. Where a ball is follows from the track and the race time,
so nothing is sent between browsers. See `src/sim/avalanche.ts`. Bots are hit in about
1 of 5 zones.

## Items

Boxes on the piste give a banana,
a snowball, a shield, a missile or a boost. The snowball rolls ahead at 68 m/s for 700 m, keeps its place beside the
middle of the piste and grows from 0.8 to 3.5 m. Everybody it comes up to is warned up to 3 s before.
The missile flies over everybody to whoever was first at its launch, who is warned like for a
snowball. Its explosion knocks over everybody within 4 m except for its owner. In the last
second it can hardly steer, so a sudden turn or a big jump gets away. The boost lasts 3 s.
Whoever is knocked over by an item reads by whom, whoever did it reads whom they got, and
everybody sees both names with the item in a small list (`Hud.showWreck`).
A main switch and one for each item are in the menu and in the host's lobby (all on at first).
With items on, tracks have all of their quiet stretches, because that is where the boxes are:
a row about every 12 s. Rules and numbers are in `src/sim/items.ts`. With six bots, items cause
about 0.3 to 0.5 more crashes for each racer, and hardly change finish times and DNFs.

## Ravines

A switch in the menu and in the host's lobby (on at first), and a slider in the map
builder. Quick tracks get 2 ridges, normal and hard ones 4: 7 to 9 seconds each, with four
sharp turns on a path 8 m wide between two pits, each 52.5 m wide, that seem to have no bottom. The piste
narrows and signs warn before it.
Whoever falls in is back in the middle of the path after 2.5 seconds, where they left it.
Nothing stands or rolls on a ridge, and nobody lands on one. Because ridges take up
room, there are somewhat fewer avalanche zones with both switched on. Normal bots fall
in about 1 of 20 crossings, hard ones hardly ever. See `src/sim/ravine.ts`.

## Wild mountain

A switch in the race options, off at first; the host's counts for everybody. It adds ice patches (about 5 on
quick tracks, 10 on normal and 6 on hard ones) and puts one mountain in three at night, with a
moon, northern lights, torches, a headlamp and lamps on rivals. Trees and rocks on or right after
the ice are left out; the course itself stays the same. Rules and numbers are in `src/sim/ice.ts`,
night in `src/render/nightView.ts` and the `NIGHT` look in `atmosphere.ts`. The map builder has a
slider for ice. For testing: `?seed=7&length=quick&wild`, and `&night` for night on any seed.
In 4 races of six bots, ice made no difference to finishes, times or crashes (63 against 62).

## Turns

A turn follows nearly every section, and no straight is longer than about 300 m (a double
jump). `sharp` turns and long `sweep`s run up to 48 degrees across the mountain; there the
course keeps its real width and steepness. Run-ups, bumps and narrow parts bend too.
About 43% of a track is still straight, mostly landings. See `src/sim/trackGenerator.ts`.

## Race options

Everything to choose for the next race (length, special, zones, items) is behind the
button "Race options" in the menu and in the host's lobby (`src/ui/raceOptions.ts`).

## Twisty Mountain Special

A switch in the menu and the lobby, off at first (`RaceSetup.twisty`, `twisty` in
`src/sim/trackMix.ts`). Sharp turns come in sets of two or three instead of gentle bends:
about 9 turns on a quick track, 18 on a normal one, 11 on a hard one. Long turns go further
across, there are half as many ravines and fewer jumps, and tracks are 10% shorter so that
races take as long as usual. Without it, tracks are exactly as before.

## How a race ends

The first racer down starts a countdown on every screen: 30 s on quick tracks, 60 s on
normal ones. Once the third is down, at most 10 s are left. Everybody else is DNF
and keeps their order. Browsers report the distance of their own racer, so that all
scoreboards agree.

## Diagnostic log

"Send logs" is in the menu, the lobby, the pause screen and the results. It shares a
text file through the phone's share sheet, or downloads it. It has connection steps,
packet gaps, frame rate, race events and errors, but no names, room codes or
addresses. Players appear by the first letters of an id that is new on every visit,
so logs of several phones can be matched. Code: `src/diagnostics/`.

## Checked

- 211 tests and the build pass.
- Items in Chromium with phone emulation, in portrait and landscape, and between two pages
  through a local relay: switches, a shield seen by the other page, a banana hit.
- Three Chromium pages through a local relay: join by link and by code, race,
  countdown, DNF, the same results everywhere, logs, second race on a new mountain.
- Single player with touch in portrait and landscape, up to the results.
- Six bots with these countdowns: 26 of 60 were DNF on quick tracks, 15 of 36 on normal.

## Not checked

- Wild mountain on a real phone: whether ice is fun, whether night can be read outdoors, and the
  frame rate with the headlamp, a spotlight that every material pays for.
- Multiplayer between real phones on real networks. There is no relay server for game
  data, so some mobile and company networks will refuse to connect.
- Frame rate, battery use and feel of this version on a phone, and the share sheet.
- More than four browsers at once.
- Whether items are fun and fair between people; so far only bots have used them in whole races.

## Next

1. **Test on real phones,** then fix what the logs show.
2. **Balance** the bots on the longer tracks: their speeds differ a lot.
3. **Later:** the yeti (A8), the other four items, racers bumping into each other, outfits and snowboards, sound,
   records, automatic quality, offline play. The ponytail review waits for the owner's
   go-ahead.

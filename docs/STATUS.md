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

## Turns

A turn follows nearly every section, and no straight is longer than about 300 m (a double
jump). `sharp` turns and long `sweep`s run up to 48 degrees across the mountain; there the
course keeps its real width and steepness. Run-ups, bumps and narrow parts bend too.
About 43% of a track is still straight, mostly landings. See `src/sim/trackGenerator.ts`.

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

- 163 tests and the build pass.
- Three Chromium pages through a local relay: join by link and by code, race,
  countdown, DNF, the same results everywhere, logs, second race on a new mountain.
- Single player with touch in portrait and landscape, up to the results.
- Six bots with these countdowns: 26 of 60 were DNF on quick tracks, 15 of 36 on normal.

## Not checked

- Multiplayer between real phones on real networks. There is no relay server for game
  data, so some mobile and company networks will refuse to connect.
- Frame rate, battery use and feel of this version on a phone, and the share sheet.
- More than four browsers at once.

## Next

1. **Test on real phones,** then fix what the logs show.
2. **Balance** the bots on the longer tracks: their speeds differ a lot.
3. **Later:** items, racers bumping into each other, outfits and snowboards, sound,
   records, automatic quality, offline play. The ponytail review waits for the owner's
   go-ahead.

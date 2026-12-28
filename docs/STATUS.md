# Status

Snapshot of 28 December 2026. [TODO.md](TODO.md) has the live task list, and
[PLAN.md](PLAN.md) the rules and architecture.

## Where things are

- **Live game (`main`):** single player against five bots, multiplayer rooms for up to
  six, tricks, boost, crashes, a new mountain for every race.
- **Two lengths:** quick (3 to 4 minutes, about 7.5 km) and normal (5 to 7 minutes, about
  13 km), chosen in the menu or by the host. The 90-second tracks remain for tests and
  links with `?seed=`.
- `m1-multiplayer` and `a4-lengths` are merged and no longer needed.

## How a race ends

The first racer down starts a 15 s countdown on every screen. Everybody else is DNF
and keeps their order. Browsers report the distance of their own racer, so that all
scoreboards agree.

## Diagnostic log

"Send logs" is in the menu, the lobby, the pause screen and the results. It shares a
text file through the phone's share sheet, or downloads it. It has connection steps,
packet gaps, frame rate, race events and errors, but no names, room codes or
addresses. Players appear by the first letters of an id that is new on every visit,
so logs of several phones can be matched. Code: `src/diagnostics/`.

## Checked

- 145 tests and the build pass.
- Three Chromium pages through a local relay: join by link and by code, race,
  countdown, DNF, the same results everywhere, logs, second race on a new mountain.
- Single player with touch in portrait and landscape, up to the results.
- With the 15 s countdown, 30 of 50 bots were DNF on quick tracks and 23 of 30 on normal
  ones. The bots' speeds differ too much for it on long tracks, so this needs balancing.

## Not checked

- Multiplayer between real phones on real networks. There is no relay server for game
  data, so some mobile and company networks will refuse to connect.
- Frame rate, battery use and feel of this version on a phone, and the share sheet.
- More than four browsers at once.

## Next

1. **Test on real phones,** then fix what the logs show.
2. **Balance** the finish countdown or the bots on the longer tracks.
3. **Later:** items, racers bumping into each other, outfits and snowboards, sound,
   records, automatic quality, offline play. The ponytail review waits for the owner's
   go-ahead.

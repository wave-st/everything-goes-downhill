# Status

Snapshot of 28 December 2026. [TODO.md](TODO.md) has the live task list, and
[PLAN.md](PLAN.md) the rules and architecture.

## Where things are

| | Commit or branch | State |
|---|---|---|
| Live game (`main`) | `a29859b` | One hand-made slope, ridden alone. New look, fullscreen, `?debug` page, connection test page |
| Working branch | `claude/inspiring-turing-085ojm` | Also has tricks, boost, crashes, bots, generated mountains and the diagnostic log. Not published |
| Multiplayer prototype | `m1-multiplayer` | Committed, waiting for its hand-over report and review. Not merged |
| Track lengths | `a4-lengths` | Finished, first checks passed. Not merged |

The last two branches exist only in the build session's container. They are not
on GitHub until they are merged into the working branch.

## Built, not yet published

- **Tricks and boost:** style points for spins and flips. A landing banks them as
  boost: 1.5 s per 100 points, between 0.8 and 6 s.
- **Crashes:** a missed landing or a hard hit makes the skier a ragdoll for 1.4 s,
  and unbanked points are lost.
- **Bots:** three levels and five personalities, using the same controls as players.
- **Mountains:** a new one from every seed, in five characters. Seed 1 is the
  hand-made slope. They take about 1.5 minutes.
- **Diagnostic log:** `src/diagnostics/` records events on the device and can share
  them as a file. Nothing calls it yet: the "Send logs" button is still to be added.
- **On `m1-multiplayer`:** menu, lobby where only the host starts, race flow,
  scoreboard with places and style points, track progress bar, position number.
  Players don't collide with each other.
- **On `a4-lengths`:** quick (3 to 4 minutes) and normal (5 to 7 minutes) mountains,
  with scenery built around the camera so that memory doesn't grow with length.

## Checked

| What | Result |
|---|---|
| Working branch with generated mountains (`31604c1`) | 104 tests and the build pass, 187 KB gzipped |
| Diagnostic log, added after that | its 4 tests and the type check pass |
| Normal bots, default-length mountains | 40 mountains, all 240 bots finished |
| `a4-lengths` | 110 tests and the build pass; both lengths fast-forwarded in Chromium without errors or gaps |
| Quick and normal times (measured by the task's agent) | middle bot 3.6 to 3.9 and 6.3 to 6.7 minutes |

## Not checked

- The working branch with everything combined has not been played in a browser.
- The multiplayer prototype has not been reviewed or tested outside its own task.
- Multiplayer between real phones on real networks. There is no relay server for
  game data, so some mobile and company networks will refuse to connect.
- Frame rate, loading, battery use and feel of all the unpublished work on a phone.
  The published version ran at 60 fps on the one phone tested.

## Next

1. **Multiplayer release:** review and merge `m1-multiplayer`, add the "Send logs"
   button and the logging calls, run full races with bots and with three browsers,
   then publish.
2. **Track lengths release:** merge `a4-lengths`, add the quick or normal choice to
   single player and the host's lobby, test it in a multiplayer race, then publish.
   The results screen needs a rule for not waiting on the last bots, which can
   arrive about two minutes after the first.
3. **Later:** items, racers bumping into each other, outfits and snowboards, sound,
   records, automatic quality, offline play, balancing. The ponytail review waits
   for the owner's go-ahead.

The owner has approved publishing 1 and 2 once their checks pass.

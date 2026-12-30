# Everything Goes Downhill

A lightweight 3D downhill game for the browser, made for Chrome on Android. Slide, carve, launch off kickers, flip, repeat.

Race against bots, or against up to eleven friends: one creates a room, the others open its link or type its code, and the host starts the race. There is no game server.

## Run it

Needs Node 22.

```sh
npm install
npm run dev        # development server
npm test           # headless simulation tests
npm run build      # type check and production build into dist/
npm run preview    # serve the build
```

To play on a phone on the same Wi-Fi, open the "Network" address that `npm run dev` prints.

**HTTPS:** the game itself works over a plain `http://192.168...` address, but multiplayer and the connection test do not. Browsers only allow the encryption, sharing and clipboard features they need on `https://` or `localhost`, so test it from a hosted build.

## Controls

| | Touch | Keyboard |
| --- | --- | --- |
| Carve | hold the left or right half of the screen | left / right arrows, or A / D |
| Tuck (faster) | hold both halves | down arrow, S, Space, or both directions |
| Jump | let go of a tuck; a longer tuck jumps higher | same |
| Jump while carving | keep holding, and tap the other side | same |
| Spin | hold one half in the air | same |
| Backflip | press both halves in the air | same |
| Restart | round arrow button | R |
| Fullscreen | button next to restart; the back gesture also leaves. Hidden where the browser can't do it, such as on iPhones | |

Let go of a trick and the skier tries to finish it upright. Landing far off costs speed. A tuck held through a take-off stays a tuck: a flip needs a fresh press. Pressing just before touchdown prepares for the landing instead of starting a trick.

## Tuning the feel

Add `?debug` to the address for sliders over the main constants. They apply instantly and are remembered on that device, but only used while `?debug` is there. "Copy changes" puts the changed values on the clipboard; paste them into `src/tuning.ts` to make them permanent.

With `?debug`, the console also has `game.race`, `game.restart()` and `game.startRace(setup)`. `?debug`, `?racers=6` and `?seed=7` skip the menu and start at once.

`camera.html` is a page for only the camera: height and angle, with a bot skiing.

## Connection test

`net-test.html`, also linked from the menu, checks whether two phones can talk directly:

1. Tap **Start a test** on one phone.
2. Open the link on the other one: scan the QR code, share the link, or type the code.
3. When it says **Connected!**, drag the dots and watch the numbers.

It uses [Trystero](https://github.com/dmotz/trystero). Public Nostr relays introduce the two browsers to each other, and public STUN servers help them find a path; after that, data goes directly between the phones over WebRTC. There is no server of ours and no TURN relay, so some networks (certain mobile carriers, company or hotel Wi-Fi) will refuse. Same Wi-Fi is the easiest case. It sends 15 position packets per second over an unreliable channel, like the game will, so the loss figure is real.

For automated tests, `?relay=ws://localhost:PORT` makes the test page and the game use a local Nostr relay. Only localhost addresses are accepted.

## Hosting

`dist/` is plain static files with relative links, so it runs from any static host, including a sub-folder.

`.github/workflows/pages.yml` tests, builds and deploys `main` to GitHub Pages. Once Pages is enabled in the repository settings with **Source: GitHub Actions**, the site deploys from `main` to <https://wave-st.github.io/everything-goes-downhill/>.

## Code

```
src/contracts.ts       types shared by all features
src/tuning.ts          every constant that shapes the feel
src/sim/               physics and tracks; no DOM or rendering, runs in tests
  skier.ts             skier physics at a fixed 120 Hz
  controls.ts          two fingers -> carve, tuck, jump, flip
  track.ts             turns a seed into a track; seed 1 is the hand-made firstSlope.ts
  terrain.ts           helpers for any track: direction, bounds, kickers
  obstacles.ts         trees and rocks
src/race/              a race of 1 to 12 racers, without drawing
  race.ts              ticks, actions, crashes, respawns, finish
  registry.ts          where features plug in
  flow.ts              countdown, places and results
src/render/            Three.js: raceView.ts draws a race with world, characters,
                       camera and effects
src/input.ts hud.ts fullscreen.ts storage.ts debugPanel.ts main.ts
src/ui/                menus, lobby, results and progress bar
src/net/               multiplayer and the connection test, loaded only when opened
tests/                 headless tests
```

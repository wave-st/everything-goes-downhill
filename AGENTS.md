# Instructions for agents

Everything Goes Downhill is a lightweight 3D ski and snowboard racing game for
Chrome on Android, with single player and browser-to-browser multiplayer.

**Read first**
- [docs/PLAN.md](docs/PLAN.md): game rules, budgets, architecture, shared contracts
- [docs/TODO.md](docs/TODO.md): tasks, their status, and how to claim one
- [docs/STATUS.md](docs/STATUS.md): what is live, built, checked and next

## Commands

Available once task S1 is merged. Needs Node 22.

```sh
npm ci
npm run dev        # local server
npm test           # headless tests
npm run build      # type check and production build into dist/
npm run preview    # serve the build
```

## Working rules

- Take one task from `docs/TODO.md`, on its own branch from the latest `main`.
  Update your row, boxes and notes there as you go.
- Stay in the files your task owns. Other agents may be working at the same time.
- Pushing to `main` publishes the live game. Don't merge or push there without
  the owner's approval.
- Don't open pull requests, or start the ponytail review (Z2), unless asked.
- The repository is public: no secrets, and no personal details about anyone.

## Code rules

- Strict TypeScript. Small, plain modules; build only what the task needs.
- `src/sim` has no DOM or Three.js and must run in Node. Rendering reads the sim
  and never changes it.
- The sim runs in fixed ticks and uses `makeRandom(seed)`, never `Math.random()`.
- No allocation in per-tick or per-frame code.
- No downloaded assets: models, textures and sound are made in code.
- Ask the owner before adding a runtime dependency; say what it adds to the download.
- Keep links and asset paths relative. The game is served from
  `/everything-goes-downhill/`, not the site root.
- Multiplayer code stays out of the game's first download. Treat everything
  received from other browsers as untrusted.

## Before calling a task done

1. `npm test` and `npm run build` pass, with tests for new rules.
2. Look at visible changes in Chromium with phone emulation, in portrait and
   landscape, with no console errors.
3. Say what was not verified. An emulator can't show real touch feel, phone frame
   rate or mobile network connections; those need a person.

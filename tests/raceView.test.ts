import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { RaceContext, RaceSetup } from '../src/contracts';
import { Race } from '../src/race/race';
import { makeBot } from '../src/race/registry';
import { RaceView, type Stage } from '../src/render/raceView';
import { createTrack } from '../src/sim/track';

/** Stands in for a canvas: every property is itself, and so is the result of every call. */
const anything: unknown = new Proxy(() => {}, {
  get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : anything),
  set: () => true,
  apply: () => anything,
});
beforeAll(() => void vi.stubGlobal('document', { createElement: () => anything, createElementNS: () => anything }));
afterAll(() => void vi.unstubAllGlobals());

it('view parts see smoothed poses and live state, and are started again on restart', () => {
  const setup: RaceSetup = {
    seed: 1,
    localId: 1,
    racers: ['bot', 'local', 'bot'].map((control) => (
      { name: 'x', kind: 'ski', hat: 'none', control: control as 'bot' | 'local' }
    )),
  };
  const track = createTrack(1);
  const newRace = () => new Race(setup, { track, localDriver: makeBot(1, 1), makeBot });
  const calls: string[] = [];
  let seen!: RaceContext;
  let stage!: Stage;
  const view = new RaceView(track, 3, [(s) => {
    stage = s;
    return {
      start: (ctx) => {
        seen = ctx;
        calls.push('start');
        ctx.events.on((e) => calls.push(e.type));
      },
      frame: () => calls.push('frame'),
      dispose: () => calls.push('dispose'),
    };
  }]);
  expect(stage.characters.length).toBe(3);

  const first = newRace();
  view.start(first);
  for (let i = 0; i < 60; i++) first.tick();
  view.frame(0.5, 1 / 60);
  const { prev, pose } = first.local.sim;
  expect(seen.racers[1].pose.z).toBeCloseTo((prev.z + pose.z) / 2, 10);
  expect(first.local.pose).toBe(pose);
  first.actions.giveItem(1, 'goat');
  expect([seen.racers[1].item, seen.time, seen.localId]).toEqual(['goat', first.time, 1]);

  first.dispose();
  view.start(newRace());
  expect(seen.time).toBe(0);
  view.dispose();
  expect(calls).toEqual(['start', 'frame', 'itemPickup', 'start', 'dispose']);
});

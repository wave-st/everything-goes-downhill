import { describe, expect, it } from 'vitest';
import type { Driver, GameEvent, Landing, RaceSystem, RacerView } from '../src/contracts';
import { Race } from '../src/race/race';

import { TICK } from '../src/sim/skier';
import { createTrack } from '../src/sim/track';
import { Tricks } from '../src/sim/tricks';

const idle: Driver = () => ({ left: false, right: false, cancel: false });
const TURN = Math.PI * 2;

function makeRace({ systems = [Tricks], driver = idle, controls = ['local'] }: {
  systems?: (new () => RaceSystem)[]; driver?: Driver; controls?: RacerView['control'][];
} = {}) {
  const racers = controls.map((control) => ({ name: 'x', kind: 'ski' as const, hat: 'none', control }));
  const race = new Race({ seed: 1, localId: 0, racers }, { track: createTrack(1), localDriver: driver, makeBot: () => driver, systems });
  const events: GameEvent[] = [];
  race.events.on((e) => events.push(e));
  const of = <T extends GameEvent['type']>(type: T) =>
    events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
  return { race, events, of };
}

/** Lifts a racer off, turns them by hand along the given angles, and lands them. */
function jump(race: Race, spins: number[], flips: number[], quality: Landing, id = 0) {
  const { sim } = race.racers[id];
  const system = race.system(Tricks)!;
  const steps = 60;
  sim.grounded = false;
  for (let i = 0; i < Math.max(spins.length, flips.length); i++) {
    for (let s = 0; s < steps; s++) {
      sim.pose.yaw += (spins[i] ?? 0) / steps;
      sim.pose.pitch += (flips[i] ?? 0) / steps;
      system.tick(race);
    }
  }
  sim.grounded = true;
  // The sim drops whole turns before it tells anyone.
  sim.pose.yaw -= Math.round(sim.pose.yaw / TURN) * TURN;
  sim.pose.pitch -= Math.round(sim.pose.pitch / TURN) * TURN;
  race.events.emit({ type: 'land', racer: id, quality, airtime: 1, impact: 5 });
  system.tick(race);
  system.tick(race);
}

function trickOf(spins: number[], flips: number[], quality: Landing = 'clean') {
  const { race, of } = makeRace();
  jump(race, spins, flips, quality);
  const [trick] = of('trick');
  return trick ? [trick.spins, trick.flips, trick.points] : null;
}

describe('counting', () => {
  it('whole turns, either way round', () => {
    expect(trickOf([0], [0])).toBe(null);
    expect(trickOf([TURN], [])).toEqual([1, 0, 100]);
    expect(trickOf([-TURN], [])).toEqual([1, 0, 100]);
    expect(trickOf([-TURN * 2], [])).toEqual([2, 0, 200]);
    expect(trickOf([], [TURN])).toEqual([0, 1, 100]);
    expect(trickOf([], [TURN * 2])).toEqual([0, 2, 200]);
  });

  it('allows a little less than a full turn, but not much', () => {
    expect(trickOf([TURN - 1], [])).toEqual([1, 0, 100]);
    expect(trickOf([TURN * 2 - 1], [])).toEqual([2, 0, 200]);
    expect(trickOf([TURN - 1.4], [])).toBe(null);
    expect(trickOf([TURN * 0.6], [TURN * 0.6])).toBe(null);
  });

  it('nothing for wobbles, and nothing more for settling back upright', () => {
    expect(trickOf([0.5, -0.9, 0.9, -0.5, 0.5, -0.5], [])).toBe(null);
    expect(trickOf([3, -3, 3, -3], [])).toBe(null);
    expect(trickOf([TURN + 1.8, -1.8], [])).toEqual([1, 0, 100]);
  });

  it('a turn each way makes two', () => {
    expect(trickOf([TURN, -TURN], [])).toEqual([2, 0, 200]);
    expect(trickOf([TURN + 0.6, -TURN - 0.6], [])).toEqual([2, 0, 200]);
  });

  it('both kinds in one jump are a combo', () => {
    expect(trickOf([TURN], [TURN])).toEqual([1, 1, 300]);
    expect(trickOf([0, TURN], [TURN * 2])).toEqual([1, 2, 450]);
  });
});

describe('banking', () => {
  it('keeps all, half or nothing, by landing', () => {
    expect(trickOf([], [TURN], 'clean')).toEqual([0, 1, 100]);
    expect(trickOf([], [TURN], 'sketchy')).toEqual([0, 1, 50]);
    expect(trickOf([], [TURN], 'bad')).toBe(null);
  });

  it('tells the style points of every landing that banks any, which also set the boost', () => {
    const { race, of } = makeRace();
    jump(race, [TURN], [TURN], 'sketchy');
    expect(of('style')).toEqual([{ type: 'style', racer: 0, points: 150 }]);
    expect(race.local.boostFor).toBeCloseTo(150 * 0.015);
    jump(race, [TURN], [], 'bad');
    jump(race, [0.5], [], 'clean');
    expect(of('style').length).toBe(1);
    race.local.finishTime = 60;
    jump(race, [TURN], [], 'clean');
    expect(of('style').length).toBe(1);
  });

  it('knows until the landing is over that a trick is at stake', () => {
    const { race } = makeRace();
    const seen: boolean[] = [];
    race.events.on((e) => void (e.type === 'land' && seen.push(race.system(Tricks)!.atStake(0))));
    jump(race, [], [TURN], 'bad');
    jump(race, [], [0.5], 'bad');
    expect(seen).toEqual([true, false]);
    expect(race.system(Tricks)!.atStake(0)).toBe(false);
  });

  /** Falls over on every landing, as an event listener or during the tick. */
  class CrashInEvent implements RaceSystem {
    start(ctx: Race) {
      ctx.events.on((e) => void (e.type === 'land' && ctx.actions.crash(e.racer, 'landing')));
    }
    tick() {}
  }
  class CrashInTick implements RaceSystem {
    private landed = false;
    start(ctx: Race) {
      ctx.events.on((e) => void (e.type === 'land' && (this.landed = true)));
    }
    tick(ctx: Race) {
      if (this.landed) ctx.actions.crash(0, 'landing');
      this.landed = false;
    }
  }
  /** Flips once off the first kicker. */
  const flipper: Driver = (ctx) => {
    const both = !ctx.racers[0].grounded && ctx.racers[0].distance > 130 && ctx.racers[0].pose.pitch < 3;
    return { left: both, right: both, cancel: false };
  };
  const flipOnce = (systems: (new () => RaceSystem)[]) => {
    const it = makeRace({ systems, driver: flipper });
    const { sim } = it.race.local;
    sim.reset(105);
    sim.vel.z *= 2;
    sim.vel.y *= 2;
    for (let i = 0; i < 4 / TICK; i++) it.race.tick();
    return it;
  };

  it('a real flip counts', () => {
    const { of, race } = flipOnce([Tricks]);
    expect(of('trick')).toEqual([{ type: 'trick', racer: 0, spins: 0, flips: 1, points: 100 }]);
    expect(race.local.boostFor).toBeLessThan(1.5);
  });

  it('a crash on landing loses the trick, whichever system causes it and in any order', () => {
    for (const systems of [
      [Tricks, CrashInEvent], [CrashInEvent, Tricks], [Tricks, CrashInTick], [CrashInTick, Tricks],
    ] as (new () => RaceSystem)[][]) {
      const { of } = flipOnce(systems);
      expect(of('crash').length).toBeGreaterThan(0);
      expect(of('trick')).toEqual([]);
      expect(of('boost')).toEqual([]);
    }
  });

  it('a crash in the air loses the trick', () => {
    const { race, of } = makeRace();
    jump(race, [TURN], [], 'clean');
    race.local.sim.grounded = false;
    const system = race.system(Tricks)!;
    for (let i = 0; i < 100; i++) {
      race.local.pose.pitch += TURN / 100;
      system.tick(race);
    }
    expect(system.atStake(0)).toBe(true);
    race.actions.crash(0, 'racer');
    for (let i = 0; i < 2 / TICK; i++) race.tick();
    expect(system.atStake(0)).toBe(false);
    expect(of('trick').length).toBe(1);
  });
});

describe('boost', () => {
  const boostAfter = (spins: number[], flips: number[], quality: Landing) => {
    const { race } = makeRace();
    jump(race, spins, flips, quality);
    return race.local.boostFor;
  };

  it('is as long as the trick was good', () => {
    expect(boostAfter([TURN], [], 'clean')).toBeCloseTo(1.5);
    expect(boostAfter([], [TURN * 2], 'clean')).toBeCloseTo(3);
    expect(boostAfter([TURN], [TURN], 'clean')).toBeCloseTo(4.5);
    expect(boostAfter([TURN], [TURN], 'sketchy')).toBeCloseTo(2.25);
    expect(boostAfter([TURN], [TURN], 'bad')).toBe(0);
    expect(boostAfter([], [], 'clean')).toBe(0);
  });

  it('has a shortest and a longest', () => {
    expect(boostAfter([TURN], [], 'sketchy')).toBe(0.8);
    expect(boostAfter([TURN * 3], [TURN * 3], 'clean')).toBe(6);
  });

  it('gets longer with the next trick, and the meter shows what is left', () => {
    const { race } = makeRace();
    jump(race, [TURN], [], 'clean');
    jump(race, [], [TURN], 'clean');
    expect(race.local.boostFor).toBeCloseTo(3);
    race.tick();
    expect(race.local.boostMeter).toBeCloseTo(0.5, 1);
    for (let i = 0; i < 3.1 / TICK; i++) race.tick();
    expect([race.local.boostFor, race.local.boostMeter]).toEqual([0, 0]);
  });

  it('works for bots, and leaves remote and finished racers alone', () => {
    const { race, of } = makeRace({ controls: ['local', 'bot', 'remote'] });
    race.local.finishTime = 60;
    for (const id of [0, 1, 2]) jump(race, [TURN], [TURN], 'clean', id);
    expect(of('trick').map((e) => e.racer)).toEqual([1]);
    expect(of('style').map((e) => e.racer)).toEqual([1]);
    expect(of('boost').length).toBe(1);
  });
});

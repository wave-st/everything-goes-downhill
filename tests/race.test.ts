import { describe, expect, it } from 'vitest';
import type { Driver, GameEvent, RaceContext, RaceSetup, RaceSystem, RacerView } from '../src/contracts';
import { Race, type RaceOptions } from '../src/race/race';
import { makeBot } from '../src/race/registry';
import { makeRandom } from '../src/sim/math';
import { TICK } from '../src/sim/skier';
import { isOutOfBounds } from '../src/sim/terrain';
import { createTrack } from '../src/sim/track';

const track = createTrack(1);

const setupOf = (...controls: RacerView['control'][]): RaceSetup => ({
  seed: 1,
  localId: 0,
  racers: controls.map((control, i) => ({ name: `R${i}`, kind: 'ski', hat: 'none', control })),
});

const idle: Driver = () => ({ left: false, right: false, cancel: false });

/** Presses at random, the same way for the same seed. */
function fidget(seed: number): Driver {
  const random = makeRandom(seed);
  let left = false;
  let right = false;
  return (ctx) => {
    if (Math.round(ctx.time / TICK) % 40 === 0) {
      left = random() < 0.5;
      right = random() < 0.5;
    }
    return { left, right, cancel: false };
  };
}

function makeRace(setup: RaceSetup, options: Partial<RaceOptions> = {}) {
  const race = new Race(setup, { track, localDriver: idle, makeBot, ...options });
  const events: GameEvent[] = [];
  race.events.on((e) => events.push(e));
  return { race, events };
}

const seconds = (race: Race, time: number) => {
  for (let i = 0; i < Math.round(time / TICK); i++) race.tick();
};
const count = (events: GameEvent[], type: GameEvent['type']) => events.filter((e) => e.type === type).length;

describe('a race', () => {
  it('of six with the same seed and inputs gives the same result twice', () => {
    const run = () => {
      let seed = 0;
      const { race, events } = makeRace(setupOf('local', 'bot', 'bot', 'bot', 'bot', 'bot'), {
        track: createTrack(1), localDriver: fidget(99), makeBot: () => fidget(++seed),
      });
      for (let t = 0; t < 100; t += TICK) {
        race.tick();
        if (race.time > 20 && race.time < 20 + TICK) race.actions.crash(3, 'racer');
      }
      return { events, racers: race.racers.map((r) => ({ pose: r.pose, vel: r.vel, finishTime: r.finishTime })) };
    };
    const first = run();
    expect(first.events.length).toBeGreaterThan(50);
    expect(run()).toEqual(first);
  });

  it('starts everyone on the track, clear of each other', () => {
    const { race } = makeRace(setupOf('local', 'bot', 'bot', 'bot', 'bot', 'bot'));
    for (const a of race.racers) {
      expect(Math.abs(a.pose.x - track.centerX(a.distance))).toBeLessThan(track.halfWidth(0));
      for (const b of race.racers) {
        if (a !== b) expect(Math.hypot(a.pose.x - b.pose.x, a.pose.z - b.pose.z)).toBeGreaterThan(2);
      }
    }
  });

  it('puts bots that slide off back on the track, without disturbing the others', () => {
    const { race, events } = makeRace(setupOf('local', 'bot', 'bot'), { makeBot: () => idle });
    seconds(race, 60);
    const respawns = events.filter((e) => e.type === 'respawn');
    expect(respawns.length).toBeGreaterThan(1);
    for (const r of race.racers) {
      expect(r.distance).toBeGreaterThan(300);
      expect(r.offTrackFor).toBeLessThan(0.7);
    }
  });

  it('leaves a lone racer who slides off to the restart', () => {
    const { race, events } = makeRace(setupOf('local'));
    // Far up the hillside.
    race.local.sim.reset(300, track.halfWidth(300) + 60);
    seconds(race, 5);
    expect(race.local.sim.outOfBounds).toBe(true);
    expect(count(events, 'respawn')).toBe(0);
  });

  it('gives places and times at the finish', () => {
    const { race, events } = makeRace(setupOf('local', 'bot'));
    race.racers[1].sim.reset(track.length - 60);
    race.racers[0].sim.reset(track.length - 120);
    seconds(race, 12);
    const finishes = events.filter((e) => e.type === 'finish');
    expect(finishes.map((e) => [e.racer, e.place])).toEqual([[1, 1], [0, 2]]);
    expect(race.local.finishTime).toBe(finishes[1].time);
  });

  it('holds everyone until go, but keeps asking drivers and systems', () => {
    let asked = 0;
    let ticked = 0;
    class Counter implements RaceSystem {
      start() {}
      tick() {
        ticked++;
      }
    }
    const { race } = makeRace(setupOf('local'), {
      countdown: 3, systems: [Counter],
      localDriver: (ctx, id, dt) => (asked++, idle(ctx, id, dt)),
    });
    expect(race.time).toBe(-3);
    seconds(race, 3);
    expect(race.time).toBeCloseTo(0);
    expect(race.local.distance).toBeCloseTo(0, 10);
    expect([asked, ticked]).toEqual([360, 360]);
    race.tick();
    expect(race.local.distance).toBeGreaterThan(0);
  });

  it('is silent after dispose, and a new one starts fresh', () => {
    const { race, events } = makeRace(setupOf('local'));
    seconds(race, 10);
    race.dispose();
    const before = events.length;
    race.actions.boost(0, 1);
    expect(events.length).toBe(before);
    expect(makeRace(setupOf('local')).race.local.pose).toEqual(makeRace(setupOf('local')).race.local.pose);
  });
});

describe('systems', () => {
  class Counter implements RaceSystem {
    ticks = 0;
    start(ctx: RaceContext) {
      ctx.events.on((e) => {
        if (e.type === 'jump') ctx.actions.giveItem(e.racer, 'spring');
      });
    }
    tick() {
      this.ticks++;
    }
  }

  it('are made anew for every race, and can be found by others', () => {
    class Missing extends Counter {}
    const a = makeRace(setupOf('local'), { systems: [Counter] }).race;
    seconds(a, 1);
    const b = makeRace(setupOf('local'), { systems: [Counter] }).race;
    expect(a.system(Counter)!.ticks).toBe(120);
    expect(b.system(Counter)!.ticks).toBe(0);
    expect(b.system(Missing)).toBe(null);
  });

  it('may react to an event by changing a racer', () => {
    const { race, events } = makeRace(setupOf('local'), {
      systems: [Counter],
      localDriver: (ctx) => ({ left: ctx.time < 0.5, right: ctx.time < 0.5, cancel: false }),
    });
    seconds(race, 1);
    expect(race.local.item).toBe('spring');
    expect(count(events, 'itemPickup')).toBe(1);
  });
});

describe('actions', () => {
  it('crash: a short stop, back on the track within 4.5 s, then 1.5 s of protection', () => {
    const { race, events } = makeRace(setupOf('local'), { localDriver: fidget(4) });
    seconds(race, 8);
    let speedInEvent = 0;
    race.events.on((e) => {
      if (e.type === 'crash') speedInEvent = race.local.sim.speed;
    });
    race.actions.crash(0, 'obstacle');
    race.actions.crash(0, 'obstacle');
    expect(speedInEvent).toBeGreaterThan(10);
    expect(race.local.sim.speed).toBe(0);
    let down = 0;
    while (race.local.crashed) {
      race.tick();
      down += TICK;
    }
    expect(down).toBeLessThan(4.5);
    expect([count(events, 'crash'), count(events, 'respawn')]).toEqual([1, 1]);
    expect(Math.abs(race.local.pose.x - track.centerX(race.local.distance))).toBeLessThan(1);
    race.actions.crash(0, 'obstacle');
    expect(race.local.crashed).toBe(false);
    seconds(race, 1.45);
    race.actions.crash(0, 'obstacle');
    expect(race.local.crashed).toBe(false);
    seconds(race, 0.1);
    race.actions.crash(0, 'obstacle');
    expect(race.local.crashed).toBe(true);
  });

  it('bad landings and trees crash nobody by themselves: that takes the crash system', () => {
    const { race, events } = makeRace(setupOf('local', 'bot', 'bot', 'bot'), { makeBot: () => fidget(3) });
    seconds(race, 60);
    expect(count(events, 'bump')).toBeGreaterThan(0);
    expect(events.some((e) => e.type === 'land' && e.quality === 'bad')).toBe(true);
    expect(count(events, 'crash')).toBe(0);
  });

  it('respawns everywhere on the track, clear of obstacles', () => {
    const { race } = makeRace(setupOf('local'));
    const { sim } = race.local;
    for (let d = 0; d < track.length; d += 7) {
      sim.reset(d, 40);
      sim.respawn();
      expect(isOutOfBounds(track, sim.pose.x, sim.pose.z)).toBe(false);
      for (const o of track.obstacles) {
        expect(Math.hypot(o.x - sim.pose.x, o.z - sim.pose.z)).toBeGreaterThan(o.radius + 0.45);
      }
    }
  });

  it('place moves a crashed racer only', () => {
    const { race } = makeRace(setupOf('local'));
    const there = { ...race.local.pose, x: 5, z: -50, y: track.height(5, -50) + 2 };
    const vel = { x: 1, y: 2, z: 3 };
    race.actions.place(0, there, vel);
    expect(race.local.pose.x).toBe(0);
    race.actions.crash(0, 'landing');
    race.actions.place(0, there, vel);
    expect(race.local.pose).toEqual(there);
    expect(race.local.vel).toEqual(vel);
    expect(race.local.grounded).toBe(false);
    seconds(race, 4.5);
    expect(race.local.distance).toBeGreaterThan(50);
  });

  it('push: along the snow stays on it, up lifts off', () => {
    const { race } = makeRace(setupOf('local'));
    seconds(race, 0.5);
    const before = race.local.sim.speed;
    race.actions.push(0, 0, 0, -8);
    race.tick();
    expect(race.local.grounded).toBe(true);
    expect(race.local.sim.speed).toBeGreaterThan(before + 6);
    race.actions.push(0, 0, 6, 0);
    race.tick();
    expect(race.local.grounded).toBe(false);
  });

  it('boost makes a racer faster for a while', () => {
    const a = makeRace(setupOf('local'));
    const b = makeRace(setupOf('local'));
    b.race.actions.boost(0, 2.5);
    seconds(a.race, 2);
    seconds(b.race, 2);
    expect(b.race.local.sim.speed).toBeGreaterThan(a.race.local.sim.speed + 1);
    expect(b.race.local.boostFor).toBeCloseTo(0.5);
    seconds(b.race, 1);
    expect(b.race.local.boostFor).toBe(0);
    expect(count(b.events, 'boost')).toBe(1);
  });

  it('use item: one press uses the held item once', () => {
    let item = false;
    const { race, events } = makeRace(setupOf('local'), {
      localDriver: () => ({ left: false, right: false, cancel: false, item }),
    });
    item = true;
    race.tick();
    expect(count(events, 'itemUse')).toBe(0);
    race.actions.giveItem(0, 'banana');
    race.tick();
    race.tick();
    expect(events.filter((e) => e.type === 'itemUse')).toEqual([{ type: 'itemUse', racer: 0, item: 'banana' }]);
    expect(race.local.item).toBe(null);
  });
});

describe('remote racers', () => {
  it('follow what is set from outside and ignore local requests', () => {
    const { race, events } = makeRace(setupOf('local', 'remote'));
    const [, remote] = race.racers;
    const pose = { ...remote.pose, x: 2, z: -30, y: track.height(2, -30) + 3 };
    const vel = { x: 0, y: -9, z: -20 };
    const state = {
      pose, vel, grounded: false, crashed: false, protectedFor: 0, shieldFor: 0, boostFor: 1, boostMeter: 0.5,
      item: 'goat' as const, finishTime: null,
    };
    race.setRemote(1, state);
    race.tick();
    expect(remote.pose).toEqual(pose);
    expect([remote.grounded, remote.item, remote.boostMeter]).toEqual([false, 'goat', 0.5]);
    const landed = { ...pose, z: -31, y: track.height(2, -31) };
    race.setRemote(1, { ...state, pose: landed, grounded: true });
    race.tick();
    expect(remote.sim.prev.z).toBe(-30);
    expect(remote.sim.landings).toBe(1);
    race.actions.crash(1, 'racer');
    race.actions.push(1, 5, 5, 5);
    race.actions.giveItem(1, null);
    seconds(race, 2);
    expect(remote.pose).toEqual(landed);
    expect([remote.crashed, remote.item]).toEqual([false, 'goat']);
    expect(events.filter((e) => 'racer' in e && e.racer === 1)).toEqual([]);

    // The owner leaves: a bot takes over from where they were.
    remote.control = 'bot';
    seconds(race, 1);
    expect(remote.distance).toBeGreaterThan(35);
  });
});

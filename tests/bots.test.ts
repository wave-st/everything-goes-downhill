import { describe, expect, it } from 'vitest';
import type { Driver, GameEvent, RaceSetup, RacerView, Track } from '../src/contracts';
import { Race } from '../src/race/race';
import { systems } from '../src/race/registry';
import { botName, makeBot, type BotLevel } from '../src/sim/bots';
import { firstSlope } from '../src/sim/firstSlope';
import { makeRandom, smoothstep } from '../src/sim/math';
import { makeObstacle } from '../src/sim/obstacles';
import { TICK } from '../src/sim/skier';
import { kickerHeights, makeKicker, surfaceNormal } from '../src/sim/terrain';

const LEVELS: BotLevel[] = ['easy', 'normal', 'hard'];

interface Shape {
  center(d: number): number;
  half(d: number): number;
  /** Metres between obstacles on the track; 0 for none. */
  trees: number;
  /** Metres between kickers; 0 for none. */
  kickers: number;
}

function makeTrack({ center, half, trees, kickers: every }: Shape): Track {
  const length = 1100;
  const random = makeRandom(5);
  const centerX = (d: number) => smoothstep(0, 120, d) * center(d);
  const kickers = [];
  for (let d = 130; every > 0 && d < length - 60; d += every) {
    kickers.push(makeKicker(centerX, d, random() * 12 - 6, 1.6 + random() * 2.4, 12, 4.5));
  }
  const extra = kickerHeights(kickers);
  const baseHeight = (x: number, z: number) => {
    const wall = Math.max(0, Math.abs(x - centerX(-z)) - half(-z));
    return 0.36 * z + (0.85 * wall * wall) / (wall + 14);
  };
  const height = (x: number, z: number) => baseHeight(x, z) + extra(x, z);
  const obstacles = [];
  const add = (d: number, u: number) => (
    makeObstacle('tree', centerX(d) + u, baseHeight(centerX(d) + u, -d), -d, 0.8 + random() * 0.8, 0)
  );
  for (let d = 0; d < length; d += 6) {
    for (const side of [-1, 1]) obstacles.push(add(d, side * (half(d) + 5 + 30 * random())));
  }
  for (let d = 150; trees > 0 && d < length; d += trees) obstacles.push(add(d, (random() * 2 - 1) * half(d)));
  return {
    seed: 1, length, obstacles, kickers, itemBoxes: [], avalanches: [], ravines: [], ice: [], centerX, halfWidth: half, height, baseHeight,
    normalAt: (x, z, out) => surfaceNormal(height, x, z, out),
  };
}

const TRACKS: Record<string, Track> = {
  'the first slope': firstSlope(1),
  'tight bends': makeTrack({ center: (d) => 45 * Math.sin(d / 60), half: () => 13, trees: 0, kickers: 0 }),
  narrows: makeTrack({ center: (d) => 35 * Math.sin(d / 110), half: (d) => 9 + 4 * Math.cos(d / 70), trees: 0, kickers: 0 }),
  'a tree field': makeTrack({ center: (d) => 30 * Math.sin(d / 150), half: () => 16, trees: 12, kickers: 0 }),
  'many kickers': makeTrack({ center: (d) => 30 * Math.sin(d / 150), half: () => 13, trees: 0, kickers: 95 }),
};

const setupOf = (seed: number, controls: RacerView['control'][]): RaceSetup => ({
  seed, localId: 0, racers: controls.map((control) => ({ name: '', kind: 'ski', hat: 'none', control })),
});
const BOTS: RacerView['control'][] = ['bot', 'bot', 'bot', 'bot', 'bot'];
const nobody: Driver = () => ({ left: false, right: false, cancel: false });

/** Races until everyone is down, or for `limit` seconds. */
function race(track: Track, seed: number, level: BotLevel, limit = 170, watch?: (race: Race) => void) {
  const race = new Race(setupOf(seed, BOTS), {
    track, localDriver: nobody, makeBot: (s, id) => makeBot(s, id, level),
  });
  const events: GameEvent[] = [];
  race.events.on((e) => events.push(e));
  while (race.time < limit && race.racers.some((r) => r.finishTime === null)) {
    race.tick();
    watch?.(race);
  }
  return { race, events };
}

describe('bots', () => {
  for (const [name, track] of Object.entries(TRACKS)) {
    it(`all finish, and better levels are faster: ${name}`, () => {
      const average = LEVELS.map((level) => {
        let sum = 0;
        for (let seed = 1; seed <= 4; seed++) {
          for (const r of race(track, seed, level).race.racers) {
            expect(r.finishTime).not.toBeNull();
            sum += r.finishTime!;
          }
        }
        return sum / 20;
      });
      console.log(`${name}: ${average.map((t) => t.toFixed(1)).join(' / ')} s`);
      expect(average[0]).toBeGreaterThan(average[1] + 1);
      expect(average[1]).toBeGreaterThan(average[2] + 1);
    }, 20_000);
  }

  it('leave room for a beginner to win, and make a good rider work', () => {
    // A tidy scripted run of the first slope takes 78 s, and a timid one 92 s.
    const times = (level: BotLevel) => [1, 2, 3, 4].flatMap((seed) => (
      race(TRACKS['the first slope'], seed, level).race.racers.map((r) => r.finishTime!)
    ));
    const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
    expect(mean(times('easy'))).toBeGreaterThan(85);
    expect(mean(times('hard'))).toBeLessThan(74);
  }, 20_000);

  it('only now and then land badly', () => {
    let bad = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const { events } = race(TRACKS['the first slope'], seed, 'normal');
      bad += events.filter((e) => e.type === 'land' && e.quality === 'bad').length;
    }
    expect(bad / 30).toBeLessThan(0.5);
  }, 20_000);

  it('race the same way for the same seed', () => {
    const run = () => race(TRACKS['many kickers'], 3, 'normal').race.racers.map((r) => ({ ...r.pose, t: r.finishTime }));
    expect(run()).toEqual(run());
  });

  it('press like a person: no flicker, and never faster than fingers can', () => {
    const last = BOTS.map(() => ({ hand: 0, since: 0 }));
    let shortest = Infinity;
    let presses = 0;
    let time = 0;
    const watching = (seed: number, id: number): Driver => {
      const bot = makeBot(seed, id, 'hard');
      return (ctx, me, dt) => {
        const input = bot(ctx, me, dt);
        const hand = (input.left ? 1 : 0) + (input.right ? 2 : 0);
        time += dt;
        if (hand !== last[id].hand) {
          if (last[id].since > 0) shortest = Math.min(shortest, ctx.time - last[id].since);
          if (hand) presses++;
          last[id] = { hand, since: ctx.time };
        }
        return input;
      };
    };
    const race = new Race(setupOf(2, BOTS), {
      track: TRACKS['the first slope'], localDriver: nobody, makeBot: watching,
    });
    while (race.time < 60) race.tick();
    expect(shortest).toBeGreaterThan(0.09);
    expect(presses / time).toBeLessThan(2);
  });

  it('spread out instead of riding in one line', () => {
    let spread = 0;
    let n = 0;
    race(TRACKS['the first slope'], 1, 'normal', 60, (r) => {
      if (r.time < 5) return;
      const u = r.racers.map((x) => x.pose.x - r.track.centerX(x.distance));
      spread += Math.max(...u) - Math.min(...u);
      n++;
    });
    expect(spread / n).toBeGreaterThan(6);
  });

  it('carry on after a crash', () => {
    let crashes = 0;
    const { race: r } = race(TRACKS['tight bends'], 1, 'normal', 170, (now) => {
      if (Math.round(now.time / TICK) % 1200 !== 0) return;
      for (const racer of now.racers) now.actions.crash(racer.id, 'racer');
      crashes++;
    });
    expect(crashes).toBeGreaterThan(3);
    for (const racer of r.racers) expect(racer.finishTime).not.toBeNull();
  });

  it('try harder when far behind the player than when far ahead', () => {
    const time = (playerAt: number) => {
      let sum = 0;
      for (let seed = 1; seed <= 8; seed++) {
        const race = new Race(setupOf(seed, ['remote', ...BOTS]), {
          track: TRACKS['tight bends'], localDriver: nobody, makeBot: (s, id) => makeBot(s, id),
        });
        const { racers } = race;
        const player = racers[0];
        while (race.time < 170 && racers.some((r) => r !== player && r.finishTime === null)) {
          const pose = { ...player.pose, z: -(racers[1].distance + playerAt) };
          if (Math.round(race.time / TICK) % 12 === 0) {
            race.setRemote(0, { ...remote, pose, vel: { x: 0, y: 0, z: -30 } });
          }
          race.tick();
        }
        for (const r of racers) if (r !== player) sum += r.finishTime!;
      }
      return sum / 40;
    };
    const [chasing, leading] = [time(300), time(-300)];
    console.log(`far behind the player ${chasing.toFixed(1)} s, far ahead ${leading.toFixed(1)} s`);
    expect(chasing).toBeLessThan(leading - 1);
  }, 20_000);

  it('use an item once, after a varied wait', () => {
    const waits: number[] = [];
    for (let seed = 1; seed <= 4; seed++) {
      const race = new Race(setupOf(seed, BOTS), { track: TRACKS['tight bends'], localDriver: nobody, makeBot });
      race.events.on((e) => {
        if (e.type === 'itemUse') waits.push(race.time - 5);
      });
      while (race.time < 25) {
        race.tick();
        if (Math.abs(race.time - 5) < TICK / 2) for (const r of race.racers) race.actions.giveItem(r.id, 'spring');
      }
    }
    expect(waits.length).toBe(20);
    expect(Math.min(...waits)).toBeGreaterThan(0.8);
    expect(Math.max(...waits)).toBeLessThan(12);
    expect(Math.max(...waits) - Math.min(...waits)).toBeGreaterThan(2);
  });

  it('do not hold on to a shield that they never need', () => {
    const race = new Race({ ...setupOf(2, ['bot', 'bot']), items: ['shield'] }, { track: TRACKS['tight bends'], localDriver: nobody, makeBot, systems });
    for (const r of race.racers) race.actions.giveItem(r.id, 'shield');
    let used = 0;
    race.events.on((e) => void (used += Number(e.type === 'itemUse')));
    while (race.time < 40) race.tick();
    expect(used).toBeGreaterThanOrEqual(2);
  });

  it('get different names, the same ones for the same seed', () => {
    for (let seed = 1; seed < 100; seed++) {
      const names = [0, 1, 2, 3, 4, 5].map((slot) => botName(seed, slot));
      expect(new Set(names).size).toBe(6);
      expect(names).toEqual([0, 1, 2, 3, 4, 5].map((slot) => botName(seed, slot)));
    }
  });
});

const remote = {
  grounded: true, crashed: false, protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime: null,
};

describe('a racer who gets nowhere, such as between two trees,', () => {
  it('is put back on the track when there are others, and not when alone', () => {
    const track = TRACKS['tight bends'];
    const respawns = (controls: RacerView['control'][]) => {
      const race = new Race(setupOf(1, controls), { track, localDriver: nobody, makeBot: () => nobody });
      let n = 0;
      race.events.on((e) => {
        if (e.type === 'respawn' && e.racer === 0) n++;
      });
      const stand = race.racers[0].sim;
      while (race.time < 3.5) {
        stand.vel.x = stand.vel.z = 0;
        race.tick();
      }
      return n;
    };
    expect(respawns(['local', 'bot'])).toBe(1);
    expect(respawns(['local'])).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import type { AvalancheLane, GameEvent, RaceSetup, Track } from '../src/contracts';
import { Race } from '../src/race/race';
import { systems } from '../src/race/registry';
import { type Ball, ballAt, makeBall } from '../src/sim/avalanche';
import { makeBot } from '../src/sim/bots';
import { TICK } from '../src/sim/skier';
import { generateTrack, inFlightPath } from '../src/sim/trackGenerator';
import { modeMix, readMix } from '../src/sim/trackMix';

const tracks = [2, 3, 4, 5, 6, 7, 8, 9].flatMap((seed) => (
  [generateTrack(seed, 'quick', modeMix('quick')), generateTrack(seed, 'normal', readMix('avalanches:3,trees:20,width:1.5')),
    generateTrack(seed, 'hard', modeMix('hard'))]
));
const zones = tracks.flatMap((track) => track.avalanches.map((zone) => ({ track, zone })));
/** A ball `t` seconds after it set off. */
const rolling = (track: Track, lane: AvalancheLane, t: number, out: Ball) => (
  ballAt(track, lane, (t % lane.period) - lane.phase, out, Math.floor(t / lane.period))
);
const nobody = () => ({ left: false, right: false, cancel: false });

describe('avalanche zones', () => {
  it('are there when asked for, and differ from map to map', () => {
    expect(generateTrack(2, 'quick').avalanches).toEqual([]);
    for (const track of tracks) expect(track.avalanches.length).toBeGreaterThan(0);
    expect(new Set(tracks.map((t) => t.avalanches[0].from)).size).toBe(tracks.length);
    expect(JSON.stringify(generateTrack(2, 'quick', modeMix('quick')))).toBe(JSON.stringify(tracks[0]));
  });

  it('take less than 10 seconds, and do not overlap', () => {
    for (const { zone } of zones) {
      expect((zone.to - zone.from) / 28).toBeLessThan(10.1);
      expect((zone.to - zone.from) / 28).toBeGreaterThan(4);
    }
    for (const t of tracks) {
      for (let i = 1; i < t.avalanches.length; i++) expect(t.avalanches[i].from).toBeGreaterThan(t.avalanches[i - 1].to);
      expect(t.avalanches[t.avalanches.length - 1].to).toBeLessThan(t.length - 100);
    }
  });

  it('keep their snowballs inside, off the jumps and away from everything that stands', () => {
    const ball = makeBall();
    for (const { track, zone } of zones) {
      const near = track.obstacles.filter((o) => -o.z > zone.from - 5 && -o.z < zone.to + 5);
      for (const lane of zone.lanes) {
        for (let t = 0.01; t < lane.lasts; t += 0.05) {
          if (!rolling(track, lane, t, ball)) continue;
          expect(-ball.z - ball.radius).toBeGreaterThan(zone.from);
          expect(-ball.z + ball.radius).toBeLessThan(zone.to);
          for (const o of near) {
            // On the far hillside a ball is about to break up.
            if (Math.hypot(o.x - ball.x, o.z - ball.z) < o.radius + ball.radius) throw new Error(`through a ${o.kind}, seed ${track.seed}`);
          }
          if (Math.abs(ball.u) < track.halfWidth(-ball.z) && track.kickers.some((k) => inFlightPath(k, ball.x, ball.z))) {
            throw new Error(`where people land, seed ${track.seed}`);
          }
        }
      }
    }
  });

  it('are predictable: every ball follows the last one, and can be seen for 2 seconds before it reaches the piste', () => {
    const [a, b] = [makeBall(), makeBall()];
    for (const { track, zone } of zones) {
      for (const lane of zone.lanes) {
        let seen = 0;
        for (let t = 0.01; t < lane.lasts - 0.01; t += 0.1) {
          expect(rolling(track, lane, t, a)).toBe(true);
          ballAt(track, lane, (t % lane.period) - lane.phase + 9 * lane.period, b, Math.floor(t / lane.period));
          expect(b.x).toBeCloseTo(a.x, 5);
          expect(b.z).toBeCloseTo(a.z, 5);
          if (Math.abs(a.u) < track.halfWidth(-a.z) && !seen) seen = t;
        }
        expect(seen).toBeGreaterThan(2);
      }
      // Room between two lanes.
      for (let i = 1; i < zone.lanes.length; i++) expect(zone.lanes[i].d - zone.lanes[i - 1].d).toBeGreaterThan(15);
    }
  });
});

describe('a snowball', () => {
  const track = tracks[0];
  const zone = track.avalanches[0];
  const lane = zone.lanes[1];
  const setup = (control: 'local' | 'remote'): RaceSetup => ({
    seed: track.seed, localId: 0, racers: [{ name: 'me', kind: 'ski', hat: 'none', control }],
  });
  /** Stands still in the way of a lane for one round. */
  const wait = (control: 'local' | 'remote', beside: number) => {
    const race = new Race(setup(control), { track, localDriver: nobody, makeBot, systems });
    const events: GameEvent[] = [];
    race.events.on((e) => events.push(e));
    const ball = makeBall();
    let time = 0;
    // The first ball is far enough after half a minute at most.
    const isThere = () => Array.from({ length: lane.balls }, (_, which) => which)
      .some((which) => ballAt(track, lane, time, ball, which) && Math.abs(ball.u) < 1);
    while (time < 30 && !isThere()) time += TICK;
    const x = ball.x;
    const z = ball.z + beside;
    race.skip(time - 1);
    for (let i = 0; i < 1.5 / TICK && events.length === 0; i++) {
      const { sim } = race.local;
      sim.reset(-z, x - track.centerX(-z));
      race.tick();
    }
    return { events, race };
  };

  it('knocks over whoever stands in its way, and pushes them along', () => {
    const { events, race } = wait('local', 0);
    expect(events).toContainEqual({ type: 'crash', racer: 0, cause: 'avalanche' });
    expect(race.local.crashed).toBe(true);
  });

  it('misses whoever is beside its lane, and leaves racers of other browsers to them', () => {
    expect(wait('local', 9).events).toEqual([]);
    expect(wait('remote', 0).events).toEqual([]);
  });
});

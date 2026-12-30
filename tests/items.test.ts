import { describe, expect, it } from 'vitest';
import type { GameEvent, ItemId, RaceContext, RaceSetup } from '../src/contracts';
import { Race } from '../src/race/race';
import { makeBot, systems } from '../src/race/registry';
import { makeBall } from '../src/sim/avalanche';
import { BOOST_TIME, GAME_ITEMS, Items, SNOWBALL_RANGE, SNOWBALL_SPEED, drawItem, makeThreat, snowballAt } from '../src/sim/items';
import { TICK } from '../src/sim/skier';
import { createTrack } from '../src/sim/track';

const track = createTrack(2);
const nobody = () => ({ left: false, right: false, cancel: false });

/** Riders who stay where they are put. Everybody is far apart at first. */
function stage(count = 3, { items = GAME_ITEMS as readonly ItemId[], remotes = [] as number[] } = {}) {
  const racers: RaceSetup['racers'] = Array.from({ length: count }, (_, i) => ({
    name: `${i}`, kind: 'ski', hat: 'none', control: remotes.includes(i) ? 'remote' : i === 0 ? 'local' : 'bot',
  }));
  const race = new Race({ seed: 2, items, localId: 0, racers }, { track, localDriver: nobody, makeBot: () => nobody, systems });
  const events: GameEvent[] = [];
  race.events.on((e) => events.push(e));
  const spots = racers.map((_, i) => ({ d: 200 + i * 100, u: 0, up: 0 }));
  const step = (seconds: number) => {
    for (let t = 0; t < seconds; t += TICK) {
      for (const r of race.racers) {
        if (r.crashed || r.control === 'remote') continue;
        const { d, u, up } = spots[r.id];
        r.sim.reset(d, u);
        r.stuckFor = 0; // or the race puts them back
        r.sim.pose.y += up;
        r.sim.vel.x = r.sim.vel.y = r.sim.vel.z = 0;
      }
      race.tick();
    }
  };
  step(0.05);
  return { race, events, spots, step, items: race.system(Items)! };
}
const crashes = (events: GameEvent[]) => events.filter((e) => e.type === 'crash');

describe('item boxes', () => {
  it('give the first racer other items than the last, and only items that are switched on', () => {
    const share = (items: readonly ItemId[], behind: number) => {
      const n = { banana: 0, snowball: 0, shield: 0, missile: 0, boost: 0 };
      for (let i = 0; i < 1000; i++) n[drawItem(items, behind, i / 1000)!]++;
      return n;
    };
    const first = share(GAME_ITEMS, 0);
    const last = share(GAME_ITEMS, 1);
    expect(first).toMatchObject({ snowball: 0, missile: 0 });
    for (const item of ['banana', 'shield'] as const) expect(first[item]).toBeGreaterThan(last[item]);
    for (const item of ['snowball', 'missile', 'boost'] as const) expect(last[item]).toBeGreaterThan(first[item]);
    for (let on = 1; on < 1 << GAME_ITEMS.length; on++) {
      const items = GAME_ITEMS.filter((_, i) => on & (1 << i));
      for (const behind of [0, 0.5, 1]) {
        for (const [item, n] of Object.entries(share(items, behind))) if (n > 0) expect(items).toContain(item);
      }
    }
    // Somebody has to get it.
    expect(share(['snowball'], 0).snowball).toBe(1000);
    expect(drawItem([], 0.5, 0.5)).toBeNull();
  });

  it('are gone for a moment once touched, and nobody gets a second item', () => {
    const { race, events, spots, step, items } = stage(2);
    const box = track.itemBoxes[2];
    spots[0] = { d: -box.z, u: box.x - track.centerX(-box.z), up: 0 };
    step(0.1);
    const { item } = race.local;
    expect(item).not.toBeNull();
    expect(items.boxFrom[2]).toBeGreaterThan(race.time + 3);
    step(5);
    expect(race.local.item).toBe(item);
    expect(events.filter((e) => e.type === 'itemPickup')).toHaveLength(1);
  });

  it('do nothing in a race without items', () => {
    const { race, spots, step } = stage(2, { items: [] });
    const box = track.itemBoxes[2];
    spots[0] = { d: -box.z, u: box.x - track.centerX(-box.z), up: 0 };
    step(0.5);
    expect(race.local.item).toBeNull();
  });
});

describe('a banana', () => {
  const drop = (options = {}) => {
    const all = stage(3, options);
    all.race.events.emit({ type: 'itemUse', racer: 0, item: 'banana' });
    return all;
  };

  it('lies behind its owner, who is safe, and knocks over the next one, once', () => {
    const { events, spots, step } = drop();
    expect(events.filter((e) => e.type === 'banana')).toHaveLength(1);
    spots[0].d = 197;
    step(0.1);
    expect(crashes(events)).toEqual([]);
    spots[0].d = 250;
    spots[1].d = 197;
    step(0.1);
    expect(crashes(events)).toEqual([{ type: 'crash', racer: 1, cause: 'banana', by: 0 }]);
    spots[2].d = 197;
    step(0.1);
    expect(crashes(events)).toHaveLength(1);
  });

  it('misses whoever jumps over it, and racers of other browsers are left to them', () => {
    const jumping = drop();
    jumping.spots[1] = { d: 197, u: 0, up: 1.5 };
    jumping.step(0.1);
    expect(crashes(jumping.events)).toEqual([]);

    const remote = drop({ remotes: [1] });
    const { race } = remote;
    const pose = { ...race.racers[1].pose, x: track.centerX(197), z: -197, y: track.height(track.centerX(197), -197) };
    race.setRemote(1, { ...race.racers[1], pose, vel: { x: 0, y: 0, z: 0 }, grounded: true });
    remote.step(0.1);
    expect(remote.events.some((e) => e.type === 'itemGone')).toBe(false);
  });
});

describe('a snowball', () => {
  it('grows, keeps its line through the bends, and breaks up in the end', () => {
    const s = { id: 0, live: true, from: 100, side: 4, at: 10 };
    const ball = makeBall();
    expect(snowballAt(track, s, 9.9, ball)).toBe(false);
    let radius = 0;
    let furthest = 0;
    for (let t = 0; t < SNOWBALL_RANGE / SNOWBALL_SPEED - 0.25; t += 0.1) {
      expect(snowballAt(track, s, 10 + t, ball)).toBe(true);
      expect(ball.radius).toBeGreaterThan(radius);
      radius = ball.radius;
      expect(ball.u).toBe(4);
      furthest = Math.max(furthest, Math.abs(track.centerX(-ball.z) - track.centerX(100)));
    }
    expect(furthest).toBeGreaterThan(5);
    expect(radius).toBeGreaterThan(2.8);
    expect(snowballAt(track, s, 10.01 + SNOWBALL_RANGE / SNOWBALL_SPEED, ball)).toBe(false);
  });

  it('knocks over everybody on its line and nobody beside it', () => {
    const { race, events, spots, step } = stage(4);
    spots[1] = { d: 260, u: 0.3, up: 0 };
    spots[2] = { d: 330, u: 9, up: 0 };
    spots[3] = { d: 400, u: -0.5, up: 0 };
    step(0.02);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'snowball' });
    step(5);
    expect(crashes(events)).toEqual([1, 3].map((racer) => ({ type: 'crash', racer, cause: 'snowball', by: 0 })));
  });

  it('is announced to everyone it comes up to, with the side on which it passes', () => {
    const { race, spots, step, items } = stage(5);
    spots[1] = { d: 280, u: 0, up: 0 };
    spots[2] = { d: 280, u: 8, up: 0 };
    spots[3] = { d: 280, u: -8, up: 0 };
    spots[4] = { d: 190, u: 0, up: 0 };
    step(0.02);
    const threat = makeThreat();
    const sides = () => race.racers.map((r) => (items.threat(race, r, threat) ? threat.side : null));
    expect(sides()).toEqual([null, null, null, null, null]);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'snowball' });
    step(TICK);
    expect(sides()).toEqual([null, 0, -1, 1, null]);
    items.threat(race, race.racers[1], threat);
    expect(threat.in).toBeCloseTo(76 / SNOWBALL_SPEED, 1);
    // Far ahead: not yet.
    spots[1].d = 500;
    step(TICK);
    expect(items.threat(race, race.racers[1], threat)).toBe(false);
  });
});

describe('a missile', () => {
  const blasts = (events: GameEvent[]) => events.filter((e) => e.type === 'blast');

  it('flies over everybody to the first racer, and only its explosion knocks over those around', () => {
    const { race, events, spots, step } = stage(6);
    spots[1] = { d: 300, u: 0, up: 0 }; // right under its path
    spots[2] = { d: 500, u: 1, up: 0 }; // the first
    spots[3] = { d: 498, u: 3, up: 0 }; // close by
    spots[4] = { d: 498, u: -7, up: 0 }; // not close enough
    spots[5] = { d: 497, u: 1, up: 0 }; // close by, but only just back from a crash
    step(0.02);
    race.racers[5].protectedFor = 60;
    race.events.emit({ type: 'itemUse', racer: 0, item: 'missile' });
    expect(events).toContainEqual(expect.objectContaining({ type: 'missile', racer: 0, target: 2 }));
    step(1);
    expect(crashes(events)).toEqual([]);
    step(5);
    expect(blasts(events)).toHaveLength(1);
    expect(crashes(events).map((e) => e.type === 'crash' && [e.racer, e.cause, e.by])).toEqual([[2, 'missile', 0], [3, 'missile', 0]]);
  });

  it('spares whoever launched it, and warns only its target', () => {
    const { race, events, spots, step, items } = stage(3);
    spots[0] = { d: 300, u: 0, up: 0 };
    spots[1] = { d: 302, u: 0, up: 0 };
    spots[2] = { d: 250, u: 0, up: 0 };
    step(0.02);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'missile' });
    step(0.5);
    // Even from close by there is time to see it coming.
    expect(blasts(events)).toEqual([]);
    const threat = makeThreat();
    expect(race.racers.map((r) => items.threat(race, r, threat))).toEqual([false, true, false]);
    items.threat(race, race.racers[1], threat);
    expect(threat).toMatchObject({ item: 'missile', side: 0 });
    step(1);
    expect(crashes(events).map((e) => 'racer' in e && e.racer)).toEqual([1]);
  });

  it('is stopped by a shield, misses high jumpers, and flies straight on without anybody ahead', () => {
    const shielded = stage(2);
    shielded.race.events.emit({ type: 'itemUse', racer: 0, item: 'missile' });
    shielded.race.events.emit({ type: 'itemUse', racer: 1, item: 'shield' });
    shielded.step(4);
    expect(shielded.events).toContainEqual(expect.objectContaining({ type: 'itemGone', racer: 1, item: 'missile' }));
    expect(crashes(shielded.events)).toEqual([]);

    const jumper = stage(2);
    jumper.spots[1].up = 6;
    jumper.race.events.emit({ type: 'itemUse', racer: 0, item: 'missile' });
    jumper.step(4);
    expect(blasts(jumper.events)).toHaveLength(1);
    expect(crashes(jumper.events)).toEqual([]);

    const first = stage(2);
    first.race.events.emit({ type: 'itemUse', racer: 1, item: 'missile' });
    expect(first.events).toContainEqual(expect.objectContaining({ type: 'missile', racer: 1, target: null }));
    first.step(4);
    expect(blasts(first.events)).toHaveLength(1);
    expect(crashes(first.events)).toEqual([]);
  });

  /** A real ride on open snow, with a turn that begins some seconds before the missile arrives. */
  const ride = (from: number, turnAt: number | null, side: 'left' | 'right') => {
    const racers: RaceSetup['racers'] = (['local', 'bot'] as const).map((control) => ({ name: control, kind: 'ski', hat: 'none', control }));
    let turning = 0;
    const localDriver = (ctx: RaceContext) => {
      const missile = ctx.system(Items)!.missiles.find((m) => m.live);
      if (turnAt !== null && missile && missile.left < turnAt) turning = 1;
      return { ...nobody(), [side]: turning > 0 };
    };
    const race = new Race({ seed: 2, items: GAME_ITEMS, localId: 0, racers }, { track, localDriver, makeBot: () => nobody, systems });
    race.local.sim.reset(from, 0);
    race.local.sim.vel.z *= 2.5;
    race.local.sim.vel.y *= 2.5;
    race.racers[1].sim.reset(from - 60, 0);
    let gone = false;
    let hit = false;
    race.events.on((e) => {
      if (e.type === 'crash' && e.racer === 0) hit = e.cause === 'missile';
      if (e.type === 'blast') gone = true;
    });
    race.events.emit({ type: 'itemUse', racer: 1, item: 'missile' });
    while (race.time < 4 && !gone) race.tick();
    expect(gone).toBe(true);
    return { hit };
  };

  it('hits whoever rides on, but not whoever turns away suddenly at the right moment', () => {
    const spots = [...new Set(track.itemBoxes.map((b) => -b.z))].slice(0, 5);
    const all = (turnAt: number | null) => spots.flatMap((d) => (['left', 'right'] as const).map((side) => ride(d, turnAt, side).hit));
    expect(all(null)).not.toContain(false);
    expect(all(1)).not.toContain(true);
    // Too late.
    expect(all(0.3)).not.toContain(false);
  });
});

describe('a boost', () => {
  it('gives its three seconds once, on top of a boost from tricks, up to the longest one', () => {
    const { race, step } = stage(2);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'boost' });
    expect(race.local.boostFor).toBe(BOOST_TIME);
    step(1);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'boost' });
    expect(race.local.boostFor).toBeCloseTo(BOOST_TIME * 2 - 1, 1);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'boost' });
    expect(race.local.boostFor).toBe(6);
    step(6.1);
    expect(race.local.boostFor).toBe(0);
  });
});

describe('a shield', () => {
  it('destroys snowballs and bananas for 5 seconds, and stops nothing else', () => {
    const { race, events, spots, step, items } = stage(3);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'banana' });
    race.events.emit({ type: 'itemUse', racer: 1, item: 'shield' });
    expect(race.racers[1].shieldFor).toBe(5);
    spots[1].d = 197;
    step(0.1);
    spots[1].d = 230;
    race.events.emit({ type: 'itemUse', racer: 0, item: 'snowball' });
    step(1);
    expect(events.filter((e) => e.type === 'itemGone').map((e) => e.type === 'itemGone' && e.item)).toEqual(['banana', 'snowball']);
    expect(items.snowballs.some((s) => s.live)).toBe(false);
    expect(crashes(events)).toEqual([]);
    for (const cause of ['obstacle', 'avalanche', 'landing'] as const) {
      race.racers[1].crashed = false;
      race.racers[1].shieldFor = 5;
      race.actions.crash(1, cause);
      expect(events[events.length - 1]).toEqual({ type: 'crash', racer: 1, cause });
    }
  });

  it('runs out', () => {
    const { race, events, spots, step } = stage(2);
    race.events.emit({ type: 'itemUse', racer: 1, item: 'shield' });
    step(5.1);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'banana' });
    spots[1].d = 197;
    step(0.1);
    expect(crashes(events)).toHaveLength(1);
  });

  it('is not needed right after a crash', () => {
    const { race, events, spots, step } = stage(2);
    race.events.emit({ type: 'itemUse', racer: 0, item: 'banana' });
    race.racers[1].protectedFor = 1;
    spots[1].d = 197;
    step(0.5);
    expect(events.some((e) => e.type === 'crash' || e.type === 'itemGone')).toBe(false);
  });
});

it('bots pick up, use and get hit by items', () => {
  const n: Record<string, number> = {};
  for (const seed of [2, 3, 4, 5]) {
    const racers: RaceSetup['racers'] = Array.from({ length: 6 }, (_, i) => ({ name: `${i}`, kind: 'ski', hat: 'none', control: 'bot' }));
    const race = new Race({ seed, items: GAME_ITEMS, localId: 0, racers }, { track: createTrack(seed), localDriver: nobody, makeBot, systems });
    race.events.on((e) => {
      const key = e.type === 'itemPickup' || e.type === 'itemUse' ? `${e.type} ${e.item}` : e.type === 'crash' ? `crash ${e.cause}` : e.type;
      n[key] = (n[key] ?? 0) + 1;
    });
    while (race.time < 200 && race.racers.some((r) => r.finishTime === null)) race.tick();
    expect(race.racers.every((r) => r.finishTime !== null)).toBe(true);
  }
  console.log(n);
  for (const item of GAME_ITEMS) expect(n[`itemUse ${item}`], item).toBeGreaterThan(0);
  expect((n['crash banana'] ?? 0) + (n['crash snowball'] ?? 0)).toBeGreaterThan(0);
}, 60_000);

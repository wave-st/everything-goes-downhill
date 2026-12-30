import { describe, expect, it } from 'vitest';
import type { RaceSetup, Track } from '../src/contracts';
import { Race } from '../src/race/race';
import { makeBot, systems } from '../src/race/registry';
import { WAY_AROUND, iceAt } from '../src/sim/ice';
import { SkierSim, TICK } from '../src/sim/skier';
import { generateTrack } from '../src/sim/trackGenerator';
import { MODES, modeMix } from '../src/sim/trackMix';

const trackOf = (seed: number, mode: (typeof MODES)[number], isWild = true, isTwisty = false) =>
  generateTrack(seed, mode, modeMix(mode, { items: ['banana'], twisty: isTwisty, wild: isWild }));
const seeds = Array.from({ length: 25 }, (_, i) => i + 2);
const none = { left: false, right: false, cancel: false };

describe('ice patches', () => {
  it('come only with a wild mountain, and change nothing else but trees and rocks in the way', () => {
    for (const mode of MODES) {
      const [wild, usual, again] = [trackOf(5, mode), trackOf(5, mode, false), trackOf(5, mode)];
      expect(usual.ice).toEqual([]);
      expect(wild.ice.length).toBeGreaterThan(2);
      expect(again.ice).toEqual(wild.ice);
      for (const key of ['length', 'sections', 'itemBoxes', 'avalanches', 'ravines', 'kickers'] as const) {
        expect(wild[key], key).toEqual(usual[key]);
      }
      expect(usual.obstacles).toEqual(expect.arrayContaining([...wild.obstacles]));
      expect(wild.obstacles.length).toBeGreaterThan(usual.obstacles.length * 0.9);
      for (let d = 0; d < wild.length; d += 50) expect(wild.height(wild.centerX(d) + 3, -d)).toBe(usual.height(usual.centerX(d) + 3, -d));
    }
  });

  it('leave a way around, and lie where riders are on the snow', () => {
    for (const [mode, isTwisty] of MODES.flatMap((m) => [[m, false], [m, true]] as const)) {
      let count = 0;
      for (const seed of seeds) {
        const track = trackOf(seed, mode, true, isTwisty);
        count += track.ice.length;
        let before = 0;
        for (const { d, u, halfLength, halfWidth } of track.ice) {
          const name = `${mode}, seed ${seed}, ${Math.round(d)} m`;
          const [from, to] = [d - halfLength, d + halfLength];
          expect(from, name).toBeGreaterThan(before);
          before = to;
          for (let at = from; at <= to; at += 2) {
            expect(track.halfWidth(at) + Math.abs(u) - halfWidth, name).toBeGreaterThan(WAY_AROUND - 0.5);
            expect(track.halfWidth(at) - Math.abs(u) - halfWidth, name).toBeGreaterThan(-0.3);
          }
          expect(track.ravines.some((r) => to > r.from && from < r.to), name).toBe(false);
          expect(track.avalanches.some((a) => to > a.from && from < a.to), name).toBe(false);
          expect(track.kickers.some((k) => to > k.d - k.length && from < k.d && Math.abs(k.u - u) < k.halfWidth + halfWidth), name).toBe(false);
          expect(track.obstacles.some((o) => iceAt(track, o.x, o.z)), name).toBe(false);
        }
      }
      if (isTwisty) expect(count / seeds.length, `${mode}, twisty`).toBeGreaterThan(1);
      else expect(count / seeds.length, mode).toBeGreaterThan(mode === 'normal' ? 8 : 4);
    }
  });
});

describe('riding on ice', () => {
  /** A plain slope, with or without ice from 60 m to 140 m. */
  const slope = (hasIce: boolean): Track => {
    const s = 0.35;
    const height = (_: number, z: number) => z * s;
    return {
      seed: 1, length: 1000, obstacles: [], kickers: [], itemBoxes: [], avalanches: [], ravines: [],
      ice: hasIce ? [{ d: 100, u: 0, halfLength: 40, halfWidth: 60 }] : [],
      centerX: () => 0, halfWidth: () => 100, height, baseHeight: height,
      normalAt: (_x, _z, out) => Object.assign(out, { x: 0, y: 1 / Math.hypot(1, s), z: -s / Math.hypot(1, s) }),
    };
  };
  const rideTo = (sim: SkierSim, d: number, input = none) => {
    for (let i = 0; i < 6000 && sim.distance < d; i++) sim.step(input);
  };

  it('is faster straight ahead', () => {
    const [ice, snow] = [new SkierSim(slope(true)), new SkierSim(slope(false))];
    for (const sim of [ice, snow]) rideTo(sim, 145);
    expect(ice.speed - snow.speed).toBeGreaterThan(1);
    expect(ice.speed - snow.speed).toBeLessThan(6);
  });

  it('hardly turns, and grips again soon after', () => {
    const turned = (hasIce: boolean) => {
      const sim = new SkierSim(slope(hasIce));
      rideTo(sim, 65);
      for (let i = 0; i < 0.8 / TICK; i++) sim.step({ ...none, right: true });
      return sim;
    };
    const [ice, snow] = [turned(true), turned(false)];
    expect(snow.pose.x).toBeGreaterThan(1);
    expect(ice.pose.x).toBeLessThan(snow.pose.x * 0.4);
    rideTo(ice, 145);
    for (let i = 0; i < 1 / TICK; i++) ice.step(none);
    expect(Math.abs(ice.slip)).toBeLessThan(0.06);
  });

  it('changes nothing in the air', () => {
    const flown = (hasIce: boolean) => {
      const sim = new SkierSim(slope(hasIce));
      rideTo(sim, 55);
      sim.push(0, 9, 0);
      sim.step(none);
      expect(sim.grounded).toBe(false);
      while (!sim.grounded) sim.step(none);
      return { ...sim.pose };
    };
    expect(flown(true)).toEqual(flown(false));
  });
});

describe('bots on ice', () => {
  const race = (seed: number, isWild: boolean) => {
    const setup: RaceSetup = {
      seed, length: 'quick', localId: 0, wild: isWild,
      racers: Array.from({ length: 6 }, () => ({ name: '', kind: 'ski', hat: 'none', control: 'bot' })),
    };
    const run = new Race(setup, { track: trackOf(seed, 'quick', isWild), localDriver: makeBot(seed, 0), makeBot, systems });
    let crashes = 0;
    let onIce = 0;
    run.events.on((e) => void (crashes += Number(e.type === 'crash')));
    for (let i = 0; i < 260 / TICK && run.racers.some((r) => r.finishTime === null); i++) {
      run.tick();
      if (isWild) for (const r of run.racers) onIce += Number(r.grounded && iceAt(run.track, r.pose.x, r.pose.z));
    }
    const times = run.racers.map((r) => r.finishTime ?? 260);
    return { crashes, onIce: onIce * TICK, done: run.racers.filter((r) => r.finishTime !== null).length, time: times.reduce((a, b) => a + b) / 6 };
  };

  it('finish as often and about as fast, without many more crashes', () => {
    const total = (isWild: boolean) => [3, 4, 5, 6].map((seed) => race(seed, isWild)).reduce((a, b) => (
      { crashes: a.crashes + b.crashes, onIce: a.onIce + b.onIce, done: a.done + b.done, time: a.time + b.time }));
    const [wild, usual] = [total(true), total(false)];
    expect(wild.done).toBeGreaterThanOrEqual(usual.done - 1);
    expect(wild.onIce).toBeGreaterThan(2);
    // 24 racers.
    expect(wild.crashes - usual.crashes).toBeLessThan(24);
    expect(Math.abs(wild.time / usual.time - 1)).toBeLessThan(0.06);
  });
});

import { describe, expect, it } from 'vitest';
import type { GameEvent, RaceSetup } from '../src/contracts';
import { Race } from '../src/race/race';
import { systems } from '../src/race/registry';
import { makeBot } from '../src/sim/bots';
import { RAVINE_WIDTH, hasFallen, isOffPath, ravineAt } from '../src/sim/ravine';
import { courseYaw } from '../src/sim/terrain';
import { makeRider, ride } from './rider';
import { TICK } from '../src/sim/skier';
import { type GeneratedTrack, flightRange, generateTrack } from '../src/sim/trackGenerator';
import { MODES, modeMix, readMix } from '../src/sim/trackMix';

const seeds = Array.from({ length: 30 }, (_, i) => i + 2);
const tracks = MODES.map((mode) => ({ mode, list: seeds.map((seed) => generateTrack(seed, mode, modeMix(mode))) }));
const all = tracks.flatMap(({ list }) => list);
const zones = all.flatMap((track) => track.ravines.map((zone) => ({ track, zone, name: `seed ${track.seed}, ${Math.round(zone.from)} of ${track.length} m` })));
const nobody = () => ({ left: false, right: false, cancel: false });

describe('ravines', () => {
  it('are there when asked for: about 2 on quick tracks and 4 on the others', () => {
    for (const { mode, list } of tracks) {
      for (const track of list) expect(track.ravines.length, `${mode}, seed ${track.seed}`).toBe(mode === 'quick' ? 2 : 4);
      expect(generateTrack(2, mode, modeMix(mode, { ravines: false })).ravines).toEqual([]);
    }
    for (const seed of seeds.slice(0, 5)) {
      for (const track of [generateTrack(seed, 'quick', readMix('ravines:3')), generateTrack(seed, undefined, readMix('ravines:1'))]) {
        expect(track.ravines.length).toBeGreaterThan(0);
      }
    }
  });

  it('leave a path about 8 m wide with sharp turns, with a deep drop on both sides', () => {
    for (const { track, zone, name } of [...zones, ...['width:0.6', 'width:2'].flatMap((text) => {
      const t = generateTrack(5, 'quick', readMix(`${text},ravines:2`));
      return t.ravines.map((z) => ({ track: t, zone: z, name: text }));
    })]) {
      let [left, right] = [0, 0];
      for (let d = zone.from; d < zone.to; d += 5) {
        const heading = courseYaw(track, d);
        [left, right] = [Math.min(left, heading), Math.max(right, heading)];
      }
      expect(left, name).toBeLessThan(-0.35);
      expect(right, name).toBeGreaterThan(0.35);
      for (let d = zone.from; d < zone.to; d += 3) {
        const half = track.halfWidth(d);
        expect(half, name).toBeGreaterThan(3.9);
        expect(half, name).toBeLessThan(5);
        if (d < zone.from + 32 || d > zone.to - 32) continue;
        const middle = track.baseHeight(track.centerX(d), -d);
        for (const side of [-1, 1]) {
          const at = (u: number) => track.baseHeight(track.centerX(d) + side * u, -d) - middle;
          expect(Math.abs(at(half)), name).toBeLessThan(1.1);
          for (let u = half + 17.5; u < half + 30; u += 3) expect(at(u), name).toBeLessThan(-100);
          expect(at(half + RAVINE_WIDTH), name).toBeGreaterThan(10);
        }
      }
    }
  });

  it('take less than 10 seconds, and a decent rider gets across', () => {
    const times: number[] = [];
    let falls = 0;
    let crossings = 0;
    for (const track of tracks[0].list.concat(tracks[1].list.slice(0, 8))) {
      const r = ride(track, makeRider(track, { tuck: false }), 400);
      falls += r.falls.length;
      crossings += track.ravines.length;
      for (const zone of track.ravines) {
        if (!r.falls.some((d) => d > zone.from && d < zone.to)) times.push(r.passed[Math.ceil(zone.to)] - r.passed[Math.floor(zone.from)]);
      }
    }
    times.sort((a, b) => a - b);
    console.log(`${falls} falls in ${crossings} crossings, ${times[0].toFixed(1)} to ${times[times.length - 1].toFixed(1)} s`);
    expect(times[times.length - 1]).toBeLessThan(10);
    expect(falls / crossings).toBeLessThan(0.2);
  }, 60_000);

  it('have nothing in them, nor on the way in, and nobody lands there', () => {
    for (const { track, zone, name } of zones) {
      const isNear = (d: number) => d > zone.from - 40 && d < zone.to;
      for (const o of track.obstacles) {
        if (isNear(-o.z)) expect(Math.abs(o.x - track.centerX(-o.z)), name).toBeGreaterThan(track.halfWidth(-o.z));
        expect(isOffPath(track, o.x, o.z) && Math.abs(o.x - track.centerX(-o.z)) < RAVINE_WIDTH + 4, name).toBe(false);
      }
      for (const box of track.itemBoxes) expect(isNear(-box.z), name).toBe(false);
      for (const drop of track.drops) expect(zone.from - drop > 110 || drop > zone.to, name).toBe(true);
      for (const k of track.kickers) expect(k.d > zone.to + 20 || k.d + flightRange(k, 46, true) < zone.from, name).toBe(true);
      for (const a of track.avalanches) for (const lane of a.lanes) expect(lane.d > zone.to || lane.d + 25 < zone.from, name).toBe(true);
    }
  });
});

const setup = (track: GeneratedTrack, bots: number): RaceSetup => ({
  seed: track.seed, localId: 0,
  racers: Array.from({ length: Math.max(1, bots) }, () => ({ name: '', kind: 'ski', hat: 'none', control: bots ? 'bot' : 'local' })),
});

describe('a racer on a ridge', () => {
  it('who slides off falls, and is back on the path within 3 seconds, no further than before', () => {
    for (const { track, zone, name } of zones.slice(0, 40)) {
      for (const side of [-1, 1]) {
        const race = new Race(setup(track, 0), { track, localDriver: nobody, makeBot, systems });
        const events: GameEvent[] = [];
        race.events.on((e) => events.push(e));
        const { local } = race;
        local.sim.reset(zone.from + 60, side * 4);
        race.tick();
        local.sim.push(side * 14, 0, -20);
        let left = 0;
        let fell = 0;
        let back = 0;
        for (let t = 0; t < 8 && !back; t += TICK) {
          race.tick();
          if (!fell && !isOffPath(track, local.pose.x, local.pose.z)) left = local.distance;
          if (!fell && local.crashed) fell = t;
          if (fell && !local.crashed) back = t;
        }
        expect(events, name).toContainEqual({ type: 'crash', racer: 0, cause: 'ravine' });
        expect(back - fell, name).toBeGreaterThan(2);
        expect(back - fell, name).toBeLessThan(3);
        expect(local.distance, name).toBeLessThanOrEqual(left + 1);
        expect(local.distance, name).toBeGreaterThan(left - 5);
        expect(Math.abs(local.pose.x - track.centerX(local.distance)), name).toBeLessThan(1);
      }
    }
  });

  it('may crash for another reason and tumble in: that wins no metres either', () => {
    const { track, zone } = zones[0];
    const race = new Race(setup(track, 0), { track, localDriver: nobody, makeBot, systems });
    const { local } = race;
    local.sim.reset(zone.from + 60, 0);
    race.tick();
    race.actions.push(0, 14, 0, -25);
    race.actions.crash(0, 'racer');
    let left = 0;
    let deep = false;
    for (let t = 0; t < 7 && local.crashed; t += TICK) {
      race.tick();
      if (!deep && !isOffPath(track, local.pose.x, local.pose.z)) left = local.distance;
      deep ||= hasFallen(track, local.pose);
    }
    expect(deep).toBe(true);
    expect(local.crashed).toBe(false);
    expect(local.distance).toBeLessThanOrEqual(left + 1);
    expect(isOffPath(track, local.pose.x, local.pose.z)).toBe(false);
  });

  it('of another browser is left to that browser', () => {
    const { track, zone } = zones[0];
    const s = setup(track, 0);
    s.racers[0].control = 'remote';
    const race = new Race(s, { track, localDriver: nobody, makeBot, systems });
    const d = zone.from + 100;
    race.setRemote(0, { ...race.local, pose: { ...race.local.pose, x: track.centerX(d) + 20, y: track.baseHeight(track.centerX(d) + 20, -d), z: -d }, crashed: false, grounded: true, vel: { x: 0, y: 0, z: 0 }, protectedFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime: null });
    race.tick();
    expect(race.local.crashed).toBe(false);
  });
});

describe('bots', () => {
  it.each(MODES)('cross ridges, fall in now and then, and all finish: %s', (mode) => {
    const falls: number[] = [];
    let crossings = 0;
    for (const track of tracks[MODES.indexOf(mode)].list.slice(0, 8)) {
      const race = new Race(setup(track, 5), {
        track, localDriver: nobody, makeBot: (seed, id) => makeBot(seed, id, mode === 'hard' ? 'hard' : 'normal'), systems,
      });
      race.events.on((e) => {
        if (e.type === 'crash' && e.cause === 'ravine') falls.push(ravineAt(track, race.racers[e.racer].distance)?.from ?? 0);
      });
      while (race.time < 500 && race.racers.some((r) => r.finishTime === null)) race.tick();
      expect(race.racers.every((r) => r.finishTime !== null), `seed ${track.seed}`).toBe(true);
      crossings += track.ravines.length * 5;
    }
    console.log(`${mode}: ${falls.length} falls in ${crossings} crossings`);
    expect(falls.length / crossings).toBeLessThan(0.25);
  }, 60_000);
});

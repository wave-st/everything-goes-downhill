import { describe, expect, it } from 'vitest';
import type { RaceSetup } from '../src/contracts';
import { Race } from '../src/race/race';
import { systems } from '../src/race/registry';
import { makeBot } from '../src/sim/bots';
import { createTrack } from '../src/sim/track';
import { generateTrack, inFlightPath, isSeenComing, type GeneratedTrack } from '../src/sim/trackGenerator';
import { MIX_KEYS, MIX_RANGES, MODES, modeMix, readMix, standardMix, writeMix } from '../src/sim/trackMix';

const SEEDS = [2, 3, 4, 5, 6, 7, 8, 9];
const make = (text: string) => SEEDS.map((seed) => generateTrack(seed, 'quick', readMix(text)));
const onPiste = (t: GeneratedTrack) => t.obstacles.filter((o) => -o.z > 0 && -o.z < t.length && Math.abs(o.x - t.centerX(-o.z)) < t.halfWidth(-o.z));
const sum = (list: GeneratedTrack[], count: (t: GeneratedTrack) => number) => list.reduce((a, t) => a + count(t), 0);

describe('the settings of a map', () => {
  it('survive being written and read, and nonsense is ignored', () => {
    expect(writeMix(standardMix())).toBe('');
    const mix = { ...standardMix(), trees: 20, jumps: 2.25, width: 1.3 };
    expect(readMix(writeMix(mix))).toEqual(mix);
    expect(readMix('trees:NaN,jumps:,nope:3,__proto__:4,rocks:1e9,width:-5,:,')).toEqual({ ...standardMix(), rocks: 60, width: 0.6 });
  });

  it('change nothing when they are standard', () => {
    for (const seed of SEEDS) expect(JSON.stringify(generateTrack(seed, 'quick', standardMix()))).toBe(JSON.stringify(generateTrack(seed, 'quick')));
  });

  it('bring rows of item boxes to every kind of race with items, and change nothing without', () => {
    for (const mode of MODES) {
      const usual = modeMix(mode);
      expect(modeMix(mode, { items: [] })).toEqual(usual);
      expect(modeMix(mode, { items: ['banana'] })).toEqual({ ...usual, quiet: 1 });
      for (const seed of [2, 3, 4]) {
        const t = generateTrack(seed, mode, modeMix(mode, { items: ['banana'] }));
        const rows = [0, ...new Set(t.itemBoxes.map((b) => -b.z)), t.length];
        for (let i = 1; i < rows.length; i++) expect(rows[i] - rows[i - 1], `${mode} ${seed}`).toBeLessThan(720);
      }
    }
  });

  it('do what they say', () => {
    const usual = make('');
    const kilometres = sum(usual, (t) => t.length) / 1000;
    const trees = (list: GeneratedTrack[]) => sum(list, (t) => onPiste(t).filter((o) => o.kind === 'tree').length);
    const rocks = (list: GeneratedTrack[]) => sum(list, (t) => onPiste(t).filter((o) => o.kind === 'rock').length);
    const both = make('trees:30,rocks:10');
    expect((trees(both) - trees(usual)) / kilometres).toBeCloseTo(30, 0);
    expect((rocks(both) - rocks(usual)) / kilometres).toBeCloseTo(10, 0);
    const jumps = (text: string) => sum(make(text), (t) => t.kickers.length);
    expect(jumps('jumps:2')).toBeGreaterThan(jumps('') * 1.25);
    expect(jumps('jumps:0')).toBeLessThan(jumps('') * 0.35);
    const rests = (text: string) => sum(make(text), (t) => t.sections.filter((s) => s.kind === 'rest').length);
    expect(rests('quiet:0')).toBe(0);
    expect(rests('quiet:0.5')).toBeLessThan(rests('') * 0.6);
    const width = (t: GeneratedTrack) => t.halfWidth(t.length / 2) + t.halfWidth(t.length / 3);
    expect(sum(make('width:2'), width) / sum(usual, width)).toBeCloseTo(2, 1);
  });

  it('never make a map unfair: jumps are clear, nothing hides, there is room between obstacles', () => {
    const extremes = [0, 1].map((end) => MIX_KEYS.map((key) => `${key}:${MIX_RANGES[key][end]}`).join(','));
    for (const text of [...extremes, 'trees:60,rocks:60,quiet:0', 'trees:60,width:0.6', 'jumps:3,trees:60', 'tight:4,bumps:4']) {
      for (const t of make(text)) {
        const on = onPiste(t);
        for (const o of on) {
          expect(t.kickers.some((k) => inFlightPath(k, o.x, o.z)), `${text}, seed ${t.seed}`).toBe(false);
          expect(isSeenComing(t, o.x, o.z), `${text}, seed ${t.seed}`).toBe(true);
          for (const other of t.obstacles) {
            if (other === o || Math.abs(other.z - o.z) > 6) continue;
            expect(Math.hypot(other.x - o.x, other.z - o.z) - other.radius - o.radius, `${text}, seed ${t.seed}`).toBeGreaterThan(1.5);
          }
        }
      }
    }
  }, 60_000);
});

describe('an elastic race', () => {
  it('stays together, and an ordinary one does not', () => {
    const SEEDS = [2, 3, 4, 5, 6, 7, 8, 9];
    const spread = (elastic: boolean) => {
      let gaps = 0;
      for (const seed of SEEDS) {
        const racers: RaceSetup['racers'] = Array.from({ length: 6 }, (_, i) => ({ name: `${i}`, kind: 'ski', hat: 'none', control: 'bot' }));
        const race = new Race({ seed, elastic, localId: 0, racers }, {
          track: createTrack(seed), localDriver: () => ({ left: false, right: false, cancel: false }), makeBot, systems,
        });
        while (race.racers.every((r) => r.finishTime === null)) race.tick();
        const distances = race.racers.map((r) => r.distance);
        gaps += Math.max(...distances) - Math.min(...distances);
      }
      return gaps / SEEDS.length;
    };
    const [close, ordinary] = [spread(true), spread(false)];
    // One crash is worth about 150 m.
    expect(close).toBeLessThan(400);
    expect(close).toBeLessThan(ordinary * 0.6);
  }, 60_000);

  it('does nothing to a lone rider, or to one whose friends have left', () => {
    const run = (elastic: boolean, friends: number) => {
      const racers: RaceSetup['racers'] = [{ name: 'me', kind: 'ski', hat: 'none', control: 'local' }];
      for (let i = 0; i < friends; i++) racers.push({ name: 'gone', kind: 'ski', hat: 'none', control: 'remote' });
      const race = new Race({ seed: 2, elastic, localId: 0, racers }, { track: createTrack(2), localDriver: makeBot(2, 0), makeBot });
      // They stand still at the start.
      for (let id = 1; id <= friends; id++) race.setRemote(id, { ...race.racers[id], pose: race.racers[id].pose, vel: { x: 0, y: 0, z: 0 }, grounded: true, crashed: false, protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime: null });
      for (let i = 0; i < 3000; i++) race.tick();
      return race.local.distance;
    };
    expect(run(true, 0)).toBe(run(false, 0));
    expect(run(true, 1)).toBe(run(false, 1));
  });
});

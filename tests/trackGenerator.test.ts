import { describe, expect, it } from 'vitest';
import type { Kicker, RaceSetup, Track } from '../src/contracts';
import { Race } from '../src/race/race';
import { makeBot } from '../src/sim/bots';
import { makeRandom } from '../src/sim/math';
import { ravineAt } from '../src/sim/ravine';
import { Crashes } from '../src/sim/ragdoll';
import { SkierSim } from '../src/sim/skier';
import { RUN_OUT, RUN_UP } from '../src/sim/terrain';
import { createTrack } from '../src/sim/track';
import {
  characterOf, flightRange, type GeneratedTrack, generateTrack, inFlightPath, isSeenComing,
} from '../src/sim/trackGenerator';
import { MODES, modeMix } from '../src/sim/trackMix';
import { Tricks } from '../src/sim/tricks';
import { makeRider, ride } from './rider';

const SEEDS = Array.from({ length: 200 }, (_, i) => i + 2);
generateTrack(2); // so that compiling the code is not measured
const started = performance.now();
const tracks = SEEDS.map((seed) => generateTrack(seed));
const generation = (performance.now() - started) / SEEDS.length;

const LENGTHS = MODES;
/** Fewer of the longer ones: a few hundred kilometres in all. */
const longer = LENGTHS.map((size) => SEEDS.slice(0, 12).map((seed) => generateTrack(seed, size, modeMix(size))));
/** With all of their quiet stretches, which the game itself has fewer of until there are items. */
const roomy = SEEDS.slice(0, 12).map((seed) => generateTrack(seed, 'normal'));
const everyTrack = [...tracks, ...longer.flat()];

/** Runs a check on every track; the message says which seed failed. */
function onAll(check: (track: (typeof tracks)[number]) => string | null, on = everyTrack) {
  const wrong = on.map((t) => [t.seed, t.length, check(t)]).filter(([, , why]) => why !== null);
  expect(wrong).toEqual([]);
}

/** Position in a kicker's own axes: metres past the lip, and to the side. */
const seenFrom = (k: Kicker, x: number, z: number) => {
  const [dx, dz] = [x - k.x, z - k.z];
  return { along: dx * k.dirX + dz * k.dirZ, across: Math.abs(-dx * k.dirZ + dz * k.dirX) };
};

/** Rides straight at a kicker and tells how far past the lip the skier lands. */
function fly(track: Track, k: Kicker, speed: number, jump: boolean): number {
  const sim = new SkierSim(track);
  const p = sim.pose;
  const back = k.length + 4;
  p.x = k.x - k.dirX * back;
  p.z = k.z - k.dirZ * back;
  p.y = track.height(p.x, p.z);
  p.yaw = Math.atan2(k.dirX, -k.dirZ);
  const n = track.normalAt(p.x, p.z, { x: 0, y: 0, z: 0 });
  sim.vel.x = k.dirX * speed;
  sim.vel.z = k.dirZ * speed;
  sim.vel.y = -(n.x * sim.vel.x + n.z * sim.vel.z) / n.y;
  for (let i = 0; i < 1200; i++) {
    const { along } = seenFrom(k, p.x, p.z);
    const { landings } = sim;
    const hold = jump && along < -0.7;
    sim.step({ left: hold, right: hold, cancel: false });
    if (sim.landings > landings && along > 1) return seenFrom(k, p.x, p.z).along;
  }
  throw new Error('never landed');
}

describe('a generated track', () => {
  it('is a pure function of the seed', () => {
    const print = (t: Track) => {
      const heights = Array.from({ length: 300 }, (_, i) => t.height((i % 37) * 2 - 36, -i * 10));
      return JSON.stringify([t, heights]);
    };
    for (const seed of [0, 2, 77, -5, 20261228, 2 ** 31]) {
      for (const size of [undefined, ...LENGTHS]) expect(print(createTrack(seed, size))).toBe(print(createTrack(seed, size)));
    }
    expect(new Set(everyTrack.map(print)).size).toBe(everyTrack.length);
    expect(new Set([2, 3, 4, 5, 6].map(characterOf)).size).toBe(5);
  });

  it('leaves the first slope alone', () => {
    expect(createTrack(1).length).toBe(2300);
    expect(createTrack(1).kickers.length).toBe(11);
  });

  it('is made quickly', () => {
    console.log(`generating takes ${generation.toFixed(2)} ms on average`);
    expect(generation).toBeLessThan(200);
  });

  it('is finite everywhere, and drawn about where it is ridden', () => {
    const n = { x: 0, y: 0, z: 0 };
    onAll((t) => {
      for (let d = -RUN_UP - 10; d < t.length + RUN_OUT + 110; d += 7.3) {
        for (let u = -92; u <= 92; u += 11.5) {
          const x = t.centerX(d) + u;
          t.normalAt(x, -d, n);
          if (!Number.isFinite(t.height(x, -d) + n.x + n.y + n.z)) return `bad surface at ${d}, ${u}`;
          // The ends of a ravine are cliffs, beside the path.
          if (Math.abs(u) > t.halfWidth(d) && (ravineAt(t, d) || ravineAt(t, d + 1))) continue;
          if (Math.abs(t.baseHeight(x, -d - 1) - t.baseHeight(x, -d)) > 1.5) return `a cliff at ${d}, ${u}`;
        }
      }
      // The snow is drawn with a row every 2.5 m: what lies between must not matter.
      for (let d = -RUN_UP; d < t.length; d += 2.5) {
        const x = t.centerX(d + 1.25);
        const drawn = (t.baseHeight(t.centerX(d), -d) + t.baseHeight(t.centerX(d + 2.5), -d - 2.5)) / 2;
        if (Math.abs(drawn - t.baseHeight(x, -d - 1.25)) > 0.12) return `snow drawn wrong at ${d}`;
      }
      return null;
    });
  });

  it('always has a clear way down, with room to spare', () => {
    onAll((t) => {
      const cells = 61; // 0.5 m apart
      let open: boolean[] = Array.from({ length: cells }, () => true);
      const near = [...t.obstacles].sort((a, b) => b.z - a.z);
      let first = 0;
      for (let d = 0; d < t.length + 150; d += 2) {
        const hw = t.halfWidth(d) - 1;
        while (first < near.length && -near[first].z < d - 4) first++;
        const next = open.map((_, i) => {
          const u = (i - 30) / 2;
          // At most one metre sideways for every two metres down... minus half for safety.
          if (Math.abs(u) > hw || !(open[i] || open[i - 1] || open[i + 1])) return false;
          for (let k = first; k < near.length && -near[k].z < d + 4; k++) {
            const o = near[k];
            if (Math.hypot(o.x - t.centerX(d) - u, -o.z - d) < o.radius + 0.45 + 1.2) return false;
          }
          return true;
        });
        if (!next.includes(true)) return `blocked at ${d}`;
        open = next;
      }
      return null;
    });
  });

  it('keeps approaches and landings of kickers clear', () => {
    onAll((t) => {
      for (const k of t.kickers) {
        const reach = fly(t, k, 46, true) + 5;
        const isInWay = (x: number, z: number, room: number) => {
          const { along, across } = seenFrom(k, x, z);
          return along > -k.length - 30 && along < reach && across < k.halfWidth + room;
        };
        for (const o of t.obstacles) if (isInWay(o.x, o.z, 2.5)) return `obstacle at kicker ${k.d}`;
        for (const b of t.itemBoxes) if (isInWay(b.x, b.z, 0)) return `item box at kicker ${k.d}`;
        // Even the longest flight comes down near the piste, on snow that slopes down.
        const [x, z] = [k.x + k.dirX * reach, k.z + k.dirZ * reach];
        if (Math.abs(x - t.centerX(-z)) > t.halfWidth(-z) + 20) return `kicker ${k.d} aims off the track`;
        if (t.height(x, z - 10) > t.height(x, z)) return `kicker ${k.d} lands uphill`;
        for (const other of t.kickers) {
          if (other.d > k.d + 1 && other.d - other.length < k.d + fly(t, k, 40, false)) return `kicker ${k.d} throws into the next one`;
        }
      }
      return null;
    });
  }, 60_000);

  it('has no pockets between trees to get stuck in', () => {
    onAll((t) => {
      const near = [...t.obstacles].sort((a, b) => b.z - a.z);
      for (let i = 0; i < near.length; i++) {
        for (let k = i + 1; k < near.length && near[i].z - near[k].z < 6; k++) {
          const gap = Math.hypot(near[i].x - near[k].x, near[i].z - near[k].z) - near[i].radius - near[k].radius;
          if (gap < 1.5) return `gap of ${gap} at ${-near[i].z}`;
        }
      }
      return null;
    });
  });

  it('hides no hazard on the piste behind a crest', () => {
    onAll((t) => {
      for (const o of t.obstacles) {
        const d = -o.z;
        if (d < 100 || d > t.length || Math.abs(o.x - t.centerX(d)) > t.halfWidth(d)) continue;
        if (!isSeenComing(t, o.x, o.z)) return `hidden ${o.kind} at ${d}`;
      }
      return null;
    });
  });

  it('has item boxes on open snow, in rows about 12 seconds apart', () => {
    const gaps: number[] = [];
    onAll((t) => {
      const rows = [...new Set(t.itemBoxes.map((b) => -b.z))];
      let last = 0;
      for (const d of [...rows, t.length]) {
        if (d - last > 790) return `no boxes from ${last} to ${d}`;
        if (d !== t.length && d - last < 250) return `boxes too close at ${d}`;
        last = d;
      }
      gaps.push(t.length / (rows.length + 1));
      for (const b of t.itemBoxes) {
        if (Math.abs(b.x - t.centerX(-b.z)) > t.halfWidth(-b.z) - 1) return `box outside at ${b.z}`;
        if (t.obstacles.some((o) => Math.hypot(o.x - b.x, o.z - b.z) < o.radius + 2)) return `box in obstacle at ${b.z}`;
      }
      return null;
    }, [...tracks, ...roomy]);
    const metres = gaps.reduce((a, b) => a + b) / gaps.length;
    console.log(`item rows: ${metres.toFixed(0)} m apart, about ${(metres / 36).toFixed(1)} s`);
    expect(metres / 36).toBeGreaterThan(10);
    expect(metres / 36).toBeLessThan(14);
  });

  it('is as long as asked, and changes character along the way', () => {
    onAll((t) => (t.length > 2500 && t.length < 3500 && t.chapters.length === 1 ? null : `length ${t.length}`), tracks);
    longer.forEach((list, i) => onAll((t) => {
      const goal = [3400, 6700, 4600][i];
      if (t.length < goal * 0.95 || t.length > goal * 1.15) return `length ${t.length}`;
      if (new Set(t.chapters.map((c) => c.character)).size !== [2, 4, 3][i]) return 'the same character twice';
      let end = 0;
      for (const { from, to } of t.chapters) {
        if (from !== end || to - from < 900) return `chapter from ${from} to ${to}`;
        end = to;
        // It ends with a big jump, bigger than what the next one starts with.
        if (!t.kickers.some((k) => k.d > to - 420 && k.d < to && k.height > 2.4)) return `no big jump before ${to}`;
        if (t.kickers.some((k) => k.d > to && k.d < to + 150)) return `no rest after ${to}`;
      }
      return end === t.length ? null : `chapters end at ${end}`;
    }, list));
  });

  it('starts gently, always has something coming, and ends with the biggest jump and a clear run-out', () => {
    onAll((t) => {
      if (t.halfWidth(0) < 12 || t.kickers.some((k) => k.d < 300 && k.height > 2.3)) return 'rough start';
      // Something to do or to look forward to at least every four to five seconds.
      const moments = [0, ...t.itemBoxes.map((b) => -b.z), ...t.drops, t.length];
      for (const k of t.kickers) moments.push(k.d - k.length, k.d + 0.8 * flightRange(k, 38, false));
      for (const s of t.sections) {
        const every = { bend: 60, sharp: 60, sweep: 60, esses: 60, rollers: 45, trees: 30, narrows: 50, ridge: 60, rest: 60 }[s.kind as string];
        if (every) for (let d = s.from; d <= s.to; d += every) moments.push(d);
      }
      moments.sort((a, b) => a - b);
      const dull = moments.findIndex((d, i) => i > 0 && d - moments[i - 1] > 170);
      if (dull > 0) return `nothing happens from ${moments[dull - 1]} to ${moments[dull]}`;
      const biggest = t.kickers.reduce((a, b) => (b.height > a.height ? b : a));
      if (biggest !== t.kickers[t.kickers.length - 1] || biggest.d < t.length - 280) return 'biggest jump is not last';
      for (const o of t.obstacles) {
        const d = -o.z;
        if (d > t.length - 60 && Math.abs(o.x - t.centerX(d)) < 16) return `run-out blocked at ${d}`;
      }
      let turned = 0;
      for (let d = 10; d < t.length - 330; d += 5) {
        if (Math.abs(t.centerX(d + 10) - 2 * t.centerX(d) + t.centerX(d - 10)) > 0.15) turned = d;
        else if (d - turned > 340) return `a straight line up to ${d}`;
      }
      for (let d = t.length; d < t.length + RUN_OUT; d += 10) if (t.halfWidth(d) < 14) return 'narrow run-out';
      return null;
    });
  });
});

it('tracks wind down the mountain: sharp turns, long ones, and little that is straight', () => {
  for (const mode of LENGTHS) {
    let straight = 0;
    let all = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const t = generateTrack(seed, mode, modeMix(mode));
      for (let d = 0; d < t.length; d += 10, all++) {
        if (Math.abs(t.centerX(d + 10) - 2 * t.centerX(d) + t.centerX(d - 10)) < 0.15) straight++;
      }
      const has = (kind: string) => t.sections.some((s) => s.kind === kind);
      expect(has('sharp') || has('sweep'), `${mode}, seed ${seed}`).toBe(true);
    }
    expect(straight / all).toBeLessThan(0.5);
  }
});

describe('the Twisty Mountain Special', () => {
  const make = (mode: (typeof LENGTHS)[number]) => Array.from({ length: 12 }, (_, i) => generateTrack(i + 1, mode, modeMix(mode, true, false, true, true)));
  const sharp = (list: GeneratedTrack[]) => list.reduce((sum, t) => sum + t.sections.filter((s) => s.kind === 'sharp').length, 0);

  it.each(LENGTHS)('has many more sharp turns, and stays fair: %s', (mode) => {
    const list = make(mode);
    const usual = list.map((t) => generateTrack(t.seed, mode, modeMix(mode)));
    expect(sharp(list)).toBeGreaterThan(sharp(usual) * 2);
    for (const t of list) {
      // Every set of them goes there and back at least once.
      expect(t.sections.filter((s) => s.kind === 'sharp').length, `seed ${t.seed}`).toBeGreaterThanOrEqual(2);
      for (const o of t.obstacles) {
        const d = -o.z;
        if (t.kickers.some((k) => inFlightPath(k, o.x, o.z))) throw new Error(`in the way of a jump, seed ${t.seed}`);
        if (d < 100 || d > t.length || Math.abs(o.x - t.centerX(d)) > t.halfWidth(d)) continue;
        expect(isSeenComing(t, o.x, o.z), `seed ${t.seed}`).toBe(true);
      }
      for (const k of t.kickers) {
        const reach = fly(t, k, 46, true) + 5;
        const [x, z] = [k.x + k.dirX * reach, k.z + k.dirZ * reach];
        expect(Math.abs(x - t.centerX(-z)), `kicker ${k.d}, seed ${t.seed}`).toBeLessThan(t.halfWidth(-z) + 20);
      }
      expect(ride(t, makeRider(t), 900).sim.finished, `seed ${t.seed}`).toBe(true);
    }
  }, 60_000);
});

describe('riding longer tracks', () => {
  it.each(LENGTHS.map((size, i) => ({ size, list: longer[i].slice(0, 6), from: [85, 165, 120][i], to: [150, 290, 220][i] })))(
    'a decent rider needs the time that $size promises, and six bots all finish',
    ({ size, list, from, to }) => {
      const middle = (times: number[]) => times.sort((a, b) => a - b)[times.length >> 1];
      const decent = list.map((t) => {
        const r = ride(t, makeRider(t, { jump: true }), 900);
        expect(r.sim.finished, `seed ${t.seed}`).toBe(true);
        return r.sim.runTime;
      });
      const bots = list.slice(0, 3).map((track) => {
        const racers: RaceSetup['racers'] = Array.from({ length: 6 }, (_, i) => (
          { name: `${i}`, kind: 'ski', hat: 'none', control: 'bot' }
        ));
        const race = new Race({ seed: track.seed, length: size, localId: 0, racers }, {
          track,
          localDriver: () => ({ left: false, right: false, cancel: false }),
          makeBot: (seed, id) => makeBot(seed, id, 'normal'),
          systems: [Crashes, Tricks],
        });
        while (race.time < 900 && race.racers.some((r) => r.finishTime === null)) race.tick();
        expect(race.racers.map((r) => r.finishTime !== null), `seed ${track.seed}`).toEqual(Array(6).fill(true));
        return middle(race.racers.map((r) => r.finishTime!));
      });
      console.log(`${size}: decent rider ${middle(decent).toFixed(0)} s, middle bot ${middle(bots).toFixed(0)} s`);
      for (const time of [middle(decent), middle(bots)]) {
        expect(time).toBeGreaterThan(from);
        expect(time).toBeLessThan(to);
      }
    }, 60_000,
  );

  it('nobody gets stuck on them either', () => {
    for (const t of longer.flat().filter((_, i) => i % 4 === 0)) {
      const r = ride(t, () => ({ left: false, right: false, cancel: false }), 1500);
      expect(r.sim.finished, `seed ${t.seed}`).toBe(true);
      expect(r.slowest, `seed ${t.seed}`).toBeLessThan(12);
    }
  }, 60_000);
});

describe('riding generated tracks', () => {
  const some = tracks.slice(0, 40);

  it('a decent rider finishes in good time, with good jumps', () => {
    const times: number[] = [];
    const flights: number[] = [];
    for (const t of some) {
      for (const style of [{}, { jump: true }, { tuck: false }]) {
        const r = ride(t, makeRider(t, style));
        times.push(r.sim.runTime);
        expect(r.sim.finished, `seed ${t.seed}`).toBe(true);
        expect(r.respawns, `seed ${t.seed}`).toBeLessThan(3);
        expect(r.sim.runTime, `seed ${t.seed}`).toBeGreaterThan(65);
        expect(r.sim.runTime, `seed ${t.seed}`).toBeLessThan(115);
        flights.push(r.flights.filter((f) => f.airtime > 1.2).length);
        expect(flights[flights.length - 1], `seed ${t.seed}`).toBeGreaterThanOrEqual(2);
        expect(Math.max(...r.flights.map((f) => f.airtime)), `seed ${t.seed}`).toBeLessThan(4.5);
      }
    }
    flights.sort((a, b) => a - b);
    expect(flights[flights.length >> 1]).toBeGreaterThanOrEqual(5);
    times.sort((a, b) => a - b);
    console.log(`times: ${times[0].toFixed(0)} to ${times[times.length - 1].toFixed(0)} s, median ${times[times.length >> 1].toFixed(0)}`);
  }, 120_000);

  it('nobody gets stuck: every rider finishes, or is put back and goes on', () => {
    const random = makeRandom(5);
    for (const t of some) {
      const from = random() * 60;
      const [left, right] = [random() < 0.5, random() < 0.5];
      const steered = makeRider(t);
      for (const from_ of [0, from]) {
        const r = ride(t, (sim) => (sim.runTime < from_ ? steered(sim) : { left: from_ > 0 && left, right: from_ > 0 && right, cancel: false }), 400);
        expect(r.sim.finished, `seed ${t.seed}, hands off at ${from_}, at ${r.sim.distance}`).toBe(true);
        // Someone who stops exactly behind a rock and does nothing slides around it only slowly.
        expect(r.slowest, `seed ${t.seed}`).toBeLessThan(12);
      }
    }
  }, 120_000);
});

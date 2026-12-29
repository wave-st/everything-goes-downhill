import { afterEach, describe, expect, it } from 'vitest';
import type { RawInput } from '../src/sim/controls';
import { makeRandom, wrapAngle } from '../src/sim/math';
import { SkierSim, TICK } from '../src/sim/skier';
import { courseYaw as courseYawOf } from '../src/sim/terrain';
import { createTrack } from '../src/sim/track';
import { TUNING } from '../src/tuning';

const track = createTrack(1);
const { kickers: KICKERS, centerX, height, normalAt } = track;
const courseYaw = (d: number) => courseYawOf(track, d);

const defaults = { ...TUNING };
afterEach(() => void Object.assign(TUNING, defaults));

type Fingers = [left: boolean, right: boolean];
type Player = (sim: SkierSim, t: number) => Fingers;

const input = ([left, right]: Fingers): RawInput => ({ left, right, cancel: false });

const nobody: Player = () => [false, false];
const tucker: Player = () => [true, true];
const carver: Player = (_, t) => [t % 2 < 0.9, t % 2 >= 1 && t % 2 < 1.9];

/** Steers along the centre line, tucks when lined up, and jumps off the kickers. */
const racer: Player = (sim) => {
  const d = sim.distance;
  const lip = KICKERS.find((k) => k.d > d - 1);
  if (lip && lip.d - d < 1) return [false, false];
  const ahead = 12 + sim.speed * 0.7;
  const goalX = lip && lip.d - d < 90 ? lip.x : centerX(d + ahead);
  const goalD = lip && lip.d - d < 90 ? Math.max(lip.d - d, 5) : ahead;
  const off = wrapAngle(Math.atan2(goalX - sim.pose.x, goalD) - Math.atan2(sim.vel.x, -sim.vel.z));
  if (off < -0.1) return [true, false];
  if (off > 0.1) return [false, true];
  return [true, true];
};

/** Like `racer`, but lets go in the air, so it does no tricks by accident and lands upright. */
const cleanRacer: Player = (sim, t) => (sim.grounded ? racer(sim, t) : [false, false]);

function run(player: Player, maxTime = 240) {
  const sim = new SkierSim(track);
  const airs: number[] = [];
  const landings: string[] = [];
  let topSpeed = 0;
  let lowest = Infinity;
  for (let t = 0; t < maxTime && !sim.finished && !sim.outOfBounds; t += TICK) {
    const before = sim.landings;
    sim.step(input(player(sim, t)));
    if (sim.landings > before && sim.airtime > 0.25) {
      airs.push(sim.airtime);
      landings.push(sim.lastLanding);
    }
    topSpeed = Math.max(topSpeed, sim.speed);
    const gap = sim.pose.y - height(sim.pose.x, sim.pose.z);
    if (Number.isNaN(gap)) throw new Error(`NaN at ${t}`);
    lowest = Math.min(lowest, gap);
  }
  return { sim, airs, landings, topSpeed, lowest, time: sim.runTime };
}

/** Holds a pose for some seconds. */
function hold(sim: SkierSim, fingers: Fingers, seconds: number) {
  for (let i = 0; i < Math.round(seconds / TICK); i++) sim.step(input(fingers));
}

describe('skiing beside the track', () => {
  /** The same even slope, on the track or not. */
  const slope = (halfWidth: number) => ({
    ...track, kickers: [], obstacles: [], length: 1e5, centerX: () => 0, halfWidth: () => halfWidth,
    height: (_: number, z: number) => z * 0.36, baseHeight: (_: number, z: number) => z * 0.36,
    normalAt: (_x: number, _z: number, out: { x: number; y: number; z: number }) => {
      const long = Math.hypot(1, 0.36);
      return Object.assign(out, { x: 0, y: 1 / long, z: -0.36 / long });
    },
  });
  const ride = (seconds: number, fingers: Fingers, halfWidth: number) => {
    const sim = new SkierSim(slope(50));
    hold(sim, fingers, 40);
    const wild = new SkierSim(slope(halfWidth));
    Object.assign(wild.vel, sim.vel);
    hold(wild, fingers, seconds);
    return wild.speed;
  };

  it.each([[[false, false]], [[true, true]]] as [Fingers][])('is 15%% slower, soon and for as long as it lasts: %s', (fingers) => {
    for (const seconds of [0.6, 5, 40]) {
      const share = ride(seconds, fingers, -1) / ride(seconds, fingers, 50);
      expect(share, `after ${seconds} s`).toBeGreaterThan(0.83);
      expect(share, `after ${seconds} s`).toBeLessThan(0.87);
    }
  });
});

describe('a run', () => {
  // Nothing steers for the player: riders who never steer slide straight off the winding track.
  const players: Record<string, [Player, 'finishes' | 'leaves the track']> = {
    nobody: [nobody, 'leaves the track'],
    tucker: [tucker, 'leaves the track'],
    carver: [carver, 'finishes'],
    racer: [racer, 'finishes'],
    cleanRacer: [cleanRacer, 'finishes'],
  };
  for (const [name, [player, ending]] of Object.entries(players)) {
    it(`${ending} and stays on or above the snow: ${name}`, () => {
      const r = run(player);
      console.log(
        `${name}: ${ending} after ${r.time.toFixed(1)}s, top ${(r.topSpeed * 3.6).toFixed(0)} km/h, bumps ${r.sim.bumps}, ` +
          `airs ${r.airs.map((a) => a.toFixed(1)).join(' ')}, bad ${r.landings.filter((l) => l === 'bad').length}`,
      );
      expect(r.lowest).toBeGreaterThan(-1e-6);
      expect(r.sim.finished).toBe(ending === 'finishes');
      expect(r.sim.outOfBounds).toBe(ending === 'leaves the track');
      if (ending === 'finishes') expect(r.time).toBeGreaterThan(50);
      expect(r.time).toBeLessThan(140);
    });
  }

  it('takes 60-90 seconds when ridden well, with several big jumps', () => {
    const r = run(cleanRacer);
    expect(r.time).toBeGreaterThan(55);
    expect(r.time).toBeLessThan(90);
    expect(r.airs.filter((a) => a > 1.2).length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...r.airs)).toBeLessThan(4);
  });

  it('is deterministic, also after a reset', () => {
    const a = run(racer).sim;
    const b = run(racer).sim;
    expect(b.pose).toEqual(a.pose);
    expect(b.runTime).toBe(a.runTime);
    a.reset();
    for (let t = 0; t < 30; t += TICK) a.step(input(carver(a, t)));
    const c = new SkierSim(track);
    for (let t = 0; t < 30; t += TICK) c.step(input(carver(c, t)));
    expect(a.pose).toEqual(c.pose);
  });

  it('is faster when tucked', () => {
    // Without steering they leave the track sooner or later.
    TUNING.wildKeep = 1;
    const relaxed = new SkierSim(track);
    const tucked = new SkierSim(track);
    hold(relaxed, [false, false], 4);
    hold(tucked, [true, true], 4);
    expect(tucked.distance).toBeGreaterThan(relaxed.distance + 1);
    // Keep the skis along the course, so that both ride the same line.
    const guided = (fingers: Fingers): Player => (sim) => {
      if (sim.grounded) sim.pose.yaw = courseYaw(sim.distance);
      return fingers;
    };
    expect(run(guided([true, true])).topSpeed).toBeGreaterThan(run(guided([false, false])).topSpeed * 1.15);
  });

  it('survives extreme tuning values', () => {
    Object.assign(TUNING, { gravity: 30, grip: 14, jumpMax: 20, drag: 0.0005, tuckDrag: 0.0005 });
    expect(run(racer).lowest).toBeGreaterThan(-1e-6);
  });
});

describe('carving', () => {
  it('turns towards the held side', () => {
    const left = new SkierSim(track);
    const right = new SkierSim(track);
    hold(left, [true, false], 1);
    hold(right, [false, true], 1);
    expect(left.pose.x).toBeLessThan(-2);
    expect(right.pose.x).toBeGreaterThan(2);
  });

  it('without steering the skis keep pointing the same way', () => {
    const sim = new SkierSim(track);
    hold(sim, [false, true], 0.3);
    hold(sim, [false, false], 1); // the steering fades out
    const yaw = sim.pose.yaw;
    hold(sim, [false, false], 2);
    expect(sim.grounded).toBe(true);
    expect(sim.speed).toBeGreaterThan(TUNING.stallSpeed);
    expect(Math.abs(sim.pose.yaw - yaw)).toBeLessThan(0.001);
  });
});

describe('kickers', () => {
  /** Longest gap to the snow after riding over a kicker, starting `back` metres before the lip. */
  function launch(k: (typeof KICKERS)[number], speed: number, back: number, fingers: Fingers) {
    const sim = new SkierSim(track);
    const p = sim.pose;
    p.yaw = courseYaw(k.d);
    p.x = k.x - k.dirX * back;
    p.z = k.z - k.dirZ * back;
    p.y = height(p.x, p.z);
    const n = normalAt(p.x, p.z, { x: 0, y: 0, z: 0 });
    sim.vel.x = k.dirX * speed;
    sim.vel.z = k.dirZ * speed;
    sim.vel.y = -(n.x * sim.vel.x + n.z * sim.vel.z) / n.y;
    let longest = 0;
    for (let t = 0; t < 1.5; t += TICK) {
      sim.step({ left: fingers[0], right: fingers[1], cancel: false });
      if (!sim.grounded) longest = Math.max(longest, sim.airtime);
    }
    return longest;
  }

  for (const [name, fingers] of [['straight', [false, false]], ['carving', [true, false]]] as [string, Fingers][]) {
    it(`always launch, wherever a tick falls at the lip: ${name}`, () => {
      for (const k of [KICKERS[0], KICKERS[3], KICKERS[7]]) {
        for (const speed of [20, 30, 38]) {
          for (let shift = 0; shift < 0.35; shift += 0.0125) {
            expect(launch(k, speed, k.length + shift, fingers)).toBeGreaterThan(0.6);
          }
        }
      }
    });
  }
});

describe('getting stuck', () => {
  it('does not happen: every ride reaches the finish or leaves the track', () => {
    const random = makeRandom(7);
    const fixed: Fingers[] = [[false, false], [true, true], [true, false], [false, true]];
    for (let i = 0; i < 120; i++) {
      // Ride down to a random point, then never change the fingers again.
      const from = random() * 90;
      const { sim } = run((s, t) => (t < from ? racer(s, t) : fixed[i % 4]));
      expect(sim.finished || sim.outOfBounds).toBe(true);
    }
  });

  for (const [name, fingers] of [['left', [true, false]], ['right', [false, true]]] as [string, Fingers][]) {
    it(`does not happen when holding ${name} forever`, () => {
      const sim = new SkierSim(track);
      let slowFor = 0;
      let slowest = 0;
      for (let t = 0; t < 60 && !sim.finished && !sim.outOfBounds; t += TICK) {
        sim.step(input(fingers));
        slowFor = sim.speed < 6 ? slowFor + TICK : 0;
        slowest = Math.max(slowest, slowFor);
      }
      expect(slowest).toBeLessThan(1);
      expect(sim.distance / sim.runTime).toBeGreaterThan(6);
    });
  }
});

describe('jumping', () => {
  /** Tucks, then releases with the given gap between fingers; returns the sim right after. */
  function release(gap: number, first: 'left' | 'right' = 'left') {
    const sim = new SkierSim(track);
    hold(sim, [true, true], 0.6);
    hold(sim, first === 'left' ? [false, true] : [true, false], gap);
    // The skis drift with the slope anyway, so compare with fingers that stay down.
    const steady = new SkierSim(track);
    hold(steady, [true, true], 0.6);
    hold(steady, [true, true], gap);
    const turned = Math.abs(sim.pose.yaw - steady.pose.yaw);
    hold(sim, [false, false], 2 * TICK);
    return { sim, turned };
  }

  for (const gap of [0, 0.02, 0.05, 0.1, 0.15, 0.2]) {
    it(`fingers lifting ${gap * 1000} ms apart still jump`, () => {
      for (const first of ['left', 'right'] as const) {
        const { sim, turned } = release(gap, first);
        expect(sim.jumps).toBe(1);
        expect(sim.grounded).toBe(false);
        // Up to the carve delay the skis must not twitch at all.
        expect(turned).toBeLessThan(gap <= 0.1 ? 0.001 : 0.07);
      }
    });
  }

  it('tapping the other side while carving jumps, and the turn goes on', () => {
    const sim = new SkierSim(track);
    hold(sim, [true, false], 0.4);
    hold(sim, [true, true], 0.3);
    hold(sim, [true, false], 0.1);
    expect(sim.jumps).toBe(1);
    expect(sim.grounded).toBe(false);
    expect(sim.controls.steer).toBe(-1);
    hold(sim, [false, false], 0.1);
    expect(sim.jumps).toBe(1);
  });

  it('changing sides, or carving again after a long tuck, does not jump', () => {
    const sides = new SkierSim(track);
    hold(sides, [true, false], 0.4);
    hold(sides, [true, true], 0.1);
    hold(sides, [false, true], 0.4);
    expect(sides.jumps).toBe(0);
    const tuck = new SkierSim(track);
    hold(tuck, [true, false], 0.4);
    hold(tuck, [true, true], 1);
    hold(tuck, [true, false], 0.4);
    expect(tuck.jumps).toBe(0);
  });

  it('a finger left down turns into a carve, not a jump', () => {
    const { sim } = release(0.5);
    expect(sim.jumps).toBe(0);
    expect(sim.pose.yaw).toBeGreaterThan(0.2);
  });

  it('fingers landing apart do not twitch the skis', () => {
    const sim = new SkierSim(track);
    hold(sim, [true, false], 0.05);
    hold(sim, [true, true], 0.3);
    const together = new SkierSim(track);
    hold(together, [true, true], 0.35);
    expect(Math.abs(sim.pose.yaw - together.pose.yaw)).toBeLessThan(0.002);
    expect(sim.controls.tuck).toBe(true);
  });

  it('losing touches (cancel) never jumps', () => {
    const sim = new SkierSim(track);
    hold(sim, [true, true], 0.6);
    sim.step({ left: false, right: false, cancel: true });
    hold(sim, [false, false], 0.2);
    expect(sim.jumps).toBe(0);
  });

  it('a longer tuck jumps higher, with fun airtimes', () => {
    const airtime = (tuck: number) => {
      const sim = new SkierSim(track);
      hold(sim, [true, true], tuck);
      while (sim.landings === 0) sim.step(input([false, false]));
      return sim.airtime;
    };
    expect(airtime(0.05)).toBeGreaterThan(0.5);
    expect(airtime(0.6)).toBeGreaterThan(airtime(0.05) + 0.3);
    expect(airtime(0.6)).toBeLessThan(2);
  });

  it('works just after leaving the ground, but only once', () => {
    const sim = new SkierSim(track);
    while (sim.grounded) sim.step(input([true, true]));
    hold(sim, [true, true], 0.05);
    hold(sim, [false, false], 2 * TICK);
    expect(sim.jumps).toBe(1);
    hold(sim, [true, true], 0.04);
    hold(sim, [false, false], 2 * TICK);
    expect(sim.jumps).toBe(1);
  });

  it('released just before landing jumps on touchdown', () => {
    const probe = new SkierSim(track);
    while (probe.grounded || probe.airtime < 0.5) probe.step(input([true, true]));
    const before = probe.landings;
    while (probe.landings === before) probe.step(input([true, true]));
    const landAt = probe.runTime;
    const sim = new SkierSim(track);
    while (sim.runTime < landAt - 0.08) sim.step(input([true, true]));
    expect(sim.grounded).toBe(false);
    hold(sim, [false, false], 0.15);
    expect(sim.landings).toBe(before + 1);
    expect(sim.jumps).toBe(1);
  });
});

describe('tricks', () => {
  /** A full jump, then the fingers held from `from` for `length` seconds. */
  function trick(fingers: Fingers, from: number, length: number) {
    const sim = new SkierSim(track);
    hold(sim, [true, true], 0.6);
    let turned = 0;
    let flipped = 0;
    while (sim.landings === 0) {
      const t = sim.airtime;
      const active = !sim.grounded && t >= from && t < from + length;
      sim.step(input(active ? fingers : [false, false]));
      if (sim.landings === 0) {
        turned = sim.pose.yaw;
        flipped = sim.pose.pitch;
      }
    }
    return { sim, turned, flipped };
  }

  it('hold both in the air flips, and a full flip lands clean', () => {
    const { sim, flipped } = trick([true, true], 0.05, 0.75);
    expect(flipped).toBeGreaterThan(5.5);
    expect(sim.lastLanding).toBe('clean');
  });

  it('hold one side in the air spins that way', () => {
    expect(trick([false, true], 0.05, 0.8).turned).toBeGreaterThan(5);
    expect(trick([true, false], 0.05, 0.8).turned).toBeLessThan(-5);
  });

  it('holding a flip too long lands badly, wobbles and costs speed', () => {
    const { sim } = trick([true, true], 0.4, 5);
    expect(sim.lastLanding).toBe('bad');
    expect(sim.pose.wobble).toBeGreaterThan(0.5);
  });

  it('pressing just before touchdown prepares for landing instead of flipping', () => {
    const { sim } = trick([true, true], 0.9, 5);
    expect(sim.lastLanding).toBe('clean');
  });
});

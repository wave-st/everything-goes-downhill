import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CrashCause, Driver, GameEvent, RacerView } from '../src/contracts';
import { Race } from '../src/race/race';
import { RagdollView } from '../src/render/ragdollView';
import { RaceView, type Stage } from '../src/render/raceView';
import { Crashes, POINTS } from '../src/sim/ragdoll';
import { TICK } from '../src/sim/skier';
import { createTrack } from '../src/sim/track';

const track = createTrack(1);
const idle: Driver = () => ({ left: false, right: false, cancel: false });

function makeRace(controls: RacerView['control'][] = ['local'], driver = idle) {
  const race = new Race(
    { seed: 1, localId: 0, racers: controls.map((control) => ({ name: 'x', kind: 'ski', hat: 'none', control })) },
    { track, localDriver: driver, makeBot: () => idle, systems: [Crashes] },
  );
  const events: GameEvent[] = [];
  race.events.on((e) => events.push(e));
  return { race, events, rider: race.system(Crashes)!.riders[0], sim: race.local.sim };
}
const seconds = (race: Race, time: number) => {
  for (let i = 0; i < Math.round(time / TICK); i++) race.tick();
};
const crashes = (events: GameEvent[]) => events.flatMap((e) => (e.type === 'crash' ? [e.cause] : []));

/** Puts the racer somewhere at a speed, `yaw` away from the course. */
function put(race: Race, d: number, side: number, speed: number, yaw = 0) {
  const { sim } = race.local;
  sim.reset(d, side);
  sim.pose.yaw += yaw;
  const { normal: n, vel: v } = sim;
  v.x = Math.sin(sim.pose.yaw) * speed;
  v.z = -Math.cos(sim.pose.yaw) * speed;
  v.y = -(n.x * v.x + n.z * v.z) / n.y;
  race.tick();
}

/** Crashes, and checks the body in every tick until the racer is back. */
function watchCrash(race: Race, cause: CrashCause) {
  const { body } = race.system(Crashes)!.riders[0];
  const speed = race.local.sim.speed;
  race.actions.crash(0, cause);
  expect(race.local.crashed).toBe(true);
  let time = 0;
  while (race.local.crashed && time < 7) {
    race.tick();
    time += TICK;
    if (!body.active) break;
    const p = body.points;
    for (let k = 0; k < POINTS * 3; k += 3) {
      const above = p[k + 1] - track.height(p[k], p[k + 2]);
      if (!(above > 0)) throw new Error(`below the snow by ${above} after ${time} s`);
      const far = Math.hypot(p[k] - body.center.x, p[k + 1] - body.center.y, p[k + 2] - body.center.z);
      if (!(far < 2)) throw new Error(`torn apart after ${time} s: ${far} m`);
    }
    expect(Math.hypot(body.vel.x, body.vel.y, body.vel.z)).toBeLessThan(Math.max(speed, 8) + 20);
    expect(race.local.pose.y).toBeGreaterThanOrEqual(track.height(race.local.pose.x, race.local.pose.z) - 1e-9);
  }
  expect(time).toBeLessThan(3.1);
  const { sim } = race.local;
  expect(Math.abs(sim.pose.x - track.centerX(sim.distance))).toBeLessThan(track.halfWidth(sim.distance));
  expect(sim.vel.z).toBeLessThan(-10);
  expect(race.local.protectedFor).toBeGreaterThan(1.4);
}

describe('a tumbling body', () => {
  it('stays whole and on the snow at top speed, all the way down the track', () => {
    for (let d = 20; d < track.length - 60; d += 23) {
      const { race } = makeRace();
      put(race, d, (d % 20) - 10, 48);
      watchCrash(race, d % 2 ? 'landing' : 'racer');
    }
  });

  it('stays whole on a steep edge, also among the trees', () => {
    for (let d = 200; d < 2000; d += 37) {
      for (const side of [-1, 1]) {
        const { race } = makeRace();
        put(race, d, side * 32, 30, side * 0.6);
        watchCrash(race, 'obstacle');
      }
    }
  });

  it('stays whole when falling from high up', () => {
    const { race, sim } = makeRace();
    put(race, 900, 0, 40);
    race.actions.push(0, 0, 25, 0);
    seconds(race, 1);
    expect(sim.grounded).toBe(false);
    watchCrash(race, 'snowball');
  });

  it('tumbles the same way twice', () => {
    const run = () => {
      const { race, rider } = makeRace();
      put(race, 700, 0, 35);
      race.actions.crash(0, 'landing');
      seconds(race, 1.2);
      return [...rider.body.points];
    };
    expect(run()).toEqual(run());
  });

  it('is only knocked further by another hit', () => {
    const { race, events, sim } = makeRace();
    put(race, 700, 0, 20);
    race.actions.crash(0, 'landing');
    seconds(race, 0.3);
    race.actions.crash(0, 'racer');
    const before = sim.vel.x;
    race.actions.push(0, 8, 3, 0);
    race.tick();
    expect(sim.vel.x).toBeGreaterThan(before + 5);
    seconds(race, 2.75);
    expect(race.local.crashed).toBe(false);
    expect(crashes(events)).toEqual(['landing']);
  });

  it('that slides over the line finishes', () => {
    const { race, events } = makeRace();
    put(race, track.length - 12, 0, 30);
    race.actions.crash(0, 'landing');
    seconds(race, 1);
    expect(race.local.crashed).toBe(true);
    expect(race.local.finishTime).not.toBe(null);
    seconds(race, 2);
    expect(events.filter((e) => e.type === 'finish').length).toBe(1);
  });
});

it('a crash ends in half a second of lying still, however fast it was', () => {
  for (const [speed, cause] of [[12, 'landing'], [25, 'obstacle'], [40, 'landing'], [40, 'avalanche']] as const) {
    for (const d of [300, 700, 1500]) {
      const { race, sim } = makeRace();
      put(race, d, 0, speed);
      race.actions.crash(0, cause);
      let still = 0;
      while (race.local.crashed) {
        const { x, z } = sim.pose;
        race.tick();
        if (race.local.crashed && sim.pose.x === x && sim.pose.z === z) still += TICK;
      }
      expect(still).toBeGreaterThan(0.4);
      expect(still).toBeLessThan(0.6);
      expect(sim.speed).toBeLessThan(15);
    }
  }
});

describe('what crashes', () => {
  /** Flips off a big kicker without ever letting go. */
  const flipper: Driver = (ctx) => {
    const down = !ctx.racers[0].grounded && ctx.racers[0].distance > 1040;
    return { left: down, right: down, cancel: false };
  };

  it('every bad landing, but not while protected', () => {
    for (const safe of [false, true]) {
      const { race, events } = makeRace(['local'], flipper);
      put(race, 1005, 0, 30);
      if (safe) race.racers[0].protectedFor = 10;
      const landed = () => events.some((e) => e.type === 'land' && e.airtime > 1);
      while (!landed()) race.tick();
      const landing = events.find((e) => e.type === 'land' && e.airtime > 1);
      expect(landing).toMatchObject({ quality: 'bad' });
      expect(crashes(events)).toEqual(safe ? [] : ['landing']);
    }
  });

  it('hard hits on trees; soft ones only bonk', () => {
    const tree = track.obstacles.find((o) => o.kind === 'tree' && -o.z > 900)!;
    for (const [speed, expected] of [[25, ['obstacle']], [6, []]] as const) {
      const { race, events } = makeRace();
      const d = -tree.z - 1.5;
      put(race, d, tree.x - track.centerX(d), speed, Math.atan(track.centerX(d - 0.5) - track.centerX(d + 0.5)));
      while (!events.some((e) => e.type === 'bump')) race.tick();
      expect(crashes(events)).toEqual(expected);
    }
  });
});

describe('remote racers', () => {
  it('tumble for show, near the place their owner sends, until the owner ends it', () => {
    const { race, events } = makeRace(['local', 'remote']);
    const remote = race.racers[1];
    const { body } = race.system(Crashes)!.riders[1];
    const send = (z: number, crashed: boolean) => race.setRemote(1, {
      pose: { ...remote.pose, x: 0, z, y: track.height(0, z) }, vel: { x: 0, y: -6, z: -20 }, grounded: true, crashed,
      protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime: null,
    });
    let z = -40;
    for (let t = 0; t < 240; t++) {
      send((z -= 20 * TICK), t > 60 && t < 220);
      race.tick();
      expect(body.active).toBe(t > 60 && t < 220);
      if (body.active) expect(Math.hypot(body.center.x, body.center.z - z)).toBeLessThan(4);
      expect(remote.pose.z).toBe(z);
    }
    expect(events.filter((e) => 'racer' in e && e.racer === 1)).toEqual([]);
  });
});

describe('the view', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('lets hat and skis fly, and has them back after a respawn or a restart', () => {
    const anything: unknown = new Proxy(() => {}, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : anything), set: () => true, apply: () => anything,
    });
    vi.stubGlobal('document', { createElement: () => anything, createElementNS: () => anything });
    let stage!: Stage;
    const view = new RaceView(track, 1, [(s) => new RagdollView((stage = s))]);
    const { bones, root } = stage.characters[0];
    const attached = () => [bones.hat.parent === bones.head, bones.skiL.parent === bones.footL];
    let { race } = makeRace();
    view.start(race);
    const ride = (time: number) => {
      for (let t = 0; t < time; t += 1 / 60) {
        race.tick();
        race.tick();
        view.frame(0.5, 1 / 60);
        expect(Number.isFinite(bones.shinL.quaternion.w + bones.hat.position.x + view.camera.position.y)).toBe(true);
        const { x, y, z } = view.camera.position;
        expect(y).toBeGreaterThan(track.height(x, z) + 1);
      }
    };
    ride(1);
    race.actions.crash(0, 'landing');
    ride(0.5);
    expect(attached()).toEqual([false, false]);
    ride(4.2);
    expect(attached()).toEqual([true, true]);
    ride(1.5);
    race.actions.crash(0, 'landing');
    ride(0.5);
    expect(attached()).toEqual([false, false]);
    ({ race } = makeRace());
    view.start(race);
    expect(attached()).toEqual([true, true]);
    expect(root.visible).toBe(true);
    view.dispose();
  });
});

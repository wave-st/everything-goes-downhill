import { describe, expect, it } from 'vitest';
import type { RacerView, RaceSetup, TrackLength } from '../src/contracts';
import { COUNTDOWN, FINISH_WAIT as WAITS, RaceFlow, mostStylish, type FlowOptions } from '../src/race/flow';
import { Race } from '../src/race/race';
import { makeBot } from '../src/race/registry';
import { TICK } from '../src/sim/skier';
import { createTrack } from '../src/sim/track';

const track = createTrack(1);
const FINISH_WAIT = WAITS.quick;

function makeFlow(controls: RacerView['control'][], options: FlowOptions = {}) {
  const setup: RaceSetup = {
    seed: 1, localId: 0,
    racers: controls.map((control, i) => ({ name: `R${i}`, kind: 'ski', hat: 'none', control })),
  };
  const race = new Race(setup, { track, localDriver: makeBot(1, 0), makeBot, countdown: options.countdown });
  return { race, flow: new RaceFlow(race, options) };
}

function run(flow: RaceFlow, seconds: number, frame = 1 / 60) {
  for (let t = 0; t < seconds; t += frame) for (let due = flow.advance(frame); due > 0; due--) flow.tick();
}

/** Puts a remote racer somewhere, or over the line. */
function setRemote(race: Race, id: number, distance: number, finishTime: number | null = null) {
  const { pose, vel } = race.racers[id];
  race.setRemote(id, {
    pose: { ...pose, z: -distance }, vel, grounded: true, crashed: false,
    protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0, item: null, finishTime,
  });
}

describe('race flow', () => {
  it('counts 3-2-1-go while nobody moves, and then the race time starts at 0', () => {
    const { race, flow } = makeFlow(['local', 'bot'], { countdown: COUNTDOWN });
    const counted: [number, number][] = [];
    race.events.on((e) => e.type === 'countdown' && counted.push([e.left, race.time]));
    const start = race.local.distance;
    run(flow, 2.95);
    expect(race.local.distance).toBe(start);
    run(flow, 1);
    expect(counted.map(([left]) => left)).toEqual([3, 2, 1, 0]);
    counted.forEach(([left, time]) => expect(Math.abs(time + left)).toBeLessThan(0.02));
    expect(race.local.distance).toBeGreaterThan(start + 3);
  });

  it('places racers by finish time first and then by distance; ties go to the lower slot', () => {
    const { race, flow } = makeFlow(['local', 'remote', 'remote', 'remote', 'remote']);
    setRemote(race, 1, 500);
    setRemote(race, 2, track.length, 61);
    setRemote(race, 3, track.length + 5, 60);
    setRemote(race, 4, track.length, 61);
    race.tick();
    expect([0, 1, 2, 3, 4].map((id) => flow.place(id))).toEqual([5, 4, 2, 1, 3]);
    expect(flow.standings().map((r) => r.id)).toEqual([3, 2, 4, 1, 0]);
  });

  it('counts no style after a finish, but still hears late news about others', () => {
    const { race, flow } = makeFlow(['local', 'remote']);
    race.events.emit({ type: 'style', racer: 0, points: 100 });
    race.local.finishTime = 50;
    race.events.emit({ type: 'style', racer: 0, points: 100 });
    setRemote(race, 1, track.length, 60);
    race.tick();
    race.events.emit({ type: 'style', racer: 1, points: 300 });
    expect(flow.standings().map((r) => r.style)).toEqual([100, 300]);
  });

  it('sums style points, which never change the places', () => {
    const { race, flow } = makeFlow(['local', 'remote', 'remote']);
    setRemote(race, 1, 900);
    setRemote(race, 2, 500);
    race.tick();
    expect(flow.standings().map((r) => r.style)).toEqual([0, 0, 0]);
    expect(mostStylish(flow.standings())).toBeNull();
    race.events.emit({ type: 'style', racer: 2, points: 150 });
    race.events.emit({ type: 'style', racer: 2, points: 300 });
    race.events.emit({ type: 'style', racer: 1, points: 200 });
    expect(flow.standings().map((r) => [r.id, r.style])).toEqual([[1, 200], [2, 450], [0, 0]]);
    expect(mostStylish(flow.standings())).toBe(2);
    expect(flow.result().order[1]).toEqual({ id: 2, name: 'R2', time: null, style: 450 });
  });

  it('ends when everyone is down, not waiting for those who are gone', () => {
    const gone = new Set<number>();
    const { race, flow } = makeFlow(['local', 'remote', 'remote'], {
      remotes: { before() {}, after() {}, isGone: (id) => gone.has(id) },
    });
    run(flow, 1);
    race.local.finishTime = 40;
    setRemote(race, 1, track.length, 45);
    race.tick();
    expect(flow.over).toBe(false);
    expect(flow.standings().map((r) => r.state)).toEqual(['finished', 'finished', 'racing']);
    gone.add(2);
    expect(flow.over).toBe(true);
    expect(flow.standings().map((r) => r.state)).toEqual(['finished', 'finished', 'out']);
  });

  it(`ends ${FINISH_WAIT} s after the first finish, and later finishes do not count`, () => {
    const { race, flow } = makeFlow(['local', 'remote', 'remote']);
    race.skip(50);
    setRemote(race, 1, track.length, 50);
    race.tick();
    expect(flow.over).toBe(false);
    race.skip(FINISH_WAIT + 1);
    race.tick();
    expect(flow.over).toBe(true);
    // Heard of late, but in time.
    setRemote(race, 2, track.length, 50 + FINISH_WAIT - 0.1);
    race.local.finishTime = 50 + FINISH_WAIT + 0.1;
    expect(flow.result().order.map((r) => [r.id, r.time])).toEqual([[1, 50], [2, 50 + FINISH_WAIT - 0.1], [0, null]]);
  });

  it('counts down after the first finish, and keeps the order of those who did not make it', () => {
    let told: number | null = null;
    const words = new Map<number, number>();
    const { race, flow } = makeFlow(['local', 'remote', 'remote', 'remote'], {
      remotes: {
        before() {}, after() {}, isGone: () => false,
        ranOut: (distance) => (told = distance), finalDistance: (id) => words.get(id) ?? null,
      },
    });
    race.skip(50);
    expect(flow.closing).toBeNull();
    setRemote(race, 1, track.length, 50);
    setRemote(race, 2, 900);
    setRemote(race, 3, 800);
    race.tick();
    expect(flow.closing).toBeCloseTo(FINISH_WAIT, 1);
    race.skip(FINISH_WAIT - 1);
    expect(flow.closing).toBeCloseTo(1, 1);
    race.skip(1);
    flow.tick();
    expect(flow.closing).toBeNull();
    expect(told).toBeCloseTo(race.local.distance, 1);
    const ids = () => flow.standings().map((r) => r.id);
    expect(ids()).toEqual([1, 2, 3, 0]);
    expect(flow.standings().map((r) => r.state)).toEqual(['finished', 'out', 'out', 'out']);
    // Riding on changes nothing, but a racer's own word does: pictures of them were late.
    setRemote(race, 3, 1500);
    race.tick();
    expect(ids()).toEqual([1, 2, 3, 0]);
    words.set(3, 901);
    expect(ids()).toEqual([1, 3, 2, 0]);
  });

  it('leaves more time on a normal track, but only 10 s once the third is down', () => {
    const finish = (length: TrackLength, ...times: number[]) => {
      const { race, flow } = makeFlow(['local', 'remote', 'remote', 'remote', 'remote'], { length });
      times.forEach((time, i) => setRemote(race, i + 1, track.length, time));
      race.skip(100);
      return flow.closing;
    };
    expect(finish('quick', 100)).toBeCloseTo(30, 1);
    expect(finish('normal', 100)).toBeCloseTo(60, 1);
    expect(finish('normal', 95, 90)).toBeCloseTo(50, 1);
    // In whatever order the news came.
    expect(finish('normal', 99, 90, 95)).toBeCloseTo(9, 1);
    expect(finish('normal', 90, 99, 100, 95)).toBeCloseTo(9, 1);
    expect(finish('quick', 90, 92, 98)).toBeCloseTo(8, 1);
    // Less than 10 s were left already: the third doesn't add any.
    expect(finish('quick', 75, 90, 99)).toBeCloseTo(5, 1);
  });

  it('follows a shared clock, and neither freezes nor replays time after standing still', () => {
    let now: number | null = null;
    const { race, flow } = makeFlow(['local', 'bot'], { countdown: COUNTDOWN, clock: () => now });
    run(flow, 2);
    expect(race.time).toBe(-COUNTDOWN);
    now = -5;
    run(flow, 0.1);
    expect(race.time).toBe(-COUNTDOWN);
    const follow = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        now! += 1 / 60;
        for (let due = flow.advance(1 / 60); due > 0; due--) flow.tick();
      }
    };
    follow(10);
    expect(race.time).toBeCloseTo(now, 1);
    // The tab was hidden for a while.
    now += 12;
    const before = race.local.distance;
    follow(1 / 60);
    expect(race.time).toBeCloseTo(now, 1);
    expect(race.local.distance - before).toBeLessThan(2);
    // The clock was set back: time still goes on.
    const time = race.time;
    now -= 30;
    follow(1);
    expect(race.time).toBeCloseTo(time + 1, 1);
  });

  it('can start again during the countdown and after the finish', () => {
    for (const seconds of [1, 100]) {
      run(makeFlow(['local', 'bot'], { countdown: COUNTDOWN }).flow, seconds);
      const { race, flow } = makeFlow(['local', 'bot'], { countdown: COUNTDOWN });
      expect([race.time, flow.over, flow.place(0)]).toEqual([-COUNTDOWN, false, 1]);
      run(flow, COUNTDOWN + 1);
      expect(race.time).toBeCloseTo(1, 1);
    }
  });

  it('puts a lone rider back on the track when asked to', () => {
    const setup: RaceSetup = { seed: 1, localId: 0, racers: [{ name: 'x', kind: 'ski', hat: 'none', control: 'local' }] };
    for (const putBack of [undefined, true]) {
      const race = new Race(setup, { track, localDriver: () => ({ left: false, right: true, cancel: false }), makeBot, putBack });
      let respawns = 0;
      race.events.on((e) => e.type === 'respawn' && respawns++);
      // Far up the hillside.
      race.local.sim.reset(300, track.halfWidth(300) + 60);
      for (let i = 0; i < 5 / TICK; i++) race.tick();
      expect(respawns > 0).toBe(putBack === true);
    }
  });
});

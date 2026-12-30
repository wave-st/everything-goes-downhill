import { describe, expect, it } from 'vitest';
import type { GameEvent, RaceSetup, SkierPose } from '../src/contracts';
import { HostClock } from '../src/net/clock';
import {
  MAX_STYLE, PACKET_BYTES, PROTOCOL, makeSnapshot, readMessage, readSnapshot, writeSnapshot, type RacePlan,
} from '../src/net/messages';
import { Room, type Closed } from '../src/net/room';
import { RaceSync } from '../src/net/sync';
import { COUNTDOWN, FINISH_WAIT as WAITS, RaceFlow } from '../src/race/flow';
import { Race } from '../src/race/race';
import { makeBot, systems } from '../src/race/registry';
import { Items } from '../src/sim/items';
import { makeRandom } from '../src/sim/math';
import { createTrack } from '../src/sim/track';
import { MAX_NAME } from '../src/ui/playerName';
import { BAD, FakeNet, GOOD, type Conditions } from './fakeNet';

const track = createTrack(1);
const FRAME = 1000 / 60;
const FINISH_WAIT = WAITS.quick;

/** A whole browser without a screen: room, race and sync, ridden by a bot. */
class Player {
  readonly room: Room;
  readonly transport;
  closed: Closed | null = null;
  plans: RacePlan[] = [];
  flow: RaceFlow | null = null;
  sync: RaceSync | null = null;
  events: GameEvent[] = [];
  landings: { racer: number; airtime: number; at: number }[] = [];
  /** Real time at go, for comparing players. */
  wentAt: number | null = null;
  /** Neither draws nor simulates, like a hidden tab. */
  frozen = false;
  buildsTrack = true;
  private tickedAt = 0;

  constructor(readonly net: FakeNet, readonly id: string, hostKey: string | null, skew = 0) {
    this.transport = net.join(id);
    const now = () => net.now + skew;
    this.room = new Room(this.transport, {
      name: id, hostKey, now, random: makeRandom(id.length + id.charCodeAt(0)),
      events: {
        onChange: () => {},
        onArrival: (peer) => this.sync?.greet(peer),
        onRace: (plan) => {
          this.plans.push(plan);
          if (this.buildsTrack) this.race(plan, now);
        },
        onRaceMessage: (from, m) => this.sync?.receive(from, m),
        onClosed: (reason) => (this.closed = reason),
      },
    });
    this.transport.onFast((from, data) => this.sync?.receiveFast(from, data));
  }

  private race(plan: RacePlan, now: () => number) {
    const localId = plan.players.findIndex((p) => p.id === this.id);
    const setup: RaceSetup = {
      seed: plan.seed, items: plan.items, localId,
      racers: plan.players.map((p, i) => ({
        name: p.name, kind: 'ski', hat: 'none', control: i === localId ? 'local' : 'remote',
      })),
    };
    const race = new Race(setup, { track, localDriver: makeBot(plan.seed, localId), makeBot, systems, countdown: COUNTDOWN, putBack: true });
    this.events = [];
    this.wentAt = null;
    race.events.on((e) => {
      this.events.push(e);
      if (e.type === 'land') this.landings.push({ racer: e.racer, airtime: e.airtime, at: this.net.now });
      if (e.type === 'countdown' && e.left === 0) this.wentAt = this.net.now;
    });
    this.sync = new RaceSync({
      race, raceId: plan.id, players: plan.players, now,
      sendFast: (data) => this.transport.sendFast(data),
      tell: (m, to) => this.room.tell(m, to),
      isHere: (id) => this.room.isHere(id),
      isAway: (id) => this.room.isAway(id),
      raceTime: this.room.raceTime,
    });
    this.flow = new RaceFlow(race, { countdown: COUNTDOWN, clock: this.room.raceTime, remotes: this.sync });
    this.room.ready();
  }

  frame() {
    if (this.frozen) return;
    if (this.net.now - this.tickedAt >= 200) {
      this.tickedAt = this.net.now;
      this.room.tick();
    }
    if (!this.flow) return;
    for (let due = this.flow.advance(FRAME / 1000); due > 0; due--) this.flow.tick();
    if (this.flow.over) this.room.endRace();
  }
}

function play(net: FakeNet, players: Player[], seconds: number, each = () => {}) {
  for (let t = 0; t < seconds * 1000; t += FRAME) {
    net.advance(FRAME);
    for (const p of players) p.frame();
    each();
  }
}

function makeRoom(conditions: Conditions, guests: number, skews: number[] = []) {
  const net = new FakeNet(conditions);
  const players = [new Player(net, 'host', 'key', skews[0])];
  for (let i = 1; i <= guests; i++) players.push(new Player(net, `guest${i}`, null, skews[i]));
  play(net, players, 4);
  return { net, players, host: players[0] };
}

const count = (p: Player, type: GameEvent['type'], racer: number) =>
  p.events.filter((e) => e.type === type && 'racer' in e && e.racer === racer).length;

/** Longer flights than the time between a few packets. */
const flights = (p: Player, racer: number) => p.landings.filter((l) => l.racer === racer && l.airtime > 0.5);

describe('messages', () => {
  it('drop garbage of every kind', () => {
    const player = { id: 'a', name: 'A' };
    const plan = { id: 1, seed: 2, length: 'normal', elastic: true, avalanches: true, ravines: true, twisty: true, wild: true, items: ['shield'], players: [player], at: null };
    const bad: unknown[] = [
      null, undefined, 5, 'hello', [], {}, { t: 'nope' }, { t: '__proto__' },
      { t: 'hello' }, { t: 'hello', v: PROTOCOL, name: 5, host: null },
      { t: 'hello', v: PROTOCOL, name: 'x', host: 'k'.repeat(65) },
      { t: 'room', members: [], race: null }, { t: 'room', members: 'abc', race: null },
      { t: 'room', members: [player, player], race: null },
      { t: 'room', members: Array.from({ length: 13 }, (_, i) => ({ id: `${i}`, name: 'x' })), race: null },
      { t: 'room', members: [player], race: { ...plan, seed: -1 } },
      { t: 'room', members: [player], race: { ...plan, seed: 1.5 } },
      { t: 'room', members: [player], race: { ...plan, seed: 0 } },
      { t: 'room', members: [player], race: { ...plan, seed: 2 ** 31 } },
      { t: 'room', members: [player], race: { ...plan, at: 'now' } },
      { t: 'room', members: [player], race: { ...plan, length: 'long' } }, { t: 'room', members: [player], race: { ...plan, elastic: 1 } }, { t: 'room', members: [player], race: { ...plan, avalanches: undefined } }, { t: 'room', members: [player], race: { ...plan, ravines: 1 } }, { t: 'room', members: [player], race: { ...plan, twisty: undefined } }, { t: 'room', members: [player], race: { ...plan, wild: 'yes' } }, { t: 'room', members: [player], race: { ...plan, wild: undefined } }, { t: 'room', members: [player], race: { ...plan, length: undefined } },
      { t: 'out', race: 1, distance: 'far' }, { t: 'out', race: 1, distance: 1e9 },
      { t: 'room', members: [player], race: { ...plan, players: [{ id: 'a' }] } },
      { t: 'ready', race: 'x' }, { t: 'away', away: 1 }, { t: 'ping', at: NaN }, { t: 'pong', at: 1, now: Infinity },
      { t: 'crash', race: 1, cause: 'boredom', by: null }, { t: 'crash', race: 1, cause: 'banana', by: 12 }, { t: 'crash', race: 1, cause: 'banana' }, { t: 'crash', race: 1 },
      { t: 'style', race: 1, total: -1 }, { t: 'style', race: 1, total: 1.5 }, { t: 'style', race: 1, total: MAX_STYLE + 1 },
      { t: 'room', members: [player], race: { ...plan, items: undefined } }, { t: 'room', members: [player], race: { ...plan, items: ['goat'] } },
      { t: 'room', members: [player], race: { ...plan, items: ['shield', 'shield'] } }, { t: 'room', members: [player], race: { ...plan, items: 'shield' } },
      { t: 'banana', race: 1, id: -1, x: 0, z: 0 }, { t: 'banana', race: 1, id: 1, x: NaN, z: 0 }, { t: 'banana', race: 1, id: 1, x: 0 },
      { t: 'snowball', race: 1, id: 1, distance: 1e9, side: 0, time: 5 }, { t: 'snowball', race: 1, id: 1, distance: 5, side: 0, time: -5 },
      { t: 'missile', race: 1, id: 1, target: 12, distance: 5, side: 0 }, { t: 'missile', race: 1, id: 1, distance: 5, side: 0 },
      { t: 'blast', race: 1, owner: 12, id: 1, x: 0, z: 0, time: 5 }, { t: 'blast', race: 1, owner: 1, id: 1, x: 0, z: 0 },
      { t: 'itemGone', race: 1, owner: 12, item: 'banana', id: 1 }, { t: 'itemGone', race: 1, owner: 1, item: 'tree', id: 1 },
      { t: 'finish', race: 1, time: -3, style: 0 }, { t: 'finish', race: 1, time: 1e9, style: 0 }, { t: 'finish', race: 1, time: 60 },
    ];
    for (const m of bad) expect(readMessage(m), JSON.stringify(m)).toBeNull();
    expect(readMessage({ t: 'room', members: [player], race: plan, extra: 1 })).toEqual({ t: 'room', members: [player], race: plan });
  });

  it('make names short and plain', () => {
    const nameOf = (name: string) => (readMessage({ t: 'hello', v: PROTOCOL, name, host: null }) as { name: string }).name;
    expect(nameOf('  Al\n\tBob\u202e ')).toBe('Al Bob');
    expect(nameOf('x'.repeat(5000))).toHaveLength(MAX_NAME);
    expect(nameOf('\u200b')).toBe('Mystery Skier');
  });

  it('carry a racer in a small packet, and drop broken ones', () => {
    const view = new DataView(new ArrayBuffer(PACKET_BYTES));
    const s = makeSnapshot();
    Object.assign(s, { race: 0x12345, seq: 7, time: 12.5, grounded: false, landing: 2, jumps: 300, shieldFor: 4.6, boostFor: 2.4, boostMeter: 0.5 });
    Object.assign(s.pose, { x: 12.25, y: -800.5, z: -2200.25, yaw: 7, pitch: -3, steer: -0.5, tuck: 1, wobble: 0.5 });
    Object.assign(s.vel, { x: 1, y: -20, z: -40 });
    writeSnapshot(view, s);
    const out = makeSnapshot();
    expect(readSnapshot(view.buffer, out)).toBe(true);
    expect(out).toMatchObject({ race: 0x2345, seq: 7, time: 12.5, grounded: false, crashed: false, landing: 2, jumps: 44, vel: s.vel });
    for (const key in s.pose) expect(out.pose[key as keyof SkierPose]).toBeCloseTo(s.pose[key as keyof SkierPose], 2);
    expect(out.boostFor).toBeCloseTo(2.4, 1);
    expect(out.shieldFor).toBeCloseTo(4.6, 1);

    expect(readSnapshot(new ArrayBuffer(PACKET_BYTES - 1), out)).toBe(false);
    expect(readSnapshot(new ArrayBuffer(PACKET_BYTES), out)).toBe(false);
    for (const [offset, value] of [[8, NaN], [12, Infinity], [40, 5000], [24, 1e9]]) {
      writeSnapshot(view, s);
      view.setFloat32(offset, value);
      expect(readSnapshot(view.buffer, out)).toBe(false);
    }
    const random = makeRandom(3);
    for (let i = 0; i < 2000; i++) {
      for (let b = 1; b < PACKET_BYTES; b++) view.setUint8(b, random() * 256);
      if (readSnapshot(view.buffer, out)) expect(Object.values(out.pose).every(Number.isFinite)).toBe(true);
    }
  });
});

describe('the host clock', () => {
  it('is found within a few ms in spite of delays, and ignores answers nobody asked for', () => {
    let now = 5000;
    const clock = new HostClock(() => now);
    const random = makeRandom(1);
    clock.answer(4000, 9e9);
    expect(clock.offset).toBeNull();
    for (let i = 0; i < 12; i++) {
      const at = clock.ask();
      now += 110 + random() * 80;
      const hostNow = now + 123_456;
      now += 110 + random() * 80;
      clock.answer(at, hostNow);
      clock.answer(at, 9e9);
    }
    expect(Math.abs(clock.offset! - 123_456)).toBeLessThan(30);
  });
});

describe('a room', () => {
  it('lists everyone, and only the host can start', () => {
    const { net, players, host } = makeRoom(GOOD, 2);
    for (const p of players) {
      expect(p.room.members).toEqual(host.room.members);
      expect(p.room.members[0].name).toBe('host');
      expect(p.room.members.length).toBe(3);
      expect(p.room.isHost).toBe(p === host);
    }
    players[1].room.start();
    // A guest who tries it by hand.
    players[1].transport.sendReliable({
      t: 'room', members: players[1].room.members, race: { id: 9, seed: 9, length: 'quick', elastic: false, avalanches: false, ravines: false, twisty: false, wild: false, items: [], players: players[1].room.members, at: 1 },
    });
    players[1].transport.sendReliable({ t: 'bye' });
    play(net, players, 1);
    for (const p of players) expect([p.plans.length, p.closed, p.room.members.length]).toEqual([0, null, 3]);
    host.room.start();
    play(net, players, 1);
    for (const p of players) expect(p.plans.length).toBe(1);
    expect(new Set(players.map((p) => p.plans[0].seed)).size).toBe(1);
  });

  it('is open for its host at once, also when nobody else ever comes', () => {
    const host = new Player(new FakeNet(GOOD), 'host', 'key');
    expect([host.room.isHost, host.room.isIn]).toEqual([true, true]);
    host.room.start();
    expect(host.plans.length).toBe(1);
    expect(host.room.raceTime()).toBeLessThan(-COUNTDOWN);
  });

  it('is full with twelve', () => {
    const { players } = makeRoom(GOOD, 12);
    expect(players.filter((p) => p.closed === 'full')).toHaveLength(1);
    expect(players.filter((p) => p.closed === null && p.room.isIn)).toHaveLength(12);
    expect(players[0].room.members.length).toBe(12);
  });

  it('stays with its host when they reload the page, and a guest never takes over', () => {
    const { net, players, host } = makeRoom(GOOD, 1);
    const guest = players[1];
    // Everybody has heard the key, so a modified game can send it back.
    const copycat = net.join('copycat');
    play(net, players, 1);
    copycat.sendReliable({ t: 'hello', v: PROTOCOL, name: 'copycat', host: 'key', since: 0 });
    play(net, players, 2);
    expect([host.room.isHost, guest.room.host]).toEqual([true, 'host']);
    copycat.close();

    // A reload: the page goes without a word, and comes back as somebody new.
    host.transport.close();
    play(net, [guest], 3);
    expect([guest.closed, guest.room.host, guest.room.hostMissing]).toEqual([null, null, true]);
    const again = new Player(net, 'again', 'key');
    const thief = new Player(net, 'thief', 'other');
    play(net, [guest, again, thief], 3);
    expect([guest.room.host, again.room.isHost, guest.room.hostMissing]).toEqual(['again', true, false]);
    expect(guest.room.members.map((m) => m.id)).toContain('guest1');
  });

  it('closes when the host leaves, at once or after not coming back', () => {
    const first = makeRoom(GOOD, 1);
    first.host.room.leave();
    play(first.net, [first.players[1]], 1);
    expect(first.players[1].closed).toBe('host-left');

    const second = makeRoom(GOOD, 1);
    second.host.transport.close();
    play(second.net, [second.players[1]], 10);
    expect(second.players[1].closed).toBeNull();
    play(second.net, [second.players[1]], 10);
    expect(second.players[1].closed).toBe('host-left');
  });

  it('tells people with different versions', () => {
    const { net, players } = makeRoom(GOOD, 0);
    const old = net.join('old');
    let heard: unknown;
    old.onReliable((_, m) => (heard ??= m));
    play(net, players, 1);
    old.sendReliable({ t: 'hello', v: PROTOCOL + 1 });
    play(net, players, 1);
    expect(heard).toMatchObject({ t: 'hello', v: PROTOCOL });
    expect([players[0].room.strangers, players[0].room.members.length]).toEqual([true, 1]);

    // They reload the page and come back with the right version.
    old.close();
    players.push(new Player(net, 'updated', null));
    play(net, players, 1);
    expect([players[0].room.strangers, players[0].room.members.length]).toEqual([false, 2]);

    const alone = new FakeNet(GOOD);
    const guest = new Player(alone, 'guest', null);
    const newer = alone.join('newer');
    play(alone, [guest], 1);
    newer.sendReliable({ t: 'hello', v: PROTOCOL + 1, host: 'key' });
    play(alone, [guest], 1);
    expect(guest.closed).toBe('version');
  });

  it('starts without someone who never finishes building the track', () => {
    const { net, players, host } = makeRoom(GOOD, 2);
    players[2].buildsTrack = false;
    host.room.start();
    play(net, players, 9);
    expect(host.wentAt).toBeNull();
    play(net, players, 6);
    expect(host.wentAt).not.toBeNull();
    expect(players[1].wentAt).not.toBeNull();
  });
});

describe('a race over a bad connection', () => {
  // Their clocks differ by minutes.
  const { net, players, host } = makeRoom(BAD, 2, [0, 250_000, -90_000]);
  host.room.start();
  const history = players.map(() => [] as { at: number; pose: SkierPose; crashed: boolean }[]);
  let worst = 0;
  let sum = 0;
  let samples = 0;
  let step = 0;
  let shows = 0;
  let late: Player | null = null;
  let latePlans = -1;
  let time = 0;
  play(net, players, 140, () => {
    time += FRAME;
    if (!late && time > 20_000) {
      late = new Player(net, 'late', null);
      players.push(late);
    }
    if (players.slice(0, 3).some((p) => !p.flow)) return;
    if (host.flow!.race.time > 40) latePlans = Math.max(latePlans, late!.plans.length);
    // Something for everyone to hear about, whatever the bots do by themselves.
    const { race } = players[1].flow!;
    if (shows < 3 && race.time > 20 + shows * 5) {
      shows++;
      race.events.emit({ type: 'style', racer: race.localId, points: 150 });
      race.actions.boost(race.localId, 1);
    } else if (shows > 0 && shows < 4 && race.time > 22 + shows * 5) {
      shows = 4;
      race.actions.crash(race.localId, 'obstacle');
    }
    for (const p of players.slice(0, 3)) {
      const { local } = p.flow!.race;
      history[local.id].push({ at: net.now, pose: { ...local.pose }, crashed: local.crashed });
    }
    if (++step % 10 || host.flow!.race.time < 2) return;
    for (const p of players.slice(0, 3)) {
      for (const r of p.flow!.race.racers) {
        if (r.control !== 'remote' || r.finishTime !== null) continue;
        // Shown in the past, so compare with the owner's path of the last second.
        let near = Infinity;
        for (const h of history[r.id].slice(-60)) {
          near = Math.min(near, Math.hypot(h.pose.x - r.pose.x, h.pose.y - r.pose.y, h.pose.z - r.pose.z));
        }
        worst = Math.max(worst, near);
        sum += near;
        samples++;
      }
    }
  });
  // In the order of their slots.
  const racers = players.slice(0, 3).sort((a, b) => a.flow!.race.localId - b.flow!.race.localId);

  it('goes at the same moment for everyone, within 50 ms', () => {
    const times = racers.map((p) => p.wentAt!);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(50);
  });

  it('shows the others close to where they really were', () => {
    expect(samples).toBeGreaterThan(1000);
    expect(sum / samples).toBeLessThan(0.5);
    // A wrong guess while several packets in a row were lost. Up to 8 m it glides back.
    expect(worst).toBeLessThan(8);
  });

  it('tells everyone about crashes, jumps, landings and style of the others', () => {
    let crashes = 0;
    let jumps = 0;
    let style = 0;
    for (const [id, owner] of racers.entries()) {
      for (const other of racers) {
        if (other === owner) continue;
        for (const type of ['crash', 'respawn', 'finish'] as const) expect(count(other, type, id), type).toBe(count(owner, type, id));
        // One that follows at once may look like the same one going on.
        expect(count(other, 'boost', id)).toBeLessThanOrEqual(count(owner, 'boost', id));
        expect(count(other, 'boost', id) > 0).toBe(count(owner, 'boost', id) > 0);
        for (const real of flights(owner, id)) {
          const same = (l: { at: number }) => l.at >= real.at && l.at < real.at + 1000;
          // A touch between two packets goes unseen: then the hop after it belongs to the same flight.
          const hop = owner.landings.find((l) => l.racer === id && l.at > real.at && l.at - real.at < l.airtime * 1000 + 70);
          const seen = [real.airtime, real.airtime + (hop?.airtime ?? 0)];
          expect(other.landings.some((l) => l.racer === id && same(l) && seen.some((airtime) => Math.abs(l.airtime - airtime) < 0.2))).toBe(true);
          jumps++;
        }
      }
      crashes += count(owner, 'crash', id);
      style += owner.flow!.standings().find((r) => r.id === id)!.style;
    }
    expect(crashes).toBeGreaterThan(0);
    expect(jumps).toBeGreaterThan(5);
    expect(style).toBeGreaterThanOrEqual(450);
  });

  it('ends with the same result for everyone', () => {
    const results = racers.map((p) => p.flow!.result());
    expect(results[0].order.every((r) => r.time !== null)).toBe(true);
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
  });

  it('lets a late joiner wait, and race the next time', () => {
    expect([latePlans, late!.closed, host.room.race]).toEqual([0, null, null]);
    expect(late!.room.members.length).toBe(4);
    host.room.start();
    play(net, players, 6);
    for (const p of players) expect(p.flow!.race.racers.length).toBe(4);
  });
});

describe('the countdown after the first finish', () => {
  it('ends the race for everyone at once, with the same order of those who did not make it', () => {
    const { net, players, host } = makeRoom(BAD, 3, [0, 900, -4000, 20]);
    host.room.start();
    play(net, players, 31);
    // Early enough that nobody else makes it. The host is suddenly at the finish.
    const { race } = host.flow!;
    race.local.finishTime = race.time;
    race.events.emit({ type: 'finish', racer: 0, place: 1, time: race.time });
    play(net, players, 1);
    for (const p of players) expect(p.flow!.closing).toBeGreaterThan(FINISH_WAIT - 1.5);
    play(net, players, FINISH_WAIT + 1);
    const results = players.map((p) => p.flow!.result());
    expect(results[0].order.map((r) => r.time !== null)).toEqual([true, false, false, false]);
    for (const p of players) expect(p.flow!.closing).toBeNull();
    for (const r of results) expect(r).toEqual(results[0]);
    // By how far each of them really was.
    play(net, players, 3);
    for (const p of players) expect(p.flow!.result()).toEqual(results[0]);
    expect(host.room.race).toBeNull();
  });
});

describe('someone leaving', () => {
  it('or hiding does not hold up the race, and coming back neither freezes nor jumps', () => {
    const { net, players, host } = makeRoom(GOOD, 2);
    host.room.start();
    play(net, players, 14);
    const [, sleeper, leaver] = players;
    leaver.room.leave();
    // A locked phone: not even a word.
    sleeper.frozen = true;
    const stayed = [host];
    play(net, stayed, 4);
    const id = (p: Player) => host.flow!.race.racers.findIndex((r) => r.name === p.id);
    expect([sleeper, leaver].map((p) => host.sync!.isGone(id(p)))).toEqual([true, true]);
    expect(host.flow!.race.racers[id(leaver)].grounded).toBe(true);

    const before = sleeper.flow!.race.local.distance;
    sleeper.frozen = false;
    sleeper.sync!.resume();
    play(net, [host, sleeper], 0.05);
    expect(sleeper.flow!.race.time).toBeCloseTo(host.flow!.race.time, 1);
    expect(sleeper.flow!.race.local.distance - before).toBeLessThan(5);
    play(net, [host, sleeper], 2);
    expect(host.sync!.isGone(id(sleeper))).toBe(false);

    sleeper.frozen = true;
    play(net, stayed, 110);
    expect(host.flow!.over).toBe(true);
    expect(host.flow!.result().order.map((r) => r.time !== null)).toEqual([true, false, false]);
    expect(host.room.race).toBeNull();
  });
});

describe('items', () => {
  const start = (conditions: Conditions) => {
    const { net, players, host } = makeRoom(conditions, 2, [0, 5000, -300]);
    host.room.start({ items: ['banana', 'snowball', 'shield', 'missile', 'boost'] });
    play(net, players, 14);
    // In the order of their slots, on open snow.
    const racers = [...players].sort((a, b) => a.flow!.race.localId - b.flow!.race.localId);
    return { net, players, racers, thrower: racers[0], victim: racers[1] };
  };
  const put = (p: Player, distance: number, side: number) => {
    const { local } = p.flow!.race;
    local.crashed = false;
    local.protectedFor = 0;
    local.sim.reset(distance, side);
  };

  it('of others hit here and vanish everywhere, even with bad connections', () => {
    const { net, players, racers, thrower, victim } = start(BAD);
    put(victim, 500, 0);
    victim.flow!.race.actions.shield(1, 0);
    thrower.flow!.race.events.emit({ type: 'banana', racer: 0, id: 900, x: track.centerX(506), z: -506 });
    // The message may take a moment, and the bot might dodge it.
    let hit = false;
    play(net, players, 1.5, () => {
      hit ||= victim.flow!.race.local.crashed;
      if (!hit) put(victim, 506, 0);
    });
    play(net, players, 1);
    for (const p of racers) {
      expect(p.events.filter((e) => e.type === 'banana' && e.id === 900)).toHaveLength(1);
      expect(p.events).toContainEqual({ type: 'crash', racer: 1, cause: 'banana', by: 0 });
      expect(p.events).toContainEqual({ type: 'itemGone', racer: 1, owner: 0, item: 'banana', id: 900 });
      expect(p.flow!.race.system(Items)!.bananas.some((b) => b.live && b.id === 900)).toBe(false);
    }
  });

  it('show the same snowball in the same place, and a shield that stops it', () => {
    const { net, players, racers, thrower, victim } = start(GOOD);
    put(victim, 560, 0);
    victim.flow!.race.actions.shield(1, 5);
    const { time } = thrower.flow!.race;
    thrower.flow!.race.events.emit({ type: 'snowball', racer: 0, id: 901, distance: 540, side: 0, time });
    play(net, players, 0.3);
    for (const p of racers) {
      expect(p.flow!.race.system(Items)!.snowballs.find((s) => s.live && s.id === 901)).toMatchObject({ from: 540, side: 0, at: time });
      expect(p.flow!.race.racers[1].shieldFor).toBeGreaterThan(4);
    }
    // Standing in its way, or the bot might dodge it.
    play(net, players, 1, () => put(victim, 580, 0));
    for (const p of racers) {
      expect(p.events).toContainEqual({ type: 'itemGone', racer: 1, owner: 0, item: 'snowball', id: 901 });
      expect(p.events.some((e) => e.type === 'crash' && e.racer === 1 && e.cause === 'snowball')).toBe(false);
    }
  });

  it('show a missile everywhere, and it goes off where its target says, and only its target', () => {
    const { net, players, racers, thrower, victim } = start(BAD);
    const race = thrower.plans[0].id;
    put(thrower, 440, 0);
    put(victim, 500, 0);
    play(net, players, 0.5, () => put(victim, 500, 0));
    victim.flow!.race.actions.shield(1, 0);
    thrower.flow!.race.events.emit({ type: 'missile', racer: 0, id: 902, target: 1, distance: 440, side: 0 });
    let refused = false;
    play(net, players, 5, () => {
      if (!victim.flow!.race.local.crashed) put(victim, 500, 0);
      if (refused || !victim.flow!.race.system(Items)!.missiles.some((m) => m.live)) return;
      refused = true;
      // The thrower may not decide.
      thrower.transport.sendReliable({ t: 'blast', race, owner: 0, id: 902, x: track.centerX(500), z: -500, time: 1 });
    });
    expect(refused).toBe(true);
    for (const p of racers) {
      expect(p.events.filter((e) => e.type === 'missile' && e.id === 902)).toHaveLength(1);
      expect(p.events.filter((e) => e.type === 'blast' && e.racer === 1 && e.owner === 0 && e.id === 902)).toHaveLength(1);
      expect(p.events).toContainEqual({ type: 'crash', racer: 1, cause: 'missile', by: 0 });
      const missile = p.flow!.race.system(Items)!.missiles.find((m) => m.id === 902)!;
      expect(missile.live).toBe(false);
      expect(missile.z).toBeCloseTo(-500, 0);
    }
  });

  it('arrive even when one follows the other at once', () => {
    const { net, players, racers, thrower } = start(BAD);
    const { events, time } = thrower.flow!.race;
    events.emit({ type: 'banana', racer: 0, id: 930, x: track.centerX(300), z: -300 });
    events.emit({ type: 'snowball', racer: 0, id: 931, distance: 320, side: 0, time });
    play(net, players, 1.5);
    for (const p of racers) {
      expect(p.events.filter((e) => (e.type === 'banana' || e.type === 'snowball') && e.id >= 930).map((e) => e.type)).toEqual(['banana', 'snowball']);
    }
  });

  it('are refused when impossible, too many at once, or not part of the race', () => {
    const { net, players, thrower, victim } = start(GOOD);
    const race = thrower.plans[0].id;
    const tell = (m: object) => thrower.transport.sendReliable(m);
    const { time } = thrower.flow!.race;
    tell({ t: 'banana', race, id: 950, x: 900, z: -500 });
    tell({ t: 'banana', race, id: 951, x: 0, z: 9000 });
    tell({ t: 'snowball', race, id: 952, distance: 300, side: 0, time: time + 60 });
    tell({ t: 'missile', race, id: 953, target: 0, distance: 100, side: 0 });
    tell({ t: 'missile', race, id: 954, target: 7, distance: 100, side: 0 });
    for (let id = 960; id < 990; id++) tell({ t: 'banana', race, id, x: track.centerX(100), z: -100 });
    play(net, players, 0.5);
    const seen = victim.events.filter((e) => (e.type === 'banana' || e.type === 'snowball' || e.type === 'missile') && e.id >= 950);
    expect(seen.every((e) => 'id' in e && e.id >= 960)).toBe(true);
    expect(seen.length).toBeLessThanOrEqual(3 + victim.flow!.race.time / 5);

    const without = makeRoom(GOOD, 1);
    without.host.room.start();
    play(without.net, without.players, 8);
    const [host, guest] = without.players;
    guest.transport.sendReliable({ t: 'banana', race: host.plans[0].id, id: 1, x: track.centerX(100), z: -100 });
    play(without.net, without.players, 0.5);
    expect(host.events.some((e) => e.type === 'banana' || e.type === 'itemPickup')).toBe(false);
  });
});

describe('cheating', () => {
  it('is limited to one\'s own racer and to what is possible', () => {
    const { net, players, host } = makeRoom(GOOD, 2);
    host.room.start();
    play(net, players, 8);
    const [, cheat, victim] = players;
    const race = cheat.plans[0].id;
    const id = (p: Player) => host.flow!.race.racers.findIndex((r) => r.name === p.id);
    const tell = (m: object) => cheat.transport.sendReliable(m);
    tell({ t: 'finish', race, time: 5, style: 0 }); // too fast
    tell({ t: 'finish', race, time: 90, style: 0 }); // in the future
    tell({ t: 'finish', race: race + 1, time: 90, style: 0 }); // another race
    play(net, players, 0.5);
    expect(host.flow!.race.racers.map((r) => r.finishTime)).toEqual([null, null, null]);

    const styleOf = () => host.flow!.standings().find((r) => r.id === id(cheat))!.style;
    const real = styleOf();
    for (const total of [real + 700, real + 700, 5, -5, 1e12, '900']) tell({ t: 'style', race, total });
    play(net, [host, victim], 0.5);
    expect(styleOf()).toBe(real + 700);

    // Far away from the course.
    const s = makeSnapshot();
    Object.assign(s, { race, seq: 1e6, time: host.flow!.race.time });
    Object.assign(s.pose, { x: 5000, y: 0, z: -900 });
    const view = new DataView(new ArrayBuffer(PACKET_BYTES));
    writeSnapshot(view, s);
    const at = victim.flow!.race.local.distance;
    cheat.transport.sendFast(view.buffer);
    play(net, [host, victim], 0.5);
    expect(Math.abs(host.flow!.race.racers[id(cheat)].pose.x)).toBeLessThan(300);
    expect(host.flow!.race.racers[id(victim)].distance).toBeGreaterThan(at - 20);
  });
});

describe('a full room of twelve', () => {
  it('lets twelve in and no more, races, and agrees about the result', () => {
    const { net, players, host } = makeRoom(GOOD, 12);
    expect(host.room.members.length).toBe(12);
    const inside = players.filter((p) => p.room.isIn);
    expect(inside.length).toBe(12);
    host.room.start({ elastic: true });
    play(net, players, 25);
    for (const p of inside) {
      expect(p.flow!.race.racers.length).toBe(12);
      // Everybody sees everybody moving.
      for (const r of p.flow!.race.racers) expect(r.distance).toBeGreaterThan(100);
    }
    const starts = inside.map((p) => p.wentAt!);
    expect(Math.max(...starts) - Math.min(...starts)).toBeLessThan(100);
  }, 60_000);
});

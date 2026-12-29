import { COUNTDOWN } from '../race/flow';
import { log } from '../diagnostics/log';
import { HostClock } from './clock';
import { tag } from './mesh';
import {
  MAX_PLAYERS, MAX_SEED, PROTOCOL, readMessage, type Message, type Player, type RaceMessage, type RacePlan,
} from './messages';
import type { Transport } from './transport';

/** The host repeats the room's state this often, so that nobody is left behind. */
const REPEAT_MS = 2000;
const PING_MS = 1000;
/** Quick questions at first, so that the clock is good before the first race. */
const FIRST_PINGS = 12;
/** The race starts without those who are still building the track after this. */
const READY_WAIT_MS = 10_000;
/** Time for the start message to reach everybody before the countdown. */
const LEAD_MS = 500;
/** A host who reloads the page or loses the connection has this long to come back. */
const HOST_GRACE_MS = 15_000;

/** No race takes longer than this. */
const LONG_AGO_MS = 1_000_000;
/** Only a page younger than this can turn out to be a copy of the host's. */
const NEW_PAGE_MS = 60_000;

const START_DELAY_MS = COUNTDOWN * 1000 + LEAD_MS;

export type Closed = 'full' | 'version' | 'host-left';

export interface RoomEvents {
  /** Something to show has changed. */
  onChange(): void;
  /** Build the track for this race, then call `ready`. */
  onRace(plan: RacePlan): void;
  /** A crash, style points or a finish, from another player. */
  onRaceMessage(from: string, message: RaceMessage): void;
  /** A connection was made, perhaps not for the first time. */
  onArrival(id: string): void;
  /** It is over; the room can't be used any more. */
  onClosed(reason: Closed): void;
}

interface Peer {
  name: string;
  host: string | null;
  since: number;
  /** Null until their hello. */
  sameVersion: boolean | null;
  away: boolean;
}

export interface RoomOptions {
  name: string;
  /** The room's key, for whoever created it. It makes them the host, also after a reload. */
  hostKey: string | null;
  events: RoomEvents;
  /** Milliseconds. Not `performance.now()`, which stops while a phone sleeps. */
  now?: () => number;
  random?: () => number;
}

/**
 * Who is here, who is host, and when a race starts. Knows nothing about screens.
 * Call `tick` a few times a second.
 *
 * The host is whoever created the room. Only messages from the host decide anything.
 */
export class Room {
  /** Everyone who is in, the host first. Decided by the host. */
  members: Player[] = [];
  /** The host's race; null while they are in the lobby. */
  race: RacePlan | null = null;
  /** Set this during a race, so that losing the host doesn't end it for everybody else. */
  busy = false;

  private readonly peers = new Map<string, Peer>();
  private readonly clock: HostClock;
  private readonly since: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private name: string;
  /** The room's key: our own, or learnt from the first host we met. */
  private key: string | null;
  private hostId: string | null = null;
  private hostLostAt: number | null = null;
  private lastPing = -Infinity;
  private lastRepeat = -Infinity;
  /** The last race handed to `onRace`. */
  private planned: RacePlan | null = null;
  /** When that race goes, on our own clock. */
  private goAt: number | null = null;
  private readonly readyPeers = new Set<string>();
  private readyBy = 0;
  private closed = false;
  private selfAway = false;

  constructor(private readonly transport: Transport, private readonly options: RoomOptions) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? randomFraction;
    this.name = options.name;
    this.key = options.hostKey;
    this.since = this.now();
    this.clock = new HostClock(this.now);
    transport.onReliable((from, data) => this.receive(from, data));
    transport.onPeers((peers) => this.follow(peers));
    this.updateHost();
    this.updateMembers();
  }

  get isHost() {
    return this.hostId === this.transport.selfId;
  }

  /** Null while nobody here is the host. */
  get host() {
    return this.hostId;
  }

  /** True once the host has let us in. */
  get isIn() {
    return this.members.some((m) => m.id === this.transport.selfId);
  }

  /** Someone here has a different version of the game. */
  get strangers() {
    for (const peer of this.peers.values()) if (peer.sameVersion === false) return true;
    return false;
  }

  get hostMissing() {
    return this.hostLostAt !== null;
  }

  isHere(id: string) {
    return id === this.transport.selfId || this.peers.has(id);
  }

  isAway(id: string) {
    return this.peers.get(id)?.away ?? false;
  }

  /** Seconds since "go", negative before it; null until that moment is known. */
  readonly raceTime = (): number | null => (this.goAt === null ? null : (this.now() - this.goAt) / 1000);

  // ---------------------------------------------------------------- what the player does

  rename(name: string) {
    this.name = name;
    this.hello();
    this.updateMembers();
  }

  setAway(away: boolean) {
    this.selfAway = away;
    this.send({ t: 'away', away });
  }

  /** Only the host can. Everyone who is in takes part. */
  start({ length = 'quick', elastic = false, avalanches = false, ravines = false, twisty = false, wild = false, items = [] }: Partial<Pick<RacePlan, 'length' | 'elastic' | 'avalanches' | 'ravines' | 'twisty' | 'wild' | 'items'>> = {}) {
    if (this.closed || !this.isHost || this.race) return;
    this.race = {
      id: Math.floor(this.random() * 0xffffffff),
      seed: 1 + Math.floor(this.random() * MAX_SEED),
      length,
      elastic,
      avalanches,
      ravines,
      twisty,
      wild,
      items,
      players: this.members.map((m) => ({ ...m })),
      at: null,
    };
    this.readyPeers.clear();
    this.readyBy = this.now() + READY_WAIT_MS;
    this.repeat();
    this.plan(this.race);
    this.options.events.onChange();
  }

  /** The track is built and on screen. */
  ready() {
    if (!this.planned || this.closed) return;
    if (this.isHost) this.markReady(this.transport.selfId);
    else if (this.hostId) this.send({ t: 'ready', race: this.planned.id }, this.hostId);
  }

  /** The host's race is over: back to the lobby, where the next one can start. */
  endRace() {
    if (!this.isHost || !this.race) return;
    this.race = null;
    this.repeat();
    this.options.events.onChange();
  }

  /** Sends a race message to everyone, or to one player. */
  tell(message: RaceMessage, to?: string) {
    this.send(message, to);
  }

  leave() {
    if (this.closed) return;
    if (this.isHost) this.send({ t: 'bye' });
    this.shut();
  }

  tick() {
    if (this.closed) return;
    const now = this.now();
    if (this.isHost) {
      if (this.race?.at === null && now >= this.readyBy) this.go();
      if (now - this.lastRepeat >= REPEAT_MS) this.repeat();
    } else if (this.hostId) {
      if (this.clock.count < FIRST_PINGS || now - this.lastPing >= PING_MS) {
        this.lastPing = now;
        this.send({ t: 'ping', at: this.clock.ask() }, this.hostId);
      }
    } else if (this.hostLostAt !== null && !this.busy && now - this.hostLostAt > HOST_GRACE_MS) {
      this.end('host-left');
    }
  }

  // ---------------------------------------------------------------- who is here

  private follow(ids: readonly string[]) {
    if (this.closed) return;
    for (const id of this.peers.keys()) if (!ids.includes(id)) this.peers.delete(id);
    for (const id of ids) {
      if (this.peers.has(id)) continue;
      this.peers.set(id, { name: '', host: null, since: 0, sameVersion: null, away: false });
      this.hello(id);
      if (this.selfAway) this.send({ t: 'away', away: true }, id);
      this.options.events.onArrival(id);
    }
    this.updateHost();
    this.updateMembers();
    this.options.events.onChange();
  }

  private hello(to?: string) {
    this.send({ t: 'hello', v: PROTOCOL, name: this.name, host: this.options.hostKey, since: this.since }, to);
  }

  /**
   * The host is whoever claims to be with the room's key. A guest learns the key from
   * the first host they meet, and keeps that host for as long as they are here. So
   * nobody else becomes host by accident, and a reloaded page is host again.
   */
  private updateHost() {
    const { selfId } = this.transport;
    const claims = (id: string | null) => {
      const peer = id === null ? undefined : this.peers.get(id);
      return this.key !== null && peer !== undefined && peer.sameVersion && peer.host === this.key;
    };
    let host = this.hostId;
    if (host !== selfId && !claims(host)) {
      host = this.options.hostKey ? selfId : null;
      for (const id of this.peers.keys()) if (host === null && claims(id)) host = id;
    }
    // A copy of the host's tab has the key too. It makes way for the original.
    if (host === selfId && this.now() - this.since < NEW_PAGE_MS) {
      for (const [id, peer] of this.peers) if (claims(id) && peer.since < this.since) host = id;
    }
    if (host === this.hostId) return;
    const had = this.hostId !== null;
    log('room host', { host: tag(host), me: host === selfId });
    this.hostId = host;
    this.clock.reset();
    this.hostLostAt = host === null && had ? this.now() : null;
  }

  /** Only the host decides who is in: first come, first served. */
  private updateMembers() {
    if (!this.isHost) return;
    const { selfId } = this.transport;
    const members: Player[] = [{ id: selfId, name: this.name }];
    const add = (id: string) => {
      const peer = this.peers.get(id);
      if (!peer?.sameVersion || members.some((m) => m.id === id)) return;
      if (members.length < MAX_PLAYERS) members.push({ id, name: peer.name });
      else this.send({ t: 'full' }, id);
    };
    for (const m of this.members) if (m.id !== selfId) add(m.id);
    for (const id of this.peers.keys()) add(id);
    if (members.length !== this.members.length) log('room members', { count: members.length });
    this.members = members;
    this.repeat();
    this.startIfReady();
  }

  private repeat() {
    this.lastRepeat = this.now();
    this.send({ t: 'room', members: this.members, race: this.race });
  }

  // ---------------------------------------------------------------- starting a race

  private plan(plan: RacePlan) {
    log('race planned', { race: plan.id, seed: plan.seed, length: plan.length, elastic: plan.elastic, avalanches: plan.avalanches, ravines: plan.ravines, twisty: plan.twisty, wild: plan.wild, items: plan.items.join(','), players: plan.players.map((p) => tag(p.id)).join(',') });
    this.planned = plan;
    this.goAt = null;
    this.options.events.onRace(plan);
  }

  private markReady(id: string) {
    log('race ready', { player: tag(id) });
    this.readyPeers.add(id);
    this.startIfReady();
  }

  private startIfReady() {
    if (this.race?.at !== null) return;
    // Nobody waits for those who left or are looking at something else.
    const waiting = this.race.players.some((p) => this.isHere(p.id) && !this.isAway(p.id) && !this.readyPeers.has(p.id));
    if (!waiting) this.go();
  }

  private go() {
    if (!this.race) return;
    const missing = this.race.players.filter((p) => !this.readyPeers.has(p.id));
    log('race go', { withoutWaitingFor: missing.map((p) => tag(p.id)).join(',') });
    this.race.at = this.goAt = this.now() + START_DELAY_MS;
    this.repeat();
  }

  /** Turns the host's start time into ours. It stays the same for the whole race. */
  private setGo(at: number) {
    const now = this.now();
    const { offset } = this.clock;
    const ours = offset === null ? Infinity : at - offset;
    // Without a clock, or with nonsense, count from the moment the message came.
    this.goAt = ours - now <= START_DELAY_MS + 1000 ? Math.max(ours, now - LONG_AGO_MS) : now + START_DELAY_MS;
    log('race go heard', {
      inMs: this.goAt - now, clockOffset: offset, answers: this.clock.count, quickestTripMs: this.clock.best?.trip, usedClock: this.goAt === ours,
    });
  }

  // ---------------------------------------------------------------- messages

  private send(message: Message, to?: string) {
    this.transport.sendReliable(message, to);
  }

  private receive(from: string, data: unknown) {
    const peer = this.peers.get(from);
    const m = this.closed || !peer ? null : readMessage(data);
    if (!m && peer && !this.closed) log('net message refused', { from: tag(from) });
    if (!m || !peer) return;
    switch (m.t) {
      case 'hello':
        return this.meet(peer, m);
      case 'room':
        if (from === this.hostId) this.obey(m);
        return;
      case 'full':
        if (from === this.hostId && !this.isIn) this.end('full');
        return;
      case 'bye':
        if (from === this.hostId) this.end('host-left');
        return;
      case 'ready':
        if (this.isHost && m.race === this.race?.id) this.markReady(from);
        return;
      case 'away':
        peer.away = m.away;
        log('room away', { peer: tag(from), away: m.away });
        this.startIfReady();
        return this.options.events.onChange();
      case 'ping':
        return this.send({ t: 'pong', at: m.at, now: this.now() }, from);
      case 'pong':
        if (from === this.hostId) this.clock.answer(m.at, m.now);
        return;
      default:
        return this.options.events.onRaceMessage(from, m);
    }
  }

  private meet(peer: Peer, m: Extract<Message, { t: 'hello' }>) {
    if (m.v !== PROTOCOL) {
      log('room other version', { theirs: m.v, ours: PROTOCOL });
      peer.sameVersion = false;
      if (m.host && !this.hostId) return this.end('version');
      return this.options.events.onChange();
    }
    peer.sameVersion = true;
    peer.name = m.name;
    peer.host = m.host;
    peer.since = m.since;
    if (m.host) this.key ??= m.host;
    this.updateHost();
    this.updateMembers();
    this.options.events.onChange();
  }

  /** The host's word. */
  private obey(m: Extract<Message, { t: 'room' }>) {
    if (m.members.length !== this.members.length) log('room members', { count: m.members.length });
    this.members = m.members;
    this.race = m.race;
    const plan = m.race;
    if (plan?.players.some((p) => p.id === this.transport.selfId)) {
      if (plan.id !== this.planned?.id) this.plan(plan);
      if (plan.at !== null && this.goAt === null) this.setGo(plan.at);
    }
    this.options.events.onChange();
  }

  private end(reason: Closed) {
    if (this.closed) return;
    log('room closed', { reason });
    this.shut();
    this.options.events.onClosed(reason);
  }

  private shut() {
    this.closed = true;
    this.transport.close();
  }
}

const randomFraction = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;

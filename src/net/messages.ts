import type { CrashCause, ItemId, SkierPose, TrackLength, Vec3 } from '../contracts';
import { isGameItem } from '../sim/items';
import { isMode } from '../sim/trackMix';
import { cleanName } from '../ui/playerName';

/** Raise this whenever messages, tracks or rules change. Different versions don't race each other. */
export const PROTOCOL = 16;
export const MAX_PLAYERS = 12;
/** Seeds are whole numbers from 1 to this. */
export const MAX_SEED = 0x7fffffff;
/** Far more than anybody can score in one run. */
export const MAX_STYLE = 100_000;
const MAX_SPEED = 120;
const MAX_RACE_TIME = 3600;
const MAX_DISTANCE = 1e5;
/** Items one racer can use in a race. */
const MAX_ITEMS = 10_000;
const CAUSES: readonly string[] = [
  'landing', 'obstacle', 'racer', 'avalanche', 'ravine', 'rocket', 'snowball', 'banana', 'spring', 'megaball', 'goat', 'shield', 'missile', 'boost',
] satisfies CrashCause[];

export interface Player {
  id: string;
  name: string;
}

/** A race as the host decided it. Slots are in the order of `players`. */
export interface RacePlan {
  id: number;
  seed: number;
  length: TrackLength;
  elastic: boolean;
  avalanches: boolean;
  ravines: boolean;
  twisty: boolean;
  /** What the boxes give; none in a race without items. */
  items: ItemId[];
  players: Player[];
  /** The moment of "go" on the host's clock; null until everyone has built the track. */
  at: number | null;
}

/** Reliable messages, sent as JSON. */
export type Message =
  /** First thing said to everybody. `host` is the room's key, only sent by who created it. */
  | { t: 'hello'; v: number; name: string; host: string | null; since: number }
  /** The host's word on who is in and what goes on. Sent on every change, and now and then. */
  | { t: 'room'; members: Player[]; race: RacePlan | null }
  | { t: 'full' }
  /** The host closes the room on purpose. */
  | { t: 'bye' }
  | { t: 'ready'; race: number }
  | { t: 'away'; away: boolean }
  | { t: 'ping'; at: number }
  | { t: 'pong'; at: number; now: number }
  | { t: 'crash'; race: number; cause: CrashCause }
  /** The sender's total style points so far. */
  | { t: 'style'; race: number; total: number }
  /** The sender dropped a banana, or sent a snowball or a missile. They count their items: that is the id. */
  | { t: 'banana'; race: number; id: number; x: number; z: number }
  | { t: 'snowball'; race: number; id: number; distance: number; side: number; time: number }
  | { t: 'missile'; race: number; id: number; target: number | null; distance: number; side: number }
  /** A missile went off: told by its target, or by its owner if it has none. `owner` is a slot. */
  | { t: 'blast'; race: number; owner: number; id: number; x: number; z: number; time: number }
  /** The sender rode into a banana, or their shield stopped something. `owner` is a slot. */
  | { t: 'itemGone'; race: number; owner: number; item: ItemId; id: number }
  | { t: 'finish'; race: number; time: number; style: number }
  /** The sender did not finish in time, and got this far. */
  | { t: 'out'; race: number; distance: number };

export type RaceMessage = Extract<Message, { t: 'crash' | 'style' | 'finish' | 'out' | 'banana' | 'snowball' | 'missile' | 'blast' | 'itemGone' }>;

type Fields = Record<string, unknown>;
const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isPlace = (v: unknown): v is number => isNumber(v) && Math.abs(v) < MAX_DISTANCE;
const isStyle = (v: unknown): v is number => isInt(v, MAX_STYLE);

function readPlayers(v: unknown): Player[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_PLAYERS) return null;
  const players: Player[] = [];
  for (const p of v as unknown[]) {
    if (!isObject(p) || !isText(p.id, 100) || typeof p.name !== 'string') return null;
    if (players.some((other) => other.id === p.id)) return null;
    players.push({ id: p.id, name: cleanName(p.name) });
  }
  return players;
}

function readPlan(v: unknown): RacePlan | null {
  if (!isObject(v) || !isInt(v.id, 0xffffffff) || !isInt(v.seed, MAX_SEED) || v.seed < 1) return null;
  if (!isMode(v.length)) return null;
  if (typeof v.elastic !== 'boolean' || typeof v.avalanches !== 'boolean' || typeof v.ravines !== 'boolean' || typeof v.twisty !== 'boolean') return null;
  const { items } = v;
  if (!Array.isArray(items) || !items.every(isGameItem) || new Set(items).size !== items.length) return null;
  if (v.at !== null && !isNumber(v.at)) return null;
  const players = readPlayers(v.players);
  return players && { id: v.id, seed: v.seed, length: v.length, elastic: v.elastic, avalanches: v.avalanches, ravines: v.ravines, twisty: v.twisty, items: [...items], players, at: v.at };
}

/** Rebuilds a message from its known fields, or returns null. Anybody may send anything. */
export function readMessage(m: unknown): Message | null {
  if (!isObject(m)) return null;
  switch (m.t) {
    case 'hello': {
      if (!isInt(m.v, 1e6)) return null;
      // All that is certain about another version's hello is its number.
      if (m.v !== PROTOCOL) return { t: 'hello', v: m.v, name: '', host: isText(m.host, 64) ? m.host : null, since: 0 };
      if (typeof m.name !== 'string' || !isNumber(m.since) || !(m.host === null || isText(m.host, 64))) return null;
      return { t: 'hello', v: m.v, name: cleanName(m.name), host: m.host, since: m.since };
    }
    case 'room': {
      const members = readPlayers(m.members);
      const race = m.race === null ? null : readPlan(m.race);
      if (!members || (m.race !== null && !race)) return null;
      return { t: 'room', members, race };
    }
    case 'full':
    case 'bye':
      return { t: m.t };
    case 'ready':
      return isInt(m.race, 0xffffffff) ? { t: 'ready', race: m.race } : null;
    case 'away':
      return typeof m.away === 'boolean' ? { t: 'away', away: m.away } : null;
    case 'ping':
      return isNumber(m.at) ? { t: 'ping', at: m.at } : null;
    case 'pong':
      return isNumber(m.at) && isNumber(m.now) ? { t: 'pong', at: m.at, now: m.now } : null;
    case 'crash':
      return isInt(m.race, 0xffffffff) && typeof m.cause === 'string' && CAUSES.includes(m.cause)
        ? { t: 'crash', race: m.race, cause: m.cause as CrashCause } : null;
    case 'banana':
      return isInt(m.race, 0xffffffff) && isInt(m.id, MAX_ITEMS) && isPlace(m.x) && isPlace(m.z)
        ? { t: 'banana', race: m.race, id: m.id, x: m.x, z: m.z } : null;
    case 'snowball':
      return isInt(m.race, 0xffffffff) && isInt(m.id, MAX_ITEMS) && isPlace(m.distance) && isPlace(m.side)
        && isNumber(m.time) && m.time > 0 && m.time < MAX_RACE_TIME
        ? { t: 'snowball', race: m.race, id: m.id, distance: m.distance, side: m.side, time: m.time } : null;
    case 'missile':
      return isInt(m.race, 0xffffffff) && isInt(m.id, MAX_ITEMS) && isPlace(m.distance) && isPlace(m.side)
        && (m.target === null || isInt(m.target, MAX_PLAYERS - 1))
        ? { t: 'missile', race: m.race, id: m.id, target: m.target, distance: m.distance, side: m.side } : null;
    case 'blast':
      return isInt(m.race, 0xffffffff) && isInt(m.id, MAX_ITEMS) && isInt(m.owner, MAX_PLAYERS - 1) && isPlace(m.x) && isPlace(m.z)
        && isNumber(m.time) && m.time > 0 && m.time < MAX_RACE_TIME
        ? { t: 'blast', race: m.race, owner: m.owner, id: m.id, x: m.x, z: m.z, time: m.time } : null;
    case 'itemGone':
      return isInt(m.race, 0xffffffff) && isInt(m.id, MAX_ITEMS) && isInt(m.owner, MAX_PLAYERS - 1) && isGameItem(m.item)
        ? { t: 'itemGone', race: m.race, owner: m.owner, item: m.item, id: m.id } : null;
    case 'style':
      return isInt(m.race, 0xffffffff) && isStyle(m.total) ? { t: 'style', race: m.race, total: m.total } : null;
    case 'finish':
      return isInt(m.race, 0xffffffff) && isNumber(m.time) && m.time > 0 && m.time < MAX_RACE_TIME && isStyle(m.style)
        ? { t: 'finish', race: m.race, time: m.time, style: m.style } : null;
    case 'out':
      return isInt(m.race, 0xffffffff) && isNumber(m.distance) && Math.abs(m.distance) < MAX_DISTANCE
        ? { t: 'out', race: m.race, distance: m.distance } : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- positions

/** One racer at one moment, as sent 15 times a second. */
export interface Snapshot {
  race: number;
  seq: number;
  /** The sender's race time. */
  time: number;
  pose: SkierPose;
  vel: Vec3;
  grounded: boolean;
  crashed: boolean;
  /** 0 clean, 1 sketchy, 2 bad. */
  landing: number;
  /** Counts jumps, up to 255 and then from 0 again. */
  jumps: number;
  protectedFor: number;
  shieldFor: number;
  boostFor: number;
  boostMeter: number;
}

export const makeSnapshot = (): Snapshot => ({
  race: 0, seq: 0, time: 0,
  pose: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, steer: 0, tuck: 0, wobble: 0 },
  vel: { x: 0, y: 0, z: 0 },
  grounded: true, crashed: false, landing: 0, jumps: 0, protectedFor: 0, shieldFor: 0, boostFor: 0, boostMeter: 0,
});

/** Race id (its lower half), sequence number, time, pose, speed and state. */
export const PACKET_BYTES = 52;
const KIND = 1;

const byte = (v: number, scale: number) => Math.min(255, Math.max(0, Math.round(v * scale)));

export function writeSnapshot(view: DataView, s: Snapshot) {
  const { pose, vel } = s;
  view.setUint8(0, KIND);
  view.setUint8(1, (s.grounded ? 1 : 0) | (s.crashed ? 2 : 0) | (s.landing << 2));
  view.setUint16(2, s.race & 0xffff);
  view.setUint32(4, s.seq);
  view.setFloat32(8, s.time);
  view.setFloat32(12, pose.x);
  view.setFloat32(16, pose.y);
  view.setFloat32(20, pose.z);
  view.setFloat32(24, pose.yaw);
  view.setFloat32(28, pose.pitch);
  view.setFloat32(32, vel.x);
  view.setFloat32(36, vel.y);
  view.setFloat32(40, vel.z);
  view.setInt8(44, Math.max(-127, Math.min(127, Math.round(pose.steer * 127))));
  view.setUint8(45, byte(pose.tuck, 255));
  view.setUint8(46, byte(pose.wobble, 255));
  view.setUint8(47, byte(s.boostMeter, 255));
  view.setUint8(48, byte(s.protectedFor, 50));
  view.setUint8(49, byte(s.boostFor, 25));
  view.setUint8(50, s.jumps & 255);
  view.setUint8(51, byte(s.shieldFor, 50));
}

/** Fills `out` and returns true if the packet makes sense. `out` may be half filled otherwise. */
export function readSnapshot(data: ArrayBuffer, out: Snapshot): boolean {
  if (data.byteLength !== PACKET_BYTES) return false;
  const view = new DataView(data);
  const flags = view.getUint8(1);
  if (view.getUint8(0) !== KIND || flags > 11) return false;
  const { pose, vel } = out;
  out.race = view.getUint16(2);
  out.seq = view.getUint32(4);
  out.time = view.getFloat32(8);
  pose.x = view.getFloat32(12);
  pose.y = view.getFloat32(16);
  pose.z = view.getFloat32(20);
  pose.yaw = view.getFloat32(24);
  pose.pitch = view.getFloat32(28);
  vel.x = view.getFloat32(32);
  vel.y = view.getFloat32(36);
  vel.z = view.getFloat32(40);
  pose.steer = Math.max(-1, view.getInt8(44) / 127);
  pose.tuck = view.getUint8(45) / 255;
  pose.wobble = view.getUint8(46) / 255;
  out.boostMeter = view.getUint8(47) / 255;
  out.protectedFor = view.getUint8(48) / 50;
  out.boostFor = view.getUint8(49) / 25;
  out.jumps = view.getUint8(50);
  out.shieldFor = view.getUint8(51) / 50;
  out.grounded = (flags & 1) !== 0;
  out.crashed = (flags & 2) !== 0;
  out.landing = flags >> 2;
  // Comparisons with NaN are false, so these also reject anything that is not a number.
  return Math.abs(out.time) < MAX_RACE_TIME
    && Math.abs(pose.x) < 1e5 && Math.abs(pose.y) < 1e5 && Math.abs(pose.z) < 1e5
    && Math.abs(pose.yaw) < 1e4 && Math.abs(pose.pitch) < 1e4
    && Math.hypot(vel.x, vel.y, vel.z) < MAX_SPEED;
}

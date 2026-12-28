import { getRelaySockets, joinRoom, type Room, type RoomError } from 'trystero';

/** Neutral name that keeps our rooms apart from other apps on the public relays. */
const APP_ID = 'everything-goes-downhill';
/** More relays than the default, because public ones come and go. */
const RELAY_COUNT = 8;
/** Any number works as long as both sides use the same one. */
const FAST_CHANNEL_ID = 77;

export interface ConnectionEvents {
  onFriend: () => void;
  onFriendGone: () => void;
  onError: (error: RoomError) => void;
  onPacket: (data: ArrayBuffer) => void;
}

/** Joins a room by name. Everyone with the same name ends up in the same one. */
export function enterRoom(name: string): Room {
  return joinRoom(
    {
      appId: APP_ID,
      // A throwaway identity for each visit: nothing is stored or linkable.
      identity: 'none',
      relayConfig: { redundancy: RELAY_COUNT, warnOnRelayFailure: false, ...localTestRelay() },
    },
    name,
  );
}

/**
 * Trystero's own channel resends lost data in order, which stalls live
 * positions and hides losses. This one just drops them, as a game wants.
 */
export function openFastChannel(peer: RTCPeerConnection, onPacket: (data: ArrayBuffer) => void) {
  const channel = peer.createDataChannel('fast', {
    negotiated: true, id: FAST_CHANNEL_ID, ordered: false, maxRetransmits: 0,
  });
  channel.binaryType = 'arraybuffer';
  channel.onmessage = (e: MessageEvent<ArrayBuffer>) => onPacket(e.data);
  return channel;
}

/** One room with one friend. Trystero does the introductions; packets go browser to browser. */
export class Connection {
  private readonly room: Room;
  private readonly fallback;
  private friend: string | null = null;
  private peer: RTCPeerConnection | null = null;
  private fast: RTCDataChannel | null = null;

  constructor(code: string, private readonly events: ConnectionEvents) {
    this.room = enterRoom(code);
    this.fallback = this.room.makeAction<ArrayBuffer>('pos');
    this.fallback.onMessage((data) => events.onPacket(data));
    this.room.onPeerJoin(({ peerId }) => {
      // A friend who reloads the page comes back as a new peer: follow the newest.
      this.attach(peerId);
      events.onFriend();
    });
    this.room.onPeerLeave(({ peerId }) => {
      if (peerId !== this.friend) return;
      const next = Object.keys(this.room.getPeers()).find((id) => id !== peerId);
      this.attach(next ?? null);
      if (!next) events.onFriendGone();
    });
    this.room.onError(events.onError);
    addEventListener('pagehide', () => void this.room.leave());
  }

  private attach(peerId: string | null) {
    this.fast?.close();
    this.fast = null;
    this.friend = peerId;
    this.peer = peerId ? (this.room.getPeers()[peerId]?.connection ?? null) : null;
    if (!this.peer) return;
    this.fast = openFastChannel(this.peer, this.events.onPacket);
  }

  send(data: ArrayBuffer) {
    if (!this.friend) return;
    if (this.fast?.readyState === 'open') this.fast.send(data);
    else this.fallback.send(data, { target: this.friend }).catch(() => {});
  }

  route() {
    return routeOf(this.peer);
  }
}

/** Describes the network path in use, or null while it is unknown. */
export async function routeOf(
  peer: RTCPeerConnection | null,
): Promise<{ kind: 'direct' | 'local' | 'internet' | 'relayed'; types: string; rtt: number | undefined } | null> {
  const stats = await peer?.getStats().catch(() => null);
  if (!stats) return null;
  const all: Record<string, string | number | boolean | undefined>[] = [];
  stats.forEach((s) => all.push(s));
  const transport = all.find((s) => s.type === 'transport' && s.selectedCandidatePairId);
  const pair = transport
    ? all.find((s) => s.id === transport.selectedCandidatePairId)
    : all.find((s) => s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded');
  const typeOf = (id: unknown) => all.find((s) => s.id === id)?.candidateType as string | undefined;
  const mine = typeOf(pair?.localCandidateId);
  const theirs = typeOf(pair?.remoteCandidateId);
  if (!mine || !theirs) return null;
  const types = [mine, theirs];
  // 'prflx' addresses are found on the fly, both at home and across the internet.
  const kind = types.includes('relay') ? 'relayed'
    : types.includes('srflx') ? 'internet'
    : types.includes('prflx') ? 'direct'
    : 'local';
  return { kind, types: `${mine} / ${theirs}`, rtt: pair?.currentRoundTripTime as number | undefined };
}

export function relayCounts() {
  const sockets = Object.values(getRelaySockets());
  return { open: sockets.filter((s) => s.readyState === WebSocket.OPEN).length, total: sockets.length };
}

/** `?relay=ws://localhost:1234` points automated tests at a local relay. Other hosts are ignored. */
function localTestRelay(): { urls: string[] } | undefined {
  const url = new URLSearchParams(location.search).get('relay');
  return url && /^ws:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url) ? { urls: [url] } : undefined;
}

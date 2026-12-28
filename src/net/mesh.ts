import type { JsonValue, Room } from 'trystero';
import { enterRoom, openFastChannel } from './connection';
import type { Transport } from './transport';

/** Longest JSON message accepted. A full room's state is about 1 kB. */
const MAX_MESSAGE_BYTES = 8192;

/** A room in which every browser is connected to every other one. */
export class Mesh implements Transport {
  /** Someone was found, but one of the networks refuses direct connections. */
  blocked = false;

  private readonly fast = new Map<string, RTCDataChannel>();
  private readonly reliable;
  private readonly fallback;
  private fastListener: (from: string, data: ArrayBuffer) => void = () => {};
  private peersListener: (peers: readonly string[]) => void = () => {};

  static async open(code: string): Promise<Mesh> {
    // Its own name, so that the connection test never meets the game.
    const room = enterRoom(`game-${code}`);
    return new Mesh(room, (await room.getSelf()).peerId);
  }

  private constructor(private readonly room: Room, readonly selfId: string) {
    this.reliable = room.makeAction<JsonValue>('msg');
    this.reliable.onReceive(({ byteLength }) => byteLength <= MAX_MESSAGE_BYTES);
    this.fallback = room.makeAction<ArrayBuffer>('pos');
    this.fallback.onReceive(({ byteLength }) => byteLength <= MAX_MESSAGE_BYTES);
    this.fallback.onMessage((data, { peerId }) => {
      if (data instanceof ArrayBuffer) this.fastListener(peerId, data);
    });
    room.onPeerLeave(({ peerId }) => {
      this.drop(peerId);
      this.peersListener(this.peers());
    });
    room.onError((e) => {
      if (e.code === 'peer-connect-failed') this.blocked = true;
    });
    addEventListener('pagehide', this.close);
  }

  peers() {
    return [...this.fast.keys()];
  }

  sendFast(data: ArrayBuffer) {
    for (const [peer, channel] of this.fast) {
      if (channel.readyState === 'open') channel.send(data);
      else if (channel.readyState === 'connecting') this.fallback.send(data.slice(0), { target: peer }).catch(() => {});
    }
  }

  sendReliable(data: object, to?: string) {
    // A friend who is just leaving makes this fail. `onPeers` reports that.
    this.reliable.send(data as JsonValue, to ? { target: to } : {}).catch(() => {});
  }

  onFast(cb: (from: string, data: ArrayBuffer) => void) {
    this.fastListener = cb;
  }

  onReliable(cb: (from: string, data: unknown) => void) {
    this.reliable.onMessage((data, { peerId }) => cb(peerId, data));
  }

  /** Also reports everyone who is already here, so call this last. */
  onPeers(cb: (peers: readonly string[]) => void) {
    this.peersListener = cb;
    this.room.onPeerJoin(({ peerId }) => {
      const connection = this.room.getPeers()[peerId]?.connection;
      if (!connection) return;
      this.drop(peerId);
      this.fast.set(peerId, openFastChannel(connection, (data) => {
        if (data instanceof ArrayBuffer) this.fastListener(peerId, data);
      }));
      this.blocked = false;
      cb(this.peers());
    }, { replay: true });
  }

  readonly close = () => {
    removeEventListener('pagehide', this.close);
    for (const peer of this.peers()) this.drop(peer);
    void this.room.leave().catch(() => {});
  };

  private drop(peer: string) {
    this.fast.get(peer)?.close();
    this.fast.delete(peer);
  }
}

import type { Transport } from '../src/net/transport';
import { makeRandom } from '../src/sim/math';

export interface Conditions {
  /** One way, in ms. Every packet takes up to `jitter` more or less. */
  delay: number;
  jitter: number;
  /** Share of lost packets. Reliable ones are sent again, which takes a while. */
  loss: number;
}

export const GOOD: Conditions = { delay: 20, jitter: 2, loss: 0 };
export const BAD: Conditions = { delay: 150, jitter: 40, loss: 0.05 };

/** Everybody's connections, in one place and on a clock that tests move by hand. */
export class FakeNet {
  now = 1_000_000;
  private readonly random = makeRandom(5);
  private readonly pipes = new Map<string, FakeTransport>();
  private queue: { at: number; run: () => void }[] = [];
  private readonly lastReliable = new Map<string, number>();

  constructor(private readonly conditions: Conditions) {}

  join(id: string): FakeTransport {
    const pipe = new FakeTransport(id, this);
    this.pipes.set(id, pipe);
    this.later(50, () => this.announce());
    return pipe;
  }

  drop(id: string) {
    this.pipes.delete(id);
    this.later(50, () => this.announce());
  }

  others(id: string) {
    return this.pipes.has(id) ? [...this.pipes.keys()].filter((other) => other !== id) : [];
  }

  send(from: string, to: string, kind: 'fast' | 'reliable', data: unknown) {
    const { delay, jitter, loss } = this.conditions;
    let wait = delay + (this.random() * 2 - 1) * jitter;
    if (this.random() < loss) {
      if (kind === 'fast') return;
      wait += 2 * delay + 100;
    }
    let at = this.now + wait;
    if (kind === 'reliable') {
      const key = `${from}>${to}`;
      at = Math.max(at, this.lastReliable.get(key) ?? 0);
      this.lastReliable.set(key, at);
    }
    this.queue.push({ at, run: () => this.deliver(from, to, kind, data) });
  }

  private deliver(from: string, to: string, kind: 'fast' | 'reliable', data: unknown) {
    const pipe = this.pipes.get(to);
    if (kind === 'fast') pipe?.fast(from, data as ArrayBuffer);
    else pipe?.reliable(from, data);
  }

  advance(ms: number) {
    this.now += ms;
    // Stable, so that reliable messages of the same moment stay in order.
    const due = this.queue.filter((q) => q.at <= this.now).sort((a, b) => a.at - b.at);
    this.queue = this.queue.filter((q) => q.at > this.now);
    for (const q of due) q.run();
  }

  private later(ms: number, run: () => void) {
    this.queue.push({ at: this.now + ms, run });
  }

  private announce() {
    for (const pipe of this.pipes.values()) pipe.changed();
  }
}

class FakeTransport implements Transport {
  fast: (from: string, data: ArrayBuffer) => void = () => {};
  reliable: (from: string, data: unknown) => void = () => {};
  changed = () => {};

  constructor(readonly selfId: string, private readonly net: FakeNet) {}

  peers() {
    return this.net.others(this.selfId);
  }
  sendFast(data: ArrayBuffer) {
    for (const to of this.peers()) this.net.send(this.selfId, to, 'fast', data.slice(0));
  }
  sendReliable(data: object, to?: string) {
    const copy: unknown = JSON.parse(JSON.stringify(data));
    for (const peer of to ? [to] : this.peers()) this.net.send(this.selfId, peer, 'reliable', copy);
  }
  onFast(cb: (from: string, data: ArrayBuffer) => void) {
    this.fast = cb;
  }
  onReliable(cb: (from: string, data: unknown) => void) {
    this.reliable = cb;
  }
  onPeers(cb: (peers: readonly string[]) => void) {
    this.changed = () => cb(this.peers());
  }
  close() {
    this.net.drop(this.selfId);
  }
}

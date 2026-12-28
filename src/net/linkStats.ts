/**
 * Position packet: sequence number, sender clock, the last clock value heard
 * from the other side plus how long it was held, and x/y. 32 bytes, about what
 * the game will need per player.
 */
export const PACKET_BYTES = 32;
const WINDOW_MS = 10_000;

export interface Packet {
  seq: number;
  x: number;
  y: number;
}

/** Writes and reads packets, and measures the link from the ones that arrive. */
export class LinkStats {
  /** Smoothed values in milliseconds; null until something was measured. */
  ping: number | null = null;
  jitter: number | null = null;

  private sent = 0;
  private heardClock = 0;
  private heardAt = 0;
  private transit: number | null = null;
  private readonly arrivals: { seq: number; at: number }[] = [];

  write(x: number, y: number, now: number): ArrayBuffer {
    const view = new DataView(new ArrayBuffer(PACKET_BYTES));
    view.setUint32(0, this.sent++);
    view.setFloat64(4, now);
    view.setFloat64(12, this.heardClock);
    view.setFloat32(20, this.heardAt ? now - this.heardAt : -1);
    view.setFloat32(24, x);
    view.setFloat32(28, y);
    return view.buffer as ArrayBuffer;
  }

  read(data: ArrayBuffer, now: number): Packet | null {
    if (data.byteLength !== PACKET_BYTES) return null;
    const view = new DataView(data);
    const seq = view.getUint32(0);
    const clock = view.getFloat64(4);
    const held = view.getFloat32(20);
    if (held >= 0) {
      const ping = Math.max(0, now - view.getFloat64(12) - held);
      this.ping = this.ping === null ? ping : this.ping + (ping - this.ping) * 0.15;
    }
    // Jitter as in RTP: the smoothed change in transit time. Clock offsets cancel out.
    const transit = now - clock;
    if (this.transit !== null) {
      this.jitter = (this.jitter ?? 0) + (Math.abs(transit - this.transit) - (this.jitter ?? 0)) / 16;
    }
    this.transit = transit;
    this.heardClock = clock;
    this.heardAt = now;
    this.arrivals.push({ seq, at: now });
    return { seq, x: view.getFloat32(24), y: view.getFloat32(28) };
  }

  /** Share of packets missing and the longest silence, over the last ten seconds. */
  recent(now: number): { loss: number; gap: number } | null {
    while (this.arrivals.length && this.arrivals[0].at < now - WINDOW_MS) this.arrivals.shift();
    if (this.arrivals.length < 2) return null;
    let low = Infinity;
    let high = -Infinity;
    let gap = now - this.arrivals[this.arrivals.length - 1].at;
    this.arrivals.forEach((a, i) => {
      low = Math.min(low, a.seq);
      high = Math.max(high, a.seq);
      if (i > 0) gap = Math.max(gap, a.at - this.arrivals[i - 1].at);
    });
    return { loss: 1 - this.arrivals.length / (high - low + 1), gap };
  }
}

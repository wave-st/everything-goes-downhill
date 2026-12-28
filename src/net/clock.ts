/** Samples kept, about one a second. Many, because a busy phone delays most answers. */
const KEEP = 120;
/** Questions that may still be answered. */
const MAX_OPEN = 40;
/** Slower answers say little about the time. */
const MAX_ROUND_TRIP = 3000;

/** Works out how far the host's clock is ahead of ours, from questions and answers. All in ms. */
export class HostClock {
  private readonly samples: { trip: number; offset: number }[] = [];
  private asked: number[] = [];

  constructor(private readonly now: () => number) {}

  /** The quickest answer was held up the least, so it is the most exact. Null until the first one. */
  get best(): { trip: number; offset: number } | null {
    let best: { trip: number; offset: number } | null = null;
    for (const s of this.samples) if (!best || s.trip < best.trip) best = s;
    return best;
  }

  get offset(): number | null {
    return this.best?.offset ?? null;
  }

  get count() {
    return this.samples.length;
  }

  ask(): number {
    const at = this.now();
    this.asked.push(at);
    if (this.asked.length > MAX_OPEN) this.asked.shift();
    return at;
  }

  answer(at: number, hostNow: number) {
    // Only answers to our own questions, and each one once.
    const index = this.asked.indexOf(at);
    if (index < 0) return;
    this.asked.splice(index, 1);
    const now = this.now();
    const trip = now - at;
    if (trip < 0 || trip > MAX_ROUND_TRIP) return;
    this.samples.push({ trip, offset: hostNow - (at + now) / 2 });
    if (this.samples.length > KEEP) this.samples.shift();
  }

  /** For a new host, or one whose page was reloaded. */
  reset() {
    this.samples.length = 0;
    this.asked = [];
  }
}

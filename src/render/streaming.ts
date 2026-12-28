import { FOG_FAR } from './atmosphere';

/** Scenery is made this far beyond the haze, a little in every frame. */
const LEAD = 110;
/** Scenery stays this far behind the camera. */
const BEHIND = 40;

/** Making one piece. It pauses with `yield` whenever it has done enough for one frame. */
export type Work = Generator<void, void, void>;

export interface Scenery {
  /** `d` is where the camera is. Whatever can be seen from there is complete afterwards. */
  update(d: number): void;
  /** Does a little of the work for what comes next. False if there is none. */
  prepare(): boolean;
}

interface Slot<T> {
  readonly item: T;
  /** Which piece of the course it holds, or -1. */
  index: number;
  /** What is left to do before it can be shown. */
  work: Work | null;
}

interface StripOptions<T> {
  /** Length of course that one piece covers, and where the first one starts. */
  span: number;
  start: number;
  /** Number of pieces in the whole course. */
  pieces: number;
  make(): T;
  /** Turns an item into another piece of the course, which starts at `from`. */
  fill(item: T, from: number): Work;
  /** Called every frame; `ahead` is the distance from the camera to where the piece starts. */
  show(item: T, visible: boolean, ahead: number): void;
}

/**
 * One kind of scenery along the course. A few pieces around the camera exist, and
 * those left behind are used again further ahead, so that a long course needs no
 * more memory than a short one.
 */
export class Strip<T> implements Scenery {
  private readonly slots: readonly Slot<T>[];

  constructor(private readonly options: StripOptions<T>) {
    const most = Math.ceil((BEHIND + FOG_FAR + LEAD) / options.span) + 1;
    this.slots = Array.from({ length: Math.min(most, options.pieces) }, () => ({ item: options.make(), index: -1, work: null }));
  }

  update(d: number) {
    const { slots } = this;
    const { options } = this;
    const { span, start, pieces } = options;
    const first = Math.max(0, Math.floor((d - BEHIND - start) / span));
    const last = Math.min(pieces - 1, Math.floor((d + FOG_FAR + LEAD - start) / span));
    for (let i = first; i <= last; i++) {
      const slot = slots[i % slots.length];
      if (slot.index === i) continue;
      slot.index = i;
      slot.work = options.fill(slot.item, start + i * span);
    }
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const from = start + slot.index * span;
      const seen = slot.index >= 0 && from < d + FOG_FAR && from + span > d - BEHIND;
      // Only after a leap, such as a restart: normally it was made on the way.
      if (seen && slot.work) {
        while (!slot.work.next().done);
        slot.work = null;
      }
      options.show(slot.item, seen, from - d);
    }
  }

  prepare(): boolean {
    let next: Slot<T> | null = null;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (slot.work && (!next || slot.index < next.index)) next = slot;
    }
    if (!next) return false;
    if (next.work!.next().done) next.work = null;
    return true;
  }
}

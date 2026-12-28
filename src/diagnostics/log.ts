/**
 * A diary of what happened, kept on the device. It leaves the phone only when the
 * player presses the button and picks where to send it. No names, room codes or
 * network addresses: see `scrub`.
 */
export type Details = Record<string, string | number | boolean | null | undefined>;

/** Oldest entries go first once this many are kept. */
const KEEP = 1500;
const STORAGE = 'downhill-log';
/** Entries of the previous visit that are kept, for problems that end in a reload. */
const KEEP_PREVIOUS = 400;

const lines: string[] = [];
let dropped = 0;

/** Adds one entry. Call it for events, not in every frame. */
export function log(what: string, details?: Details) {
  let line = `${(performance.now() / 1000).toFixed(2)} ${what}`;
  for (const key in details) {
    const value = details[key];
    if (value !== undefined) line += ` ${key}=${typeof value === 'number' ? Number(value.toFixed(3)) : value}`;
  }
  lines.push(scrub(line).slice(0, 600));
  // In batches, because removing from the front moves everything.
  if (lines.length > KEEP * 1.2) dropped += lines.splice(0, lines.length - KEEP).length;
}

/** Hides network addresses and room codes, which may turn up in error messages. */
export function scrub(text: string): string {
  return text
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
    .replace(/\b[\w-]+\.local\b/g, '<ip>')
    .replace(/(?:\b[0-9a-f]{1,4})?(?::{1,2}[0-9a-f]{1,4}){3,}\b/gi, '<ip>')
    .replace(/\broom=[^\s&"')]+/gi, 'room=<code>');
}

export function report(about: Details, previous = ''): string {
  const head = Object.entries(about).map(([key, value]) => `${key}: ${value}`);
  return [
    'Everything Goes Downhill, diagnostic log', ...head.map(scrub), '',
    ...(previous ? ['--- previous visit ---', previous, ''] : []),
    `--- this visit (seconds since opening${dropped ? `, ${dropped} older entries dropped` : ''}) ---`, ...lines, '',
  ].join('\n');
}

export function forget() {
  lines.length = dropped = 0;
}

/** Leaves the latest entries for the next visit. */
export function keepForNextVisit() {
  try {
    localStorage.setItem(STORAGE, lines.slice(-KEEP_PREVIOUS).join('\n'));
  } catch {
    // No storage: only this visit can be sent.
  }
}

/** What the last visit left behind. Read it once, before anything is saved again. */
export function previousVisit(): string {
  try {
    return localStorage.getItem(STORAGE) ?? '';
  } catch {
    return '';
  }
}

/** Sums up frames, so that slow moments show without an entry for every frame. */
export class FrameWatch {
  private frames = 0;
  private time = 0;
  private worst = 0;
  private slow = 0;

  /** `elapsed` in seconds. Writes an entry about every five seconds. */
  add(elapsed: number, state: () => Details) {
    this.frames++;
    this.time += elapsed;
    if (elapsed > this.worst) this.worst = elapsed;
    if (elapsed > 0.05) this.slow++;
    if (this.time < 5) return;
    log('frames', {
      fps: Math.round(this.frames / this.time), worstMs: Math.round(this.worst * 1000), over50ms: this.slow, ...state(),
    });
    this.frames = this.time = this.worst = this.slow = 0;
  }
}

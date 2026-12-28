import { expect, it } from 'vitest';
import { FOG_FAR } from '../src/render/atmosphere';
import { Strip } from '../src/render/streaming';

const SPAN = 100;
const PIECES = 120;

function makeStrip() {
  const items: { from: number; done: boolean; visible: boolean }[] = [];
  const count = { steps: 0 };
  const strip = new Strip({
    span: SPAN,
    start: -60,
    pieces: PIECES,
    make() {
      const item = { from: NaN, done: false, visible: false };
      items.push(item);
      return item;
    },
    *fill(item, from) {
      item.from = from;
      item.done = false;
      for (let i = 0; i < 12; i++) {
        count.steps++;
        yield;
      }
      item.done = true;
    },
    show: (item, visible) => void (item.visible = visible),
  });
  /** Everything between the camera and the haze is there, once and finished. */
  const isWhole = (d: number) => {
    const shown = items.filter((item) => item.visible);
    expect(shown.every((item) => item.done)).toBe(true);
    const starts = shown.map((item) => item.from).sort((a, b) => a - b);
    const first = Math.max(0, Math.floor((d + 60) / SPAN));
    const last = Math.min(PIECES - 1, Math.floor((d + FOG_FAR - 1 + 60) / SPAN));
    for (let i = first; i <= last; i++) expect(starts.filter((from) => from === i * SPAN - 60)).toHaveLength(1);
  };
  return { strip, items, count, isWhole };
}

it('scenery is ready in time at full speed, a little per frame, from a few reused pieces', () => {
  const { strip, items, count, isWhole } = makeStrip();
  strip.update(0);
  const pieces = items.length;
  expect(pieces).toBeLessThan(10);
  while (strip.prepare());
  for (let d = 0; d < SPAN * PIECES + 300; d += 50 / 60) {
    const before = count.steps;
    strip.update(d);
    strip.prepare();
    expect(count.steps - before).toBeLessThanOrEqual(1);
    if (d < SPAN * (PIECES - 1)) isWhole(d);
  }
  expect(items.length).toBe(pieces);
});

it('scenery has no holes after a restart or any other leap', () => {
  const { strip, isWhole } = makeStrip();
  for (const d of [0, 5000, 5300, 0, 90, 11_000, 10_900, 0]) {
    strip.update(d);
    isWhole(d);
    // Leaves some pieces half finished.
    for (let i = 0; i < 5; i++) strip.prepare();
  }
});

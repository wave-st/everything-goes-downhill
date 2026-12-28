import { expect, it } from 'vitest';
import { spreadLabels } from '../src/ui/spreadLabels';

const spread = (y: number[], order = y.map((_, i) => i)) => {
  const out = y.map(() => 0);
  spreadLabels(order, y, y, out, 200);
  return { out, order };
};

it('leaves names beside their markers when there is room', () => {
  expect(spread([100, 20, 180]).out).toEqual([100, 20, 180]);
});

it('spreads a bunch evenly around its middle, and keeps it on the bar', () => {
  expect(spread([100, 100, 100]).out).toEqual([85, 100, 115]);
  expect(spread([0, 0, 0, 0, 0, 0]).out).toEqual([0, 15, 30, 45, 60, 75]);
  expect(spread([200, 200, 200]).out).toEqual([170, 185, 200]);
  for (let run = 0; run < 300; run++) {
    const y = Array.from({ length: 6 }, (_, i) => ((run * 37 + i * i * 53) % 201) * (run % 3 ? 1 : 0.2));
    const { out, order } = spread(y);
    order.forEach((id, i) => {
      expect(out[id]).toBeGreaterThanOrEqual(0);
      expect(out[id]).toBeLessThanOrEqual(200);
      if (i > 0) expect(out[id] - out[order[i - 1]]).toBeGreaterThanOrEqual(15 - 1e-9);
    });
  }
});

it('does not swap two names back and forth while they are level', () => {
  const order = [0, 1];
  for (const lead of [1, -1, 2, -2, 0.5]) expect(spread([100 + lead, 100], order).order).toEqual([0, 1]);
  expect(spread([104, 100], order).order).toEqual([1, 0]);
  expect(spread([101, 100], order).order).toEqual([1, 0]);
});

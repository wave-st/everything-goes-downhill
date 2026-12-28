import { clamp } from '../sim/math';

/** Room for one racer's circle and name in pixels, as in `ui.css`. Less if the bar is too short for everybody. */
export const LINE = 19;
/** Names keep their order until someone is ahead by this many metres, so that they don't flicker. */
const HOLD = 2;

// The groups of names, reused by every call.
const middles: number[] = [];
const sizes: number[] = [];

/**
 * Puts racers as close as possible to where they are without overlaps, so that nobody hides behind another. `order` holds
 * the indices from top to bottom and is kept from call to call. It follows `progress`,
 * in metres, because on a long track a clear lead may be less than a pixel. `y` and `out`
 * are in pixels from the top.
 */
export function spreadLabels(order: number[], progress: readonly number[], y: readonly number[], out: number[], height: number) {
  const n = order.length;
  for (let i = 1; i < n; i++) {
    for (let k = i; k > 0 && progress[order[k - 1]] > progress[order[k]] + HOLD; k--) {
      const other = order[k - 1];
      order[k - 1] = order[k];
      order[k] = other;
    }
  }
  const line = Math.min(LINE, height / n);
  // Names that would overlap form a group, which sits around the middle of its markers.
  const room = Math.max(0, height - (n - 1) * line);
  let groups = 0;
  for (let i = 0; i < n; i++) {
    let middle = y[order[i]] - i * line;
    let size = 1;
    while (groups > 0 && middles[groups - 1] > middle) {
      groups--;
      middle = (middle * size + middles[groups] * sizes[groups]) / (size + sizes[groups]);
      size += sizes[groups];
    }
    middles[groups] = middle;
    sizes[groups++] = size;
  }
  for (let g = 0, i = 0; g < groups; g++) {
    for (let k = 0; k < sizes[g]; k++, i++) out[order[i]] = clamp(middles[g], 0, room) + i * line;
  }
}

import type { TrackLength } from '../contracts';
import { button, el } from './dom';

const STORAGE = 'downhill-length';
const LENGTHS: [TrackLength, string, string][] = [['quick', 'Quick', '3-4 min'], ['normal', 'Normal', '5-7 min']];

/** For when storage is blocked: remembered for this visit only. */
let chosen: TrackLength = 'quick';
try {
  if (localStorage.getItem(STORAGE) === 'normal') chosen = 'normal';
} catch {
  // Quick, then.
}

export const loadLength = () => chosen;

/** Two buttons for how long the next mountain is. The choice stays on this device. */
export function lengthChoice() {
  const buttons = LENGTHS.map(([length, name, time]) => {
    const node = button('', () => {
      chosen = length;
      try {
        localStorage.setItem(STORAGE, length);
      } catch {
        // It still counts for this visit.
      }
      show();
    }, 'choice');
    node.append(name, el('small', {}, time));
    return node;
  });
  const show = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(LENGTHS[i][0] === chosen)));
  show();
  const row = el('div', { className: 'row', ariaLabel: 'Length of the race' }, ...buttons);
  row.setAttribute('role', 'group');
  return row;
}

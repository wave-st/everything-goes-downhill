import type { TrackLength } from '../contracts';
import { isMode } from '../sim/trackMix';
import { button, el } from './dom';

const STORAGE = 'downhill-length';
export const LENGTHS: [TrackLength, string, string][] = [['quick', 'Quick', '2 min'], ['normal', 'Normal', '4 min'], ['hard', 'Hard', '3 min']];

/** For when storage is blocked: remembered for this visit only. */
let chosen: TrackLength = 'quick';
try {
  const saved = localStorage.getItem(STORAGE);
  if (isMode(saved)) chosen = saved;
} catch {
  // Quick, then.
}

export const loadLength = () => chosen;

/** Three buttons for how long and how hard the next mountain is. The choice stays on this device. */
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
  const row = el('div', { className: 'row', ariaLabel: 'Kind of race' }, ...buttons);
  row.setAttribute('role', 'group');
  return row;
}

import type { TrackLength } from '../contracts';
import { isMode } from '../sim/trackMix';
import { load, save } from '../storage';
import { button, el } from './dom';

const STORAGE = 'downhill-length';
export const LENGTHS: [TrackLength, string, string][] = [['quick', 'Quick', '2 min'], ['normal', 'Normal', '4 min'], ['hard', 'Hard', '3 min']];

const saved = load(STORAGE);
let chosen: TrackLength = isMode(saved) ? saved : 'quick';

export const loadLength = () => chosen;

/** Three buttons for how long and how hard the next mountain is. The choice stays on this device. */
export function lengthChoice() {
  const buttons = LENGTHS.map(([length, name, time]) => {
    const node = button('', () => {
      chosen = length;
      save(STORAGE, length);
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

import { el } from './dom';

const STORAGE = 'downhill-elastic';

let isOn = true;
try {
  isOn = localStorage.getItem(STORAGE) !== 'off';
} catch {
  // On, then.
}

export const isElastic = () => isOn;

/** The host's switch for a race that stays close together. Remembered on this device. */
export function elasticChoice() {
  const box = el('input', { type: 'checkbox', checked: isOn });
  box.addEventListener('change', () => {
    isOn = box.checked;
    try {
      localStorage.setItem(STORAGE, isOn ? 'on' : 'off');
    } catch {
      // It still counts for this visit.
    }
  });
  return el('label', { className: 'switch' }, box, el('span', {}, 'Keep the race close', el('small', {}, 'Pushes those behind, slows the leader')));
}

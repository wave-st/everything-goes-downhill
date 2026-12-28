import { el } from './dom';

/** Something that is on or off for the next race. Remembered on this device; on at first. */
class Switch {
  isOn = true;

  constructor(private readonly storage: string, private readonly title: string, private readonly about: string) {
    try {
      this.isOn = localStorage.getItem(storage) !== 'off';
    } catch {
      // On, then.
    }
  }

  node() {
    const box = el('input', { type: 'checkbox', checked: this.isOn });
    box.addEventListener('change', () => {
      this.isOn = box.checked;
      try {
        localStorage.setItem(this.storage, this.isOn ? 'on' : 'off');
      } catch {
        // It still counts for this visit.
      }
    });
    return el('label', { className: 'switch' }, box, el('span', {}, this.title, el('small', {}, this.about)));
  }
}

export const elastic = new Switch('downhill-elastic', 'Keep the race close', 'Pushes those behind, slows the leader');
export const avalanches = new Switch('downhill-avalanches', 'Avalanche zones', 'Dodge the rolling snowballs');

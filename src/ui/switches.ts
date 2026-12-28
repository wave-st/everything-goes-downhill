import { GAME_ITEMS, type GameItem } from '../sim/items';
import { el } from './dom';

/** Something that is on or off for the next race. Remembered on this device; on at first. */
class Switch {
  isOn = true;

  constructor(private readonly storage: string, private readonly title: string, private readonly about = '') {
    try {
      this.isOn = localStorage.getItem(storage) !== 'off';
    } catch {
      // On, then.
    }
  }

  node(onChange = () => {}) {
    const box = el('input', { type: 'checkbox', checked: this.isOn });
    box.addEventListener('change', () => {
      this.isOn = box.checked;
      try {
        localStorage.setItem(this.storage, this.isOn ? 'on' : 'off');
      } catch {
        // It still counts for this visit.
      }
      onChange();
    });
    return el('label', { className: 'switch' }, box, el('span', {}, this.title, this.about !== '' && el('small', {}, this.about)));
  }
}

export const elastic = new Switch('downhill-elastic', 'Keep the race close', 'Pushes those behind, slows the leader');
export const avalanches = new Switch('downhill-avalanches', 'Avalanche zones', 'Dodge the rolling snowballs');
export const ravines = new Switch('downhill-ravines', 'Ravines', 'Cross narrow ridges without falling in');

const items = new Switch('downhill-items', 'Items', 'From the boxes on the piste');
const NAMES: Record<GameItem, string> = { banana: 'Banana', snowball: 'Snowball', shield: 'Shield' };
const each = GAME_ITEMS.map((item) => ({ item, isIn: new Switch(`downhill-item-${item}`, NAMES[item]) }));

/** The items for the next race; none if they are switched off. */
export const chosenItems = (): GameItem[] => (items.isOn ? each.filter((e) => e.isIn.isOn).map((e) => e.item) : []);

/** The main switch, and below it one for every item while that is on. */
export function itemSwitches() {
  const some = el('div', { className: 'switches' }, ...each.map((e) => e.isIn.node()));
  const show = () => void (some.hidden = !items.isOn);
  show();
  return el('div', { className: 'group' }, items.node(show), some);
}

import type { RaceOptions } from '../contracts';
import { GAME_ITEMS, type GameItem } from '../sim/items';
import { load, save } from '../storage';
import { el } from './dom';
import { loadLength } from './lengthChoice';

/** Something that is on or off for the next race. Remembered on this device. */
class Switch {
  constructor(private readonly storage: string, private readonly title: string, private readonly about = '', public isOn = true) {
    this.isOn = (load(storage) ?? (isOn ? 'on' : 'off')) !== 'off';
  }

  node(onChange = () => {}) {
    const box = el('input', { type: 'checkbox', checked: this.isOn });
    box.addEventListener('change', () => {
      this.isOn = box.checked;
      save(this.storage, this.isOn ? 'on' : 'off');
      onChange();
    });
    return el('label', { className: 'switch' }, box, el('span', {}, this.title, this.about !== '' && el('small', {}, this.about)));
  }
}

export const elastic = new Switch('downhill-elastic', 'Keep the race close', 'Pushes those behind, slows the leader');
export const avalanches = new Switch('downhill-avalanches', 'Avalanche zones', 'Dodge the rolling snowballs');
export const ravines = new Switch('downhill-ravines', 'Ravines', 'Cross narrow ridges without falling in');
export const twisty = new Switch('downhill-twisty', 'Twisty Mountain Special', 'Sharp turns all the way down', false);
export const wild = new Switch('downhill-wild', 'Wild mountain', 'Slippery ice, and some races at night', false);

const items = new Switch('downhill-items', 'Items', 'From the boxes on the piste');
const NAMES: Record<GameItem, string> = { banana: 'Banana', snowball: 'Snowball', shield: 'Shield', missile: 'Missile', boost: 'Boost' };
const each = GAME_ITEMS.map((item) => ({ item, isIn: new Switch(`downhill-item-${item}`, NAMES[item]) }));

/** Everything that was chosen for the next race. No items if they are switched off. */
export const chosenOptions = (): Required<RaceOptions> => ({
  length: loadLength(),
  elastic: elastic.isOn,
  avalanches: avalanches.isOn,
  ravines: ravines.isOn,
  twisty: twisty.isOn,
  wild: wild.isOn,
  items: items.isOn ? each.filter((e) => e.isIn.isOn).map((e) => e.item) : [],
});

/** The main switch, and below it one for every item while that is on. */
export function itemSwitches() {
  const some = el('div', { className: 'switches' }, ...each.map((e) => e.isIn.node()));
  const show = () => void (some.hidden = !items.isOn);
  show();
  return el('div', { className: 'group' }, items.node(show), some);
}

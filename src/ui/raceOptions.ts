import { button, el } from './dom';
import { LENGTHS, lengthChoice, loadLength } from './lengthChoice';
import { avalanches, elastic, itemSwitches, ravines, twisty, wild } from './switches';

/** One button that opens everything there is to choose for the next race. */
export function raceOptions(isMultiplayer = false) {
  const about = el('small');
  const show = () => {
    const [, name, time] = LENGTHS.find(([length]) => length === loadLength())!;
    about.textContent = `${name}, ${time}${twisty.isOn ? ', twisty' : ''}${wild.isOn ? ', wild' : ''}`;
  };
  // A dialog also closes with the phone's back button.
  const dialog = el('dialog', { className: 'card options', ariaLabel: 'Race options', onclose: show },
    el('h2', {}, 'Race options'),
    lengthChoice(), twisty.node(), wild.node(), isMultiplayer && elastic.node(), avalanches.node(), ravines.node(), itemSwitches(),
    button('Done', () => dialog.close(), 'primary'));
  const open = button('Race options', () => dialog.showModal(), 'choice');
  open.append(about);
  show();
  return el('div', { className: 'setup' }, open, dialog);
}

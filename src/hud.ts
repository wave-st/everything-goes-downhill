import type { ItemId } from './contracts';
import type { Threat } from './sim/items';
import type { SkierSim } from './sim/skier';

/** Drawn in a square of 32. */
const ICONS: Partial<Record<ItemId, [name: string, shapes: string]>> = {
  banana: ['Banana', '<path fill="#ffd21f" d="M8 4c1 12 7 18 20 19-3 6-14 7-20 1C3 19 3 10 5 4z"/><path fill="#5b3a1e" d="M4 2h5v4H4zM26 21l4 1-1 4-4-1z"/>'],
  snowball: ['Snowball', '<circle fill="#fff" cx="18" cy="17" r="11"/><path stroke="#fff" stroke-width="3" stroke-linecap="round" d="M2 9h6M1 17h3M2 25h6"/><path fill="#86aee6" d="M20 26a11 11 0 0 0 9-11c-2 6-6 9-9 11zM14 12l4-2 2 3-4 2z"/>'],
  shield: ['Shield', '<path fill="#35d6ff" stroke="#fff" stroke-width="2.5" stroke-linejoin="round" d="M16 3l11 4v8c0 7-4 11-11 14C9 26 5 22 5 15V7z"/><path fill="#fff" d="M16 7l-7 2.6v6c0 4.5 2.5 7.5 7 9.7z"/>'],
  missile: ['Missile', '<path fill="#ffd21f" d="M10 18l4 4-9 6-1-1z"/><path fill="#22315c" d="M9 12l6 2 4 4 1 6-4 3-2-6-4-4-5-2zM11 21l9-9 3 3-9 9z"/><path fill="#fff" d="M28 4c-7 0-12 3-17 11l6 6c8-5 11-10 11-17z"/><circle fill="#35d6ff" cx="21" cy="11" r="2.6"/>'],
  boost: ['Boost', '<path fill="#ffd21f" stroke="#fff" stroke-width="2" stroke-linejoin="round" d="M19 2L6 18h8l-3 12 15-18h-9z"/>'],
};

/** Lines about wrecked racers at once. */
const MOST_WRECKS = 3;

const get = (id: string) => document.getElementById(id)!;

/** The few numbers on screen. Text is only touched when it changes. */
export class Hud {
  private readonly speed = get('speed');
  private readonly air = get('air');
  private readonly fps = get('fps');
  private readonly toast = get('toast');
  private readonly wrecks = get('wrecks');
  private readonly hint = get('hint');
  private readonly item = get('item');
  private readonly boost = get('boost');
  private readonly boostFill = this.boost.querySelector('i')!;
  private shownBoost = -1;
  private shownItem: ItemId | null = null;
  private readonly warning = get('warning');
  private readonly warningName = this.warning.querySelector('span')!;
  private readonly warningTime = this.warning.querySelector('b')!;
  private readonly warningArrow = this.warning.querySelector('svg')!;
  private shownThreat = '';
  private shownSpeed = -1;
  private shownAir = '';
  private frames = 0;
  private since = 0;

  constructor(onRestart: () => void) {
    get('restart').addEventListener('click', onRestart);
  }

  /** Before go the sim already has its starting speed, but nobody moves. */
  update(sim: SkierSim, dt: number, started = true) {
    const speed = started ? Math.round(sim.speed * 3.6) : 0;
    if (speed !== this.shownSpeed) this.speed.textContent = String((this.shownSpeed = speed));
    const air = !sim.grounded && sim.airtime > 0.35 ? `${sim.airtime.toFixed(1)}s` : '';
    if (air !== this.shownAir) this.air.textContent = this.shownAir = air;

    this.frames++;
    this.since += dt;
    if (this.since >= 0.5) {
      this.fps.textContent = `${Math.round(this.frames / this.since)} fps`;
      this.frames = this.since = 0;
    }
  }

  /** The button exists only while there is something to use. */
  showItem(item: ItemId | null) {
    if (item === this.shownItem) return;
    this.shownItem = item;
    this.item.hidden = item === null;
    const icon = item && ICONS[item];
    if (icon) this.item.innerHTML = `<svg viewBox="0 0 32 32" aria-hidden="true">${icon[1]}</svg>${icon[0]}`;
    else this.item.textContent = item;
    this.item.setAttribute('aria-label', item ? `Use ${item}` : 'Use item');
  }

  /** A snowball or missile comes up from behind: when, and on which side it will pass. */
  warn(threat: Readonly<Threat> | null) {
    const seconds = threat ? Math.max(1, Math.ceil(threat.in)) : 0;
    const shown = threat ? `${threat.item}${seconds}${threat.side}` : '';
    if (shown === this.shownThreat) return;
    this.shownThreat = shown;
    this.warning.hidden = !threat;
    if (!threat) return;
    this.warningName.textContent = threat.item === 'missile' ? 'MISSILE!' : 'SNOWBALL!';
    this.warningTime.textContent = String(seconds);
    this.warning.classList.toggle('hit', threat.side === 0);
    // Points to where it is: behind, and to that side.
    this.warningArrow.style.transform = `rotate(${threat.side * -55}deg)`;
  }

  /** How much boost is left, 0..1. */
  showBoost(left: number) {
    const shown = Math.ceil(left * 50) / 50;
    if (shown === this.shownBoost) return;
    this.shownBoost = shown;
    this.boost.classList.toggle('on', shown > 0);
    this.boostFill.style.transform = `scaleX(${shown})`;
  }

  /** Pops a short message, with a smaller line below; long ones stay until the next call. */
  say(text: string, stay = false, note = '') {
    this.toast.textContent = text;
    if (note) this.toast.appendChild(document.createElement('small')).textContent = note;
    this.hush();
    void this.toast.offsetWidth; // restart the animation
    this.toast.classList.add(stay ? 'stay' : 'pop');
  }

  /** Tells who wrecked whom, with what. `mine` if this player is one of them. */
  showWreck(by: string, item: ItemId, victim: string, mine: boolean) {
    const line = document.createElement('div');
    line.classList.toggle('mine', mine);
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 32 32');
    icon.innerHTML = ICONS[item]?.[1] ?? '';
    // Names come from other players: only ever as text.
    const names = [by, victim].map((name) => Object.assign(document.createElement('span'), { textContent: name }));
    line.append(names[0], icon, names[1]);
    line.addEventListener('animationend', () => line.remove());
    this.wrecks.append(line);
    if (this.wrecks.childElementCount > MOST_WRECKS) this.wrecks.firstElementChild!.remove();
  }

  clearWrecks() {
    this.wrecks.replaceChildren();
  }

  hush() {
    this.toast.classList.remove('stay', 'pop');
  }

  hideHint() {
    this.hint.classList.add('gone');
  }
}

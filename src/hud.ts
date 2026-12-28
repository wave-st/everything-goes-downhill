import type { ItemId } from './contracts';
import type { SkierSim } from './sim/skier';

const get = (id: string) => document.getElementById(id)!;

/** The few numbers on screen. Text is only touched when it changes. */
export class Hud {
  private readonly speed = get('speed');
  private readonly air = get('air');
  private readonly fps = get('fps');
  private readonly toast = get('toast');
  private readonly hint = get('hint');
  private readonly item = get('item');
  private readonly boost = get('boost');
  private readonly boostFill = this.boost.querySelector('i')!;
  private shownBoost = -1;
  private shownItem: ItemId | null = null;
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
    this.item.textContent = item;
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

  hush() {
    this.toast.classList.remove('stay', 'pop');
  }

  hideHint() {
    this.hint.classList.add('gone');
  }
}

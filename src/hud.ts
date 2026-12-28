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
  private shownItem: ItemId | null = null;
  private shownSpeed = -1;
  private shownAir = '';
  private frames = 0;
  private since = 0;

  constructor(onRestart: () => void) {
    get('restart').addEventListener('click', onRestart);
  }

  update(sim: SkierSim, dt: number) {
    const speed = Math.round(sim.speed * 3.6);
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

  /** Pops a short message; long ones stay until the next call. */
  say(text: string, stay = false) {
    this.toast.textContent = text;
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

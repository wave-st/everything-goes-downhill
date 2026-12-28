import type { Race } from '../race/race';
import { OUTFITS } from '../render/skierModel';
import { clamp } from '../sim/math';
import { el } from './dom';
import { spreadLabels } from './spreadLabels';

/** Where everybody is on the track, from the start at the top to the finish at the bottom. */
export class ProgressBar {
  private race: Race | null = null;
  private height = 0;
  private markers: HTMLElement[] = [];
  private labels: HTMLElement[] = [];
  private order: number[] = [];
  private progress: number[] = [];
  private y: number[] = [];
  private labelY: number[] = [];
  private shownY: number[] = [];
  private shownLabelY: number[] = [];

  constructor(private readonly root: HTMLElement) {
    // Measured only when the size changes, never while updating.
    new ResizeObserver(([entry]) => (this.height = entry.contentRect.height)).observe(root);
  }

  start(race: Race) {
    this.race = race;
    const { racers, localId } = race;
    this.root.hidden = racers.length < 2;
    this.markers = racers.map((r) => {
      const { hat, jacket } = OUTFITS[r.id % OUTFITS.length];
      const marker = el('i', { className: r.id === localId ? 'me' : '' });
      marker.style.background = `linear-gradient(${css(hat)} 42%, ${css(jacket)} 42%)`;
      return marker;
    });
    this.labels = racers.map((r) => (
      el('span', { className: r.id === localId ? 'me' : '' }, r.id === localId ? 'You' : r.name)
    ));
    this.root.replaceChildren(...this.markers, ...this.labels);
    this.order = racers.map((r) => r.id);
    this.progress = racers.map(() => 0);
    this.y = racers.map(() => 0);
    this.labelY = racers.map(() => 0);
    this.shownY = racers.map(() => -1);
    this.shownLabelY = racers.map(() => -1);
  }

  /** Call about ten times a second. The stylesheet makes the steps smooth. */
  update() {
    if (!this.race || this.root.hidden || this.height === 0) return;
    const { racers, track } = this.race;
    for (const r of racers) {
      // Beyond the line, whoever came first stays first.
      const progress = r.finishTime === null ? Math.min(r.distance, track.length) : track.length + 1e4 - r.finishTime * 100;
      this.progress[r.id] = progress;
      this.y[r.id] = clamp(progress / track.length, 0, 1) * this.height;
    }
    spreadLabels(this.order, this.progress, this.y, this.labelY, this.height);
    for (let id = 0; id < racers.length; id++) {
      move(this.markers[id], this.y[id], this.shownY, id);
      move(this.labels[id], this.labelY[id], this.shownLabelY, id);
    }
  }
}

function move(node: HTMLElement, y: number, shown: number[], id: number) {
  const rounded = Math.round(y * 2) / 2;
  if (rounded === shown[id]) return;
  shown[id] = rounded;
  node.style.transform = `translateY(${rounded}px)`;
}

const css = (color: number) => `#${color.toString(16).padStart(6, '0')}`;

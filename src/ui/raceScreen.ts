import type { RaceFlow } from '../race/flow';
import { mostStylish } from '../race/flow';
import { OUTFITS } from '../render/skierModel';
import { el, isShown, logsButton, setText, showScreen, swatch } from './dom';
import type { Game } from './game';
import { ProgressBar } from './progressBar';

/** Seconds between one's own finish and the results. */
const ENJOY = 1.8;
const REFRESH_MS = 100;
/** A new place shows after holding for this many refreshes, so that it doesn't flicker when racers are level. */
const PLACE_HOLD = 3;

export function formatTime(seconds: number) {
  const hundredths = Math.round(seconds * 100);
  const rest = ((hundredths % 6000) / 100).toFixed(2).padStart(5, '0');
  return `${Math.floor(hundredths / 6000)}:${rest}`;
}

/** The scoreboard. Rows fill in while others are still racing. */
export class Results {
  readonly node: HTMLElement;
  private readonly title = el('h2');
  private readonly body = el('tbody');
  private readonly note = el('p', { className: 'note' });
  private shown = '';

  constructor(...buttons: HTMLElement[]) {
    const head = el('tr', {}, ...['', 'Name', 'Time', 'Style'].map((text) => el('th', {}, text)));
    this.node = el('div', { className: 'screen' }, el('div', { className: 'card results' },
      this.title, el('table', {}, el('thead', {}, head), this.body), this.note,
      el('div', { className: 'row' }, ...buttons), logsButton()));
  }

  update(flow: RaceFlow, note = '') {
    const { closing } = flow;
    setText(this.note, closing === null ? note : `Race ends in ${Math.ceil(closing)}`);
    const rows = flow.standings();
    const { localId } = flow.race;
    const mine = rows.findIndex((r) => r.id === localId);
    setText(this.title, rows[mine].time === null ? `Time's up! ${ordinal(mine + 1)}` : mine === 0 ? 'You win!' : `You came ${ordinal(mine + 1)}`);
    const key = JSON.stringify(rows);
    if (key === this.shown) return;
    this.shown = key;
    const stylish = mostStylish(rows);
    this.body.replaceChildren(...rows.map((r, i) => {
      const classes = [r.id === localId && 'me', i === 0 && r.time !== null && 'winner'].filter(Boolean).join(' ');
      return el('tr', { className: classes },
        el('td', {}, el('b', { className: 'medal' }, String(i + 1))),
        el('td', {}, el('span', { className: 'who' },
          swatch(OUTFITS[r.id % OUTFITS.length].jacket),
          el('span', { className: 'player' }, r.name),
          r.id === stylish && el('small', { className: 'badge' }, 'Most style'))),
        el('td', {}, r.time !== null ? formatTime(r.time)
          : el('span', { className: 'late' }, r.state === 'racing' ? 'racing...' : 'DNF')),
        el('td', {}, String(r.style)));
    }));
  }
}

const ordinal = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][n] ?? 'th'}`;

export interface WatchOptions {
  results: Results;
  /** A line below the results. */
  note?: () => string;
  /** Called a few times a second. */
  onRefresh?: (flow: RaceFlow) => void;
  /** True while something else is on screen. */
  isCovered?: () => boolean;
}

/** Shows the live place during a race and the results after it, until the returned function is called. */
export function watchRace(game: Game, { results, note, onRefresh, isCovered }: WatchOptions): () => void {
  const box = document.getElementById('place')!;
  const [placeText, countText] = box.children as unknown as HTMLElement[];
  const closingBox = document.getElementById('closing')!;
  const bar = new ProgressBar(document.getElementById('progress')!);
  let watched: RaceFlow | null = null;
  let place = 0;
  let held = 0;
  const showPlace = (flow: RaceFlow) => {
    const { racers, localId } = flow.race;
    const now = flow.place(localId);
    if (now === place) held = 0;
    else if (place === 0 || ++held >= PLACE_HOLD) {
      place = now;
      held = 0;
    }
    box.hidden = racers.length < 2;
    setText(placeText, ordinal(place));
    setText(countText, `/ ${racers.length}`);
  };
  const refresh = () => {
    const { flow } = game;
    if (!flow) return;
    onRefresh?.(flow);
    if (flow !== watched) {
      watched = flow;
      place = 0;
      bar.start(flow.race);
    }
    showPlace(flow);
    const { closing } = flow;
    closingBox.hidden = closing === null;
    if (closing !== null) setText(closingBox.firstElementChild as HTMLElement, String(Math.ceil(closing)));
    bar.update();
    const { local, time } = flow.race;
    const done = flow.over || (local.finishTime !== null && time > local.finishTime + ENJOY);
    if (isCovered?.()) return;
    if (done) {
      results.update(flow, note?.());
      if (!isShown(results.node)) showScreen(results.node);
    } else if (isShown(results.node)) {
      // Restarted from the keyboard.
      showScreen(null);
    }
  };
  const timer = setInterval(refresh, REFRESH_MS);
  refresh();
  return () => {
    clearInterval(timer);
    closingBox.hidden = true;
  };
}

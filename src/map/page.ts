import type { TrackLength } from '../contracts';
import { type GeneratedTrack, type SectionKind, generateTrack } from '../sim/trackGenerator';
import { MIX_KEYS, MIX_RANGES, type TrackMix, isMode, modeMix, readMix, standardMix, writeMix } from '../sim/trackMix';
import { LENGTHS } from '../ui/lengthChoice';

/** The page for trying out how full a map should be. The settings stay on the device and go into the address of the ride. */

const STORAGE = 'downhill-map-2';
const MAX_SEED = 0x7fffffff;
const CHOICES: [TrackLength | '', string, string][] = [['', 'Test', '1.5 min'], ...LENGTHS];
/** What the game uses for this kind of race. */
const usualMix = (kind: TrackLength | '') => (kind ? modeMix(kind) : standardMix());

const TEXTS: Record<keyof TrackMix, [name: string, about: string]> = {
  trees: ['Trees in the way', 'Spread over the whole piste'],
  rocks: ['Rocks in the way', 'Spread over the whole piste'],
  jumps: ['Jumps', 'Ramps. The big one before the finish always stays'],
  bumps: ['Bumps and ledges', 'Waves in the snow and natural drops'],
  turns: ['Turns', 'Compared with the other sections'],
  tight: ['Narrow passages and tree fields', ''],
  quiet: ['Quiet stretches', 'Calm parts for item boxes. Races with items have all of them'],
  width: ['Track width', ''],
  forest: ['Forest beside the track', ''],
  avalanches: ['Avalanche zones', 'Snowballs roll across. Placed at random where nobody is in the air'],
  snowballs: ['Snowballs in a zone', ''],
  ravines: ['Ravines', 'A narrow path with a drop on both sides'],
  twisty: ['Twisty Mountain Special', 'Sharp turns all the way down'],
  ice: ['Ice patches', 'Fast, but hardly any grip. In the game only on a wild mountain'],
};

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = get<HTMLCanvasElement>('map');
const seedField = get<HTMLInputElement>('seed');
const note = get('note');

let length: TrackLength | '' = 'quick';
let mix = usualMix(length);
let seed = randomSeed();
load();

const refreshers: (() => void)[] = [];
let track: GeneratedTrack;
let due = 0;

for (const [value, name, time] of CHOICES) {
  const button = document.createElement('button');
  button.type = 'button';
  const small = document.createElement('small');
  small.textContent = time;
  button.append(name, small);
  button.onclick = () => {
    // Settings that were changed by hand stay.
    if (writeMix(mix) === writeMix(usualMix(length))) mix = usualMix(value);
    length = value;
    changed();
  };
  refreshers.push(() => button.setAttribute('aria-pressed', String(length === value)));
  get('lengths').append(button);
}

for (const key of MIX_KEYS) {
  const [min, max, step] = MIX_RANGES[key];
  const [name, about] = TEXTS[key];
  const row = document.createElement('label');
  const value = document.createElement('output');
  const text = document.createElement('small');
  const slider = document.createElement('input');
  Object.assign(slider, { type: 'range', min: String(min), max: String(max), step: String(step) });
  text.textContent = about;
  row.append(name, value, slider, ...(about ? [text] : []));
  slider.oninput = () => {
    mix[key] = Number(slider.value);
    changed();
  };
  refreshers.push(() => {
    slider.value = String(mix[key]);
    value.textContent = describe(key);
    row.className = mix[key] === usualMix(length)[key] ? 'slider' : 'slider changed';
  });
  get('settings').append(row);
}

/** What the setting gives on this very map, where it can be counted. */
function describe(key: keyof TrackMix) {
  const count = (...kinds: SectionKind[]) => String(track.sections.filter((s) => kinds.includes(s.kind)).length);
  switch (key) {
    case 'trees':
    case 'rocks': return `+${mix[key]} per km`;
    case 'jumps': return String(track.kickers.length);
    case 'bumps': return count('rollers', 'drop');
    case 'turns': return count('bend', 'sharp', 'sweep', 'esses');
    case 'tight': return count('narrows', 'trees');
    case 'quiet': return count('rest');
    case 'width': return `about ${Math.round(averageWidth())} m`;
    case 'avalanches': return String(track.avalanches.length);
    case 'ravines': return String(track.ravines.length);
    case 'ice': return String(track.ice.length);
    case 'twisty': return mix.twisty ? 'on' : 'off';
    case 'snowballs':
    case 'forest': return `${Math.round(mix[key] * 100)}%`;
  }
}

function averageWidth() {
  let sum = 0;
  let count = 0;
  for (let d = 0; d < track.length; d += 25, count++) sum += 2 * track.halfWidth(d);
  return sum / count;
}

/** At most one new map per frame, however fast a slider moves. */
function changed() {
  save();
  if (!due) due = requestAnimationFrame(update);
}

function update() {
  due = 0;
  track = generateTrack(seed, length || undefined, mix);
  seedField.value = String(seed);
  for (const refresh of refreshers) refresh();
  showFacts();
  draw();
}

function showFacts() {
  const onPiste = track.obstacles.filter((o) => -o.z > 0 && -o.z < track.length && Math.abs(o.x - track.centerX(-o.z)) < track.halfWidth(-o.z));
  const count = (kind: string) => onPiste.filter((o) => o.kind === kind).length;
  const facts: [string, string][] = [
    ['Length', `${(track.length / 1000).toFixed(1)} km`],
    ['Jumps', String(track.kickers.length)],
    ['Trees on it', String(count('tree'))],
    ['Rocks on it', String(count('rock'))],
  ];
  get('facts').replaceChildren(...facts.flatMap(([name, value]) => {
    const [dt, dd] = [document.createElement('dt'), document.createElement('dd')];
    dt.textContent = name;
    dd.textContent = value;
    return [dt, dd];
  }));
}

/** From above, with the start at the top. Wider than in reality, or nothing could be seen. */
function draw() {
  const ratio = Math.min(devicePixelRatio, 3);
  const { clientWidth: w, clientHeight: h } = canvas;
  canvas.width = w * ratio;
  canvas.height = h * ratio;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(ratio, ratio);
  let [left, right] = [Infinity, -Infinity];
  for (let d = 0; d <= track.length; d += 10) {
    left = Math.min(left, track.centerX(d));
    right = Math.max(right, track.centerX(d));
  }
  const middle = (left + right) / 2;
  const [pad, half] = [10, 17];
  const bend = Math.min(1, (w / 2 - pad - half * mix.width) / Math.max(1, (right - left) / 2));
  const wide = half / 14;
  const y = (d: number) => pad + (d / track.length) * (h - 2 * pad);
  const x = (d: number, u: number) => w / 2 + (track.centerX(d) - middle) * bend + u * wide;

  ctx.beginPath();
  for (let d = 0; d <= track.length; d += 10) ctx.lineTo(x(d, -track.halfWidth(d)), y(d));
  for (let d = track.length; d >= 0; d -= 10) ctx.lineTo(x(d, track.halfWidth(d)), y(d));
  ctx.closePath();
  ctx.fillStyle = '#fff';
  ctx.fill();
  for (const [color, list] of [['#ffc42b', track.avalanches], ['#4a5f94', track.ravines]] as const) {
    ctx.fillStyle = color;
    // The path itself stays white.
    const outer = list === track.ravines ? 14 : 0;
    for (const zone of list) {
      for (const side of outer ? [-1, 1] : [0]) {
        ctx.beginPath();
        for (let d = zone.from; d <= zone.to; d += 5) ctx.lineTo(x(d, side ? side * track.halfWidth(d) : -track.halfWidth(d)), y(d));
        for (let d = zone.to; d >= zone.from; d -= 5) ctx.lineTo(x(d, side ? side * (track.halfWidth(d) + outer) : track.halfWidth(d)), y(d));
        ctx.fill();
      }
    }
  }
  ctx.fillStyle = '#5cc8e6';
  for (const { d, u, halfLength, halfWidth } of track.ice) {
    ctx.beginPath();
    ctx.ellipse(x(d, u), y(d), halfWidth * wide, Math.max(1.5, (halfLength / track.length) * (h - 2 * pad)), 0, 0, 7);
    ctx.fill();
  }
  const dot = length === '' ? 1.6 : 1.1;
  for (const o of track.obstacles) {
    const d = -o.z;
    const u = o.x - track.centerX(d);
    if (d < 0 || d > track.length) continue;
    const isOn = Math.abs(u) < track.halfWidth(d);
    ctx.globalAlpha = isOn ? 1 : 0.25;
    ctx.fillStyle = o.kind === 'tree' ? '#1d7a55' : '#4b5170';
    ctx.beginPath();
    ctx.arc(x(d, u), y(d), isOn ? dot : 0.7, 0, 7);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#ff5638';
  for (const k of track.kickers) ctx.fillRect(x(k.d, k.x - track.centerX(k.d) - k.halfWidth), y(k.d) - 1.5, 2 * k.halfWidth * wide, 3);
}

// ---------------------------------------------------------------- buttons

function ride(racers: number) {
  const params = new URLSearchParams({ seed: String(seed), racers: String(racers), map: writeMix(mix) });
  if (length) params.set('length', length);
  location.href = `./index.html?${params}`;
}

get('alone').onclick = () => ride(1);
get('bots').onclick = () => ride(6);
get('new').onclick = () => {
  seed = randomSeed();
  changed();
};
seedField.onchange = () => {
  const typed = Math.trunc(Number(seedField.value));
  if (typed >= 2 && typed <= MAX_SEED) seed = typed;
  changed();
};
get('reset').onclick = () => {
  mix = usualMix(length);
  changed();
};
get('copy').onclick = async () => {
  const text = `Map settings: ${writeMix(mix) || 'standard'}; length ${length || 'test'}; map number ${seed}`;
  try {
    await navigator.clipboard.writeText(text);
    note.textContent = `Copied! ${text}`;
  } catch {
    note.textContent = text;
  }
};
new ResizeObserver(() => draw()).observe(canvas);
update();

function randomSeed() {
  return 2 + Math.floor(Math.random() * 99_998);
}

function save() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify({ mix: writeMix(mix), length, seed }));
  } catch {
    // Then they last until the page is closed.
  }
}

function load() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return;
    const { mix: m, length: l, seed: s } = saved as Record<string, unknown>;
    if (typeof m === 'string') mix = readMix(m);
    if (l === '' || isMode(l)) length = l;
    if (Number.isInteger(s) && (s as number) >= 2 && (s as number) <= MAX_SEED) seed = s as number;
  } catch {
    // Start with the standard.
  }
}

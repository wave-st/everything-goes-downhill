import { TUNING, TUNING_RANGES, type TuningKey } from './tuning';

const STORAGE = 'downhill-tuning';
const defaults = { ...TUNING };

/** Sliders for the tuning constants. Loaded only with `?debug`; changes are kept on the device. */
export function openDebugPanel() {
  load();
  const panel = document.createElement('details');
  panel.id = 'debug';
  const summary = document.createElement('summary');
  summary.textContent = 'Tuning';
  const buttons = document.createElement('div');
  const list = document.createElement('div');
  panel.append(summary, buttons, list);

  const refreshers: (() => void)[] = [];
  for (const [name, range] of Object.entries(TUNING_RANGES)) {
    const key = name as TuningKey;
    const [min, max] = range;
    const row = document.createElement('label');
    const title = document.createElement('span');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.step = String((max - min) / 200);
    const refresh = () => {
      slider.value = String(TUNING[key]);
      showValue();
    };
    const showValue = () => {
      title.textContent = `${key} ${Number(TUNING[key].toPrecision(3))}`;
      title.className = isChanged(key) ? 'changed' : '';
    };
    slider.addEventListener('input', () => {
      TUNING[key] = Number(slider.value);
      showValue();
      save();
    });
    refreshers.push(refresh);
    refresh();
    row.append(title, slider);
    list.append(row);
  }

  const button = (text: string, action: () => void) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.addEventListener('click', action);
    buttons.append(b);
    return b;
  };
  button('Reset all', () => {
    Object.assign(TUNING, defaults);
    save();
    refreshers.forEach((refresh) => refresh());
  });
  const copy = button('Copy changes', () => {
    const text = JSON.stringify(changes(), null, 2);
    const done = () => (copy.textContent = 'Copied');
    // Clipboard access needs HTTPS; otherwise show the text so it can be copied by hand.
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => prompt('Changes', text));
    else prompt('Changes', text);
  });
  document.body.append(panel);
}

/** Sliders move in steps that can miss a default by a hair; that is not a change. */
const isChanged = (key: TuningKey) =>
  Math.abs(TUNING[key] - defaults[key]) > Math.abs(defaults[key]) * 0.0005;

function changes() {
  const out: Partial<Record<TuningKey, number>> = {};
  for (const key of Object.keys(TUNING) as TuningKey[]) {
    if (isChanged(key)) out[key] = Number(TUNING[key].toPrecision(4));
  }
  return out;
}

function save() {
  try {
    localStorage.setItem(STORAGE, JSON.stringify(changes()));
  } catch {
    // Private mode: the sliders still work for this visit.
  }
}

function load() {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE) ?? '{}');
    for (const [key, value] of Object.entries(saved as object)) {
      if (key in TUNING && Number.isFinite(value)) TUNING[key as TuningKey] = value;
    }
  } catch {
    // Unreadable settings: keep the defaults.
  }
}

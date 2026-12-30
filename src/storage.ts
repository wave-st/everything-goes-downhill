/** Settings kept in the browser. Storage may be blocked or full: then nothing is remembered, and nothing breaks. */
type Place = 'localStorage' | 'sessionStorage';

export function load(key: string, place: Place = 'localStorage'): string | null {
  try {
    return globalThis[place].getItem(key);
  } catch {
    return null;
  }
}

/** Anybody may have changed it: check what comes back. Null if there is nothing readable. */
export function loadJson(key: string, place?: Place): unknown {
  try {
    return JSON.parse(load(key, place) ?? 'null');
  } catch {
    return null;
  }
}

/** Null forgets it. */
export function save(key: string, value: string | null, place: Place = 'localStorage') {
  try {
    if (value === null) globalThis[place].removeItem(key);
    else globalThis[place].setItem(key, value);
  } catch {
    // It still counts for this visit.
  }
}

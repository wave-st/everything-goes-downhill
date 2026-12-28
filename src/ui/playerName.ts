/** The player's name: remembered on this device, and shown to others in a race. */
const STORAGE = 'downhill-name';
export const MAX_NAME = 14;

const FIRST = ['Wobbly', 'Turbo', 'Soggy', 'Sir', 'Captain', 'Icy', 'Crispy', 'Dizzy', 'Mighty', 'Sneaky'];
const LAST = ['Yeti', 'Pompom', 'Waffle', 'Penguin', 'Fondue', 'Mitten', 'Goat', 'Pretzel', 'Noodle', 'Splat'];

const pick = (list: readonly string[]) => list[Math.floor(Math.random() * list.length)];

/** Plain and short: no line breaks, invisible or direction-changing characters. */
export function cleanName(text: string): string {
  const plain = text.slice(0, 200).replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim();
  return [...plain].slice(0, MAX_NAME).join('').trim() || 'Mystery Skier';
}

export function loadName(): string {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved) return cleanName(saved);
  } catch {
    // Storage is blocked: a new name every time.
  }
  const name = cleanName(`${pick(FIRST)} ${pick(LAST)}`);
  saveName(name);
  return name;
}

export function saveName(name: string) {
  try {
    localStorage.setItem(STORAGE, name);
  } catch {
    // Then it lasts for this visit only.
  }
}

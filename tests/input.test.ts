import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Input } from '../src/input';

const surface = Object.assign(new EventTarget(), { clientWidth: 400, setPointerCapture() {} });
const button = new EventTarget();
const page = Object.assign(new EventTarget(), { hidden: false });
const browser = new EventTarget();
let input: Input;

beforeEach(() => {
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', browser);
  input = new Input(surface as unknown as HTMLElement, () => {}, button as unknown as HTMLElement);
});
afterEach(() => void vi.unstubAllGlobals());

const touch = (type: string, pointerId: number, clientX = 0) =>
  surface.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX, pointerType: 'touch', button: 0 }));
const sides = () => [input.state.left, input.state.right];

it('a lone thumb changes sides once it is well past the middle, two fingers stay where they are', () => {
  touch('pointerdown', 1, 100);
  expect(sides()).toEqual([true, false]);
  touch('pointermove', 1, 210);
  expect(sides()).toEqual([true, false]);
  touch('pointermove', 1, 260);
  expect(sides()).toEqual([false, true]);

  touch('pointerdown', 2, 50);
  expect(sides()).toEqual([true, true]);
  touch('pointermove', 1, 60);
  expect(sides()).toEqual([true, true]);
  touch('pointerup', 1);
  touch('pointerup', 2);
  expect([...sides(), input.state.cancel]).toEqual([false, false, false]);
});

it('a touch that the phone takes away lets go of everything, and does not count as a jump', () => {
  touch('pointerdown', 1, 100);
  touch('pointerdown', 2, 300);
  touch('pointercancel', 2);
  expect([...sides(), input.state.cancel]).toEqual([false, false, true]);
  input.consumed();
  expect(input.state.cancel).toBe(false);
});

it('one press of the item button uses one item', () => {
  button.dispatchEvent(new Event('pointerdown'));
  expect([input.state.item, ...sides()]).toEqual([true, false, false]);
  input.consumed();
  expect(input.state.item).toBe(false);
});

import { lerp } from '../sim/math';

const hash = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const fade = (t: number) => t * t * (3 - 2 * t);

/** Smooth random hills, 0..1. With `period`, the pattern repeats after that many cells. */
export function noise(x: number, y: number, period = 0): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const wrap = (v: number) => (period ? ((v % period) + period) % period : v);
  const [x0, x1, y0, y1] = [wrap(ix), wrap(ix + 1), wrap(iy), wrap(iy + 1)];
  const tx = fade(x - ix);
  return lerp(lerp(hash(x0, y0), hash(x1, y0), tx), lerp(hash(x0, y1), hash(x1, y1), tx), fade(y - iy));
}

/** Several sizes of noise added up, 0..1. */
export function fbm(x: number, y: number, octaves: number, period = 0): number {
  let sum = 0;
  let size = 0.5;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += noise(x, y, period) * size;
    total += size;
    size *= 0.5;
    x *= 2;
    y *= 2;
    period *= 2;
  }
  return sum / total;
}

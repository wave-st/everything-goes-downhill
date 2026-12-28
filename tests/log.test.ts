import { beforeEach, describe, expect, it } from 'vitest';
import { FrameWatch, forget, log, report, scrub } from '../src/diagnostics/log';

beforeEach(forget);

describe('the log', () => {
  it('writes entries with details, and leaves out what is undefined', () => {
    log('joined', { players: 3, ping: 41.23456, route: undefined });
    expect(report({ browser: 'Test' })).toMatch(/browser: Test[\s\S]*\d joined players=3 ping=41\.235\n/);
  });

  it('keeps the newest entries and says how many are gone', () => {
    for (let i = 0; i < 5000; i++) log('tick', { i });
    const text = report({});
    expect(text).toContain('i=4999');
    expect(text).not.toContain('i=100\n');
    expect(text).toMatch(/\d+ older entries dropped/);
    expect(text.split('\n').length).toBeLessThan(2000);
  });

  it('hides addresses and room codes, and leaves times and numbers alone', () => {
    expect(scrub('candidate 192.168.1.20 5000 typ host')).toBe('candidate <ip> 5000 typ host');
    expect(scrub('at 2a02:8108:1:2::7 x')).toBe('at <ip> x');
    expect(scrub('3f2a-11.local up')).toBe('<ip> up');
    expect(scrub('/#room=ABC234 opened')).toBe('/#room=<code> opened');
    expect(scrub('main.js:12:345 at 21:14:05 ping=41.235')).toBe('main.js:12:345 at 21:14:05 ping=41.235');
  });

  it('sums up frames about every five seconds', () => {
    const watch = new FrameWatch();
    for (let i = 0; i < 310; i++) watch.add(i === 7 ? 0.2 : 1 / 60, () => ({ racers: 6 }));
    expect(report({})).toMatch(/frames fps=5\d worstMs=200 over50ms=1 racers=6/);
  });
});

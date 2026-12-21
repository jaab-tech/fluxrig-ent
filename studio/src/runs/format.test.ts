import { describe, expect, it } from 'vitest';

import { andList, liveRate, ms, runId, seconds } from './format';

describe('format', () => {
  it('joins names for a sentence', () => {
    expect(andList([])).toBe('');
    expect(andList(['in'])).toBe('in');
    expect(andList(['in', 'out'])).toBe('in and out');
    expect(andList(['in', 'out', 'error'])).toBe('in, out and error');
  });

  it('says the rate of a run going on is being measured until two reports give one', () => {
    expect(liveRate(0, 49)).toBe('measuring the rate');
    expect(liveRate(0, 0)).toBe('0.0/s');
    expect(liveRate(50, 99)).toBe('50.0/s');
  });

  it('names a run by its test case and the moment, in the characters a run id may have', () => {
    const id = runId('smoke', new Date('2026-12-09T14:05:07Z'));
    expect(id).toBe('smoke-20261209-140507');
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    // A test case that has other characters, or is long, still makes a valid id.
    const odd = runId('a b.c/' + 'x'.repeat(100), new Date('2026-12-09T14:05:07Z'));
    expect(odd).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
    expect(odd).toHaveLength(64);
  });

  it('writes a latency in the unit that reads best', () => {
    expect(ms(0)).toBe('-');
    expect(ms(undefined)).toBe('-');
    expect(ms(2.5)).toBe('2.50 ms');
    expect(ms(41.234)).toBe('41.2 ms');
    expect(ms(2500)).toBe('2.50 s');
  });

  it('writes a span of seconds', () => {
    expect(seconds(7.04)).toBe('7.0 s');
    expect(seconds(125)).toBe('2 min 5 s');
  });
});

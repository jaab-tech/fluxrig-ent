import { describe, expect, it } from 'vitest';

import { durationMs, keepChoices } from './storage';

describe('durationMs', () => {
  it('reads Go durations', () => {
    expect(durationMs('24h')).toBe(86_400_000);
    expect(durationMs('24h0m0s')).toBe(86_400_000);
    expect(durationMs('1h30m')).toBe(5_400_000);
    expect(durationMs('500ms')).toBe(500);
  });

  it('gives 0 for a text it cannot read', () => {
    expect(durationMs('')).toBe(0);
    expect(durationMs('soon')).toBe(0);
    expect(durationMs('2h later')).toBe(0);
  });
});

describe('keepChoices', () => {
  it('offers the keeps within the maximum, and the maximum', () => {
    expect(keepChoices('24h0m0s')).toEqual(['15m', '1h', '8h', '24h']);
    expect(keepChoices('2h')).toEqual(['15m', '1h', '2h']);
    expect(keepChoices('10m')).toEqual(['10m']);
  });

  it('offers none when the Mixer stores no records', () => {
    expect(keepChoices(undefined)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import { dateTime, hourMinute, timeOfDay, zoneName } from './time';

describe('the dates of Studio', () => {
  const at = new Date(2026, 11, 19, 9, 38, 32);

  it('write the date and a 24-hour time', () => {
    expect(dateTime(at)).toBe('2026-12-19 09:38:32');
    expect(dateTime(new Date(2026, 0, 2, 21, 5, 7).toISOString())).toBe('2026-01-02 21:05:07');
    expect(timeOfDay(at)).toBe('09:38:32');
    expect(hourMinute(at)).toBe('09:38');
  });

  it('keep a text that is not a date, and write nothing for nothing', () => {
    expect(dateTime('soon')).toBe('soon');
    expect(dateTime(undefined)).toBe('');
    expect(dateTime('')).toBe('');
  });

  it('name the offset of the zone', () => {
    expect(zoneName(at)).toMatch(/UTC[+-]\d\d:\d\d$/);
  });
});

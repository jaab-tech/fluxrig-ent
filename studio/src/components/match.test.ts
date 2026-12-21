import { describe, expect, it } from 'vitest';

import { lastFiled, matches } from './match';

const g = (name: string, ...dates: Array<string | undefined>) => ({ name, versions: dates.map((d) => ({ imported_at: d })) });

describe('the helpers of the lists', () => {
  it('gives the last import of a group, or nothing when the store kept no date', () => {
    expect(lastFiled(g('alpha', '2026-12-17T10:00:00Z', '2026-12-19T10:00:00Z').versions)).toBe('2026-12-19T10:00:00Z');
    expect(lastFiled(g('gamma', undefined).versions)).toBe('');
  });

  it('matches every word of the query in any field, whatever the case', () => {
    expect(matches('', ['x'])).toBe(true);
    expect(matches('ISO rtp', ['iso20022-rtp', 'ISO 20022, RTP profile'])).toBe(true);
    expect(matches('iso ascii', ['iso20022-rtp', undefined])).toBe(false);
    expect(matches('v1.2', ['ref', 'v1.10.0', 'v1.2.0'])).toBe(true);
  });
});

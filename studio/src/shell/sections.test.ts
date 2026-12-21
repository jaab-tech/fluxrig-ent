import { describe, expect, it } from 'vitest';

import { closeTo, sectionOf, sheetOpen } from './sections';

describe('what an address opens', () => {
  it.each([
    ['/topology', null, false, '/topology'],
    ['/spec/codec', null, true, '/topology'],
    ['/traffic', 'traffic', true, '/topology'],
    ['/traffic/rack-1', 'traffic', true, '/traffic'],
    ['/scenarios', 'scenarios', true, '/topology'],
    ['/scenarios/switch', 'scenarios', true, '/scenarios'],
    ['/scenarios/switch/yaml', 'scenarios', true, '/scenarios'],
    ['/runs/new', 'runs', true, '/runs'],
    ['/runs/live/driver/smoke-1', 'runs', true, '/runs'],
    ['/audit/', 'audit', true, '/topology'],
    ['/audit/12', 'audit', true, '/audit'],
    ['/logs', 'logs', true, '/topology'],
    ['/logs/lines', 'logs', true, '/logs'],
    ['/store/spec/acme/v1', 'store', true, '/store'],
    ['/mixer', 'mixer', true, '/topology'],
    ['/registry', 'registry', true, '/topology'],
    ['/unknown/thing', null, false, '/topology'],
  ])('%s: section %s, sheet %s, closes to %s', (path, section, sheet, close) => {
    expect(sectionOf(path)).toBe(section);
    expect(sheetOpen(path)).toBe(sheet);
    expect(closeTo(path)).toBe(close);
  });
});

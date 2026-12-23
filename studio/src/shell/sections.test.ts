import { describe, expect, it } from 'vitest';

import { closeTo, isWriterSection, sectionList, sectionOf, sectionsFor, sheetOpen } from './sections';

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

describe('the sections a plug-in adds', () => {
  const Icon = () => null;
  const plugins = [
    {
      name: 'test',
      sections: [
        { id: 'decode', label: 'Decode', hint: 'Read a message', icon: Icon, after: 'taps', routes: [] },
        { id: 'billing', label: 'Billing', hint: 'What the account costs', icon: Icon, writer: true, routes: [] },
        { id: 'traffic', label: 'Another traffic', hint: 'A clash', icon: Icon, routes: [] },
      ],
    },
  ];

  it('places each after the section it names, or last, and keeps a built-in id for the built-in section', () => {
    const list = sectionList(plugins);
    const ids = list.map((s) => s.id);
    expect(ids.slice(0, 3)).toEqual(['traffic', 'taps', 'decode']);
    expect(ids.at(-1)).toBe('billing');
    expect(list.find((s) => s.id === 'traffic')?.label).toBe('Traffic');
    expect(ids.filter((id) => id === 'traffic')).toHaveLength(1);
  });

  it('opens their addresses in the sheet, and keeps a reader out of a writer section', () => {
    const list = sectionList(plugins);
    expect(sectionOf('/decode', list)).toBe('decode');
    expect(sheetOpen('/decode', list)).toBe(true);
    expect(closeTo('/decode/abc', list)).toBe('/decode');
    expect(isWriterSection('billing', list)).toBe(true);
    expect(sectionsFor(false, list).map((s) => s.id)).not.toContain('billing');
  });

  it('are none in the ent build', () => {
    expect(sectionList().map((s) => s.id)).not.toContain('decode');
    expect(sectionOf('/decode')).toBeNull();
  });
});

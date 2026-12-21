import { describe, expect, it } from 'vitest';

import { applyEdits, freeVersion, getActiveTestCase, getTestCases, header, loadGears, nextVersion, parseScenario, problems, version, withVersion, type Json } from './yamlDoc';

const SCENARIO = `# The load scenario of the switch.
meta:
  name: "switch"
  version: "1.0.0"   # bumped by the release

gears:
  - name: "router"
    type: "conductor"
    config: { valet: { store: memory } }

  # The load generator
  - name: "load"
    type: "sim_load"
    config:
      run_id: "r1"
      active_test_case: "smoke"   # the default
      test_cases:
        smoke:                    # a few messages
          spec: "iso8583-v87-ascii:v3.1.1"
          seed: 7
          rate_tps: 10
          mix:
            - { use: "auth", weight: 8 }
            - { use: "reversal", weight: 2 }
        soak:
          spec: "iso8583-v87-ascii:v3.1.1"
          rate_tps: 200
      targets:
        - { name: "t1", gear_name: "src", kind: "source" }
`;

describe('yamlDoc', () => {
  it('finds the sim_load gears and reads their test cases', () => {
    const doc = parseScenario(SCENARIO);
    expect(problems(doc)).toEqual([]);
    expect(loadGears(doc)).toEqual([{ index: 1, name: 'load' }]);
    expect(Object.keys(getTestCases(doc, 1))).toEqual(['smoke', 'soak']);
    expect(getTestCases(doc, 1).smoke).toMatchObject({ seed: 7, rate_tps: 10 });
    expect(getActiveTestCase(doc, 1)).toBe('smoke');
    expect(version(doc)).toBe('1.0.0');
  });

  // The cases as a person edits them: a copy, changed, then written back.
  const edit = (text: string, change: (cases: Record<string, Record<string, unknown>>) => void, over: { active?: string; version?: string } = {}) => {
    const doc = parseScenario(text);
    const cases = structuredClone(getTestCases(doc, 1)) as Record<string, Record<string, unknown>>;
    change(cases);
    return applyEdits(text, { gear: 1, testCases: cases as Record<string, Json>, active: over.active ?? getActiveTestCase(doc, 1), version: over.version });
  };
  const diff = (a: string, b: string) => {
    const x = a.split('\n');
    const y = b.split('\n');
    return { lines: [x.length, y.length], changed: x.map((l, i) => [l, y[i]]).filter(([p, q]) => p !== q) };
  };

  it('changes a number and the version and leaves every other line exactly as it was', () => {
    const out = edit(SCENARIO, (c) => (c.smoke.rate_tps = 25), { version: '1.0.1' });
    expect(diff(SCENARIO, out)).toEqual({
      lines: [30, 30],
      changed: [
        ['  version: "1.0.0"   # bumped by the release', '  version: "1.0.1"   # bumped by the release'],
        ['          rate_tps: 10', '          rate_tps: 25'],
      ],
    });
  });

  it('keeps the quoting of a string it changes, and quotes one that needs it', () => {
    const out = edit(SCENARIO, (c) => {
      c.smoke.spec = 'other:v1.0.0';
      c.soak.spec = 'a: b';
    });
    expect(out).toContain('          spec: "other:v1.0.0"\n');
    expect(parseScenario(out).toJS().gears[1].config.test_cases.soak.spec).toBe('a: b');
    expect(diff(SCENARIO, out).changed).toHaveLength(2);
  });

  it('adds a test case as lines at the end of the others, at their indent', () => {
    const out = edit(SCENARIO, (c) => (c['smoke-copy'] = structuredClone(c.smoke)), { active: 'smoke-copy' });
    const again = parseScenario(out);
    expect(Object.keys(getTestCases(again, 1))).toEqual(['smoke', 'soak', 'smoke-copy']);
    expect(getTestCases(again, 1)['smoke-copy']).toEqual(getTestCases(again, 1).smoke);
    expect(getActiveTestCase(again, 1)).toBe('smoke-copy');
    // Every original line is still there, in order, except the changed default;
    // what is new is the case.
    const kept = SCENARIO.split('\n').filter((l) => !l.includes('active_test_case'));
    let at = 0;
    for (const line of out.split('\n')) if (line === kept[at]) at += 1;
    expect(at).toBe(kept.length);
    expect(out).toContain('      active_test_case: "smoke-copy"   # the default');
    expect(out).toContain('        smoke-copy:\n');
    expect(out).toContain('# The load generator');
    expect(out).toContain('gear_name: "src"');
  });

  it('removes a test case as its lines, and leaves the next one alone', () => {
    const out = edit(SCENARIO, (c) => delete c.smoke, { active: 'soak' });
    expect(Object.keys(getTestCases(parseScenario(out), 1))).toEqual(['soak']);
    expect(out).not.toContain('# a few messages');
    expect(out).toContain('        soak:\n          spec: "iso8583-v87-ascii:v3.1.1"\n          rate_tps: 200\n');
  });

  it('writes a test case again only when its shape changed, and not the others', () => {
    const out = edit(SCENARIO, (c) => {
      c.smoke.mix = [{ use: 'auth', weight: 10 }];
      delete c.smoke.seed;
    });
    expect(getTestCases(parseScenario(out), 1).smoke).toEqual({ spec: 'iso8583-v87-ascii:v3.1.1', rate_tps: 10, mix: [{ use: 'auth', weight: 10 }] });
    // The other case, the other gear and the targets are exactly as they were.
    for (const kept of ['        soak:\n          spec: "iso8583-v87-ascii:v3.1.1"\n          rate_tps: 200\n', '    config: { valet: { store: memory } }', '# The load generator', '        - { name: "t1", gear_name: "src", kind: "source" }']) {
      expect(out).toContain(kept);
    }
  });

  it('drops the default test case when asked', () => {
    const out = edit(SCENARIO, () => undefined, { active: '' });
    expect(out).not.toContain('active_test_case');
    expect(getActiveTestCase(parseScenario(out), 1)).toBe('');
    expect(out).toContain('# The load generator');
  });

  it('creates test_cases when the gear has none, writing the whole document', () => {
    const text = 'gears:\n  - name: load\n    type: sim_load\n    config:\n      run_id: r\n';
    const out = applyEdits(text, { gear: 0, testCases: { first: { rate_tps: 5 } }, active: 'first' });
    const again = parseScenario(out);
    expect(getTestCases(again, 0)).toEqual({ first: { rate_tps: 5 } });
    expect(getActiveTestCase(again, 0)).toBe('first');
  });

  it('writes test cases that were in flow style', () => {
    const text = 'gears:\n  - name: load\n    type: sim_load\n    config:\n      test_cases: { a: { rate_tps: 1 } }\n';
    const out = applyEdits(text, { gear: 0, testCases: { a: { rate_tps: 2 } }, active: '' });
    expect(getTestCases(parseScenario(out), 0)).toEqual({ a: { rate_tps: 2 } });
  });

  it('does not change a document it was not asked to change', () => {
    expect(edit(SCENARIO, () => undefined)).toBe(SCENARIO);
    expect(edit(SCENARIO, () => undefined, { version: '1.0.0' })).toBe(SCENARIO);
  });

  it('says what stops a document being edited', () => {
    expect(problems(parseScenario('a: [1, 2'))[0]).toBeTruthy();
    expect(problems(parseScenario('- a\n- b\n'))).toEqual(['The document is not a mapping.']);
    expect(loadGears(parseScenario('meta: {}\n'))).toEqual([]);
  });

  it('proposes the next patch version', () => {
    expect(nextVersion('1.0.0')).toBe('1.0.1');
    expect(nextVersion('v2.4.9')).toBe('v2.4.10');
    expect(nextVersion('1.0.0-rc1')).toBe('1.0.1-rc1');
    expect(nextVersion('latest')).toBe('');
  });

  it('does not write twice a comment that sits above a case it writes again', () => {
    const text = SCENARIO.replace('        soak:\n', '        # the long one\n        soak:\n');
    const out = edit(text, (c) => (c.soak.mix = [{ use: 'auth', weight: 1 }]));
    expect(out.match(/# the long one/g)).toHaveLength(1);
    expect(getTestCases(parseScenario(out), 1).soak).toMatchObject({ mix: [{ use: 'auth', weight: 1 }] });
  });

  it('writes an empty set, not a bare key, when every case is removed', () => {
    const out = edit(SCENARIO, (c) => {
      delete c.smoke;
      delete c.soak;
    }, { active: '' });
    const value = parseScenario(out).toJS().gears[1].config.test_cases;
    expect(value).toEqual({});
    expect(out).toContain('gear_name: "src"');
  });
});

describe('withVersion and freeVersion', () => {
  it('changes only the version, and leaves a document it cannot read as it is', () => {
    const text = '# c\nmeta:\n  name: a   # n\n  version: "1.0.0"   # v\n';
    expect(withVersion(text, '1.0.1')).toBe(text.replace('"1.0.0"', '"1.0.1"'));
    expect(withVersion(text, '1.0.0')).toBe(text);
    expect(withVersion(text, '')).toBe(text);
    expect(withVersion('a: [', '1.0.1')).toBe('a: [');
    expect(withVersion('meta: {}\n', '1.0.1')).toBe('meta: {}\n');
    expect(header(text)).toEqual({ name: 'a', version: '1.0.0' });
    expect(header('a: [')).toEqual({ name: '', version: '' });
  });

  it('proposes a version that no tag has', () => {
    expect(freeVersion('1.0.0', ['v1.0.1', 'v1.0.2'])).toBe('1.0.3');
    expect(freeVersion('1.0.0', [])).toBe('1.0.1');
    expect(freeVersion('one', [])).toBe('');
  });
});

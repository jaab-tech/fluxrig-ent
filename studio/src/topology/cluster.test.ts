import { describe, expect, it } from 'vitest';

import { clusterLines, clusterOf, CLUSTER_MAX_LINES, marks, mixerTip } from './cluster';
import type { EntityStats } from './metrics';

const NOW = Date.parse('2026-12-16T10:00:00Z');
const at = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
const mixer = (id: string, name: string, held: number, age: number): EntityStats => ({
  entity_id: id,
  entity_name: name,
  last_update: at(age),
  metrics: { 'flux.mixer.lease.held': { value: held, timestamp: at(age) } },
});

describe('clusterOf', () => {
  it('finds the Mixers by the lease metric and ignores the other entities', () => {
    const gear: EntityStats = { entity_id: 'g', entity_name: 'decode', last_update: at(1), metrics: { 'flux.gear.messages_in': { value: 3, timestamp: at(1) } } };
    const got = clusterOf([gear, mixer('b', 'mixer-b', 1, 1), mixer('a', 'mixer-a', 0, 1)], NOW);
    expect(got.map((m) => [m.name, m.holds, m.reporting, m.answering])).toEqual([
      ['mixer-a', false, true, false],
      ['mixer-b', true, true, false],
    ]);
  });

  it('finds no cluster for a Mixer that runs alone', () => {
    const alone: EntityStats = { entity_id: 'm', entity_name: 'mixer', last_update: at(1), metrics: { 'flux.mixer.record.entries': { value: 1, timestamp: at(1) } } };
    expect(clusterOf([alone], NOW)).toEqual([]);
  });

  it('keeps the newest entity of a Mixer that restarted', () => {
    const got = clusterOf([mixer('old', 'mixer-a', 1, 300), mixer('new', 'mixer-a', 0, 2)], NOW);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ entityId: 'new', holds: false, reporting: true });
  });

  it('does not give the lease to a Mixer that stopped reporting', () => {
    const [m] = clusterOf([mixer('c', 'mixer-c', 1, 60)], NOW);
    expect(m).toMatchObject({ holds: false, reporting: false });
    expect(marks(m)).toEqual(['not reporting']);
  });

  it('takes the lease of the Mixer that answers from its health check', () => {
    const got = clusterOf([mixer('a', 'mixer-a', 0, 4), mixer('b', 'mixer-b', 1, 4)], NOW, { entity_id: 'a', lease: { held: true } });
    expect(got.map((m) => [m.name, m.holds, m.answering])).toEqual([
      ['mixer-a', true, true],
      ['mixer-b', true, false],
    ]);
    expect(mixerTip(got[0])).toBe('Mixer mixer-a, holds the write lease: it applies every change, answered the latest health check of this Studio.');
  });
});

describe('clusterLines', () => {
  it('gives a line a Mixer up to the most the node holds', () => {
    expect(clusterLines(0)).toBe(0);
    expect(clusterLines(3)).toBe(3);
    expect(clusterLines(CLUSTER_MAX_LINES + 4)).toBe(CLUSTER_MAX_LINES);
  });
});

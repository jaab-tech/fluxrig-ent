import { describe, expect, it } from 'vitest';

import { BATCH_SECONDS, type EntityStats, formatMs, formatRate, gearMetrics, HISTORY_POINTS, portEntity, portMetrics, push, rackMetrics, wireEntity, wireMetrics } from './metrics';

const NOW = Date.parse('2026-12-09T15:00:00Z');
const ago = (s: number) => new Date(NOW - s * 1000).toISOString();

const gear = (age: number, values: Record<string, number>): EntityStats => ({
  entity_name: 'g',
  metrics: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { name: k, value: v, timestamp: ago(age) }])),
});

describe('gearMetrics', () => {
  it('divides the latest batch by the seconds of a batch', () => {
    const m = gearMetrics(gear(1, { 'flux.gear.messages_in': 500, 'flux.gear.messages_out': 250 }), NOW);
    expect(m.messagesIn).toBe(500 / BATCH_SECONDS);
    expect(m.messagesOut).toBe(250 / BATCH_SECONDS);
    expect(m.idle).toBe(false);
  });

  it('reads the mean of a batch as sum over count, and has none without a count', () => {
    expect(gearMetrics(gear(1, { 'flux.gear.processing_time_ms.sum': 118, 'flux.gear.processing_time_ms.count': 22 }), NOW).meanMs).toBeCloseTo(118 / 22);
    expect(gearMetrics(gear(1, { 'flux.gear.processing_time_ms.sum': 118, 'flux.gear.processing_time_ms.count': 0 }), NOW).meanMs).toBeUndefined();
    expect(gearMetrics(gear(1, { 'flux.gear.processing_time_ms.sum': 118 }), NOW).meanMs).toBeUndefined();
  });

  it('reads a metric of an old batch as zero: nothing is sent when nothing happens', () => {
    const m = gearMetrics(gear(600, { 'flux.gear.messages_in': 500, 'flux.gear.processing_time_ms.sum': 5, 'flux.gear.processing_time_ms.count': 5 }), NOW);
    expect(m.messagesIn).toBe(0);
    expect(m.meanMs).toBeUndefined();
    expect(m.idle).toBe(true);
    expect(m.ageSeconds).toBe(600);
  });

  it('mixes a current metric with a stale one in the same entity', () => {
    const s = gear(1, { 'flux.gear.messages_in': 50 });
    s.metrics!['flux.gear.errors'] = { value: 9, timestamp: ago(900) };
    const m = gearMetrics(s, NOW);
    expect(m.messagesIn).toBe(10);
    expect(m.errors).toBe(0);
    expect(m.idle).toBe(false);
  });

  it('does not take a clock ahead of the Mixer for a negative age', () => {
    expect(gearMetrics(gear(-3, { 'flux.gear.messages_in': 5 }), NOW).ageSeconds).toBe(0);
  });

  it('knows an entity that never reported as idle', () => {
    const m = gearMetrics(undefined, NOW);
    expect(m.idle).toBe(true);
    expect(m.ageSeconds).toBeUndefined();
  });

  it('ignores a value that is not a number and a time that is not a time', () => {
    const s: EntityStats = { metrics: { 'flux.gear.messages_in': { value: 5, timestamp: 'later' } } };
    expect(gearMetrics(s, NOW).messagesIn).toBe(0);
  });
});

describe('rackMetrics', () => {
  it('reads the bus of a Rack', () => {
    const s = gear(2, {
      'flux.nats.messages_published': 100,
      'flux.nats.messages_received': 50,
      'flux.nats.publish_latency_ms.sum': 10,
      'flux.nats.publish_latency_ms.count': 4,
    });
    const m = rackMetrics(s, NOW);
    expect(m.published).toBe(20);
    expect(m.received).toBe(10);
    expect(m.publishMeanMs).toBe(2.5);
    expect(m.idle).toBe(false);
  });
});

describe('push', () => {
  it('keeps one point for a batch and the newest points', () => {
    let h = push([], 1000, 1);
    h = push(h, 1000, 2);
    expect(h).toEqual([{ at: 1000, value: 1 }]);
    h = push(h, 500, 3);
    expect(h).toHaveLength(1);
    h = push(h, undefined, 4);
    expect(h).toHaveLength(1);
    for (let i = 0; i < HISTORY_POINTS + 10; i++) h = push(h, 2000 + i, i);
    expect(h).toHaveLength(HISTORY_POINTS);
    expect(h[h.length - 1].value).toBe(HISTORY_POINTS + 9);
  });
});

describe('format', () => {
  it('writes rates, times and sizes with the digits that matter', () => {
    expect(formatRate(0)).toBe('0');
    expect(formatRate(0.2)).toBe('0.20');
    expect(formatRate(12.34)).toBe('12.3');
    expect(formatRate(1234.5)).toBe('1235');
    expect(formatMs(undefined)).toBeUndefined();
    expect(formatMs(0.25)).toBe('250 µs');
    expect(formatMs(5.5)).toBe('5.50 ms');
    expect(formatMs(55.75)).toBe('55.8 ms');
  });
});

describe('ports and wires', () => {
  const now = Date.parse('2026-12-14T12:00:10Z');
  const at = (age: number) => new Date(now - age * 1000).toISOString();

  it('names a port and a wire as the Mixer does', () => {
    expect(portEntity('router', 'out_scheme')).toBe('router.out_scheme');
    expect(wireEntity('router', 'out_scheme', 'issuer', 'in')).toBe('router.out_scheme->issuer.in');
  });

  it('reads what passed through a port in its direction, and what a wire delivered and failed', () => {
    const port = { metrics: { 'flux.port.messages_out': { value: 250, timestamp: at(1) } } };
    expect(portMetrics(port, 'output', now)).toMatchObject({ messages: 50, errors: 0, idle: false });
    expect(portMetrics(port, 'input', now).messages).toBe(0);
    const wire = { metrics: { 'flux.wire.messages_received': { value: 100, timestamp: at(1) }, 'flux.wire.errors': { value: 10, timestamp: at(1) } } };
    expect(wireMetrics(wire, now)).toMatchObject({ messages: 20, errors: 2, idle: false });
    expect(wireMetrics({ metrics: { 'flux.wire.messages_received': { value: 100, timestamp: at(600) } } }, now)).toMatchObject({ messages: 0, idle: true });
    expect(wireMetrics(undefined, now)).toMatchObject({ messages: 0, idle: true, ageSeconds: undefined });
  });
});

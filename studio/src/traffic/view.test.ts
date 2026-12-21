import { describe, expect, it } from 'vitest';

import { earlierOf, pairs, type TrafficRecord, type Tracked } from './data';
import { applyFilters, choices, filterSummary, group, nextSort, NO_FILTERS, ORDER_SORT, presetOf, sortBy, sortRecords } from './view';

const base: TrafficRecord = { time: '2026-12-15T12:00:00Z', rack: 'r', gear: 'decode-request', port: 'out', direction: 'out', msg_id: '', named: true };
const req = (seq: number, key: string): Tracked => ({ seq, rec: { ...base, msg_id: `q${seq}`, mti: '0100', flow: 'request', key } });
const rep = (seq: number, key: string, of: string, us: number, code = '00'): Tracked => ({
  seq,
  rec: { ...base, gear: 'decode-reply', msg_id: `p${seq}`, mti: '0110', flow: 'response', key, request_id: of, round_trip_us: us, fields: [{ id: 39, value: code }] },
});

const recs = [req(0, 'A'), rep(1, 'A', 'q0', 4000), req(2, 'B'), rep(3, 'B', 'q2', 9000, '05'), req(4, 'C')];
const p = pairs(recs);
const seqs = (ts: Tracked[]) => ts.map((t) => t.seq);

describe('the traffic list', () => {
  it('filters by port, MTI, response code and pairing', () => {
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, port: 'r/decode-reply.out' }, p))).toEqual([1, 3]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, mti: '0100' }, p))).toEqual([0, 2, 4]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, code: '05' }, p))).toEqual([3]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, pairing: 'unanswered' }, p))).toEqual([4]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, pairing: 'answered' }, p))).toEqual([0, 2]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, pairing: 'replies' }, p))).toEqual([1, 3]);
    expect(seqs(applyFilters(recs, { ...NO_FILTERS, search: 'b' }, p))).toEqual([2, 3]);
  });

  it('orders by time either way, or by the slowest round trip', () => {
    expect(seqs(sortRecords(recs, 'newest', p))).toEqual([4, 3, 2, 1, 0]);
    expect(seqs(sortRecords(recs, 'oldest', p))).toEqual([0, 1, 2, 3, 4]);
    // A request takes the round trip of its reply; one with no reply goes last.
    expect(seqs(sortRecords(recs, 'slowest', p))).toEqual([3, 2, 1, 0, 4]);
  });

  it('sorts by any column, with the messages that lack a value last', () => {
    expect(seqs(sortBy(recs, { by: 'key', desc: false }, p))).toEqual([1, 0, 3, 2, 4]);
    expect(seqs(sortBy(recs, { by: 'key', desc: true }, p))).toEqual([4, 3, 2, 1, 0]);
    // Only the replies carry DE 39: the requests go last, newest first, either way.
    expect(seqs(sortBy(recs, { by: 'code', desc: false }, p))).toEqual([1, 3, 4, 2, 0]);
    expect(seqs(sortBy(recs, { by: 'code', desc: true }, p))).toEqual([3, 1, 4, 2, 0]);
    expect(seqs(sortBy(recs, { by: 'port', desc: false }, p))).toEqual([3, 1, 4, 2, 0]);
  });

  it('turns a column round on a second click, and names the presets', () => {
    expect(nextSort(ORDER_SORT.newest, 'time')).toEqual(ORDER_SORT.oldest);
    expect(nextSort(ORDER_SORT.newest, 'key')).toEqual({ by: 'key', desc: false });
    expect(nextSort(ORDER_SORT.newest, 'round_trip')).toEqual(ORDER_SORT.slowest);
    expect(presetOf({ by: 'time', desc: false })).toBe('oldest');
    expect(presetOf({ by: 'key', desc: true })).toBeNull();
  });

  it('groups by key in the order the messages are shown', () => {
    const g = group(sortRecords(recs, 'newest', p), 'key');
    expect(g.map((x) => x.label)).toEqual(['C', 'B', 'A']);
    expect(seqs(g[1].items)).toEqual([3, 2]);
    expect(group(recs, 'mti').map((x) => x.label)).toEqual(['0100', '0110']);
    expect(group(recs, 'none')).toHaveLength(1);
    // The same port on two Racks is two ports, and the list groups by Rack.
    const two = [...recs, { seq: 9, rec: { ...base, rack: 'q' } }];
    expect(choices(two).ports).toEqual(['q/decode-request.out', 'r/decode-reply.out', 'r/decode-request.out']);
    expect(group(two, 'rack').map((x) => [x.label, x.items.length])).toEqual([['r', recs.length], ['q', 1]]);
  });

  it('offers the values that arrived as choices', () => {
    expect(choices(recs)).toEqual({ ports: ['r/decode-reply.out', 'r/decode-request.out'], mtis: ['0100', '0110'], codes: ['00', '05'] });
  });
});

describe('the stored messages', () => {
  it('go below the messages held, oldest lowest, and each sighting once', () => {
    const held = [req(0, 'A'), rep(1, 'A', 'q0', 4000)];
    // Newest first, as the store gives them. q0 is held already.
    const page = [req(0, 'A').rec, { ...base, msg_id: 'old-2' }, { ...base, msg_id: 'old-1' }, { ...req(0, 'A').rec, port: 'in', direction: 'in' as const }];
    const all = earlierOf(held, page);
    expect(all.map((t) => [t.seq, t.rec.msg_id, t.rec.port])).toEqual([
      [-3, 'q0', 'in'],
      [-2, 'old-1', 'out'],
      [-1, 'old-2', 'out'],
      [0, 'q0', 'out'],
      [1, 'p1', 'out'],
    ]);
  });

  it('says in a line which filters are on', () => {
    expect(filterSummary(NO_FILTERS)).toBe('none');
    expect(filterSummary({ search: '0210', direction: 'out', port: 'decode-reply.in', mti: '0210', code: '61', pairing: 'unanswered' })).toBe(
      '"0210", emitted only, decode-reply.in, MTI 0210, code 61, requests with no reply',
    );
  });
});

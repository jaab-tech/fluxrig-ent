import { matches, placeOf, type Pairs, type Tracked } from './data';

// How the list of messages is filtered, grouped and ordered. Pure functions, so
// the sheet stays a view of them.

export type Direction = 'both' | 'in' | 'out';
export type Pairing = 'all' | 'answered' | 'unanswered' | 'replies';
export type GroupBy = 'none' | 'key' | 'mti' | 'port' | 'rack';
export type Order = 'newest' | 'oldest' | 'slowest';

export type Filters = {
  search: string;
  direction: Direction;
  port: string; // rack/gear.port, '' for every port
  mti: string; // '' for every MTI
  code: string; // '' for every response code (DE 39)
  pairing: Pairing;
};

export const NO_FILTERS: Filters = { search: '', direction: 'both', port: '', mti: '', code: '', pairing: 'all' };

const PAIRING_LABEL: Record<Pairing, string> = { all: '', answered: 'answered requests', unanswered: 'requests with no reply', replies: 'replies' };

// filterSummary says in a line which filters are on, for the folded filters.
// name writes a port as the view names it.
export function filterSummary(f: Filters, name: (place: string) => string = (p) => p): string {
  const on = [
    f.search ? `"${f.search}"` : '',
    f.direction === 'in' ? 'received only' : f.direction === 'out' ? 'emitted only' : '',
    f.port ? name(f.port) : '',
    f.mti ? `MTI ${f.mti}` : '',
    f.code ? `code ${f.code}` : '',
    PAIRING_LABEL[f.pairing],
  ].filter((x) => x !== '');
  return on.length === 0 ? 'none' : on.join(', ');
}

export const GROUP_LABEL: Record<GroupBy, string> = { none: 'No grouping', key: 'Key', mti: 'Message', port: 'Port', rack: 'Rack' };
export const ORDER_LABEL: Record<Order, string> = { newest: 'Newest first', oldest: 'Oldest first', slowest: 'Slowest round trip first' };

// responseCode is the value of DE 39, the response code, when the message has it.
export function responseCode(t: Tracked): string | undefined {
  return t.rec.fields?.find((f) => f.id === 39 && !f.sub)?.value;
}

// roundTripOf is the round trip of a message: its own, for a reply, or the one
// of its first reply, for a request.
export function roundTripOf(t: Tracked, pairs: Pairs): number | undefined {
  return t.rec.round_trip_us ?? pairs.replyOf.get(t.rec.msg_id)?.[0]?.rec.round_trip_us;
}

export function applyFilters(records: Tracked[], f: Filters, pairs: Pairs): Tracked[] {
  const search = f.search.trim();
  return records.filter((t) => {
    const r = t.rec;
    if (f.direction !== 'both' && r.direction !== f.direction) return false;
    if (f.port && placeOf(r) !== f.port) return false;
    if (f.mti && r.mti !== f.mti) return false;
    if (f.code && responseCode(t) !== f.code) return false;
    if (f.pairing === 'replies' && !r.request_id) return false;
    if (f.pairing === 'answered' && (r.flow !== 'request' || !pairs.replyOf.has(r.msg_id))) return false;
    if (f.pairing === 'unanswered' && (r.flow !== 'request' || pairs.replyOf.has(r.msg_id))) return false;
    return matches(r, search);
  });
}

export function sortRecords(records: Tracked[], order: Order, pairs: Pairs): Tracked[] {
  return sortBy(records, ORDER_SORT[order], pairs);
}

// A column of the message table, by which the list can be sorted.
export type Column = 'time' | 'port' | 'dir' | 'message' | 'code' | 'key' | 'round_trip';
export type Sort = { by: Column; desc: boolean };

export const COLUMN_LABEL: Record<Column, string> = {
  time: 'Time',
  port: 'Port',
  dir: 'Dir',
  message: 'Message',
  code: 'Code',
  key: 'Key',
  round_trip: 'Round trip',
};

// The orders of the menu, as sorts by a column.
export const ORDER_SORT: Record<Order, Sort> = {
  newest: { by: 'time', desc: true },
  oldest: { by: 'time', desc: false },
  slowest: { by: 'round_trip', desc: true },
};

// presetOf names the order of the menu that a sort is, if any.
export function presetOf(s: Sort): Order | null {
  return (Object.keys(ORDER_SORT) as Order[]).find((o) => ORDER_SORT[o].by === s.by && ORDER_SORT[o].desc === s.desc) ?? null;
}

// nextSort is the sort after a click on a column header: the same column turns
// round; a new one starts with its newest, its slowest, or A to Z.
export function nextSort(s: Sort, by: Column): Sort {
  if (s.by === by) return { by, desc: !s.desc };
  return { by, desc: by === 'time' || by === 'round_trip' };
}

function valueOf(t: Tracked, by: Column, pairs: Pairs): string | number | undefined {
  switch (by) {
    case 'time':
      return t.seq;
    case 'port':
      return placeOf(t.rec);
    case 'dir':
      return t.rec.direction;
    case 'message':
      return t.rec.mti ?? t.rec.protocol;
    case 'code':
      return responseCode(t);
    case 'key':
      return t.rec.key;
    case 'round_trip':
      return roundTripOf(t, pairs);
  }
}

// sortBy sorts the messages by a column. A message with no value in the
// column goes last either way, and a tie keeps the newest first.
export function sortBy(records: Tracked[], sort: Sort, pairs: Pairs): Tracked[] {
  const keyed = records.map((t) => ({ t, v: valueOf(t, sort.by, pairs) }));
  keyed.sort((a, b) => {
    const am = a.v === undefined || a.v === '';
    const bm = b.v === undefined || b.v === '';
    if (am || bm) return am && bm ? b.t.seq - a.t.seq : am ? 1 : -1;
    const c =
      typeof a.v === 'number' && typeof b.v === 'number'
        ? a.v - b.v
        : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
    return (sort.desc ? -c : c) || b.t.seq - a.t.seq;
  });
  return keyed.map((k) => k.t);
}

export type Group = { id: string; label: string; items: Tracked[] };

function groupKey(t: Tracked, by: GroupBy): string {
  switch (by) {
    case 'key':
      return t.rec.key || '';
    case 'mti':
      return t.rec.mti || '';
    case 'port':
      return placeOf(t.rec);
    case 'rack':
      return t.rec.rack;
    default:
      return '';
  }
}

// group splits the ordered records into groups, in the order each group first
// appears, so the order chosen for the messages also orders the groups.
export function group(records: Tracked[], by: GroupBy): Group[] {
  if (by === 'none') return [{ id: '', label: '', items: records }];
  const groups = new Map<string, Group>();
  for (const t of records) {
    const k = groupKey(t, by);
    let g = groups.get(k);
    if (!g) {
      g = { id: k, label: k || (by === 'key' ? 'No key' : 'None'), items: [] };
      groups.set(k, g);
    }
    g.items.push(t);
  }
  return [...groups.values()];
}

// choices lists the values a filter can take, from what arrived.
export function choices(records: Tracked[]): { ports: string[]; mtis: string[]; codes: string[] } {
  const ports = new Set<string>();
  const mtis = new Set<string>();
  const codes = new Set<string>();
  for (const t of records) {
    ports.add(placeOf(t.rec));
    if (t.rec.mti) mtis.add(t.rec.mti);
    const c = responseCode(t);
    if (c) codes.add(c);
  }
  return { ports: [...ports].sort(), mtis: [...mtis].sort(), codes: [...codes].sort() };
}

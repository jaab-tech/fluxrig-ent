import type { components } from '../api/schema';
import type { Rack } from '../topology/state';

export type Entry = components['schemas']['api.RecordEntry'];

// One record as the screen shows it. The Mixer's own events carry these fields;
// a record a producer wrote may carry none of them and is still listed.
export type Row = {
  seq: number;
  time: string;
  subject: string;
  type: string;
  action: string;
  actor: string;
  object: string;
  outcome: string;
  reason: string;
  attrs: Record<string, string>;
  // The record as it is, for the detail.
  raw: unknown;
};

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function toRow(e: Entry): Row {
  // The spec types the payload as bytes; the Mixer answers with the JSON itself.
  const raw: unknown = e.record ?? e.record_raw ?? '';
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const attrs: Record<string, string> = {};
  if (o.attrs && typeof o.attrs === 'object') {
    for (const [k, v] of Object.entries(o.attrs as Record<string, unknown>)) attrs[k] = String(v);
  }
  return {
    seq: e.seq ?? 0,
    time: e.time ?? '',
    subject: e.subject ?? '',
    type: text(o.type),
    action: text(o.action),
    actor: text(o.actor),
    object: text(o.object),
    outcome: text(o.outcome),
    reason: text(o.reason),
    attrs,
    raw,
  };
}

// The name of the Rack that a machine ID or a name stands for.
export function rackNames(racks: Rack[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of racks) {
    if (!r.name) continue;
    out.set(r.name, r.name);
    if (r.machine_id) out.set(r.machine_id, r.name);
  }
  return out;
}

// A record is about a Rack when it names it, by name or machine ID, as its
// object, as who acted, or in its attributes.
export function concerns(row: Row, rack: string, names: Map<string, string>): boolean {
  const mentions = [row.object, row.actor.replace(/^rack:/, ''), row.attrs.rack, row.attrs.rack_id];
  return mentions.some((m) => !!m && (names.get(m) ?? m) === rack);
}

export const RANGES = [
  { value: 'hour', label: 'Last hour', ms: 3_600_000 },
  { value: 'day', label: 'Last 24 hours', ms: 86_400_000 },
  { value: 'week', label: 'Last 7 days', ms: 604_800_000 },
  { value: 'all', label: 'Everything', ms: 0 },
] as const;

export const KINDS = [
  { value: 'management', label: 'Changes' },
  { value: 'access', label: 'Sign-ins and reads' },
  { value: 'data', label: 'Traffic records' },
  { value: '', label: 'All kinds' },
] as const;

// What the Mixer is asked for: the time range and the kind. The rest is
// filtered on what comes back.
export function query(range: string, kind: string, now: number): { from?: string; attr?: string[] } {
  const ms = RANGES.find((r) => r.value === range)?.ms ?? 0;
  return {
    ...(ms > 0 ? { from: new Date(now - ms).toISOString() } : {}),
    ...(kind ? { attr: [`type=${kind}`] } : {}),
  };
}

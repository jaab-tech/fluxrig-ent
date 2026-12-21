import { useEffect, useState } from 'react';

import { checkSessionAfterStreamError } from '../api/client';

// The most records the browser keeps. Past it the oldest go.
export const TRAFFIC_KEEP = 500;
// How often the records that arrived are added to the page, so a burst costs
// one render and not one each.
export const TRAFFIC_FLUSH_MS = 250;
const TRAFFIC_URL = '/studio/api/traffic/live';

export type TrafficField = {
  id: number;
  sub?: string;
  alias?: string;
  value: string;
  masked?: boolean;
  name?: string;
  meaning?: string;
  value_name?: string;
};

// A gear the message crossed, from its path.
// The Rack names the hops on itself; a hop on another Rack has its ids only.
export type TrafficHop = { gear_id: string; port_id?: string; gear?: string; port?: string; at: string };

// TrafficRecord is one message that crossed a tapped port, as Studio sends it:
// the Rack's record with the fields named from the spec. A gear that knows no
// spec gives the message itself: its metadata, and its payload (data) only
// when the tap is clear.
export type TrafficRecord = {
  time: string;
  rack: string;
  gear: string;
  port?: string;
  direction: 'in' | 'out';
  msg_id: string;
  ref_id?: string;
  trace_id?: string;
  src_gear?: string;
  flags?: number;
  made?: string;
  path?: TrafficHop[];
  // The scenario the Rack ran when it saw the message, as the store names it:
  // name:version. A Rack of an earlier release leaves it out.
  scenario_urn?: string;
  metadata?: Record<string, string>;
  data?: unknown;
  payload_withheld?: boolean;
  protocol?: string;
  spec_id?: string;
  spec_version?: string;
  spec_hash?: string;
  mti?: string;
  mti_name?: string;
  fields?: TrafficField[];
  raw_hex?: string;
  raw_withheld?: boolean;
  // The fluxMSG as the bus encodes it, in CBOR diagnostic notation, and in a
  // clear record its CBOR bytes in hex. A masked envelope leaves out the data
  // and the raw payload.
  envelope?: string;
  envelope_masked?: boolean;
  envelope_hex?: string;
  truncated?: boolean;
  clear?: boolean;
  flow?: 'request' | 'response';
  key?: string;
  request_id?: string;
  round_trip_us?: number;
  error?: string;
  dropped?: number;
  named: boolean;
};

export type TapRefusal = { rack?: string; gear: string; port: string; status: number; code?: string; error: string };

// where names the port of a record, as a wire does: gear.port.
export function where(rec: TrafficRecord): string {
  return rec.port ? `${rec.gear}.${rec.port}` : rec.gear;
}

// placeOf names the port of a record with its Rack: rack/gear.port. The
// list keys its port filter, groups and order by it, so the same port on two
// Racks stays two ports.
export function placeOf(rec: TrafficRecord): string {
  return `${rec.rack}/${where(rec)}`;
}

export type Tracked = { seq: number; rec: TrafficRecord };

export type TrafficStream = {
  // connected is whether the stream is open now; opened, whether it ever was.
  connected: boolean;
  opened: boolean;
  records: Tracked[];
  received: number;
  // perSecond counts the records by the second this browser received them,
  // for the last HISTOGRAM_SECONDS: unlike records, it keeps every arrival.
  perSecond: Map<number, number>;
  // dropped counts the records lost on the way: by the Rack, over its rate
  // cap, and by the Mixer, because this browser fell behind.
  droppedByRack: number;
  droppedByMixer: number;
  refused: TapRefusal[];
  // opensTaps is false when the Mixer only follows the taps that are open,
  // as it does for a read session.
  opensTaps: boolean;
  // withheld is true when the Mixer dropped records of a clear tap, because
  // this session can only read and gets masked records only.
  withheld: boolean;
};

// trafficURL names the stream of some ports: of a Rack, each as gear.port,
// or of any Rack (rack empty), each as rack/gear.port.
export function trafficURL(rack: string, ports: string[], clear: boolean, keep = ''): string {
  const q = new URLSearchParams(rack ? { rack } : {});
  for (const p of ports) q.append('port', p);
  if (clear) q.set('clear', 'true');
  if (keep) q.set('keep', keep);
  return `${TRAFFIC_URL}?${q.toString()}`;
}

// useTraffic follows the records of some ports: gear.port of one Rack, or
// rack/gear.port of any Rack when rack is empty.
// Studio opens and renews their taps while the stream is open, and the Rack stops copying a
// little after the last browser leaves. keep, a duration such as 1h, asks the
// Mixer to keep the records; Studio sends it and clear when it opens the taps,
// and a renewal changes neither.
export function useTraffic(rack: string, ports: string[], clear: boolean, keep = ''): TrafficStream {
  const [connected, setConnected] = useState(false);
  const [opened, setOpened] = useState(false);
  const [records, setRecords] = useState<Tracked[]>([]);
  const [received, setReceived] = useState(0);
  const [perSecond, setPerSecond] = useState<Map<number, number>>(() => new Map());
  const [droppedByRack, setDroppedByRack] = useState(0);
  const [droppedByMixer, setDroppedByMixer] = useState(0);
  const [refused, setRefused] = useState<TapRefusal[]>([]);
  const [opensTaps, setOpensTaps] = useState(true);
  const [withheld, setWithheld] = useState(false);
  const key = ports.join('\n');

  useEffect(() => {
    if (typeof EventSource === 'undefined' || key === '') return;
    const es = new EventSource(trafficURL(rack, key.split('\n'), clear, keep), { withCredentials: true });
    let queue: Tracked[] = [];
    let next = 0;
    let arrived = 0;
    let bySecond = new Map<number, number>();
    let lostAtRack = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const batch = queue;
      const n = arrived;
      const lost = lostAtRack;
      const counted = bySecond;
      queue = [];
      arrived = 0;
      bySecond = new Map();
      lostAtRack = 0;
      setRecords((prev) => [...prev, ...batch].slice(-TRAFFIC_KEEP));
      setReceived((r) => r + n);
      setPerSecond((prev) => addCounts(prev, counted, Math.floor(Date.now() / 1000)));
      if (lost > 0) setDroppedByRack((d) => d + lost);
    };
    es.onopen = () => {
      setConnected(true);
      setOpened(true);
    };
    es.onerror = () => {
      setConnected(false);
      checkSessionAfterStreamError();
    };
    // The browser fires an "open" event of its own when it connects, with no
    // data. The Mixer's "open" event carries the taps it could not open.
    es.addEventListener('open', (e) => {
      setConnected(true);
      setOpened(true);
      const data = (e as MessageEvent<unknown>).data;
      if (typeof data !== 'string') return;
      const open = JSON.parse(data) as { refused?: TapRefusal[] | null; opens_taps?: boolean };
      setRefused(open.refused ?? []);
      setOpensTaps(open.opens_taps !== false);
    });
    es.addEventListener('refused', (e) => {
      const ref = JSON.parse((e as MessageEvent<string>).data) as TapRefusal;
      setRefused((prev) => [...prev.filter((r) => r.gear !== ref.gear || r.port !== ref.port), ref]);
    });
    es.addEventListener('record', (e) => {
      const rec = JSON.parse((e as MessageEvent<string>).data) as TrafficRecord;
      queue.push({ seq: next++, rec });
      arrived++;
      const second = Math.floor(Date.now() / 1000);
      bySecond.set(second, (bySecond.get(second) ?? 0) + 1);
      lostAtRack += rec.dropped ?? 0;
      if (queue.length > TRAFFIC_KEEP) queue = queue.slice(-TRAFFIC_KEEP);
      timer ??= setTimeout(flush, TRAFFIC_FLUSH_MS);
    });
    es.addEventListener('dropped', (e) => {
      setDroppedByMixer((n) => n + (JSON.parse((e as MessageEvent<string>).data) as { count: number }).count);
    });
    es.addEventListener('withheld', () => setWithheld(true));
    return () => {
      es.close();
      clearTimeout(timer);
    };
  }, [rack, key, clear, keep]);

  return { connected, opened, records, received, perSecond, droppedByRack, droppedByMixer, refused, opensTaps, withheld };
}

// HISTOGRAM_SECONDS is how far back the histogram of the traffic view counts.
export const HISTOGRAM_SECONDS = 120;

// addCounts adds the counts of a batch to the counts per second, and drops the
// seconds older than HISTOGRAM_SECONDS before now.
export function addCounts(prev: Map<number, number>, batch: Map<number, number>, now: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const [s, n] of prev) if (s > now - HISTOGRAM_SECONDS) out.set(s, n);
  for (const [s, n] of batch) if (s > now - HISTOGRAM_SECONDS) out.set(s, (out.get(s) ?? 0) + n);
  return out;
}

// Pairs joins the replies to their requests by the Rack's pairing: a reply
// names the message id of the request it answers.
export type Pairs = {
  // replyOf gives the replies of a request, by its message id: the first
  // sighting of each on each gear.
  replyOf: Map<string, Tracked[]>;
  // requestOf gives the request a reply answers, when the browser still has it.
  requestOf: Map<string, Tracked>;
};

export function pairs(records: Tracked[]): Pairs {
  const byMsg = new Map<string, Tracked>();
  for (const t of records) if (!byMsg.has(t.rec.msg_id)) byMsg.set(t.rec.msg_id, t);
  const replyOf = new Map<string, Tracked[]>();
  const requestOf = new Map<string, Tracked>();
  for (const t of records) {
    const req = t.rec.request_id;
    if (!req) continue;
    // A gear tapped on both sides shows each reply twice. The first sighting
    // on a gear stands for it, as the Rack pairs on first sightings.
    const seen = replyOf.get(req) ?? [];
    if (!seen.some((r) => r.rec.gear === t.rec.gear)) replyOf.set(req, [...seen, t]);
    const r = byMsg.get(req);
    if (r) requestOf.set(t.rec.msg_id, r);
  }
  return { replyOf, requestOf };
}

// roundTrip writes a round trip given in microseconds.
export function roundTrip(us: number | undefined): string {
  if (us === undefined) return '';
  if (us < 1000) return `${us} µs`;
  if (us < 1_000_000) return `${(us / 1000).toFixed(us < 10_000 ? 2 : 1)} ms`;
  return `${(us / 1_000_000).toFixed(2)} s`;
}

// hexRows splits a frame written in hexadecimal into rows of 16 bytes, each
// with its offset, its bytes and the bytes that print as ASCII.
export function hexRows(hex: string): Array<{ offset: string; bytes: string; text: string }> {
  const rows = [];
  for (let i = 0; i < hex.length; i += 32) {
    const chunk = hex.slice(i, i + 32);
    const pairsOf = chunk.match(/../g) ?? [];
    rows.push({
      offset: (i / 2).toString(16).padStart(4, '0'),
      bytes: pairsOf.join(' '),
      text: pairsOf
        .map((p) => {
          const c = parseInt(p, 16);
          return c >= 0x20 && c < 0x7f ? String.fromCharCode(c) : '.';
        })
        .join(''),
    });
  }
  return rows;
}

// fieldLabel names a field: its spec name, its alias, or its number.
export function fieldLabel(f: TrafficField): string {
  return f.name || f.alias || `Field ${f.id}`;
}

// matches says whether a record holds the search: its MTI, its message name,
// its correlation key, or a field name or value.
export function matches(rec: TrafficRecord, search: string): boolean {
  if (!search) return true;
  const s = search.toLowerCase();
  const hay = [
    rec.mti,
    rec.mti_name,
    rec.key,
    where(rec),
    rec.trace_id,
    ...(rec.fields ?? []).flatMap((f) => [f.name, f.alias, f.value, f.value_name]),
    ...Object.entries(rec.metadata ?? {}).flat(),
  ];
  return hay.some((v) => v !== undefined && v.toLowerCase().includes(s));
}

const STORED_URL = '/studio/api/traffic/stored';
// How many stored records one "load earlier" reads, and the most the browser
// holds beside the live ones.
export const STORED_PAGE = 200;
// The stored messages a traffic view shows as it opens, before the first live
// one arrives.
export const STORED_RECENT = 50;
export const STORED_KEEP = 2000;

export type StoredPage = { records: TrafficRecord[]; more: boolean };

// storedURL names the records the Mixer stores for some ports, named as
// trafficURL names them, seen before to (an RFC 3339 time; empty is now).
export function storedURL(rack: string, ports: string[], to = '', limit = STORED_PAGE): string {
  const q = new URLSearchParams(rack ? { rack } : {});
  for (const p of ports) q.append('port', p);
  if (to) q.set('to', to);
  q.set('limit', String(limit));
  return `${STORED_URL}?${q.toString()}`;
}

// readStored reads a page of stored records, newest first. It throws with the
// Mixer's answer when the read fails.
export async function readStored(rack: string, ports: string[], to = '', limit = STORED_PAGE): Promise<StoredPage> {
  const r = await fetch(storedURL(rack, ports, to, limit), { credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.text()).trim() || `the Mixer answered ${r.status}`);
  const page = (await r.json()) as Partial<StoredPage>;
  return { records: page.records ?? [], more: page.more ?? false };
}

// sighting names one sighting of a message: the same message on the same port.
export function sighting(r: TrafficRecord): string {
  return `${r.msg_id}|${r.gear}|${r.port}|${r.direction}`;
}

// earlierOf adds a page of stored records, newest first, below the records
// held: each gets a seq lower than every seq held, the older the lower, so the
// order by arrival is the order in time. The live records count from 0 up. A
// stored record that is held already is not added twice.
export function earlierOf(held: Tracked[], page: TrafficRecord[]): Tracked[] {
  const seen = new Set(held.map((t) => sighting(t.rec)));
  let low = held.reduce((m, t) => Math.min(m, t.seq), 0);
  const added = page.filter((rec) => !seen.has(sighting(rec))).map((rec) => ({ seq: --low, rec }));
  return [...added.reverse(), ...held];
}

// diagLines lays out CBOR diagnostic notation with one map entry or array
// item to a line, indented by depth. Text and byte strings stay as they are.
export function diagLines(diag: string): string {
  let out = '';
  let depth = 0;
  let quote = '';
  const pad = () => '\n' + '  '.repeat(depth);
  for (let i = 0; i < diag.length; i++) {
    const c = diag[i];
    if (quote) {
      out += c;
      if (c === '\\') out += diag[++i] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
      out += c;
    } else if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      if (diag[i + 1] === close) {
        out += c + close;
        i++;
      } else {
        depth++;
        out += c + pad();
      }
    } else if (c === '}' || c === ']') {
      depth--;
      out += pad() + c;
    } else if (c === ',') {
      out += ',' + pad();
      if (diag[i + 1] === ' ') i++;
    } else {
      out += c;
    }
  }
  return out;
}

const MESSAGE_URL = '/studio/api/traffic/message';

// readMessage reads every record the Mixer stores of one message, on any Rack
// and port, with the messages it pairs with, oldest first. It throws with the
// Mixer's answer when the read fails.
export async function readMessage(id: string): Promise<TrafficRecord[]> {
  const r = await fetch(`${MESSAGE_URL}?${new URLSearchParams({ id }).toString()}`, { credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.text()).trim() || `the Mixer answered ${r.status}`);
  const body = (await r.json()) as { records?: TrafficRecord[] };
  return body.records ?? [];
}

// gap writes the time from one hop to the next, in the unit that fits it:
// two hops on one Rack are often microseconds apart.
export function gap(from: string, to: string): string {
  const ns = nanosBetween(from, to);
  return ns === null ? '' : `+${span(ns)}`;
}

// nanosBetween is the time from one RFC 3339 time to another, in
// nanoseconds. Date.parse keeps only milliseconds, so the fraction of the
// second is read apart. null when either time does not parse.
export function nanosBetween(from: string, to: string): number | null {
  const a = splitTime(from);
  const b = splitTime(to);
  if (!a || !b) return null;
  return (b.seconds - a.seconds) * 1e9 + (b.nanos - a.nanos);
}

function splitTime(t: string): { seconds: number; nanos: number } | null {
  const m = /^(.*T\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(t);
  if (!m) return null;
  const ms = Date.parse(m[1] + m[3]);
  if (Number.isNaN(ms)) return null;
  return { seconds: ms / 1000, nanos: Number((m[2] ?? '').padEnd(9, '0')) };
}

// span writes a duration in nanoseconds with three significant digits at most.
export function span(ns: number): string {
  const abs = Math.abs(ns);
  const fit = (v: number, unit: string) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ${unit}`;
  if (abs < 1e3) return `${ns} ns`;
  if (abs < 1e6) return fit(ns / 1e3, 'µs');
  if (abs < 1e9) return fit(ns / 1e6, 'ms');
  return `${(ns / 1e9).toFixed(2)} s`;
}

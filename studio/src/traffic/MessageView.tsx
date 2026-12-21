import { useEffect, useState } from 'react';

import { when } from '../runs/format';
import { pairs, readMessage, sighting, where, type TrafficRecord, type Tracked } from './data';
import { Detail } from './Detail';

export type Loaded = { records: TrafficRecord[]; reading: boolean; error?: string };

// A message ID is a fluxID, a UUID, in the forms the Mixer reads: with or
// without hyphens, braces or urn:uuid:. Anything else names no message, so the
// page says so and does not ask the store.
export function isMessageID(id: string): boolean {
  let v = id.trim().toLowerCase();
  if (v.startsWith('urn:uuid:')) v = v.slice('urn:uuid:'.length);
  else if (v.startsWith('{') && v.endsWith('}')) v = v.slice(1, -1);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v) || /^[0-9a-f]{32}$/.test(v);
}

// merged adds the records read from the store to the ones held, each sighting
// once, oldest first.
function merged(held: TrafficRecord[], read: TrafficRecord[]): TrafficRecord[] {
  const seen = new Set(held.map(sighting));
  return [...held, ...read.filter((r) => !seen.has(sighting(r)))].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

// useMessage shows at once the records held of a message, and adds what the
// Mixer's store keeps of it.
export function useMessage(id: string, held: TrafficRecord[]): Loaded {
  const valid = isMessageID(id);
  const [loaded, setLoaded] = useState<Loaded>(() => ({ records: held, reading: valid }));
  useEffect(() => {
    if (!valid) return;
    let live = true;
    readMessage(id)
      .then((read) => {
        if (live) setLoaded((l) => ({ records: merged(l.records, read), reading: false }));
      })
      .catch((e: unknown) => {
        if (live) setLoaded((l) => ({ ...l, reading: false, error: e instanceof Error ? e.message : String(e) }));
      });
    return () => {
      live = false;
    };
  }, [id, valid]);
  return loaded;
}

export type Shown = { tracked: Tracked[]; sightings: Tracked[]; current?: Tracked };

// shownOf says which record of a message is shown: the one chosen, or else
// the sighting the view was opened on, or else the first port that saw it.
export function shownOf(loaded: Loaded, id: string, selected: number | null, first?: TrafficRecord): Shown {
  const tracked: Tracked[] = loaded.records.map((rec, seq) => ({ seq, rec }));
  const sightings = tracked.filter((t) => t.rec.msg_id === id);
  const opened = first ? sightings.find((t) => sighting(t.rec) === sighting(first)) : undefined;
  return { tracked, sightings, current: tracked.find((t) => t.seq === selected) ?? opened ?? sightings[0] ?? tracked[0] };
}

// MessageView is one message over the whole sheet: every port that saw it,
// on any Rack, and the messages it pairs with. The message page shows it, and
// so does the traffic view when a message is expanded.
export function MessageView({
  id,
  loaded,
  shown,
  onSelect,
}: {
  id: string;
  loaded: Loaded;
  shown: Shown;
  onSelect: (seq: number) => void;
}) {
  const valid = isMessageID(id);
  const { tracked, sightings, current } = shown;
  return (
    <>
      {!id ? (
        <p role="alert" className="alert alert-warning text-sm">
          The address does not name a message.
        </p>
      ) : null}
      {loaded.reading && tracked.length === 0 ? <span className="loading loading-spinner" role="status" aria-label="Reading the message" /> : null}
      {id && !valid ? (
        <p role="alert" className="alert alert-warning text-sm">
          {id} is not a message ID. A message ID is the fluxID that the traffic view shows.
        </p>
      ) : null}
      {valid && !loaded.reading && tracked.length === 0 ? (
        <p role="alert" className="alert alert-warning text-sm">
          {loaded.error
            ? `The stored messages cannot be read: ${loaded.error}`
            : `The Mixer stores no message ${id}. It stores the messages of a port only while a tap with a keep is open on it, and only for that keep. A message shown live in the traffic view stays in that view: Expand it there, or open it in a new tab from there.`}
        </p>
      ) : null}
      {sightings.length > 1 ? (
        <nav aria-label="Seen at" className="flex flex-wrap items-center gap-2 text-sm print:hidden">
          <span className="text-base-content/70">Seen at</span>
          {sightings.map((t) => (
            <button
              key={t.seq}
              type="button"
              className={`btn btn-xs ${t === current ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={t === current}
              onClick={() => onSelect(t.seq)}
              title={when(t.rec.time)}
            >
              {t.rec.rack} {where(t.rec)} {t.rec.direction}
            </button>
          ))}
        </nav>
      ) : null}
      {current ? (
        <div className="rounded bg-base-100">
          <Detail t={current} pairing={pairs(tracked)} onSelect={onSelect} whole />
        </div>
      ) : null}
    </>
  );
}

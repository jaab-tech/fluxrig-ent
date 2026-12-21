import type { Pairs, TrafficRecord } from './data';

// The messages that a traffic view hands to a page of their own, in the
// browser's local storage, which every tab of the same origin reads. Only the
// latest few are kept.
const HANDOFF_KEY = 'fluxrig-studio.messages';
const HANDOFF_MAX = 20;

type HandOff = { id: string; records: TrafficRecord[] };

function readHandOffs(): HandOff[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HANDOFF_KEY) ?? '[]');
    return Array.isArray(v) ? (v as HandOff[]) : [];
  } catch {
    return [];
  }
}

// heldOf is a message with the messages it pairs with: its request and its
// replies, as the traffic view holds them.
export function heldOf(rec: TrafficRecord, pairing: Pairs): TrafficRecord[] {
  const request = pairing.requestOf.get(rec.msg_id);
  const replies = pairing.replyOf.get(rec.msg_id) ?? [];
  return [rec, ...(request ? [request.rec] : []), ...replies.map((r) => r.rec)];
}

// handOff keeps a message, and the messages it pairs with, for the page that
// shows it. A browser that keeps nothing leaves the page to read the store.
export function handOff(records: TrafficRecord[]): void {
  const id = records[0]?.msg_id;
  if (!id) return;
  const kept = [{ id, records }, ...readHandOffs().filter((h) => h.id !== id)].slice(0, HANDOFF_MAX);
  try {
    localStorage.setItem(HANDOFF_KEY, JSON.stringify(kept));
  } catch {
    // Full or refused: the page reads the store instead.
  }
}

export function handedOff(id: string): TrafficRecord[] | undefined {
  return readHandOffs().find((h) => h.id === id)?.records;
}

// messagePath is the address of the page of one message: its fluxID is
// enough to find it again in the Mixer's store, on any Rack and port.
export function messagePath(rec: TrafficRecord): string {
  return idPath(rec.msg_id);
}

// idPath is the address of the page of the message with this fluxID.
export function idPath(fluxID: string): string {
  return `/id/${encodeURIComponent(fluxID)}`;
}

// scenarioPath is the page of the scenario version a record names, from its
// URN, name:version.
export function scenarioPath(urn: string): string {
  const at = urn.lastIndexOf(':');
  const name = at > 0 ? urn.slice(0, at) : urn;
  const tag = at > 0 ? urn.slice(at + 1) : '';
  return `/scenarios/${encodeURIComponent(name)}${tag ? `?${new URLSearchParams({ v: tag }).toString()}` : ''}`;
}

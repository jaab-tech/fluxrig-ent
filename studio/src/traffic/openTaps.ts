import { useEffect, useState } from 'react';

import { api } from '../api/client';

// An open tap: a port of a gear whose messages the Rack copies while it lives.
// A viewer part (expires) sends the messages live to the traffic view. A
// scenario part (scenarioKeepMs) only stores them: with no viewer, no message
// arrives live.
export type OpenTap = {
  gear: string;
  port: string;
  clear: boolean;
  expires?: string;
  // How long the Mixer keeps the records the viewers asked for, in ms.
  keepMs?: number;
  // The keep the scenario declares, in ms. A viewer cannot lower it or close it.
  scenarioKeepMs?: number;
  scenarioClear?: boolean;
  // How many viewers hold the tap open. Each traffic view that watches the
  // port is one; the tap stays open while one of them renews it.
  viewers?: number;
};

// live says the messages of the tap arrive live in the traffic view now.
export function live(tap: OpenTap | undefined): boolean {
  return tap?.expires !== undefined;
}

// fromScenario says the scenario taps the port.
export function fromScenario(tap: OpenTap | undefined): boolean {
  return (tap?.scenarioKeepMs ?? 0) > 0;
}

// pointOf names a port of a gear as a wire does: gear.port. Neither name has
// a dot.
export function pointOf(gear: string, port: string): string {
  return `${gear}.${port}`;
}

// splitPoint reads gear.port, or gives undefined.
export function splitPoint(point: string): { gear: string; port: string } | undefined {
  const parts = point.split('.');
  return parts.length === 2 && parts[0] && parts[1] ? { gear: parts[0], port: parts[1] } : undefined;
}

// rackPointOf writes a port of a gear on a Rack as rack/gear.port.
export function rackPointOf(rack: string, gear: string, port: string): string {
  return `${rack}/${gear}.${port}`;
}

// splitRackPoint reads rack/gear.port, or gives undefined.
export function splitRackPoint(point: string): { rack: string; gear: string; port: string } | undefined {
  const at = point.indexOf('/');
  if (at <= 0) return undefined;
  const p = splitPoint(point.slice(at + 1));
  return p && !p.port.includes('/') && !p.gear.includes('/') ? { rack: point.slice(0, at), ...p } : undefined;
}

// OpenTaps are the taps open on each Rack, by Rack and by port (gear.port). A
// Rack that did not answer is absent, so absent means "not known", not "no
// tap".
export type OpenTaps = Map<string, Map<string, OpenTap>>;

// How often the open taps are read again. A tap lives for minutes and is
// renewed at half its life, so this sees a new one, or one that ended, soon.
export const OPEN_TAPS_EVERY_MS = 15_000;

export async function readOpenTaps(racks: string[]): Promise<OpenTaps> {
  const out: OpenTaps = new Map();
  await Promise.all(
    racks.map(async (rack) => {
      const r = await api.GET('/racks/{rack}/taps', { params: { path: { rack } } }).catch(() => null);
      if (!r?.data) return;
      const byPort = new Map<string, OpenTap>();
      for (const t of r.data.taps ?? [])
        if (t.gear && t.port)
          byPort.set(pointOf(t.gear, t.port), {
            gear: t.gear,
            port: t.port,
            clear: t.clear === true,
            expires: t.expires || undefined,
            keepMs: t.keep_ms || undefined,
            scenarioKeepMs: t.scenario_keep_ms || undefined,
            scenarioClear: t.scenario_clear === true || undefined,
            viewers: t.viewers || undefined,
          });
      out.set(rack, byPort);
    }),
  );
  return out;
}

// useOpenTaps reads the open taps of the Racks named, again every
// OPEN_TAPS_EVERY_MS while the page shows them.
export function useOpenTaps(racks: string[], everyMs = OPEN_TAPS_EVERY_MS): OpenTaps {
  const [taps, setTaps] = useState<OpenTaps>(new Map());
  const key = [...racks].sort().join('|');
  useEffect(() => {
    const names = key ? key.split('|') : [];
    if (names.length === 0) return;
    let live = true;
    const read = () => void readOpenTaps(names).then((t) => live && setTaps(t));
    read();
    const timer = setInterval(read, everyMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [key, everyMs]);
  return taps;
}

// tapOf gives the open tap of a port on a Rack, or undefined.
export function tapOf(taps: OpenTaps, rack: string | undefined, gear: string | undefined, port: string | undefined): OpenTap | undefined {
  if (!rack || !gear || !port) return undefined;
  return taps.get(rack)?.get(pointOf(gear, port));
}

// tapsOfGear gives the open taps on the ports of a gear, by port name.
export function tapsOfGear(taps: OpenTaps, rack: string | undefined, gear: string | undefined): OpenTap[] {
  if (!rack || !gear) return [];
  return [...(taps.get(rack)?.values() ?? [])].filter((t) => t.gear === gear).sort((a, b) => a.port.localeCompare(b.port));
}

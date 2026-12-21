import { useEffect, useState } from 'react';

import { api } from '../api/client';
import { dateTime, hourMinute } from '../components/time';
import { count } from '../runs/format';
import { splitPoint, splitRackPoint } from './openTaps';
import type { TapStorage } from './storage';

// The widths an interval of the stored history takes, in seconds: the first
// that draws the whole span in at most MAX_BARS bars.
const INTERVALS = [60, 300, 600, 900, 1800, 3600, 7200, 21600];
const MAX_BARS = 120;
// How often the stored history is read again while the view is open.
const REFRESH_MS = 30_000;

export type StoredBar = { at: number; count: number };

// pickInterval is the width, in seconds, of the bars that draw span ms.
export function pickInterval(spanMs: number): number {
  return INTERVALS.find((i) => spanMs / (i * 1000) <= MAX_BARS) ?? INTERVALS[INTERVALS.length - 1];
}

// portsOf reads the watched ports as rack, gear and port. ports are gear.port
// on rack, or rack/gear.port when rack is empty.
export function portsOf(rack: string, ports: string[]): { rack: string; gear: string; port: string }[] {
  const out: { rack: string; gear: string; port: string }[] = [];
  for (const p of ports) {
    if (rack) {
      const g = splitPoint(p);
      if (g) out.push({ rack, ...g });
    } else {
      const sp = splitRackPoint(p);
      if (sp) out.push(sp);
    }
  }
  return out;
}

// storedOf sums what the Mixer stores for the watched ports: the records and
// the oldest of them.
export function storedOf(storage: TapStorage | null | undefined, watched: { rack: string; gear: string; port: string }[]): { rows: number; oldest?: string } {
  let rows = 0;
  let oldest: string | undefined;
  for (const s of storage?.ports ?? []) {
    if (!watched.some((w) => w.rack === s.rack && w.gear === s.gear && w.port === s.port)) continue;
    rows += s.rows ?? 0;
    if (s.oldest && (!oldest || s.oldest < oldest)) oldest = s.oldest;
  }
  return { rows, oldest };
}

// mergeBars adds the counts of several ports by interval, oldest first.
export function mergeBars(lists: { at?: string; count?: number }[][]): StoredBar[] {
  const by = new Map<number, number>();
  for (const list of lists) {
    for (const b of list) {
      const at = Date.parse(b.at ?? '');
      if (Number.isNaN(at)) continue;
      by.set(at, (by.get(at) ?? 0) + (b.count ?? 0));
    }
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([at, n]) => ({ at, count: n }));
}

// useStoredHistory reads the count of the stored records of the watched ports,
// by interval, and reads it again every REFRESH_MS.
export type StoredHistoryState = { bars: StoredBar[]; interval: number; readAt: number };

export function useStoredHistory(rack: string, ports: string[], oldest: string | undefined, enabled: boolean): StoredHistoryState {
  const [state, setState] = useState<StoredHistoryState>({ bars: [], interval: 60, readAt: 0 });
  const key = `${rack}|${ports.join(',')}|${oldest ?? ''}|${enabled}`;
  useEffect(() => {
    if (!enabled || !oldest) return;
    let live = true;
    const watched = portsOf(rack, ports);
    const read = async () => {
      const readAt = Date.now();
      const interval = pickInterval(readAt - Date.parse(oldest));
      const lists = await Promise.all(
        watched.map(async (w) => {
          const r = await api
            .GET('/taps/records/histogram', { params: { query: { rack: w.rack, gear: w.gear, port: w.port, interval: `${interval}s` } } })
            .catch(() => null);
          return r?.data?.buckets ?? [];
        }),
      );
      if (live) setState({ bars: mergeBars(lists), interval, readAt });
    };
    void read();
    const id = window.setInterval(() => void read(), REFRESH_MS);
    return () => {
      live = false;
      window.clearInterval(id);
    };
    // key names everything the read depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

// StoredHistory draws what the Mixer stores for the watched ports, by
// interval, from the oldest stored record to readAt, when it was read. A bar
// loads the messages of its interval and the ones before it.
export function StoredHistory({
  bars,
  interval,
  readAt,
  total,
  onPick,
}: {
  bars: StoredBar[];
  interval: number;
  readAt: number;
  total: number;
  onPick: (beforeISO: string) => void;
}) {
  if (bars.length === 0) return null;
  const peak = Math.max(1, ...bars.map((b) => b.count));
  const width = interval * 1000;
  const first = bars[0].at;
  const last = Math.max(readAt, bars[bars.length - 1].at + width);
  const slots = Math.max(1, Math.ceil((last - first) / width));
  const byAt = new Map(bars.map((b) => [b.at, b.count]));
  const per = interval >= 3600 ? `${interval / 3600} h` : `${interval / 60} min`;
  return (
    <figure className="flex flex-col gap-1" aria-label="Messages stored">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 text-xs text-base-content/70">
        <span className="font-medium text-base-content">Messages stored</span>
        <span className="tabular-nums">
          {count(total)} since {dateTime(first)}
        </span>
        <span>one bar each {per}; choose a bar to load its messages</span>
      </figcaption>
      <div className="flex gap-2">
        <div className="flex h-12 w-10 shrink-0 flex-col justify-between text-right text-[10px] leading-none text-base-content/60 tabular-nums" aria-hidden="true">
          <span>{count(peak)}</span>
          <span>0</span>
        </div>
        <div className="flex h-12 min-w-0 flex-1 items-end gap-[1px] border-b border-base-300">
          {Array.from({ length: slots }, (_, i) => {
            const at = first + i * width;
            const n = byAt.get(at) ?? 0;
            const label = `${hourMinute(at)} to ${hourMinute(at + width)}: ${count(n)} ${n === 1 ? 'message' : 'messages'} stored`;
            return n === 0 ? (
              <div key={at} className="h-full min-w-0 flex-1" title={label} />
            ) : (
              <button
                key={at}
                type="button"
                className="group flex h-full min-w-0 flex-1 cursor-pointer items-end"
                title={`${label}. Load them`}
                aria-label={`Load the messages stored from ${hourMinute(at)} to ${hourMinute(at + width)}, ${count(n)}`}
                onClick={() => onPick(new Date(at + width).toISOString())}
              >
                <span className="block w-full rounded-t-sm bg-primary/45 group-hover:bg-primary/70" style={{ height: `max(2px, ${(n / peak) * 100}%)` }} />
              </button>
            );
          })}
        </div>
      </div>
      <div className="ml-12 flex justify-between text-[10px] text-base-content/60" aria-hidden="true">
        <span>{hourMinute(first)}</span>
        <span>now</span>
      </div>
    </figure>
  );
}

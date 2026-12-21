import { useEffect, useState } from 'react';

import { timeOfDay } from '../components/time';
import { count } from '../runs/format';
import { HISTOGRAM_SECONDS } from './data';

// Histogram draws the messages this browser received in each second of the
// last HISTOGRAM_SECONDS, newest on the right. It counts every arrival, also
// the ones that the list no longer keeps or that the filters hide.
export function Histogram({ perSecond }: { perSecond: Map<number, number> }) {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  // The window moves once a second, so a quiet port shows its silence.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  const seconds = Array.from({ length: HISTOGRAM_SECONDS }, (_, i) => now - HISTOGRAM_SECONDS + 1 + i);
  const counts = seconds.map((s) => perSecond.get(s) ?? 0);
  const peak = Math.max(0, ...counts);
  const total = counts.reduce((a, b) => a + b, 0);
  // The second now is still filling: the last whole one says the rate.
  const last = counts.at(-2) ?? 0;
  const top = Math.max(1, peak);

  return (
    <figure className="flex flex-col gap-1" aria-label="Messages received per second">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 text-xs text-base-content/70">
        <span className="font-medium text-base-content">Messages received per second</span>
        <span className="tabular-nums">last second {count(last)}</span>
        <span className="tabular-nums">peak {count(peak)}</span>
        <span className="tabular-nums">
          {count(total)} in the last {HISTOGRAM_SECONDS / 60} minutes
        </span>
      </figcaption>
      <div className="flex gap-2">
        <div className="flex h-16 flex-col justify-between text-right text-[10px] leading-none text-base-content/60 tabular-nums" aria-hidden="true">
          <span>{count(top)} /s</span>
          <span>0 /s</span>
        </div>
        <div className="flex h-16 min-w-0 flex-1 items-end gap-[2px] border-b border-base-300" role="img" aria-label={`${count(total)} messages in the last ${HISTOGRAM_SECONDS} seconds, at most ${count(peak)} in one second`}>
          {seconds.map((s, i) => (
            // The whole column is the target of the pointer, taller than its bar.
            <div key={s} className="group flex h-full min-w-0 flex-1 items-end" title={`${timeOfDay(s * 1000)}: ${count(counts[i])} ${counts[i] === 1 ? 'message' : 'messages'}`}>
              <div
                className="w-full rounded-t-sm bg-primary group-hover:opacity-80"
                style={{ height: counts[i] === 0 ? 0 : `max(2px, ${(counts[i] / top) * 100}%)` }}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="ml-6 flex justify-between text-[10px] text-base-content/60" aria-hidden="true">
        <span>{HISTOGRAM_SECONDS / 60} minutes ago</span>
        <span>now</span>
      </div>
    </figure>
  );
}

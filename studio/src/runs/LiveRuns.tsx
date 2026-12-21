import { useState } from 'react';
import { Link } from 'react-router';

import { api, describeError } from '../api/client';
import { Chart } from '../components/Chart';
import { ErrorBanner } from '../components/ErrorBanner';
import { count, liveRate, ms, MEASURING, rate, seconds } from './format';
import { livePath } from './live';
import type { LiveRun, LiveState } from './types';

const STATE_LABEL: Record<LiveState, string> = {
  running: 'Running',
  stalled: 'Stalled: no report for a while',
  stopping: 'Stopping',
  ended: 'Ended',
};

const STATE_BADGE: Record<LiveState, string> = {
  running: 'badge-info',
  stalled: 'badge-warning',
  stopping: 'badge-warning',
  ended: 'badge-ghost',
};

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-base-content/60">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

export function LiveCard({ run, onEnded, onDismiss }: { run: LiveRun; onEnded: (run: LiveRun) => void; onDismiss: (run: LiveRun) => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const going = run.state === 'running' || run.state === 'stalled';

  async function stop() {
    setBusy(true);
    setFailure(null);
    try {
      const { error, response } = await api.POST('/control/sim/{action}', { params: { path: { action: 'stop' } }, body: { gear: run.controller } });
      if (!response.ok) setFailure(describeError(error, `The Mixer refused the stop (${response.status}).`));
    } catch {
      setFailure('The Mixer cannot be reached.');
    }
    setBusy(false);
  }

  const x = run.history.map((p) => (p.at - run.history[0].at) / 1000);
  const y = run.history.map((p) => p.sent_tps);
  return (
    <article aria-label={`Run ${run.run_id}`} className="flex flex-col gap-3 rounded-box bg-base-100 p-4 shadow-sm">
      <header className="flex flex-wrap items-center gap-3">
        <h3 className="font-mono text-base font-semibold">{run.run_id}</h3>
        <span className={`badge badge-sm ${STATE_BADGE[run.state]}`}>{STATE_LABEL[run.state]}</span>
        <span className="text-sm text-base-content/60">
          {run.controller}, {seconds(run.elapsed_sec)}
        </span>
        <span className="ml-auto flex gap-2">
          {going ? (
            <button type="button" className="btn btn-sm btn-outline btn-error" disabled={busy} onClick={() => void stop()}>
              Stop the run
            </button>
          ) : null}
          {run.state === 'ended' ? (
            <>
              <button type="button" className="btn btn-sm" onClick={() => onEnded(run)}>
                Look for the result
              </button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => onDismiss(run)}>
                Dismiss
              </button>
            </>
          ) : null}
        </span>
      </header>
      {failure ? <ErrorBanner message={failure} /> : null}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Figure label="Sent" value={count(run.sent)} />
        <Figure label="Matched" value={count(run.matched)} />
        <Figure label="In flight" value={count(run.in_flight)} />
        <Figure label="Expired" value={count(run.expired)} />
        <Figure label="Errors" value={count(run.errors)} />
        <Figure label={`p50${run.latency_source === 'service' ? ' (service)' : ''}`} value={ms(run.p50_ms)} />
        <Figure label="p90" value={ms(run.p90_ms)} />
        <Figure label="p99" value={ms(run.p99_ms)} />
      </dl>
      {going ? (
        <p className="text-sm text-base-content/70">
          {liveRate(run.sent_tps, run.sent) === MEASURING ? 'Measuring the rate.' : `Sending ${rate(run.sent_tps)}, matching ${liveRate(run.matched_tps, run.matched)}.`}
        </p>
      ) : null}
      {x.length >= 2 ? <Chart kind="line" x={x} y={y} yLabel="sent" yUnit="/s" height={120} label={`Rate of ${run.run_id}`} /> : null}
      <table className="table table-xs" aria-label={`Gears of ${run.run_id}`}>
        <thead>
          <tr>
            <th>Gear</th>
            <th>Role</th>
            <th>Rack</th>
            <th>Report</th>
          </tr>
        </thead>
        <tbody>
          {run.gears.map((g) => (
            <tr key={g.gear}>
              <td className="font-mono">{g.gear}</td>
              <td>{g.role}</td>
              <td>{g.rack}</td>
              <td>{g.final ? 'final' : 'so far'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

// LiveList shows the runs that report, one line each, on the Runs page. A
// line opens the run on its own page, where its card has the figures and the
// chart.
export function LiveList({
  runs,
  connected,
  dropped,
  current,
}: {
  runs: LiveRun[];
  connected: boolean;
  dropped: number;
  current?: string;
}) {
  return (
    <section aria-label="Runs going on" className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">Going on now</h2>
        <span className={`badge badge-sm ${connected ? 'badge-success' : 'badge-warning'}`}>{connected ? 'Following' : 'Reconnecting'}</span>
      </div>
      {dropped > 0 ? <p className="text-xs text-warning">This page fell behind and missed {dropped} updates. The numbers shown are the latest.</p> : null}
      {runs.length === 0 ? <p className="text-sm text-base-content/70">No run is reporting. A run shows here from its first report, and stays a few minutes after it ends.</p> : null}
      {runs.length > 0 ? (
        <ul className="-mx-2 flex flex-col">
          {runs.map((r) => {
            const path = livePath(r);
            return (
              <li key={`${r.controller}/${r.run_id}`}>
                <Link
                  to={path}
                  aria-label={`Run ${r.run_id}`}
                  aria-current={current === path ? 'true' : undefined}
                  className={`flex flex-col gap-0.5 rounded px-2 py-1.5 ${current === path ? 'bg-base-300' : 'hover:bg-base-200'}`}
                >
                  <span className="flex items-center gap-2">
                    <span className="truncate font-mono text-sm">{r.run_id}</span>
                    <span className={`badge badge-sm ml-auto shrink-0 ${STATE_BADGE[r.state]}`}>{STATE_LABEL[r.state].split(':')[0]}</span>
                  </span>
                  <span className="truncate text-xs text-base-content/60 tabular-nums">
                    {r.controller} · {count(r.sent)} sent · {liveRate(r.sent_tps, r.sent)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

export { livePath } from './live';

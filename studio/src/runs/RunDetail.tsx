import { useMemo } from 'react';
import { Link, useParams } from 'react-router';

import { Crumbs } from '../components/Page';
import { Chart } from '../components/Chart';
import { ErrorBanner } from '../components/ErrorBanner';
import { When } from '../components/time';
import { useRun } from './data';
import { count, ms, rate, seconds } from './format';
import type { Bucket, Criterion, RunDetail as Detail } from './types';
import { Verdict } from './Verdict';

const RESULT_BADGE: Record<string, string> = { pass: 'badge-success', fail: 'badge-error', not_measurable: 'badge-warning' };
const RESULT_LABEL: Record<string, string> = { pass: 'Met', fail: 'Not met', not_measurable: 'Not measurable' };

// A threshold or a measurement is a number, a text or a list, as the criterion states it.
const show = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function Criteria({ criteria, verdict }: { criteria: Criterion[]; verdict?: string }) {
  if (criteria.length === 0) {
    return <p className="text-sm text-base-content/70">{verdict === 'not_evaluated' ? 'The test case has no criteria, so no run passes it.' : 'No criteria were recorded.'}</p>;
  }
  return (
    <div className="overflow-x-auto rounded-box bg-base-100 shadow-sm">
      <table className="table table-sm" aria-label="Criteria">
        <thead>
          <tr>
            <th>Criterion</th>
            <th>Threshold</th>
            <th>Measured</th>
            <th>Result</th>
          </tr>
        </thead>
        <tbody>
          {criteria.map((c) => (
            <tr key={c.name}>
              <td className="font-mono">{c.name}</td>
              <td className="font-mono">{show(c.threshold)}</td>
              <td className="font-mono">{show(c.measured)}</td>
              <td>
                <span className={`badge badge-sm ${RESULT_BADGE[c.result] ?? 'badge-ghost'}`}>{RESULT_LABEL[c.result] ?? c.result}</span>
                {c.note ? <span className="ml-2 text-xs text-base-content/70">{c.note}</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Histogram({ buckets, title }: { buckets: Bucket[]; title: string }) {
  const x = useMemo(() => buckets.map((_, i) => i), [buckets]);
  const y = useMemo(() => buckets.map((b) => b.count), [buckets]);
  const labels = useMemo(() => buckets.map((b) => (b.up_to_ms < 1 ? `${b.up_to_ms.toFixed(2)}` : b.up_to_ms < 100 ? b.up_to_ms.toFixed(1) : b.up_to_ms.toFixed(0))), [buckets]);
  if (buckets.length === 0) return <p className="text-sm text-base-content/70">Nothing was measured.</p>;
  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-xs text-base-content/60">{title}: how many took at most this many milliseconds. Each bar is an upper bound, at most 25% above the true value.</figcaption>
      <Chart kind="bars" x={x} y={y} labels={labels} yLabel="count" height={220} label={title} />
    </figure>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-base-content/60">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function Closed({ d }: { d: Detail }) {
  const [name, tag] = (d.scenario_urn ?? '').split(':');
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-mono text-lg font-semibold">{d.run_id}</h1>
        <Verdict verdict={d.verdict} />
        {d.status && d.status !== 'complete' ? <span className="badge badge-warning badge-sm">{d.status.replace(/_/g, ' ')}</span> : null}
        <span className="text-sm text-base-content/60">
          on {d.rack}, <When at={d.started_at} /> to <When at={d.closed_at} />
        </span>
      </header>
      {d.missing?.length ? <ErrorBanner message={`These targets did not report, so the numbers are not all there: ${d.missing.join(', ')}.`} /> : null}

      <section aria-label="What was run" className="flex flex-col gap-1 text-sm">
        <h2 className="text-sm font-semibold">What was run</h2>
        <p>
          Test case <span className="font-mono">{d.test_case || '(none recorded)'}</span>
        </p>
        {d.scenario_urn ? (
          <p>
            Scenario{' '}
            <Link className="link font-mono" to={`/scenarios/${encodeURIComponent(name)}?v=${encodeURIComponent(tag ?? '')}`}>
              {d.scenario_urn}
            </Link>
          </p>
        ) : (
          <p className="text-base-content/70">The run did not say which scenario it ran against.</p>
        )}
        {d.scenario_hash ? <p className="break-all font-mono text-xs text-base-content/70">{d.scenario_hash}</p> : null}
      </section>

      <section aria-label="Criteria" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Criteria</h2>
        <Criteria criteria={d.criteria ?? []} verdict={d.verdict} />
      </section>

      <section aria-label="Numbers" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Numbers</h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          <Figure label="Sent" value={count(d.sent)} />
          <Figure label="Matched" value={count(d.matched)} />
          <Figure label="Rate achieved" value={rate(d.sent_tps)} />
          <Figure label="Window" value={seconds(d.window_sec)} />
          <Figure label="Expired" value={count(d.expired)} />
          <Figure label="Unmatched" value={count(d.unmatched)} />
          <Figure label="In flight at the end" value={count(d.in_flight)} />
          <Figure label="Errors" value={count(d.errors)} />
          <Figure label="p50" value={ms(d.round_trip_p50_ms)} />
          <Figure label="p90" value={ms(d.round_trip_p90_ms)} />
          <Figure label="p99" value={ms(d.round_trip_p99_ms)} />
          <Figure label="Answered" value={count(d.answered)} />
        </dl>
        {d.codes && Object.keys(d.codes).length > 0 ? (
          <p className="text-sm">
            Result codes:{' '}
            {Object.entries(d.codes)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([code, n]) => (
                <span key={code} className="mr-3 font-mono">
                  {code}: {count(n)}
                </span>
              ))}
          </p>
        ) : null}
      </section>

      <section aria-label="Round trips" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Round trips</h2>
        <Histogram buckets={d.round_trip} title="Round trips" />
      </section>
      {d.service.length > 0 ? (
        <section aria-label="Service times" className="flex flex-col gap-2">
          <h2 className="text-sm font-semibold">Service times</h2>
          <Histogram buckets={d.service} title="Service times" />
        </section>
      ) : null}

      <section aria-label="Targets" className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">Targets</h2>
        <div className="overflow-x-auto rounded-box bg-base-100 shadow-sm">
          <table className="table table-sm" aria-label="Reports of the targets">
            <thead>
              <tr>
                <th>Gear</th>
                <th>Role</th>
                <th>Sent</th>
                <th>Received</th>
                <th>Answered</th>
                <th>Matched</th>
                <th>Errors</th>
              </tr>
            </thead>
            <tbody>
              {d.reports.map((r) => (
                <tr key={r.gear}>
                  <td className="font-mono">{r.gear}</td>
                  <td>{r.role}</td>
                  <td className="tabular-nums">{count(r.sent)}</td>
                  <td className="tabular-nums">{count(r.received)}</td>
                  <td className="tabular-nums">{count(r.answered)}</td>
                  <td className="tabular-nums">{count(r.matched)}</td>
                  <td className="tabular-nums">{count(r.errors)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function RunDetail() {
  const { id = '' } = useParams();
  const { state } = useRun(id);
  return (
    <section className="flex flex-col gap-3">
      <Crumbs crumbs={[{ to: '/runs', label: 'Runs' }]} />
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the run" /> : null}
      {state.status === 'missing' ? <p className="text-base-content/70">No run with this number is in the trail. It may be older than what Studio reads, or not sealed yet.</p> : null}
      {state.status === 'problem' ? (
        state.problem.kind === 'off' ? (
          <p className="text-base-content/70">The audit trail is off on this Mixer.</p>
        ) : (
          <ErrorBanner message={state.problem.message} />
        )
      ) : null}
      {state.status === 'ready' && state.value.state === 'open' ? (
        <p className="text-base-content/70">
          {state.value.run_id} has no closing event in the trail: it is still going, or it ended and has not been sealed yet, or its gear stopped before it could write one.
        </p>
      ) : null}
      {state.status === 'ready' && state.value.state === 'closed' ? <Closed d={state.value} /> : null}
    </section>
  );
}

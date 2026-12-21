import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';

import { countOf } from '../components/count';
import { DataTable } from '../components/DataTable';
import { ErrorBanner } from '../components/ErrorBanner';
import { ListWithDetails, Page, PageHeader, Toolbar } from '../components/Page';
import { groupRows, sorted, type Column } from '../components/table';
import { usePageParams } from '../components/usePageParams';
import { count, ms, rate, when } from './format';
import { useRuns, type TrailProblem } from './data';
import { useLive } from './live';
import { LiveCard, LiveList } from './LiveRuns';
import { NO_LOAD_GEAR, StartRun, useLoadGears } from './StartRun';
import type { LiveRun, Run } from './types';
import { Verdict } from './Verdict';

function Problem({ problem }: { problem: TrailProblem }) {
  if (problem.kind === 'off') {
    return <p className="text-base-content/70">The audit trail is off on this Mixer, and the runs are read from it. It is turned on with record.enabled in its configuration.</p>;
  }
  if (problem.kind === 'broken') return <ErrorBanner message={`The chain does not verify, so no run is shown: ${problem.message}`} />;
  return <ErrorBanner message={problem.message} />;
}

const VERDICTS = [
  { value: '', label: 'Any verdict' },
  { value: 'pass', label: 'Passed' },
  { value: 'fail', label: 'Failed' },
  { value: 'inconclusive', label: 'Inconclusive' },
  { value: 'not_evaluated', label: 'Not evaluated' },
  { value: 'open', label: 'Open' },
];

type Row = Run & { key: string; when: string; result: string; p99: number };

const COLUMNS: Array<Column<Row>> = [
  { key: 'run_id', label: 'Run', cell: (r) => <span className="font-mono">{r.run_id}</span> },
  { key: 'result', label: 'Verdict', cell: (r) => <Verdict verdict={r.verdict} open={r.state === 'open'} /> },
  { key: 'when', label: 'Started', cell: (r) => <span className="whitespace-nowrap">{when(r.when)}</span> },
  { key: 'test_case', label: 'Test case', cell: (r) => r.test_case ?? '' },
  { key: 'rack', label: 'Rack', cell: (r) => r.rack },
  { key: 'sent', label: 'Sent', numeric: true, cell: (r) => (r.state === 'closed' ? count(r.sent) : '') },
  { key: 'sent_tps', label: 'Rate', numeric: true, cell: (r) => (r.state === 'closed' ? rate(r.sent_tps) : '') },
  { key: 'p99', label: 'p99', numeric: true, cell: (r) => (r.state === 'closed' ? ms(r.round_trip_p99_ms) : '') },
];

// History is the table of the runs in the trail, filtered by verdict and by
// text, with the one selected beside it. A closed run opens on a page of its
// own, with its result.
function History({ runs }: { runs: Run[] }) {
  const page = usePageParams();
  const verdict = page.get('verdict');
  const text = page.get('q');
  const id = page.get('id');
  const rows = useMemo<Row[]>(
    () => runs.map((r) => ({ ...r, key: String(r.id), when: r.started_at ?? r.closed_at ?? '', result: r.state === 'open' ? 'open' : (r.verdict ?? ''), p99: r.round_trip_p99_ms })),
    [runs],
  );
  const needle = text.trim().toLowerCase();
  const kept = rows.filter(
    (r) =>
      (verdict === '' || (verdict === 'open' ? r.state === 'open' : r.verdict === verdict)) &&
      (needle === '' || [r.run_id, r.test_case, r.scenario_urn, r.rack].some((v) => (v ?? '').toLowerCase().includes(needle))),
  );
  const desc = page.desc(true);
  const selected = rows.find((r) => r.key === id);
  return (
    <section aria-label="Past runs" className="flex flex-col gap-2">
      <h2 className="font-semibold">Past runs</h2>
      <Toolbar count={countOf(kept.length, rows.length, { one: 'run', many: 'runs' })}>
        <select aria-label="Verdict" className="select select-bordered select-sm w-44" value={verdict} onChange={(e) => page.set({ verdict: e.target.value })}>
          {VERDICTS.map((v) => (
            <option key={v.value} value={v.value}>
              {v.label}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Search the runs"
          placeholder="Run, test case, scenario or Rack"
          className="input input-bordered input-sm w-64"
          value={text}
          onChange={(e) => page.set({ q: e.target.value })}
        />
      </Toolbar>
      <ListWithDetails
        empty={kept.length === 0}
        hint="Select a run to see its figures here."
        list={
          kept.length === 0 ? (
            <p className="text-sm text-base-content/70">{rows.length === 0 ? 'No run is in the trail yet. A run shows here once the Mixer has sealed its records.' : 'No run matches.'}</p>
          ) : (
            <DataTable
              label="Runs in the trail"
              columns={COLUMNS}
              groups={groupRows(sorted(kept, page.sort, desc, COLUMNS, 'when'), null)}
              rowKey={(r) => r.key}
              rowName={(r) => r.run_id}
              selected={id}
              sort={page.sort || 'when'}
              desc={desc}
              onSort={(k) => page.onSort(k, page.sort || 'when', desc)}
              onSelect={(k) => page.set({ id: k })}
            />
          )
        }
        details={selected ? <RunSummary run={selected} /> : null}
      />
    </section>
  );
}

// RunSummary is what the details panel says of one run of the trail.
function RunSummary({ run }: { run: Run }) {
  const facts: Array<[string, React.ReactNode]> = [
    ['Verdict', <Verdict key="v" verdict={run.verdict} open={run.state === 'open'} />],
    ['Test case', run.test_case],
    ['Scenario', run.scenario_urn],
    ['Rack', run.rack],
    ['Started', when(run.started_at)],
    ['Closed', run.closed_at ? when(run.closed_at) : undefined],
    ['Sent', run.state === 'closed' ? count(run.sent) : undefined],
    ['Matched', run.state === 'closed' ? count(run.matched) : undefined],
    ['Rate', run.state === 'closed' ? rate(run.sent_tps) : undefined],
    ['Round trip p50 / p90 / p99', run.state === 'closed' ? `${ms(run.round_trip_p50_ms)} / ${ms(run.round_trip_p90_ms)} / ${ms(run.round_trip_p99_ms)}` : undefined],
  ];
  return (
    <>
      <h2 className="font-mono font-semibold break-all">{run.run_id}</h2>
      {run.state === 'closed' ? (
        <Link className="btn btn-sm btn-primary self-start" to={`/runs/${run.id}`}>
          Open the result
        </Link>
      ) : (
        <p className="text-sm text-base-content/70">The run is still open in the trail. Its result shows once the Mixer seals it.</p>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        {facts
          .filter(([, v]) => v !== undefined && v !== '')
          .map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-base-content/60">{k}</dt>
              <dd className="break-words tabular-nums">{v}</dd>
            </Fragment>
          ))}
      </dl>
    </>
  );
}

type RunsData = {
  live: ReturnType<typeof useLive>;
  trail: ReturnType<typeof useRuns>;
  // The runs that report and are not put away or already in the trail.
  going: LiveRun[];
  dismiss: (run: LiveRun) => void;
  // Look for the result of a run that ended, in the trail.
  look: (run: LiveRun) => void;
  looking: LiveRun | null;
  searching: boolean;
  missed: boolean;
};

const RunsContext = createContext<RunsData | null>(null);

function useRunsData(): RunsData {
  const runs = useContext(RunsContext);
  if (!runs) throw new Error('useRunsData outside RunsProvider');
  return runs;
}

// RunsProvider reads the trail once, for the Runs page and the runs it opens. The
// runs that report come from LiveRunsProvider, which all of Studio shares.
export function RunsProvider({ children }: { children: React.ReactNode }) {
  const live = useLive();
  const trail = useRuns();
  const { state, refresh } = trail;
  const navigate = useNavigate();
  const [looking, setLooking] = useState<LiveRun | null>(null);
  // Runs the operator put away, by controller and run id and when they started.
  const [dismissed, setDismissed] = useState<string[]>([]);
  const keyOf = (r: LiveRun) => `${r.controller}/${r.run_id}/${r.started_at}`;
  // A run that ended and is in the trail is shown there, and no longer here.
  const inTrail = (r: LiveRun) =>
    r.state === 'ended' &&
    state.status === 'ready' &&
    state.value.some((t) => t.state === 'closed' && t.run_id === r.run_id && t.closed_at !== undefined && Date.parse(t.closed_at) >= r.started_at - 1000);
  const going = live.runs.filter((r) => !dismissed.includes(keyOf(r)) && !inTrail(r));

  // A run that ended is in the trail once the Mixer has sealed it: look once, when asked.
  const found = looking && state.status === 'ready' ? state.value.find((r) => r.run_id === looking.run_id && r.state === 'closed') : undefined;
  const foundId = found?.id;
  // Each look opens the result once, so that leaving the result does not open
  // it again.
  const opened = useRef<LiveRun | null>(null);
  useEffect(() => {
    if (foundId === undefined || opened.current === looking) return;
    opened.current = looking;
    void navigate(`/runs/${foundId}`);
  }, [foundId, looking, navigate]);

  const value: RunsData = {
    live,
    trail,
    going,
    dismiss: (r) => setDismissed((d) => [...d, keyOf(r)]),
    look: (r) => {
      setLooking(r);
      refresh();
    },
    looking,
    searching: looking !== null && state.status === 'loading',
    missed: looking !== null && state.status === 'ready' && !found,
  };
  return <RunsContext.Provider value={value}>{children}</RunsContext.Provider>;
}

// Looking says what the search for the result of a run that ended found.
function Looking() {
  const { looking, searching, missed } = useRunsData();
  return (
    <>
      {searching ? <span className="loading loading-spinner" role="status" aria-label="Looking for the result" /> : null}
      {missed && looking ? (
        <p role="status" className="text-sm text-warning">
          {looking.run_id} is not in the trail yet. The Mixer seals records every few seconds: look again in a moment.
        </p>
      ) : null}
    </>
  );
}

// RunsPage is the Runs section: the runs going on, and the table of the
// runs in the trail.
export function RunsPage() {
  const { live, trail, going } = useRunsData();
  const { pathname } = useLocation();
  const { state, refresh } = trail;
  const load = useLoadGears();
  const noLoad = load.known && load.gears.length === 0;
  return (
    <Page label="Runs">
      <PageHeader
        title="Runs"
        description="A run sends the messages of a test case of the active scenario, and the Mixer records its result in the audit trail."
        actions={
          <>
            {noLoad ? (
              <button type="button" className="btn btn-sm btn-primary" disabled title={NO_LOAD_GEAR}>
                Start a run
              </button>
            ) : (
              <Link to="/runs/new" className="btn btn-sm btn-primary">
                Start a run
              </Link>
            )}
            <button type="button" className="btn btn-sm btn-ghost" onClick={refresh}>
              Refresh
            </button>
          </>
        }
      />
      {noLoad ? <p className="text-sm text-base-content/70">{NO_LOAD_GEAR}</p> : null}
      <LiveList runs={going} connected={live.connected} dropped={live.dropped} current={pathname} />
      <Looking />
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the runs" /> : null}
      {state.status === 'problem' ? <Problem problem={state.problem} /> : null}
      {state.status === 'ready' ? <History runs={state.value} /> : null}
    </Page>
  );
}

// LiveRunSheet shows one run that reports, with its figures, its chart and its
// gears, while it goes on.
export function LiveRunSheet() {
  const { controller, run } = useParams();
  const { live, going, look, dismiss } = useRunsData();
  const navigate = useNavigate();
  const shown = going.find((r) => r.controller === controller && r.run_id === run);
  return (
    <Page label={`Run ${run ?? ''}`}>
      <PageHeader
        crumbs={[{ to: '/runs', label: 'Runs' }]}
        title={<span className="font-mono">{run}</span>}
        badges={<span className={`badge badge-sm ${live.connected ? 'badge-success' : 'badge-warning'}`}>{live.connected ? 'Following' : 'Reconnecting'}</span>}
      />
      {live.dropped > 0 ? <p className="text-sm text-warning">This page fell behind and missed {live.dropped} updates. The numbers shown are the latest.</p> : null}
      <Looking />
      {shown ? (
        <LiveCard
          run={shown}
          onEnded={look}
          onDismiss={(r) => {
            dismiss(r);
            void navigate('/runs');
          }}
        />
      ) : (
        <p className="text-base-content/70">
          {live.connected ? `Run ${run ?? ''} does not report any more. Once the Mixer has sealed it, it is among the past runs.` : 'Following the runs again…'}
        </p>
      )}
    </Page>
  );
}

// StartRunSheet starts a run of a test case of the active scenario.
export function StartRunSheet() {
  const { live } = useRunsData();
  return (
    <Page>
      <PageHeader crumbs={[{ to: '/runs', label: 'Runs' }]} title="Start a run" description="A run sends the messages of a test case of the active scenario through a sim_load gear." />
      <StartRun seen={live.runs} />
    </Page>
  );
}

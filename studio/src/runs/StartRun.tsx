import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { api, describeError } from '../api/client';
import { ErrorBanner } from '../components/ErrorBanner';
import { useScenarios } from '../scenarios/data';
import { useGearConfigs } from '../topology/data';
import { runId } from './format';
import { livePath } from './LiveRuns';

// How long a start may go without the first report of its run before the panel
// says so. A gear that refused the start sends nothing.
export const FIRST_REPORT_WAIT_MS = 10_000;

type Pending = { gear: string; run: string; since: number };

// NO_LOAD_GEAR says why no run can start.
export const NO_LOAD_GEAR = 'The active scenario has no sim_load gear, so there is no run to start.';

// The sim_load gears of the active scenario, each with the test cases it can
// run. known says that the gears of the scenario are read.
export function useLoadGears() {
  const { state } = useScenarios();
  const configs = useGearConfigs(true);
  return useMemo(() => {
    const out: Array<{ name: string; cases: string[]; active: string }> = [];
    for (const [name, g] of configs) {
      if (g.type !== 'sim_load') continue;
      const cases = Object.keys((g.config.test_cases as Record<string, unknown> | undefined) ?? {});
      out.push({ name, cases, active: typeof g.config.active_test_case === 'string' ? g.config.active_test_case : '' });
    }
    const urn = state.status === 'ready' ? state.value.find((v) => v.active)?.urn : undefined;
    return { gears: out, urn, loaded: state.status !== 'loading', known: state.status === 'ready' && configs.size > 0 };
  }, [configs, state]);
}

// StartRun starts a run of a test case on a sim_load gear of the active scenario.
// `seen` lists the runs the live stream has told of, so the panel knows when the
// first report of the run it started has arrived, and then opens that run.
export function StartRun({ seen }: { seen: Array<{ controller: string; run_id: string }> }) {
  const { gears, urn, loaded } = useLoadGears();
  const [gear, setGear] = useState('');
  const [testCase, setTestCase] = useState('');
  const [id, setId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [slow, setSlow] = useState(false);

  const chosen = gears.find((g) => g.name === gear) ?? gears[0];
  const tc = chosen?.cases.includes(testCase) ? testCase : (chosen?.cases.includes(chosen.active) ? chosen.active : chosen?.cases[0]) ?? '';
  const suggested = tc ? runId(tc, new Date()) : '';
  const run = id ?? suggested;
  const valid = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(run);

  const navigate = useNavigate();
  const arrived = pending !== null && seen.some((r) => r.controller === pending.gear && r.run_id === pending.run);
  useEffect(() => {
    if (pending && arrived) void navigate(livePath({ controller: pending.gear, run_id: pending.run }), { replace: true });
  }, [pending, arrived, navigate]);
  useEffect(() => {
    if (!pending || arrived) return;
    const t = window.setTimeout(() => setSlow(true), FIRST_REPORT_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [pending, arrived]);

  async function start() {
    if (!chosen || !tc || !valid) return;
    setBusy(true);
    setFailure(null);
    setSlow(false);
    try {
      const { error, response } = await api.POST('/control/sim/{action}', {
        params: { path: { action: 'start' } },
        body: { gear: chosen.name, run_id: run, test_case: tc },
      });
      if (response.ok) {
        setPending({ gear: chosen.name, run: run, since: Date.now() });
        setId(null);
      } else {
        setFailure(describeError(error, `The Mixer refused the start (${response.status}).`));
      }
    } catch {
      setFailure('The Mixer cannot be reached.');
    }
    setBusy(false);
  }

  if (!loaded) return <span className="loading loading-spinner" role="status" aria-label="Loading the active scenario" />;
  if (gears.length === 0) {
    return (
      <p className="text-base-content/70">
        The active scenario has no <span className="font-mono">sim_load</span> gear, so there is no run to start.{' '}
        <Link className="link" to="/scenarios">
          Scenarios
        </Link>
      </p>
    );
  }
  return (
    <section aria-label="Start a run" className="flex flex-col gap-3 rounded-box border border-base-300 p-4">
      <div className="flex flex-wrap items-end gap-3">
        {gears.length > 1 ? (
          <label className="flex flex-col gap-1 text-sm">
            Load gear
            <select className="select select-bordered select-sm" value={chosen.name} onChange={(e) => setGear(e.target.value)}>
              {gears.map((g) => (
                <option key={g.name} value={g.name}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          Test case
          <select className="select select-bordered select-sm font-mono" value={tc} onChange={(e) => setTestCase(e.target.value)} disabled={chosen.cases.length === 0}>
            {chosen.cases.map((c) => (
              <option key={c} value={c}>
                {c}
                {c === chosen.active ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Run id
          <input aria-label="Run id" className={`input input-bordered input-sm w-64 font-mono ${valid ? '' : 'input-error'}`} value={run} onChange={(e) => setId(e.target.value)} />
        </label>
        <button type="button" className="btn btn-sm btn-primary" disabled={busy || !tc || !valid} onClick={() => void start()}>
          Start the run
        </button>
      </div>
      <p className="text-xs text-base-content/60">
        {chosen.cases.length === 0 ? `${chosen.name} has no test case.` : `Runs ${chosen.name}`} against {urn ?? 'the active scenario'}. The run is judged by the criteria of its test case.
      </p>
      {!valid ? <p className="text-xs text-error">A run id has letters, digits, - and _, and is at most 64 long.</p> : null}
      {failure ? <ErrorBanner message={failure} /> : null}
      {pending && !arrived && !slow ? (
        <p role="status" className="text-sm text-base-content/70">
          Started {pending.run}. Waiting for its first report.
        </p>
      ) : null}
      {pending && !arrived && slow ? (
        <ErrorBanner message={`No report of ${pending.run} arrived. The gear may have refused the start (see its log), or its Rack is not reporting.`} />
      ) : null}
    </section>
  );
}

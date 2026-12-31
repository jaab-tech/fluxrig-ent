import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { DataTable } from '../components/DataTable';
import { ListWithDetails, PageHeader } from '../components/Page';
import { ErrorBanner } from '../components/ErrorBanner';
import { groupRows, sorted, type Column } from '../components/table';
import { When } from '../components/time';
import type { Rack } from '../topology/state';
import { concerns, KINDS, query, rackNames, RANGES, toRow, type Row } from './records';

// The most records asked for at once. At the limit the Mixer keeps the latest.
export const AUDIT_LIMIT = 500;

type Verification = components['schemas']['api.RecordsVerifyResponse'];

type Loaded =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'broken'; message: string }
  | { status: 'failed'; message: string }
  | { status: 'ready'; rows: Row[]; truncated: boolean; missing: number; seals: number };

// The audit trail is read when asked, never on a timer: the Mixer records each
// read of the trail, so polling would fill it with Studio's own reads.
function useTrail(range: string, kind: string) {
  const [state, setState] = useState<{ key: string; value: Loaded } | null>(null);
  const [tick, setTick] = useState(0);
  const key = `${range}|${kind}|${tick}`;
  useEffect(() => {
    let cancelled = false;
    const done = (value: Loaded) => {
      if (!cancelled) setState({ key: `${range}|${kind}|${tick}`, value });
    };
    void api
      .GET('/records', { params: { query: { ...query(range, kind, Date.now()), limit: AUDIT_LIMIT, latest: true } } })
      .then(({ data, error, response }) => {
        if (data) {
          done({
            status: 'ready',
            // Newest first on the screen.
            rows: (data.entries ?? []).map(toRow).reverse(),
            truncated: data.truncated === true,
            missing: data.missing_sequences ?? 0,
            seals: data.seals ?? 0,
          });
        } else if (response.status === 501) done({ status: 'off' });
        else if (response.status === 409) done({ status: 'broken', message: describeError(error, 'The chain does not verify.') });
        else done({ status: 'failed', message: describeError(error, `The Mixer answered ${response.status}.`) });
      })
      .catch(() => done({ status: 'failed', message: 'The Mixer cannot be reached.' }));
    return () => {
      cancelled = true;
    };
  }, [range, kind, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  const value: Loaded = state?.key === key ? state.value : { status: 'loading' };
  return { state: value, refresh };
}

function useRackList(): Rack[] {
  const [racks, setRacks] = useState<Rack[]>([]);
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/racks')
      .then(({ data }) => {
        if (data && !cancelled) setRacks(data);
      })
      .catch(() => {
        // The screen then shows machine IDs.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return racks;
}

// Replaying the chain checks every hash and signature, and is itself recorded,
// so it runs when asked.
function Verify() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: Verification } | { failure: string } | null>(null);
  async function verify() {
    setBusy(true);
    try {
      const { data, error, response } = await api.POST('/records/verify');
      if (data) setResult({ ok: data });
      else setResult({ failure: describeError(error, `The Mixer answered ${response.status}.`) });
    } catch {
      setResult({ failure: 'The Mixer cannot be reached.' });
    }
    setBusy(false);
  }
  return (
    <div className="flex flex-col gap-2">
      <button type="button" className="btn btn-sm btn-outline self-start" disabled={busy} onClick={() => void verify()}>
        Verify the chain
      </button>
      {result && 'ok' in result ? (
        <div role="status" aria-label="Verification" className="alert alert-success">
          <span>
            The chain verifies: {result.ok.seals} seals, {result.ok.entries} records
            {result.ok.first_seq ? `, sequences ${result.ok.first_seq} to ${result.ok.last_seq}` : ''}.
            {result.ok.missing_sequences ? ` ${result.ok.missing_sequences} records are missing.` : ''}
            <span className="block break-all font-mono text-xs">Signed by {(result.ok.signers ?? []).join(', ')}</span>
          </span>
        </div>
      ) : null}
      {result && 'failure' in result ? <ErrorBanner message={`The chain does not verify or could not be read: ${result.failure}`} /> : null}
    </div>
  );
}

// A record as a row of the table: the record and the name of what it is on.
type AuditRow = Row & { on: string };

const COLUMNS: Array<Column<AuditRow>> = [
  { key: 'time', label: 'Time', cell: (r) => <When at={r.time} /> },
  { key: 'action', label: 'Action', cell: (r) => <span className="font-mono">{r.action || r.subject}</span> },
  { key: 'outcome', label: 'Outcome', cell: (r) => <Outcome row={r} /> },
  { key: 'actor', label: 'Who', cell: (r) => r.actor },
  { key: 'on', label: 'On what', cell: (r) => <span className="inline-block max-w-64 truncate align-bottom" title={r.on}>{r.on}</span> },
  { key: 'reason', label: 'Reason', cell: (r) => (r.reason ? <span className="inline-block max-w-64 truncate align-bottom text-error" title={r.reason}>{r.reason}</span> : '') },
  { key: 'seq', label: 'Sequence', numeric: true, cell: (r) => r.seq },
];

const GROUPS: Array<{ value: keyof AuditRow & string; label: string }> = [
  { value: 'action', label: 'Action' },
  { value: 'actor', label: 'Who' },
  { value: 'outcome', label: 'Outcome' },
  { value: 'on', label: 'On what' },
];

function Outcome({ row }: { row: Row }) {
  if (!row.outcome) return null;
  const tone = row.outcome === 'ok' ? 'badge-success' : row.outcome === 'requested' ? 'badge-ghost' : 'badge-error';
  return <span className={`badge badge-sm ${tone}`}>{row.outcome}</span>;
}

// The state of the page lives in its address, so that its filters, its order
// and the record selected can be shared and come back with Back.
function usePageState() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      setParams(next, { replace: true });
    },
    [params, setParams],
  );
  return {
    set,
    range: params.get('range') ?? 'day',
    // Changes when the address names no kind; all marks every kind.
    kind: params.get('kind') === 'all' ? '' : (params.get('kind') ?? 'management'),
    rack: params.get('rack') ?? '',
    action: params.get('action') ?? '',
    q: params.get('q') ?? '',
    group: params.get('group') ?? '',
    sort: params.get('sort') ?? '',
    // The newest record first until a column is chosen.
    desc: params.has('sort') ? params.get('desc') === '1' : true,
    seq: params.get('seq') ?? '',
  };
}

async function download(range: string, kind: string): Promise<string | null> {
  try {
    const { data, error, response } = await api.GET('/records/export', { params: { query: query(range, kind, Date.now()) }, parseAs: 'blob' });
    if (!response.ok || !data) return describeError(error, `The Mixer answered ${response.status}.`);
    const url = URL.createObjectURL(data as unknown as Blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.ndjson`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return null;
  } catch {
    return 'The Mixer cannot be reached.';
  }
}

// AuditPage is the Audit section: the signed records of the trail in one
// table that sorts, groups and filters, with the record selected beside it.
// The trail is read when asked, because each read is recorded too.
export function AuditPage() {
  const page = usePageState();
  const { state, refresh } = useTrail(page.range, page.kind);
  const racks = useRackList();
  const names = useMemo(() => rackNames(racks), [racks]);
  const [exportError, setExportError] = useState<string | null>(null);

  const all = useMemo<AuditRow[]>(() => (state.status === 'ready' ? state.rows.map((r) => ({ ...r, on: names.get(r.object) ?? r.object })) : []), [state, names]);
  const actions = useMemo(() => [...new Set(all.map((r) => r.action).filter(Boolean))].sort(), [all]);
  const needle = page.q.trim().toLowerCase();
  const rows = all.filter(
    (r) =>
      (!page.rack || concerns(r, page.rack, names)) &&
      (!page.action || r.action === page.action) &&
      (!needle || JSON.stringify(r.raw).toLowerCase().includes(needle)),
  );
  const groupKey = (GROUPS.find((g) => g.value === page.group)?.value ?? null) as keyof AuditRow | null;
  const selected = all.find((r) => String(r.seq) === page.seq);
  const onSort = (key: string) => page.set({ sort: key, desc: page.sort === key && !page.desc ? '1' : null });

  return (
    <section className="@container flex flex-col gap-3">
      <PageHeader
        title="Audit"
        description="The signed record of what each session did. A record appears once the Mixer has sealed it."
        actions={
          <>
          <Link className="btn btn-sm btn-ghost" to="/audit/controls" title="What the trail does for the FINOS Common Cloud Controls">
            Controls
          </Link>
          <button type="button" className="btn btn-sm btn-ghost" onClick={refresh} title="Read the trail again. Each read is recorded too.">
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            disabled={state.status !== 'ready'}
            title="Download the records of the time range and the kind, as NDJSON"
            onClick={() => {
              setExportError(null);
              void download(page.range, page.kind).then(setExportError);
            }}
          >
            Export
          </button>
          </>
        }
      />
      <div role="toolbar" aria-label="Filters" className="flex flex-wrap items-center gap-2">
        <select aria-label="Time range" className="select select-sm select-bordered w-40" value={page.range} onChange={(e) => page.set({ range: e.target.value === 'day' ? null : e.target.value })}>
          {RANGES.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <select aria-label="Kind of record" className="select select-sm select-bordered w-40" value={page.kind} onChange={(e) => page.set({ kind: e.target.value === 'management' ? null : e.target.value || 'all' })}>
          {KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <select aria-label="Rack" title="The records of one Rack, or of every Rack and the Mixer" className="select select-sm select-bordered w-44" value={page.rack} onChange={(e) => page.set({ rack: e.target.value })}>
          <option value="">All sources</option>
          {[...new Set([...racks.map((r) => r.name ?? ''), page.rack])].filter(Boolean).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <select aria-label="Action" className="select select-sm select-bordered w-48" value={page.action} onChange={(e) => page.set({ action: e.target.value })}>
          <option value="">All actions</option>
          {[...new Set([...actions, page.action])].filter(Boolean).map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="Search the records"
          placeholder="Search the records"
          className="input input-sm input-bordered w-56"
          value={page.q}
          onChange={(e) => page.set({ q: e.target.value })}
        />
        <select aria-label="Group by" className="select select-sm select-bordered w-40" value={page.group} onChange={(e) => page.set({ group: e.target.value })}>
          <option value="">No groups</option>
          {GROUPS.map((g) => (
            <option key={g.value} value={g.value}>
              Group by {g.label.toLowerCase()}
            </option>
          ))}
        </select>
        {state.status === 'ready' ? (
          <span className="text-sm text-base-content/60">{rows.length === all.length ? `${all.length} records` : `${rows.length} of ${all.length} records`}</span>
        ) : null}
      </div>
      {exportError ? <ErrorBanner message={exportError} /> : null}

      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the audit trail" /> : null}
      {state.status === 'off' ? (
        <p className="text-sm text-base-content/70">The audit trail is off on this Mixer. It is turned on with record.enabled in its configuration.</p>
      ) : null}
      {state.status === 'broken' ? <ErrorBanner message={`The chain does not verify, so no record is shown: ${state.message}`} /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}

      {state.status === 'ready' ? (
        <>
          <Verify />
          {state.truncated ? (
            <p className="text-sm text-warning">Only the latest {AUDIT_LIMIT} records of this range are shown. Narrow the range, or export it.</p>
          ) : null}
          {state.missing > 0 ? <p className="text-sm text-error">{state.missing} records were removed before they could be sealed.</p> : null}
          <ListWithDetails
            empty={rows.length === 0}
            hint="Select a record to see all it holds beside the table."
            list={
              rows.length === 0 ? (
                <p className="text-sm text-base-content/70">{state.seals === 0 ? 'Nothing has been sealed yet.' : 'No record matches.'}</p>
              ) : (
                <DataTable
                  label="Audit records"
                  columns={COLUMNS}
                  groups={groupRows(sorted(rows, page.sort, page.desc, COLUMNS, 'seq'), groupKey)}
                  rowKey={(r) => String(r.seq)}
                  rowName={(r) => `record ${r.seq}`}
                  selected={page.seq}
                  sort={page.sort}
                  desc={page.desc}
                  onSort={onSort}
                  onSelect={(seq) => page.set({ seq })}
                />
              )
            }
            details={
              selected ? (
                <Record row={selected} />
              ) : page.seq ? (
                <p className="text-sm text-base-content/70">Record {page.seq} is not among the records read for this range and kind. Widen the range to find it.</p>
              ) : null
            }
          />
        </>
      ) : null}
    </section>
  );
}

// Record is one record with all it holds.
function Record({ row }: { row: AuditRow }) {
  return (
    <article aria-label={`Record ${row.seq}`} className="flex min-w-0 flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-mono font-semibold break-all">{row.action || row.subject}</h2>
        <Outcome row={row} />
      </header>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-base-content/60">Time</dt>
        <dd>
          <When at={row.time} />
        </dd>
        <dt className="text-base-content/60">Who</dt>
        <dd className="break-all">{row.actor}</dd>
        <dt className="text-base-content/60">On what</dt>
        <dd className="break-all">{row.on}</dd>
        {row.reason ? (
          <>
            <dt className="text-base-content/60">Reason</dt>
            <dd>{row.reason}</dd>
          </>
        ) : null}
        <dt className="text-base-content/60">Sequence</dt>
        <dd>
          {row.seq} on {row.subject}
        </dd>
      </dl>
      <pre className="overflow-x-auto rounded-box bg-base-200 p-3 text-xs">{typeof row.raw === 'string' ? row.raw : JSON.stringify(row.raw, null, 2)}</pre>
    </article>
  );
}

// OldAuditAddress sends the address of a record in an earlier Studio to its
// row of the table, with the filters kept.
export function OldAuditAddress() {
  const { seq = '' } = useParams();
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set('seq', seq);
  return <Navigate replace to={`/audit?${next.toString()}`} />;
}

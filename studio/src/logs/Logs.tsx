import { createContext, Fragment, useCallback, useContext, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { api } from '../api/client';
import { countOf } from '../components/count';
import { DataTable } from '../components/DataTable';
import { ErrorBanner } from '../components/ErrorBanner';
import { ListWithDetails, Page, PageHeader, Toolbar } from '../components/Page';
import { sorted, type Column } from '../components/table';
import { usePageParams } from '../components/usePageParams';
import { When } from '../components/time';
import { answered, useFetched, type Answer } from '../components/useFetched';
import { readLogStats, readStatus, type LogStats } from '../mixer/data';
import { bySeverity, severityBadge } from '../mixer/format';
import { count, when } from '../runs/format';
import { idPath } from '../traffic/handoff';

// The windows of the logs, and a range the operator picks.
export const LOG_WINDOWS = [
  { id: '15m', label: 'Last 15 minutes' },
  { id: '1h', label: 'Last hour' },
  { id: '3h', label: 'Last 3 hours' },
  { id: '12h', label: 'Last 12 hours' },
  { id: '24h', label: 'Last 24 hours' },
] as const;
export const CUSTOM = 'custom';

// The severities a line can be filtered by, the most severe first. WARN also
// finds the lines written as WARNING.
export const SEVERITIES = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG'] as const;

export const ORDERS = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'source', label: 'By source' },
  { id: 'level', label: 'Most severe first' },
] as const;

export const PAGE_SIZES = [50, 100, 200, 500] as const;
export const DEFAULT_PAGE_SIZE = 100;

export type LogLine = { timestamp?: string; entity_name?: string; severity?: string; body?: string; attributes?: Record<string, unknown> };

// Filters are what the address holds. A filter with no value is not in it.
export type Filters = {
  since: string; // a window id, or CUSTOM
  from: string; // RFC 3339, with CUSTOM
  to: string; // RFC 3339, with CUSTOM; empty runs to now
  entities: string[];
  levels: string[];
  q: string;
  msg: string;
  trace: string;
  attrs: string[]; // key=value
  order: string;
  size: number;
  page: number; // from 1
};

export function filtersOf(p: URLSearchParams): Filters {
  const size = Number(p.get('size'));
  const page = Number(p.get('page'));
  return {
    since: p.get('since') ?? '1h',
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    entities: p.getAll('entity').filter(Boolean),
    levels: p.getAll('level').map((l) => l.toUpperCase()).filter(Boolean),
    q: p.get('q') ?? '',
    msg: p.get('msg') ?? '',
    trace: p.get('trace') ?? '',
    attrs: p.getAll('attr').filter((a) => a.includes('=')),
    order: p.get('order') ?? 'newest',
    size: (PAGE_SIZES as readonly number[]).includes(size) ? size : DEFAULT_PAGE_SIZE,
    page: Number.isInteger(page) && page > 0 ? page : 1,
  };
}

// The window of a query: a duration back from now, or the range picked.
function windowQuery(f: Filters): { since?: string; until?: string } {
  if (f.since !== CUSTOM) return { since: f.since };
  return { ...(f.from ? { since: f.from } : {}), ...(f.to ? { until: f.to } : {}) };
}

// The filters the counts take: everything but the sources and the levels, so
// the Logs page and the pills can show what the other choices would give.
export function countsQuery(f: Filters) {
  return {
    ...windowQuery(f),
    ...(f.q ? { q: f.q } : {}),
    ...(f.msg ? { message_id: f.msg } : {}),
    ...(f.trace ? { trace_id: f.trace } : {}),
    ...(f.attrs.length ? { attr: f.attrs } : {}),
  };
}

// The query of one page of lines.
export function linesQuery(f: Filters) {
  return {
    ...countsQuery(f),
    ...(f.entities.length ? { entity: f.entities } : {}),
    ...(f.levels.length ? { level: f.levels } : {}),
    ...(f.order !== 'newest' ? { order: f.order } : {}),
    limit: f.size,
    ...(f.page > 1 ? { offset: (f.page - 1) * f.size } : {}),
  };
}

// levelOf names the pill a severity counts under.
export function levelOf(severity: string): string {
  const s = severity.toUpperCase();
  return s === 'WARNING' ? 'WARN' : s;
}

// byLevel adds up the counts of the chosen sources, or of every source, by pill.
export function byLevel(stats: LogStats | null, entities: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!stats) return out;
  const add = (counts: Record<string, number> | undefined) => {
    for (const [sev, n] of Object.entries(counts ?? {})) out[levelOf(sev)] = (out[levelOf(sev)] ?? 0) + n;
  };
  if (entities.length === 0) add(stats.by_severity);
  else for (const e of stats.entities ?? []) if (entities.includes(e.entity_name ?? '')) add(e.by_severity);
  return out;
}

// totalOf is the number of lines the filters give, for the pages.
export function totalOf(stats: LogStats | null, f: Filters): number | null {
  if (!stats) return null;
  const counts = byLevel(stats, f.entities);
  const levels = f.levels.length ? f.levels : Object.keys(counts);
  return levels.reduce((sum, l) => sum + (counts[l] ?? 0), 0);
}

export function windowLabel(f: Filters): string {
  if (f.since !== CUSTOM) return LOG_WINDOWS.find((w) => w.id === f.since)?.label ?? f.since;
  const at = (v: string) => (v ? when(v) : 'now');
  return `From ${f.from ? when(f.from) : 'the oldest line'} to ${at(f.to)}`;
}

type Logs = Filters & {
  // change sets filters and goes back to the first page, unless it sets the page.
  change: (next: Partial<Filters>) => void;
  stats: ReturnType<typeof useFetched<LogStats>>;
  // The entities that are the Mixer and the Racks, to group the list.
  mixer: string;
  racks: Set<string>;
  // The filters as an address query, kept when the lines open and close.
  query: string;
};

const LogsContext = createContext<Logs | null>(null);

export function useLogs(): Logs {
  const logs = useContext(LogsContext);
  if (!logs) throw new Error('useLogs outside LogsProvider');
  return logs;
}

// paramsOf writes filters back as an address query, leaving out the defaults.
export function paramsOf(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.since !== '1h') p.set('since', f.since);
  if (f.since === CUSTOM) {
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
  }
  for (const e of f.entities) p.append('entity', e);
  for (const l of f.levels) p.append('level', l);
  if (f.q) p.set('q', f.q);
  if (f.msg) p.set('msg', f.msg);
  if (f.trace) p.set('trace', f.trace);
  for (const a of f.attrs) p.append('attr', a);
  if (f.order !== 'newest') p.set('order', f.order);
  if (f.size !== DEFAULT_PAGE_SIZE) p.set('size', String(f.size));
  if (f.page > 1) p.set('page', String(f.page));
  return p;
}

const PAGE_KEYS = ['id', 'group', 'sort', 'desc'];

// LogsProvider reads the counts of the window once for the Logs page and the
// lines it opens. The filters live in the address, so a link to them can be shared.
export function LogsProvider({ children }: { children: React.ReactNode }) {
  const [params, setParams] = useSearchParams();
  const f = useMemo(() => filtersOf(params), [params]);
  const cq = countsQuery(f);
  const stats = useFetched(JSON.stringify(cq), () => readLogStats(cq));
  // Without the status, the list is not grouped.
  const status = useFetched('status', readStatus);
  const ready = status.state.status === 'ready' ? status.state.value : null;
  const mixer = ready?.self?.entity_name ?? '';
  const racks = useMemo(() => new Set(ready?.rackNames ?? []), [ready]);

  const change = useCallback(
    (next: Partial<Filters>) => {
      const out = paramsOf({ ...f, page: 1, ...next });
      // The state of the Logs page itself stays: its order, its grouping and the row selected.
      for (const k of PAGE_KEYS) {
        const v = params.get(k);
        if (v !== null) out.set(k, v);
      }
      setParams(out, { replace: true });
    },
    [f, params, setParams],
  );
  const value = { ...f, change, stats, mixer, racks, query: params.toString() };
  return <LogsContext.Provider value={value}>{children}</LogsContext.Provider>;
}

type Group = { label: string; entities: NonNullable<LogStats['entities']> };

// groups puts the Mixer first, then the Racks, then the gears and the rest.
export function groups(entities: LogStats['entities'], mixer: string, racks: Set<string>): Group[] {
  const all = entities ?? [];
  const out: Group[] = [
    { label: 'Mixer', entities: all.filter((e) => mixer !== '' && e.entity_name === mixer) },
    { label: 'Racks', entities: all.filter((e) => racks.has(e.entity_name ?? '')) },
    { label: 'Gears and others', entities: all.filter((e) => e.entity_name !== mixer && !racks.has(e.entity_name ?? '')) },
  ];
  return out.filter((g) => g.entities.length > 0);
}

// toLocalInput and fromLocalInput convert between RFC 3339 and the value of a
// datetime-local input, which is in the browser's time zone.
export function toLocalInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function TimeWindow() {
  const { since, from, to, change } = useLogs();
  return (
    <>
      <select
        aria-label="Window"
        className="select select-sm select-bordered w-44"
        value={since}
        onChange={(e) => {
          const v = e.target.value;
          // A custom range starts as the hour before now, to be adjusted.
          if (v === CUSTOM) change({ since: v, from: fromLocalInput(toLocalInput(new Date(Date.now() - 3600_000).toISOString())), to: '' });
          else change({ since: v, from: '', to: '' });
        }}
      >
        {LOG_WINDOWS.map((w) => (
          <option key={w.id} value={w.id}>
            {w.label}
          </option>
        ))}
        <option value={CUSTOM}>Custom range</option>
      </select>
      {since === CUSTOM ? (
        <>
          <label className="flex items-center gap-2 text-sm">
            From
            <input
              type="datetime-local"
              aria-label="From"
              className="input input-sm input-bordered"
              value={toLocalInput(from)}
              onChange={(e) => change({ from: fromLocalInput(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-2 text-sm" title="An empty end runs to now. Times are in this browser's time zone.">
            To
            <input
              type="datetime-local"
              aria-label="To"
              className="input input-sm input-bordered"
              value={toLocalInput(to)}
              onChange={(e) => change({ to: fromLocalInput(e.target.value) })}
            />
          </label>
        </>
      ) : null}
    </>
  );
}

// Sources picks the sources whose lines are read together: none ticked reads
// every entity. The entities are the ones the counts of the window name.
export function Sources() {
  const { entities, change, stats, mixer, racks } = useLogs();
  const s = stats.state;
  const toggle = (e: string) => change({ entities: entities.includes(e) ? entities.filter((x) => x !== e) : [...entities, e] });
  const label = entities.length === 0 ? 'Every source' : entities.length === 1 ? entities[0] : `${entities.length} sources`;
  const known = s.status === 'ready' ? groups(s.value.entities, mixer, racks) : [];
  // A source of the address that the window does not count stays on offer.
  const others = entities.filter((e) => !known.some((g) => g.entities.some((x) => x.entity_name === e)));
  return (
    <details className="dropdown">
      <summary className="btn btn-sm" aria-label={`Sources: ${label}`}>
        Sources: {label}
      </summary>
      <div className="dropdown-content z-20 mt-1 flex max-h-96 w-72 flex-col gap-2 overflow-y-auto rounded-box border border-base-300 bg-base-100 p-3 shadow">
        <button type="button" className="btn btn-xs btn-ghost self-start" disabled={entities.length === 0} onClick={() => change({ entities: [] })}>
          Read every source
        </button>
        {[...known, ...(others.length ? [{ label: 'Others', entities: others.map((entity_name) => ({ entity_name, total: 0 })) }] : [])].map((g) => (
          <fieldset key={g.label} className="flex flex-col gap-1">
            <legend className="text-xs font-semibold uppercase tracking-wide text-base-content/60">{g.label}</legend>
            {g.entities.map((e) => {
              const name = e.entity_name ?? '';
              return (
                <label key={name} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="checkbox checkbox-sm"
                    aria-label={`Read ${name} with the other sources ticked`}
                    checked={entities.includes(name)}
                    onChange={() => toggle(name)}
                  />
                  <span className="truncate">{name}</span>
                  <span className="ml-auto text-xs tabular-nums text-base-content/60">{count(e.total ?? 0)}</span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
    </details>
  );
}

// One source of logs, as the table of the Logs page shows it.
type Source = { name: string; role: string; chosen: number; errors: number; warnings: number; info: number; debug: number; total: number; counts: Record<string, number> };

const sum = (counts: Record<string, number> | undefined, ...keys: string[]) => keys.reduce((n, k) => n + (counts?.[k] ?? 0), 0);

const GROUPS = [
  { value: '', label: 'Group by role' },
  { value: 'none', label: 'No grouping' },
];

// LogsPage is the Logs section: the window, and the count of lines of each
// source in it. A source opens its lines; its box adds it to the sources read
// together.
export function LogsPage() {
  const f = useLogs();
  const { entities, change, stats, mixer, racks, query } = f;
  const page = usePageParams();
  const id = page.get('id');
  const group = page.get('group');
  const lines = (chosen: string[], sheet: 'lines' | 'live' = 'lines') => {
    const next = paramsOf({ ...filtersOf(new URLSearchParams(query)), entities: chosen, page: 1 });
    return `/logs/${sheet}${next.toString() ? `?${next.toString()}` : ''}`;
  };
  const toggle = (e: string) => change({ entities: entities.includes(e) ? entities.filter((x) => x !== e) : [...entities, e] });
  const s = stats.state;
  const rows = useMemo<Source[]>(
    () =>
      s.status === 'ready'
        ? groups(s.value.entities, mixer, racks).flatMap((g) =>
            g.entities.map((e) => {
              const name = e.entity_name ?? '';
              const c = e.by_severity ?? {};
              return {
                name,
                role: g.label,
                chosen: entities.includes(name) ? 1 : 0,
                errors: sum(c, 'FATAL', 'ERROR'),
                warnings: sum(c, 'WARN', 'WARNING'),
                info: sum(c, 'INFO'),
                debug: sum(c, 'DEBUG', 'TRACE'),
                total: e.total ?? Object.values(c).reduce((n, v) => n + v, 0),
                counts: c,
              };
            }),
          )
        : [],
    [s, mixer, racks, entities],
  );
  const columns: Array<Column<Source>> = [
    { key: 'name', label: 'Source', cell: (r) => r.name },
    { key: 'errors', label: 'Errors', numeric: true, cell: (r) => (r.errors ? <span className="text-error">{count(r.errors)}</span> : '') },
    { key: 'warnings', label: 'Warnings', numeric: true, cell: (r) => (r.warnings ? <span className="text-warning">{count(r.warnings)}</span> : '') },
    { key: 'info', label: 'Info', numeric: true, cell: (r) => (r.info ? count(r.info) : '') },
    { key: 'debug', label: 'Debug', numeric: true, cell: (r) => (r.debug ? count(r.debug) : '') },
    { key: 'total', label: 'Lines', numeric: true, cell: (r) => count(r.total) },
    {
      key: 'chosen',
      label: 'Read together',
      cell: (r) => (
        <input
          type="checkbox"
          className="checkbox checkbox-sm"
          aria-label={`Read ${r.name} with the other sources ticked`}
          checked={r.chosen === 1}
          onClick={(e) => e.stopPropagation()}
          onChange={() => toggle(r.name)}
        />
      ),
    },
  ];
  const desc = page.desc();
  const selected = rows.find((r) => r.name === id);
  const ticked = entities.length;
  return (
    <Page label="Logs">
      <PageHeader
        title="Logs"
        description={
          s.status === 'ready'
            ? `${count(s.value.total)} lines in the ${windowLabel(f).toLowerCase()}. The counts cover the whole window. Tick several sources to read them together.`
            : 'The log lines of the Mixer, the Racks and their gears.'
        }
        actions={
          <>
            <Link className="btn btn-sm btn-primary" to={lines(entities)}>
              {ticked === 0 ? 'Read every source' : ticked === 1 ? `Read ${entities[0]}` : `Read the ${ticked} sources ticked`}
            </Link>
            <Link className="btn btn-sm" to={lines(entities, 'live')}>
              Follow live
            </Link>
            <button type="button" className="btn btn-sm btn-ghost" onClick={stats.reload}>
              Refresh
            </button>
          </>
        }
      />
      <Toolbar count={s.status === 'ready' ? countOf(rows.length, rows.length, { one: 'source', many: 'sources' }) : undefined}>
        <TimeWindow />
        <select aria-label="Group" className="select select-sm select-bordered w-40" value={group} onChange={(e) => page.set({ group: e.target.value })}>
          {GROUPS.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </select>
        {ticked > 0 ? (
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => change({ entities: [] })}>
            Clear the ticks
          </button>
        ) : null}
      </Toolbar>
      {s.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the log counts" /> : null}
      {s.status === 'failed' ? <ErrorBanner message={s.message} /> : null}
      {s.status === 'none' ? <p className="text-sm text-base-content/70">The Mixer sends its telemetry to a collector and keeps no logs.</p> : null}
      {s.status === 'ready' ? (
        <ListWithDetails
          empty={rows.length === 0}
          hint="Select a source to see its counts here."
          list={
            rows.length === 0 ? (
              <p className="text-sm text-base-content/70">No line in this window.</p>
            ) : (
              <DataTable
                label="Sources of logs"
                columns={columns}
                groups={
                  group === 'none'
                    ? [{ label: '', rows: sorted(rows, page.sort, desc, columns, 'name') }]
                    : // The roles in their own order: the Mixer, the Racks, the rest.
                      [...new Set(rows.map((r) => r.role))].map((label) => ({ label, rows: sorted(rows.filter((r) => r.role === label), page.sort, desc, columns, 'name') }))
                }
                rowKey={(r) => r.name}
                rowName={(r) => r.name}
                selected={id}
                sort={page.sort}
                desc={desc}
                onSort={(k) => page.onSort(k, page.sort, desc)}
                onSelect={(name) => page.set({ id: name })}
              />
            )
          }
          details={
            selected ? (
              <>
                <h2 className="font-semibold break-all">{selected.name}</h2>
                <p className="text-sm text-base-content/70">{selected.role}</p>
                <div className="flex flex-wrap gap-2">
                  <Link className="btn btn-sm btn-primary" to={lines([selected.name])}>
                    Read its lines
                  </Link>
                  <Link className="btn btn-sm" to={lines([selected.name], 'live')}>
                    Follow it live
                  </Link>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => toggle(selected.name)}>
                    {selected.chosen ? 'Untick it' : 'Tick it'}
                  </button>
                </div>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  {bySeverity(selected.counts).map(([sev, n]) => (
                    <Fragment key={sev}>
                      <dt>
                        <span className={`badge badge-sm ${severityBadge(sev)}`}>{sev}</span>
                      </dt>
                      <dd className="tabular-nums">{count(n)}</dd>
                    </Fragment>
                  ))}
                  <dt className="text-base-content/60">Every level</dt>
                  <dd className="tabular-nums">{count(selected.total)}</dd>
                </dl>
              </>
            ) : null
          }
        />
      ) : null}
    </Page>
  );
}

async function readLines(f: Filters): Promise<Answer<LogLine[]>> {
  const r = await api.GET('/telemetry/{type}', { params: { path: { type: 'logs' }, query: linesQuery(f) } });
  return answered(r as { data?: LogLine[]; error?: unknown; response: Response }, [501]);
}

// matches says whether a line holds the text, in its body or its attributes.
export function matches(line: LogLine, needle: string): boolean {
  if (!needle) return true;
  const n = needle.toLowerCase();
  return (
    (line.body ?? '').toLowerCase().includes(n) ||
    JSON.stringify(line.attributes ?? {})
      .toLowerCase()
      .includes(n)
  );
}

// onAttribute adds a filter from an attribute of a line: the message for
// flux_id, the attribute itself for the rest.
type OnAttribute = (key: string, value: string) => void;

export function Line({ line, onAttribute }: { line: LogLine; onAttribute?: OnAttribute }) {
  const attrs = Object.entries(line.attributes ?? {});
  return (
    <li className="border-b border-base-200 last:border-0">
      <details className="group">
        <summary className="flex cursor-pointer list-none items-baseline gap-2 py-1 text-sm">
          <span className="shrink-0 font-mono text-xs text-base-content/60 tabular-nums"><When at={line.timestamp} /></span>
          <span className={`badge badge-xs shrink-0 ${severityBadge(line.severity)}`}>{line.severity}</span>
          <span className="shrink-0 font-medium">{line.entity_name}</span>
          <span className="min-w-0 truncate group-open:whitespace-normal">{line.body}</span>
        </summary>
        {attrs.length > 0 ? (
          <dl className="mb-2 ml-4 grid grid-cols-[auto_1fr_auto] items-baseline gap-x-3 text-xs">
            {attrs.map(([k, v]) => {
              const text = typeof v === 'string' ? v : JSON.stringify(v);
              return (
                <div key={k} className="contents">
                  <dt className="font-mono text-base-content/60">{k}</dt>
                  <dd className="break-all font-mono">
                    {k === 'flux_id' && typeof v === 'string' && v !== '' ? (
                      // The page of the message: its envelope, its path and the messages it pairs with.
                      <Link className="link" to={idPath(v)} title="Open the message">
                        {text}
                      </Link>
                    ) : (
                      text
                    )}
                  </dd>
                  <dd>
                    {onAttribute ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        title={k === 'flux_id' ? 'Show every line of this message' : `Show the lines where ${k} is ${text}`}
                        onClick={() => onAttribute(k, text)}
                      >
                        Filter
                      </button>
                    ) : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <p className="mb-2 ml-4 text-xs text-base-content/60">No attributes.</p>
        )}
      </details>
    </li>
  );
}

// A text filter that the Mixer applies: it is sent when the operator presses
// Enter or leaves the field, not on every key. Its caller gives it the key of
// its value, so a filter changed elsewhere starts a new draft.
function TextFilter({ label, placeholder, value, onCommit, width = 'w-56' }: { label: string; placeholder: string; value: string; onCommit: (v: string) => void; width?: string }) {
  const [draft, setDraft] = useState(value);
  const commit = () => {
    if (draft.trim() !== value) onCommit(draft.trim());
  };
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      className={`input input-sm input-bordered ${width}`}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
      onBlur={commit}
    />
  );
}

function AttributeFilters() {
  const { attrs, change } = useLogs();
  const [draft, setDraft] = useState('');
  const ok = /^[^=\s][^=]*=.*$/.test(draft.trim());
  const add = () => {
    const a = draft.trim();
    if (!ok || attrs.includes(a)) return;
    change({ attrs: [...attrs, a] });
    setDraft('');
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        aria-label="Attribute filter"
        placeholder="attribute=value, then Enter"
        className="input input-sm input-bordered w-56 font-mono"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') add();
        }}
      />
      {attrs.map((a) => (
        <span key={a} className="badge badge-outline gap-1 font-mono">
          {a}
          <button type="button" aria-label={`Remove the filter ${a}`} className="cursor-pointer" onClick={() => change({ attrs: attrs.filter((x) => x !== a) })}>
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

// LevelPills are the severities of the chosen sources with their counts. A
// pill shows only its level; several pills show several.
function LevelPills() {
  const { levels, entities, stats, change } = useLogs();
  const counts = byLevel(stats.state.status === 'ready' ? stats.state.value : null, entities);
  const toggle = (l: string) => change({ levels: levels.includes(l) ? levels.filter((x) => x !== l) : [...levels, l] });
  const shown = SEVERITIES.filter((l) => (counts[l] ?? 0) > 0 || levels.includes(l));
  return (
    <div role="group" aria-label="Severities" className="flex flex-wrap items-center gap-1">
      {shown.map((l) => {
        const on = levels.includes(l);
        return (
          <button
            key={l}
            type="button"
            aria-pressed={on}
            className={`badge cursor-pointer gap-1 ${severityBadge(l)} ${levels.length > 0 && !on ? 'opacity-40' : ''} ${on ? 'ring-2 ring-base-content/40' : ''}`}
            title={on ? `Stop filtering on ${l}` : `Show only ${l}${levels.length ? ', with the others chosen' : ''}`}
            onClick={() => toggle(l)}
          >
            {l} <span className="tabular-nums">{count(counts[l] ?? 0)}</span>
          </button>
        );
      })}
      {levels.length > 0 ? (
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => change({ levels: [] })}>
          Every level
        </button>
      ) : null}
    </div>
  );
}

function Pages({ total }: { total: number | null }) {
  const { page, size, change } = useLogs();
  const pages = total === null ? null : Math.max(1, Math.ceil(total / size));
  const go = (p: number) => change({ page: p });
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center gap-2 text-sm">
      <div className="join">
        <button type="button" className="btn btn-sm join-item" disabled={page <= 1} onClick={() => go(1)} aria-label="First page">
          «
        </button>
        <button type="button" className="btn btn-sm join-item" disabled={page <= 1} onClick={() => go(page - 1)} aria-label="Previous page">
          ‹
        </button>
        <span className="btn btn-sm join-item pointer-events-none tabular-nums">{pages === null ? `Page ${page}` : `Page ${page} of ${count(pages)}`}</span>
        <button type="button" className="btn btn-sm join-item" disabled={pages !== null && page >= pages} onClick={() => go(page + 1)} aria-label="Next page">
          ›
        </button>
        <button type="button" className="btn btn-sm join-item" disabled={pages === null || page >= pages} onClick={() => pages && go(pages)} aria-label="Last page">
          »
        </button>
      </div>
      <label className="flex items-center gap-1 whitespace-nowrap">
        Lines per page
        <select aria-label="Lines per page" className="select select-sm select-bordered w-24" value={size} onChange={(e) => change({ size: Number(e.target.value) })}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}

// LogLines is the page of the lines of the window, of the sources chosen or
// all, one page at a time. The Mixer filters, orders and pages them.
export function LogLines() {
  const f = useLogs();
  const { entities, levels, q, msg, trace, attrs, order, page, size, change, stats } = f;
  const key = JSON.stringify(linesQuery(f));
  const { state, reload } = useFetched(key, () => readLines(f));
  const total = totalOf(stats.state.status === 'ready' ? stats.state.value : null, f);
  const filtered = levels.length > 0 || q !== '' || msg !== '' || trace !== '' || attrs.length > 0;
  const onAttribute = (k: string, v: string) => (k === 'flux_id' ? change({ msg: v }) : change({ attrs: attrs.includes(`${k}=${v}`) ? attrs : [...attrs, `${k}=${v}`] }));
  const first = (page - 1) * size;
  const title = entities.length === 0 ? 'Logs of every entity' : entities.length === 1 ? `Logs of ${entities[0]}` : `Logs of ${entities.length} sources`;
  const back = paramsOf({ ...f, entities, page: 1 }).toString();
  return (
    <Page label={title}>
      <PageHeader
        crumbs={[{ to: `/logs${back ? `?${back}` : ''}`, label: 'Logs' }]}
        title={title}
        description={`${windowLabel(f)}${entities.length > 1 ? `: ${entities.join(', ')}` : ''}.`}
        actions={
          <>
            <Link className="btn btn-sm" to={`/logs/live?${f.query}`}>
              Follow live
            </Link>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => {
                reload();
                stats.reload();
              }}
            >
              Refresh
            </button>
          </>
        }
      />
      <Toolbar label="Sources and window">
        <Sources />
        <TimeWindow />
        <label className="flex items-center gap-1 text-sm">
          Order
          <select aria-label="Order" className="select select-sm select-bordered w-40" value={order} onChange={(e) => change({ order: e.target.value })}>
            {ORDERS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </Toolbar>
      <LevelPills />
      <div className="flex flex-wrap items-center gap-2">
        <TextFilter key={`q|${q}`} label="Search the lines" placeholder="Search the body and the attributes" value={q} onCommit={(v) => change({ q: v })} width="w-72" />
        <TextFilter key={`msg|${msg}`} label="Message ID" placeholder="Message ID (flux_id)" value={msg} onCommit={(v) => change({ msg: v })} />
        <TextFilter key={`trace|${trace}`} label="Trace ID" placeholder="Trace ID" value={trace} onCommit={(v) => change({ trace: v })} />
      </div>
      <AttributeFilters />
      {filtered ? (
        <button type="button" className="btn btn-sm btn-ghost self-start" onClick={() => change({ levels: [], q: '', msg: '', trace: '', attrs: [] })}>
          Clear the filters
        </button>
      ) : null}
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the lines" /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'none' ? <p className="text-sm text-base-content/70">The Mixer sends its telemetry to a collector and keeps no logs.</p> : null}
      {state.status === 'ready' ? (
        <>
          <p role="status" aria-label="Lines shown" className="text-xs text-base-content/70">
            {state.value.length === 0
              ? 'No line in this page.'
              : total !== null
                ? `Lines ${count(first + 1)} to ${count(first + state.value.length)} of ${count(Math.max(total, first + state.value.length))}.`
                : `Lines ${count(first + 1)} to ${count(first + state.value.length)}.`}
          </p>
          <Pages total={total} />
          {state.value.length > 0 ? (
            <ul aria-label="Log lines" className="flex flex-col">
              {state.value.map((l, i) => (
                <Line key={`${l.timestamp}-${i}`} line={l} onAttribute={onAttribute} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-base-content/70">No line to show.</p>
          )}
          {state.value.length > 20 ? <Pages total={total} /> : null}
        </>
      ) : null}
    </Page>
  );
}

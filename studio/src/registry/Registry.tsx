import { createContext, useCallback, useContext, useMemo } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';

import { CodeView } from '../components/CodeView';
import { DataTable } from '../components/DataTable';
import { ListWithDetails } from '../components/Page';
import { sorted, type Column } from '../components/table';
import { ErrorBanner } from '../components/ErrorBanner';
import { When } from '../components/time';
import { useFetched } from '../components/useFetched';
import type { Loaded } from '../topology/data';
import { bytes } from '../mixer/format';
import { shortHash } from '../scenarios/data';
import { useCanWrite } from '../session/SessionProvider';
import { DOCS_URL } from '../session/guide';
import { RACK_POLL_MS } from '../topology/state';
import {
  entityRows,
  groupRows,
  isNode,
  matches,
  NODE_GROUPS,
  readRegistry,
  readStats,
  SCENARIO_GROUPS,
  typeLabel,
  type Entity,
  type EntityRow,
  type Manifest,
  type RegistryData,
  type RegistryStats,
  type Wasm,
} from './data';

type Registry = { data: Loaded<RegistryData>; stats: Loaded<RegistryStats>; reload: () => void };

const RegistryContext = createContext<Registry | null>(null);

function useRegistry(): Registry {
  const r = useContext(RegistryContext);
  if (!r) throw new Error('useRegistry outside RegistryProvider');
  return r;
}

// RegistryProvider reads the registry, and follows the metrics of its
// entities as the canvas does.
export function RegistryProvider({ children }: { children: React.ReactNode }) {
  const canWrite = useCanWrite();
  const { state, reload } = useFetched(canWrite ? 'registry' : 'registry-read', () => readRegistry(canWrite));
  const { state: stats } = useFetched('registry-stats', readStats, RACK_POLL_MS);
  return <RegistryContext.Provider value={{ data: state, stats, reload }}>{children}</RegistryContext.Provider>;
}

const spinner = (label: string) => <span className="loading loading-spinner" role="status" aria-label={label} />;

// Presence of a node: a dot that says online or offline, with the word for a
// screen reader.
function Presence({ online }: { online?: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1 text-xs text-base-content/70">
      <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${online ? 'bg-success' : 'bg-base-content/30'}`} />
      {online ? 'online' : 'offline'}
    </span>
  );
}

const rate = (n: number | undefined) => (n === undefined ? '' : n === 0 ? '0' : n < 10 ? n.toFixed(2) : n.toFixed(0));
const millis = (n: number | undefined) => (n === undefined ? '' : n < 10 ? n.toFixed(2) : n.toFixed(0));


type View = 'entities' | 'types' | 'wasm';

// The state of the page lives in its address, so that a view, its filters and
// the selected row can be shared and come back with Back.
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
  const view = (['entities', 'types', 'wasm'] as const).find((v) => v === params.get('view')) ?? 'entities';
  return {
    params,
    set,
    view: view as View,
    q: params.get('q') ?? '',
    type: params.get('type') ?? '',
    group: params.get('group') ?? '',
    sort: params.get('sort') ?? '',
    desc: params.get('desc') === '1',
    id: params.get('id') ?? '',
    // The address of a row of a view, with the filters kept.
    linkTo: (id: string, v: View = 'entities') => {
      const next = new URLSearchParams(params);
      if (v !== view) {
        for (const k of ['type', 'group', 'sort', 'desc', 'q']) next.delete(k);
      }
      if (v === 'entities') next.delete('view');
      else next.set('view', v);
      next.set('id', id);
      return `/registry?${next.toString()}`;
    },
  };
}


const ENTITY_COLUMNS: Array<Column<EntityRow>> = [
  { key: 'name', label: 'Name', cell: (r) => r.name || shortHash(r.entity.entity_id) },
  { key: 'type', label: 'Type', cell: (r) => r.type },
  { key: 'runsOn', label: 'Runs on', cell: (r) => r.runsOn },
  { key: 'detail', label: 'Gear type or version', cell: (r) => <span className="font-mono text-xs">{r.detail}</span> },
  { key: 'status', label: 'Status', cell: (r) => r.status },
  { key: 'presence', label: 'Presence', cell: (r) => (r.presence ? <Presence online={r.presence === 'online'} /> : '') },
  { key: 'in', label: 'In /s', numeric: true, cell: (r) => rate(r.in) },
  { key: 'out', label: 'Out /s', numeric: true, cell: (r) => rate(r.out) },
  { key: 'meanMs', label: 'Mean ms', numeric: true, cell: (r) => millis(r.meanMs) },
  { key: 'reported', label: 'Reported', cell: (r) => (r.reported ? <When at={r.reported} /> : '') },
];

const ENTITY_GROUPS: Array<{ value: keyof EntityRow & string; label: string }> = [
  { value: 'group', label: 'Type' },
  { value: 'runsOn', label: 'Runs on' },
  { value: 'status', label: 'Status' },
  { value: 'presence', label: 'Presence' },
];

type TypeRow = { manifest: Manifest; type: string; category: string; status: string; ports: number; used: number };

const TYPE_COLUMNS: Array<Column<TypeRow>> = [
  { key: 'type', label: 'Gear type', cell: (r) => <span className="font-mono">{r.type}</span> },
  { key: 'category', label: 'Category', cell: (r) => r.category },
  { key: 'status', label: 'Status', cell: (r) => r.status },
  { key: 'ports', label: 'Ports', numeric: true, cell: (r) => r.ports },
  { key: 'used', label: 'Gears in the active scenario', numeric: true, cell: (r) => r.used },
];

type WasmRow = { wasm: Wasm; hash: string; size: number; status: string };

const WASM_COLUMNS: Array<Column<WasmRow>> = [
  { key: 'hash', label: 'Module', cell: (r) => <span className="font-mono" title={r.hash}>{shortHash(r.hash)}</span> },
  { key: 'size', label: 'Size', numeric: true, cell: (r) => bytes(r.size) },
  { key: 'status', label: 'Status', cell: (r) => r.status },
];


// RegistryPage is the Registry section: every node and entity of the registry
// in one table that sorts, groups and filters, with its traffic over the latest
// batch, and the gear types and Wasm modules this Mixer can run. A selected row
// shows its details beside the table.
// gearDocURL is the reference page of a gear type on the public docs site.
// The slug of a manifest names the page among the gear references, as the
// engine's own link does.
export function gearDocURL(slug: string): string {
  return `${DOCS_URL}reference/gears/${encodeURIComponent(slug.replace(/^\/+|\/+$/g, ''))}/`;
}

export function RegistryPage() {
  const { data, stats, reload } = useRegistry();
  const page = usePageState();
  const d = data.status === 'ready' ? data.value : null;
  const st = stats.status === 'ready' ? stats.value : null;
  const rows = useMemo(() => (d ? entityRows(d, st?.byID ?? new Map(), st?.now ?? 0) : []), [d, st]);
  const typeRows = useMemo<TypeRow[]>(
    () =>
      (d?.gears ?? []).map((m) => ({
        manifest: m,
        type: m.type ?? '',
        category: m.category ?? '',
        status: m.status ?? '',
        ports: (m.ports ?? []).length,
        used: (d?.scenario ?? []).filter((e) => e.type === 'GEAR' && e.attributes?.gear_type === m.type).length,
      })),
    [d],
  );
  const wasmRows = useMemo<WasmRow[]>(() => (d?.wasm ?? []).map((w) => ({ wasm: w, hash: w.hash ?? '', size: w.size_bytes ?? 0, status: w.status ?? '' })), [d]);
  const groupsPresent = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.group, (counts.get(r.group) ?? 0) + 1);
    return [...NODE_GROUPS, ...SCENARIO_GROUPS].map((g) => ({ label: g.label, n: counts.get(g.label) ?? 0 })).filter((g) => g.n > 0);
  }, [rows]);

  const onSort = (key: string) => page.set({ sort: key, desc: page.sort === key && !page.desc ? '1' : null });
  const q = page.q.trim().toLowerCase();

  let table: React.ReactNode;
  let detail: React.ReactNode = null;
  let shown: number;
  let total: number;
  if (page.view === 'entities') {
    const kept = rows.filter((r) => (!page.type || r.group === page.type) && matches(r.entity, page.q));
    const groupKey = (ENTITY_GROUPS.find((g) => g.value === page.group)?.value ?? null) as keyof EntityRow | null;
    shown = kept.length;
    total = rows.length;
    table = (
      <DataTable
        label="Registry entities"
        columns={ENTITY_COLUMNS}
        groups={groupRows(sorted(kept, page.sort, page.desc, ENTITY_COLUMNS, 'name'), groupKey)}
        rowKey={(r) => r.entity.entity_id ?? ''}
        rowName={(r) => r.name}
        selected={page.id}
        sort={page.sort}
        desc={page.desc}
        onSort={onSort}
        onSelect={(id) => page.set({ id })}
      />
    );
    const row = rows.find((r) => r.entity.entity_id === page.id);
    if (row) detail = <EntityDetail row={row} rows={rows} linkTo={page.linkTo} />;
  } else if (page.view === 'types') {
    const kept = typeRows.filter((r) => !q || r.type.toLowerCase().includes(q) || (r.manifest.summary ?? '').toLowerCase().includes(q) || r.category.toLowerCase().includes(q));
    const groupKey = page.group === 'category' || page.group === 'status' ? (page.group as keyof TypeRow) : null;
    shown = kept.length;
    total = typeRows.length;
    table = (
      <DataTable
        label="Gear types"
        columns={TYPE_COLUMNS}
        groups={groupRows(sorted(kept, page.sort, page.desc, TYPE_COLUMNS, 'type'), groupKey)}
        rowKey={(r) => r.type}
        rowName={(r) => r.type}
        selected={page.id}
        sort={page.sort}
        desc={page.desc}
        onSort={onSort}
        onSelect={(id) => page.set({ id })}
      />
    );
    const m = d?.gears?.find((g) => g.type === page.id);
    if (m) detail = <GearTypeDetail m={m} scenario={d?.scenario ?? []} linkTo={page.linkTo} />;
  } else {
    const kept = wasmRows.filter((r) => !q || r.hash.toLowerCase().startsWith(q.replace(/^sha256:/, '')));
    shown = kept.length;
    total = wasmRows.length;
    table = (
      <DataTable
        label="Wasm modules"
        columns={WASM_COLUMNS}
        groups={groupRows(sorted(kept, page.sort, page.desc, WASM_COLUMNS, 'hash'), page.group === 'status' ? 'status' : null)}
        rowKey={(r) => r.hash}
        rowName={(r) => shortHash(r.hash)}
        selected={page.id}
        sort={page.sort}
        desc={page.desc}
        onSort={onSort}
        onSelect={(id) => page.set({ id })}
      />
    );
    const w = wasmRows.find((r) => r.hash === page.id);
    if (w) detail = <WasmDetail w={w.wasm} />;
  }

  const views: Array<{ id: View; label: string; n: number }> = [
    { id: 'entities', label: 'Entities', n: rows.length },
    ...(d?.gears ? [{ id: 'types' as View, label: 'Gear types', n: typeRows.length }] : []),
    ...(d?.wasm ? [{ id: 'wasm' as View, label: 'Wasm modules', n: wasmRows.length }] : []),
  ];
  const groupChoices =
    page.view === 'entities'
      ? ENTITY_GROUPS
      : page.view === 'types'
        ? [
            { value: 'category', label: 'Category' },
            { value: 'status', label: 'Status' },
          ]
        : [{ value: 'status', label: 'Status' }];

  return (
    <section className="@container flex flex-col gap-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-lg font-semibold">Registry</h1>
        {d ? (
          <p aria-label="Active scenario" className="text-sm">
            {d.active ? (
              <>
                Active scenario{' '}
                <Link className="link font-mono" to={`/scenarios/${encodeURIComponent(d.active.name ?? '')}?v=${encodeURIComponent(d.active.version ?? '')}`}>
                  {d.active.name}:{d.active.version}
                </Link>
                {d.active.activated_at ? (
                  <span className="text-base-content/60">
                    , since <When at={d.active.activated_at / 1e6} />
                  </span>
                ) : null}
              </>
            ) : (
              <span className="text-base-content/70">No scenario is active.</span>
            )}
          </p>
        ) : null}
        <button type="button" className="btn btn-sm btn-ghost ml-auto" onClick={reload}>
          Refresh
        </button>
      </header>
      {data.status === 'loading' ? spinner('Loading the registry') : null}
      {data.status === 'failed' ? <ErrorBanner message={data.message} /> : null}
      {d?.problems.map((p) => <ErrorBanner key={p} message={p} />)}
      {stats.status === 'failed' ? <ErrorBanner message={stats.message} /> : null}
      {d ? (
        <>
          <div role="group" aria-label="What the table lists" className="join">
            {views.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={page.view === v.id}
                className={`btn btn-sm join-item ${page.view === v.id ? 'btn-active' : ''}`}
                onClick={() => page.set({ view: v.id === 'entities' ? null : v.id, id: null, type: null, group: null, sort: null, desc: null })}
              >
                {v.label} <span className="font-normal text-base-content/60">{v.n}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Filter the table"
              placeholder={page.view === 'wasm' ? 'Hash' : page.view === 'types' ? 'Type, category or summary' : 'Name, type or ID'}
              className="input input-sm input-bordered w-56"
              value={page.q}
              onChange={(e) => page.set({ q: e.target.value })}
            />
            {page.view === 'entities' ? (
              <select aria-label="Type" className="select select-sm select-bordered w-40" value={page.type} onChange={(e) => page.set({ type: e.target.value })}>
                <option value="">Every type</option>
                {groupsPresent.map((g) => (
                  <option key={g.label} value={g.label}>
                    {g.label} ({g.n})
                  </option>
                ))}
              </select>
            ) : null}
            <select aria-label="Group by" className="select select-sm select-bordered w-40" value={page.group} onChange={(e) => page.set({ group: e.target.value })}>
              <option value="">No groups</option>
              {groupChoices.map((g) => (
                <option key={g.value} value={g.value}>
                  Group by {g.label.toLowerCase()}
                </option>
              ))}
            </select>
            <span className="text-sm text-base-content/60">
              {shown === total ? `${total} rows` : `${shown} of ${total} rows`}
            </span>
          </div>
          <ListWithDetails list={table} details={detail} hint="Select a row to see its details beside the table." />
        </>
      ) : null}
    </section>
  );
}

// OldRegistryAddress sends the address of an entity or a gear type of an
// earlier Studio to the row of the table.
export function OldRegistryAddress({ view }: { view: 'entities' | 'types' }) {
  const { id = '' } = useParams();
  return <Navigate replace to={`/registry?${view === 'types' ? 'view=types&' : ''}id=${encodeURIComponent(id)}`} />;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === undefined || children === null || children === '') return null;
  return (
    <>
      <dt className="text-base-content/60">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

const ZERO = '00000000-0000-0000-0000-000000000000';
const id = (v?: string) => (v && v !== ZERO ? <span className="break-all font-mono">{v}</span> : undefined);

type LinkTo = (id: string, view?: View) => string;

// EntityDetail shows one entity of the registry, its traffic, and links to
// the entities it names.
function EntityDetail({ row, rows, linkTo }: { row: EntityRow; rows: EntityRow[]; linkTo: LinkTo }) {
  const e = row.entity;
  const byID = new Map(rows.map((r) => [r.entity.entity_id ?? '', r.entity]));
  const attrs = { ...(e.attributes ?? {}) };
  // The IDs an entity names lead to the entity.
  const linked = (key: string) => {
    const v = typeof attrs[key] === 'string' ? (attrs[key] as string) : '';
    const target = byID.get(v);
    delete attrs[key];
    if (!v) return undefined;
    return target ? (
      <Link className="link" to={linkTo(target.entity_id ?? '')}>
        {target.name || v}
      </Link>
    ) : (
      <span className="break-all font-mono">{v}</span>
    );
  };
  const gearType = typeof attrs.gear_type === 'string' ? (attrs.gear_type as string) : '';
  if (gearType) delete attrs.gear_type;
  const rack = e.type === 'RACK' && !e.kind ? e.name : undefined;
  const scenarioLink = linked('scenario_id');
  const gearLink = linked('gear');
  const fromLink = linked('from');
  const toLink = linked('to');
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">
        {e.name} <span className="text-sm font-normal text-base-content/60">{typeLabel(e)}</span>
      </h2>
      <dl aria-label="Registry entity" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <Row label="Entity ID">{id(e.entity_id)}</Row>
        <Row label="Type">
          {e.type} ({e.type_id})
        </Row>
        <Row label="Kind">{e.kind}</Row>
        <Row label="Status">{e.status}</Row>
        <Row label="Runs on">{row.runsOn}</Row>
        {isNode(e) ? (
          <Row label="Presence">
            <Presence online={e.online} />
          </Row>
        ) : null}
        <Row label="Version">{e.version}</Row>
        <Row label="Address">{e.ip ? `${e.ip}${e.port ? `:${e.port}` : ''}` : undefined}</Row>
        <Row label="Machine ID">{id(e.machine_id)}</Row>
        <Row label="Mixer ID">{id(e.mixer_id)}</Row>
        <Row label="Gear type">
          {gearType ? (
            <Link className="link font-mono" to={linkTo(gearType, 'types')}>
              {gearType}
            </Link>
          ) : undefined}
        </Row>
        <Row label="Scenario">{scenarioLink}</Row>
        <Row label="Gear">{gearLink}</Row>
        <Row label="From">{fromLink}</Row>
        <Row label="To">{toLink}</Row>
        <Row label="First seen">{e.first_seen && !e.first_seen.startsWith('0001') ? <When at={e.first_seen} /> : undefined}</Row>
        <Row label="Last seen">{e.last_seen && !e.last_seen.startsWith('0001') ? <When at={e.last_seen} /> : undefined}</Row>
        <Row label="In /s">{rate(row.in) || undefined}</Row>
        <Row label="Out /s">{rate(row.out) || undefined}</Row>
        <Row label="Mean ms">{millis(row.meanMs) || undefined}</Row>
        <Row label="Reported">{row.reported ? <When at={row.reported} /> : undefined}</Row>
      </dl>
      {rack ? (
        <p className="text-sm">
          <Link className="link" to={`/traffic/${encodeURIComponent(rack)}`}>
            Traffic on {rack}
          </Link>
        </p>
      ) : null}
      {Object.keys(attrs).length > 0 ? (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Other attributes</h3>
          <CodeView label={`The other attributes of ${e.name}`} text={JSON.stringify(attrs, null, 2)} />
        </div>
      ) : null}
    </section>
  );
}

function schemaText(m: Manifest): string {
  if (!m.config_schema) return '';
  try {
    return JSON.stringify(JSON.parse(m.config_schema), null, 2);
  } catch {
    return m.config_schema;
  }
}

// GearTypeDetail shows one gear type of the catalog: what it is, its ports
// and the schema of its configuration.
function GearTypeDetail({ m, scenario, linkTo }: { m: Manifest; scenario: Entity[]; linkTo: LinkTo }) {
  const used = scenario.filter((e) => e.type === 'GEAR' && e.attributes?.gear_type === m.type);
  const schema = schemaText(m);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-mono text-base font-semibold">{m.type}</h2>
      {m.summary ? <p className="text-sm">{m.summary}</p> : null}
      <dl aria-label="Gear type" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <Row label="Category">{m.category}</Row>
        <Row label="Status">{m.status}</Row>
        <Row label="Terminus">{m.terminus}</Row>
        <Row label="In the active scenario">
          {used.length > 0
            ? used.map((g, i) => (
                <span key={g.entity_id}>
                  {i > 0 ? ', ' : ''}
                  <Link className="link" to={linkTo(g.entity_id ?? '')}>
                    {g.name}
                  </Link>
                </span>
              ))
            : 'not used'}
        </Row>
        <Row label="Documentation">
          {m.doc_slug ? (
            <a className="link" href={gearDocURL(m.doc_slug)} target="_blank" rel="noopener noreferrer">
              {m.doc_slug}
            </a>
          ) : undefined}
        </Row>
      </dl>
      {(m.ports ?? []).length > 0 ? (
        <div className="overflow-x-auto">
          <table aria-label="Ports" className="table table-sm">
            <thead>
              <tr>
                <th>Port</th>
                <th>Direction</th>
                <th>Role</th>
                <th>What it carries</th>
              </tr>
            </thead>
            <tbody>
              {(m.ports ?? []).map((p) => (
                <tr key={`${p.dir}:${p.name}`}>
                  <td className="font-mono">
                    {p.name}
                    {p.dynamic ? <span className="badge badge-ghost badge-xs ml-1">dynamic</span> : null}
                  </td>
                  <td>{p.dir === 'input' ? 'in' : 'out'}</td>
                  <td>{p.role}</td>
                  <td>{p.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {schema ? (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Configuration schema</h3>
          <CodeView label={`The configuration schema of ${m.type}`} text={schema} />
        </div>
      ) : null}
    </section>
  );
}

function WasmDetail({ w }: { w: Wasm }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Wasm module</h2>
      <dl aria-label="Wasm module" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <Row label="Hash">{id(w.hash)}</Row>
        <Row label="Size">{bytes(w.size_bytes)}</Row>
        <Row label="Status">{w.status}</Row>
      </dl>
    </section>
  );
}

import { createContext, useContext, useMemo } from 'react';
import { Link, useParams } from 'react-router';

import { api } from '../api/client';
import type { components } from '../api/schema';
import { CodeView } from '../components/CodeView';
import { countOf } from '../components/count';
import { DataTable } from '../components/DataTable';
import { ErrorBanner } from '../components/ErrorBanner';
import { Crumbs, ListWithDetails, Page, PageHeader, Toolbar } from '../components/Page';
import { groupRows, sorted, type Column } from '../components/table';
import { usePageParams } from '../components/usePageParams';
import { answered, useFetched, type Answer } from '../components/useFetched';
import { readStoreStats } from '../mixer/data';
import { bytes, kindCount } from '../mixer/format';
import { filed, shortHash } from '../scenarios/data';
import { useCanWrite } from '../session/SessionProvider';
import { specPath } from '../specs/data';
import type { Loaded } from '../topology/data';

type Spec = components['schemas']['api.SpecSummary'];
type Scenario = components['schemas']['api.ScenarioSummary'];
type Wasm = components['schemas']['catalog.WasmMetadata'];

// One stored version, of a spec or of a scenario, as the store lists it.
export type Version = {
  kind: 'spec' | 'scenario';
  name: string;
  tag: string;
  hash: string;
  size: number;
  imported_at?: string;
  latest: boolean;
  active: boolean;
  title?: string;
  protocol?: string;
};

export type Listing = { specs: Version[] | null; scenarios: Version[] | null; wasm: Wasm[] | null; problems: string[] };

const fromSpec = (s: Spec): Version => ({
  kind: 'spec',
  name: s.name ?? '',
  tag: s.tag ?? '',
  hash: s.hash ?? '',
  size: s.size ?? 0,
  imported_at: s.imported_at,
  latest: s.latest === true,
  active: false,
  title: s.title,
  protocol: s.protocol,
});

const fromScenario = (s: Scenario): Version => ({
  kind: 'scenario',
  name: s.name ?? '',
  tag: s.tag ?? '',
  hash: s.hash ?? '',
  size: s.size ?? 0,
  imported_at: s.imported_at,
  latest: s.latest === true,
  active: s.active === true,
});

// readListing reads the three listings. One that fails is said, and the others
// are still shown. A read session does not read the Wasm catalog, which the
// Mixer refuses to a reader.
async function readListing(withWasm: boolean): Promise<Answer<Listing>> {
  const [specs, scenarios, wasm] = await Promise.all([
    api.GET('/specs'),
    api.GET('/scenarios'),
    withWasm ? api.GET('/wasm/catalog') : Promise.resolve(null),
  ]);
  const problems: string[] = [];
  const take = <T, U>(what: string, r: { data?: T[]; error?: unknown; response: Response }, map: (t: T) => U, none: number[] = []): U[] | null => {
    const a = answered(r, none);
    if ('value' in a) return a.value.map(map);
    if ('failed' in a) problems.push(`The ${what} cannot be read: ${a.failed}`);
    return null;
  };
  return {
    value: {
      specs: take('specs', specs, fromSpec),
      scenarios: take('scenarios', scenarios, fromScenario, [501]),
      wasm: wasm ? take('Wasm modules', wasm, (w: Wasm) => w) : null,
      problems,
    },
  };
}

type Store = { listing: Loaded<Listing>; reload: () => void };

const StoreContext = createContext<Store | null>(null);

function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStore outside StoreProvider');
  return store;
}

// StoreProvider reads the listings once for the Store page and the versions it opens.
export function StoreProvider({ children }: { children: React.ReactNode }) {
  const canWrite = useCanWrite();
  const { state, reload } = useFetched(canWrite ? 'listing' : 'listing-read', () => readListing(canWrite));
  return <StoreContext.Provider value={{ listing: state, reload }}>{children}</StoreContext.Provider>;
}

// find gives the versions whose hash starts with the text, or whose name holds
// it. An empty text finds them all.
export function find(versions: Version[], text: string): Version[] {
  const t = text.trim().toLowerCase();
  if (!t) return versions;
  return versions.filter((v) => v.hash.toLowerCase().startsWith(t.replace(/^sha256:/, '')) || v.name.toLowerCase().includes(t));
}


// byName gathers the versions of each name, in the order of the listing.
export function byName(versions: Version[]): Array<{ name: string; versions: Version[] }> {
  const by = new Map<string, Version[]>();
  for (const v of versions) by.set(v.name, [...(by.get(v.name) ?? []), v]);
  return [...by].map(([name, vs]) => ({ name, versions: vs }));
}

function Totals() {
  const { state } = useFetched('store', readStoreStats);
  if (state.status !== 'ready') return null;
  return (
    <span aria-label="Store totals">
      {(state.value.kinds ?? [])
        .filter((k) => !k.error)
        .map((k) => `${kindCount(k.kind, k.versions ?? 0)} (${bytes(k.bytes)})`)
        .join(', ')}
      .
    </span>
  );
}

// One row of the store: a spec or a scenario by its name, or a Wasm module by
// its hash.
type Row = {
  key: string;
  kind: 'spec' | 'scenario' | 'wasm';
  name: string;
  versions: Version[];
  count: number;
  active: string;
  filed: string;
  size: number;
  hash: string;
  status: string;
};

const KIND_LABEL: Record<Row['kind'], string> = { spec: 'spec', scenario: 'scenario', wasm: 'Wasm module' };
const KINDS = [
  { value: '', label: 'Every kind' },
  { value: 'spec', label: 'Specs' },
  { value: 'scenario', label: 'Scenarios' },
  { value: 'wasm', label: 'Wasm modules' },
];
const GROUPS = [
  { value: '', label: 'Group by kind' },
  { value: 'none', label: 'No grouping' },
];

const COLUMNS: Array<Column<Row>> = [
  { key: 'name', label: 'Name', cell: (r) => (r.kind === 'wasm' ? <span className="font-mono">{shortHash(r.hash)}</span> : r.name) },
  { key: 'kind', label: 'Kind', cell: (r) => KIND_LABEL[r.kind] },
  { key: 'count', label: 'Versions', numeric: true, cell: (r) => (r.kind === 'wasm' ? '' : r.count) },
  { key: 'active', label: 'Active', cell: (r) => (r.active ? <span className="badge badge-success badge-sm">{r.active}</span> : '') },
  { key: 'filed', label: 'Last filed', cell: (r) => (r.filed ? filed(r.filed) : '') },
  { key: 'size', label: 'Size', numeric: true, cell: (r) => bytes(r.size) },
];

// rowsOf gathers the listing into rows: each name once, with its versions,
// and each Wasm module.
function rowsOf(l: Listing): Row[] {
  const named = (versions: Version[]): Row[] =>
    byName(versions).map(({ name, versions: vs }) => {
      const latest = vs.find((v) => v.latest) ?? vs[0];
      return {
        key: `${latest.kind}/${name}`,
        kind: latest.kind,
        name,
        versions: vs,
        count: vs.length,
        active: vs.find((v) => v.active)?.tag ?? '',
        filed: vs.reduce((last, v) => (v.imported_at && v.imported_at > last ? v.imported_at : last), ''),
        size: vs.reduce((n, v) => n + v.size, 0),
        hash: latest.hash,
        status: '',
      };
    });
  const wasm = (l.wasm ?? []).map<Row>((w) => ({
    key: `wasm/${w.hash ?? ''}`,
    kind: 'wasm',
    name: w.hash ?? '',
    versions: [],
    count: 0,
    active: '',
    filed: '',
    size: w.size_bytes ?? 0,
    hash: w.hash ?? '',
    status: w.status ?? '',
  }));
  return [...named(l.specs ?? []), ...named(l.scenarios ?? []), ...wasm];
}

// StorePage is the Store section: what the content store holds, each spec and
// scenario once by its name and each Wasm module by its hash. The versions of
// a name are in the Specs or the Scenarios screen. The search finds a name, or
// a version by the start of its hash.
export function StorePage() {
  const { listing, reload } = useStore();
  const page = usePageParams();
  const text = page.get('q');
  const kind = page.get('kind');
  const group = page.get('group');
  const id = page.get('id');
  const l = listing.status === 'ready' ? listing.value : null;
  const rows = useMemo(() => (l ? rowsOf(l) : []), [l]);
  const t = text.trim().toLowerCase().replace(/^sha256:/, '');
  const kept = rows.filter((r) => (kind === '' || r.kind === kind) && (t === '' || (r.kind === 'wasm' ? r.hash.toLowerCase().startsWith(t) : find(r.versions, text).length > 0)));
  const desc = page.desc();
  const selected = rows.find((r) => r.key === id);
  return (
    <Page label="Store">
      <PageHeader
        title="Store"
        description={
          <>
            The specs, scenarios and Wasm modules the Mixer keeps, by name. <Totals />
          </>
        }
        actions={
          <button type="button" className="btn btn-sm btn-ghost" onClick={reload}>
            Refresh
          </button>
        }
      />
      {listing.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the store" /> : null}
      {listing.status === 'failed' ? <ErrorBanner message={listing.message} /> : null}
      {l ? (
        <>
          {l.problems.map((p) => (
            <ErrorBanner key={p} message={p} />
          ))}
          {l.scenarios ? null : <p className="text-sm text-base-content/70">This Mixer keeps no scenarios in its content store.</p>}
          <Toolbar count={countOf(kept.length, rows.length, { one: 'entry', many: 'entries' })}>
            <input
              type="search"
              aria-label="Find by hash or name"
              placeholder="Hash or name"
              className="input input-sm input-bordered w-56"
              value={text}
              onChange={(e) => page.set({ q: e.target.value })}
            />
            <select aria-label="Kind" className="select select-sm select-bordered w-40" value={kind} onChange={(e) => page.set({ kind: e.target.value })}>
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
            <select aria-label="Group" className="select select-sm select-bordered w-40" value={group} onChange={(e) => page.set({ group: e.target.value })}>
              {GROUPS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </Toolbar>
          <ListWithDetails
            empty={kept.length === 0}
            hint="Select an entry to see where its versions are."
            list={
              kept.length === 0 ? (
                <p className="text-sm text-base-content/70">{rows.length === 0 ? 'The store is empty.' : 'Nothing matches.'}</p>
              ) : (
                <DataTable
                  label="What the store holds"
                  columns={COLUMNS}
                  groups={groupRows(sorted(kept, page.sort, desc, COLUMNS, 'name'), group === 'none' ? null : 'kind')}
                  rowKey={(r) => r.key}
                  rowName={(r) => r.name}
                  selected={id}
                  sort={page.sort}
                  desc={desc}
                  onSort={(k) => page.onSort(k, page.sort, desc)}
                  onSelect={(k) => page.set({ id: k })}
                />
              )
            }
            details={selected ? <Entry row={selected} text={text} /> : null}
          />
        </>
      ) : null}
    </Page>
  );
}

// Entry is what the details panel says of one entry of the store. A search
// by hash that matched one version leads to that version.
function Entry({ row, text }: { row: Row; text: string }) {
  if (row.kind === 'wasm') {
    return (
      <>
        <h2 className="font-semibold">Wasm module</h2>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
          <dt className="text-base-content/60">Hash</dt>
          <dd className="break-all font-mono">sha256:{row.hash}</dd>
          <dt className="text-base-content/60">Size</dt>
          <dd>{bytes(row.size)}</dd>
          <dt className="text-base-content/60">Status</dt>
          <dd>{row.status || 'not given'}</dd>
        </dl>
      </>
    );
  }
  const hit = text.trim() ? find(row.versions, text).filter((v) => !v.name.toLowerCase().includes(text.trim().toLowerCase())) : [];
  const one = hit.length === 1 ? hit[0].tag : undefined;
  const latest = row.versions.find((v) => v.latest) ?? row.versions[0];
  const screen = row.kind === 'spec' ? specPath(row.name, one) : `/scenarios/${encodeURIComponent(row.name)}${one ? `?v=${encodeURIComponent(one)}` : ''}`;
  const shownTag = one ?? latest.tag;
  return (
    <>
      <h2 className="font-semibold break-all">{row.name}</h2>
      <div className="flex flex-wrap gap-2">
        <Link className="btn btn-sm btn-primary" to={screen}>
          {row.kind === 'spec' ? 'Open in Specs' : 'Open in Scenarios'}
        </Link>
        <Link className="btn btn-sm btn-ghost" to={`/store/${row.kind}/${encodeURIComponent(row.name)}/${encodeURIComponent(shownTag)}`}>
          Show the stored bytes of {shownTag}
        </Link>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-base-content/60">Kind</dt>
        <dd>{KIND_LABEL[row.kind]}</dd>
        <dt className="text-base-content/60">Versions</dt>
        <dd>{row.count}</dd>
        <dt className="text-base-content/60">Latest</dt>
        <dd className="font-mono">{latest.tag}</dd>
        {row.active ? (
          <>
            <dt className="text-base-content/60">Active</dt>
            <dd className="font-mono">{row.active}</dd>
          </>
        ) : null}
        {latest.title ? (
          <>
            <dt className="text-base-content/60">Title</dt>
            <dd>{latest.title}</dd>
          </>
        ) : null}
        <dt className="text-base-content/60">Size, all versions</dt>
        <dd>{bytes(row.size)}</dd>
      </dl>
    </>
  );
}

// readText reads the bytes of one version, as they were stored.
async function readText(kind: string, name: string, tag: string): Promise<Answer<string>> {
  const params = { path: { name, tag } };
  const r =
    kind === 'spec' ? await api.GET('/specs/{name}/{tag}', { params, parseAs: 'text' }) : await api.GET('/scenarios/{name}/{tag}', { params, parseAs: 'text' });
  if (r.response.ok && typeof r.data === 'string') return { value: r.data };
  return { failed: typeof r.error === 'string' && r.error.trim() ? r.error.trim() : `The Mixer answered ${r.response.status}.` };
}

// StoreVersion is the sheet of one version: what the store records of it, and
// its bytes.
export function StoreVersion() {
  const { kind = '', name = '', tag = '' } = useParams();
  const { listing } = useStore();
  const { state } = useFetched(`${kind}|${name}|${tag}`, () => readText(kind, name, tag));
  const l = listing.status === 'ready' ? listing.value : null;
  const v = (kind === 'spec' ? l?.specs : l?.scenarios)?.find((x) => x.name === name && x.tag === tag);
  return (
    <section className="flex flex-col gap-3">
      <Crumbs crumbs={[{ to: '/store', label: 'Store' }]} />
      <h1 className="text-lg font-semibold">
        {name} <span className="font-mono">{tag}</span>
      </h1>
      <dl aria-label="Stored version" className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-base-content/60">Kind</dt>
        <dd>{kind}</dd>
        <dt className="text-base-content/60">Reference</dt>
        <dd className="font-mono">
          {name}:{tag}
        </dd>
        {v ? (
          <>
            <dt className="text-base-content/60">Hash</dt>
            <dd className="break-all font-mono">sha256:{v.hash}</dd>
            <dt className="text-base-content/60">Size</dt>
            <dd>
              {bytes(v.size)} ({v.size.toLocaleString()} bytes)
            </dd>
            <dt className="text-base-content/60">Imported</dt>
            <dd>{v.imported_at ? filed(v.imported_at) : 'before the store kept dates'}</dd>
            {v.title ? (
              <>
                <dt className="text-base-content/60">Title</dt>
                <dd>{v.title}</dd>
              </>
            ) : null}
            {v.protocol ? (
              <>
                <dt className="text-base-content/60">Protocol</dt>
                <dd>{v.protocol}</dd>
              </>
            ) : null}
            <dt className="text-base-content/60">In use</dt>
            <dd>
              {[v.active ? 'the active scenario' : '', v.latest ? `what ${name}:latest resolves to` : ''].filter(Boolean).join(', ') ||
                'not active, not the latest'}
            </dd>
          </>
        ) : null}
      </dl>
      {kind === 'scenario' || kind === 'spec' ? (
        // The same version where its kind is read and compared: the spec
        // viewer has its reference, the scenario view its topology.
        <Link
          className="link text-sm"
          to={`/${kind === 'spec' ? 'specs' : 'scenarios'}/${encodeURIComponent(name)}?v=${encodeURIComponent(tag)}`}
        >
          {kind === 'spec' ? 'Open in the specs' : 'Open in the scenarios'}
        </Link>
      ) : null}
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the document" /> : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'ready' ? <CodeView text={state.value} label={`${name}:${tag} as stored`} /> : null}
    </section>
  );
}

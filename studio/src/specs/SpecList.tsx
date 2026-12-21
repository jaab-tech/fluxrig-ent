import { useMemo } from 'react';
import { Link } from 'react-router';

import { countOf } from '../components/count';
import { DataTable } from '../components/DataTable';
import { ErrorBanner } from '../components/ErrorBanner';
import { RetiredBadge } from '../components/retire';
import { lastFiled, matches } from '../components/match';
import { ListWithDetails, Page, PageHeader, Toolbar } from '../components/Page';
import { groupRows, sorted, type Column } from '../components/table';
import { usePageParams } from '../components/usePageParams';
import { filed, shortHash } from '../scenarios/data';
import { useCanWrite } from '../session/SessionProvider';
import { groupSpecs, specPath, useSpecs, type SpecVersion } from './data';

// The kinds of artefact the store holds, as the Mixer names them, and how the
// list says them.
const KINDS: Record<string, string> = { iso8583: 'ISO 8583', iso20022: 'ISO 20022', translation: 'translation', data: 'lookup data' };

// kindOf is the kind of a version: what the Mixer read it as, or failing that
// the protocol it declares.
export function kindOf(v: SpecVersion): string {
  return v.kind || v.protocol || '';
}

const KIND_CHOICES = [{ value: '', label: 'Every kind' }, ...Object.entries(KINDS).map(([value, label]) => ({ value, label }))];
const GROUPS = [
  { value: '', label: 'No grouping' },
  { value: 'kind', label: 'Group by kind' },
];

type Row = { name: string; versions: SpecVersion[]; top: SpecVersion; kind: string; title: string; latest: string; count: number; filed: string; retired: boolean };

const COLUMNS: Array<Column<Row>> = [
  {
    key: 'name',
    label: 'Name',
    cell: (r) =>
      r.retired ? (
        <span className="flex items-center gap-2">
          {r.name} <span className="badge badge-warning badge-xs">retired</span>
        </span>
      ) : (
        r.name
      ),
  },
  { key: 'kind', label: 'Kind', cell: (r) => (r.kind ? <span className="badge badge-ghost badge-sm whitespace-nowrap">{r.kind}</span> : '') },
  { key: 'title', label: 'Title', cell: (r) => r.title },
  { key: 'latest', label: 'Latest', cell: (r) => <span className="font-mono">{r.latest}</span> },
  { key: 'count', label: 'Versions', numeric: true, cell: (r) => r.count },
  { key: 'filed', label: 'Last filed', cell: (r) => <span className="whitespace-nowrap">{filed(r.filed)}</span> },
];

// SpecsPage is the Specs section: each spec once, with its highest version,
// in a table that sorts, groups and filters, with the one selected beside it.
// A spec opens on a page of its own, with its document and its reference.
export function SpecsPage() {
  const { state, reload } = useSpecs();
  const canWrite = useCanWrite();
  const page = usePageParams();
  const q = page.get('q');
  const kind = page.get('kind');
  const group = page.get('group');
  const id = page.get('id');
  const rows = useMemo<Row[]>(
    () =>
      state.status === 'ready'
        ? groupSpecs(state.value).map(({ name, versions }) => {
            const top = versions[0];
            const k = kindOf(top);
            return {
              name,
              versions,
              top,
              kind: KINDS[k] ?? k,
              title: top.title ?? '',
              latest: top.tag ?? '',
              count: versions.length,
              filed: lastFiled(versions),
              retired: versions.every((v) => v.retired),
            };
          })
        : [],
    [state],
  );
  // A spec whose every version is retired is listed only on request.
  const showRetired = page.get('retired') === 'shown';
  const hidden = rows.filter((r) => r.retired).length;
  const kept = rows.filter(
    (r) => (showRetired || !r.retired) && (kind === '' || kindOf(r.top) === kind) && matches(q, [r.name, r.title, r.kind, ...r.versions.map((v) => v.tag), r.retired ? 'retired' : undefined]),
  );
  const desc = page.desc();
  const selected = rows.find((r) => r.name === id);
  return (
    <Page label="Specs">
      <PageHeader
        title="Specs"
        description="The protocol specs, translations and lookup data in the store. A gear names a version, and the Mixer sends it with the scenario."
        actions={
          <button type="button" className="btn btn-sm btn-ghost" onClick={reload}>
            Refresh
          </button>
        }
      />
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the specs" /> : null}
      {state.status === 'failed' ? (
        <div className="flex flex-col gap-2">
          <ErrorBanner message={state.message} />
          <button type="button" className="btn btn-sm self-start" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {state.status === 'ready' ? (
        <>
          <Toolbar count={countOf(kept.length, rows.length, { one: 'spec', many: 'specs' })}>
            <input
              type="search"
              aria-label="Filter the specs"
              placeholder="Name, title or version"
              className="input input-sm input-bordered w-56"
              value={q}
              onChange={(e) => page.set({ q: e.target.value })}
            />
            <select aria-label="Kind" className="select select-sm select-bordered w-40" value={kind} onChange={(e) => page.set({ kind: e.target.value })}>
              {KIND_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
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
            {hidden > 0 || showRetired ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="checkbox checkbox-sm" checked={showRetired} onChange={(e) => page.set({ retired: e.target.checked ? 'shown' : '' })} />
                Show retired{hidden > 0 ? ` (${hidden})` : ''}
              </label>
            ) : null}
          </Toolbar>
          <ListWithDetails
            empty={kept.length === 0}
            hint="Select a spec to see its versions here."
            list={
              rows.length === 0 ? (
                <p className="text-sm text-base-content/70">No spec has been uploaded yet.</p>
              ) : kept.length === 0 ? (
                <p className="text-sm text-base-content/70">No spec matches.</p>
              ) : (
                <DataTable
                  label="Specs in the store"
                  columns={COLUMNS}
                  groups={groupRows(sorted(kept, page.sort, desc, COLUMNS, 'name'), group === 'kind' ? 'kind' : null)}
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
                  {selected.title ? <p className="text-sm text-base-content/70">{selected.title}</p> : null}
                  <div className="flex flex-wrap gap-2">
                    <Link className="btn btn-sm btn-primary" to={specPath(selected.name)}>
                      Open
                    </Link>
                    {canWrite ? (
                      <Link className="btn btn-sm btn-ghost" to={`/specs/${encodeURIComponent(selected.name)}/yaml?v=${encodeURIComponent(selected.latest)}`}>
                        Edit
                      </Link>
                    ) : null}
                  </div>
                  <table className="table table-xs" aria-label="Versions">
                    <tbody>
                      {selected.versions.map((v) => (
                        <tr key={v.tag}>
                          <td>
                            <Link className="link font-mono" to={specPath(selected.name, v.tag)}>
                              {v.tag}
                            </Link>
                          </td>
                          <td>
                            {v.latest ? <span className="badge badge-ghost badge-xs">latest</span> : null}
                            <RetiredBadge retired={v.retired} />
                          </td>
                          <td className="whitespace-nowrap">{filed(v.imported_at)}</td>
                          <td className="font-mono" title={v.hash}>
                            {shortHash(v.hash)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              ) : null
            }
          />
        </>
      ) : null}
    </Page>
  );
}

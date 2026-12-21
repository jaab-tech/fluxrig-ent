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
import { useCanWrite } from '../session/SessionProvider';
import { useActivation } from './activation';
import { filed, groupByName, shortHash, useScenarios, type ScenarioVersion } from './data';

type Row = {
  name: string;
  versions: ScenarioVersion[];
  latest: ScenarioVersion;
  active: string;
  count: number;
  filed: string;
  hash: string;
  state: string;
  // Every version is retired.
  retired: boolean;
};

const COLUMNS: Array<Column<Row>> = [
  { key: 'name', label: 'Name', cell: (r) => r.name },
  {
    key: 'state',
    label: 'State',
    cell: (r) =>
      r.active ? <span className="badge badge-success badge-sm">active: {r.active}</span> : r.retired ? <span className="badge badge-warning badge-sm">retired</span> : '',
  },
  { key: 'count', label: 'Versions', numeric: true, cell: (r) => r.count },
  { key: 'latest', label: 'Latest', cell: (r) => <span className="font-mono">{r.latest.tag}</span> },
  { key: 'filed', label: 'Last filed', cell: (r) => filed(r.filed) },
  { key: 'hash', label: 'Hash', cell: (r) => <span className="font-mono text-xs" title={r.latest.hash}>{shortHash(r.latest.hash)}</span> },
];

// ScenariosPage is the Scenarios section: every scenario in the store once,
// in a table that sorts and filters, with the one selected beside it. A
// scenario opens on a page of its own, where its versions are.
export function ScenariosPage() {
  const { state, reload } = useScenarios();
  const activation = useActivation(reload);
  const canWrite = useCanWrite();
  const page = usePageParams();
  const q = page.get('q');
  const id = page.get('id');
  const rows = useMemo<Row[]>(
    () =>
      state.status === 'ready'
        ? groupByName(state.value).map(({ name, versions }) => {
            const latest = versions.find((v) => v.latest) ?? versions[0];
            const active = versions.find((v) => v.active)?.tag ?? '';
            const retired = versions.every((v) => v.retired);
            return {
              name,
              versions,
              latest,
              active,
              count: versions.length,
              filed: lastFiled(versions),
              hash: latest.hash ?? '',
              state: active ? 'active' : retired ? 'retired' : '',
              retired,
            };
          })
        : [],
    [state],
  );
  // A scenario whose every version is retired is listed only on request.
  const showRetired = page.get('retired') === 'shown';
  const hidden = rows.filter((r) => r.retired && !r.active).length;
  const kept = rows.filter(
    (r) => (showRetired || !r.retired || r.active) && matches(q, [r.name, ...r.versions.map((v) => v.tag), r.active ? 'active' : undefined, r.retired ? 'retired' : undefined]),
  );
  const selected = rows.find((r) => r.name === id);
  const desc = page.desc();

  return (
    <Page label="Scenarios">
      <PageHeader
        title="Scenarios"
        description="One scenario is active at a time: activating another replaces it."
        actions={
          <button type="button" className="btn btn-sm btn-ghost" onClick={reload}>
            Refresh
          </button>
        }
      />
      {activation.notice}
      {state.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the scenarios" /> : null}
      {state.status === 'failed' ? (
        <div className="flex flex-col gap-2">
          <ErrorBanner message={state.message} />
          <button type="button" className="btn btn-sm self-start" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {state.status === 'none' ? <p className="text-sm text-base-content/70">This Mixer keeps no scenarios in its content store.</p> : null}
      {state.status === 'ready' ? (
        <>
          <Toolbar count={countOf(kept.length, rows.length, { one: 'scenario', many: 'scenarios' })}>
            <input
              type="search"
              aria-label="Filter the scenarios"
              placeholder="Name or version"
              className="input input-sm input-bordered w-56"
              value={q}
              onChange={(e) => page.set({ q: e.target.value })}
            />
            {hidden > 0 || showRetired ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="checkbox checkbox-sm" checked={showRetired} onChange={(e) => page.set({ retired: e.target.checked ? 'shown' : '' })} />
                Show retired{hidden > 0 ? ` (${hidden})` : ''}
              </label>
            ) : null}
          </Toolbar>
          <ListWithDetails
            empty={kept.length === 0}
            hint="Select a scenario to see its versions here."
            list={
              rows.length === 0 ? (
                <p className="text-sm text-base-content/70">No scenario has been uploaded yet.</p>
              ) : kept.length === 0 ? (
                <p className="text-sm text-base-content/70">No scenario matches.</p>
              ) : (
                <DataTable
                  label="Scenarios in the store"
                  columns={COLUMNS}
                  groups={groupRows(sorted(kept, page.sort, desc, COLUMNS, 'name'), null)}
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
                  <div className="flex flex-wrap gap-2">
                    <Link className="btn btn-sm btn-primary" to={`/scenarios/${encodeURIComponent(selected.name)}`}>
                      Open
                    </Link>
                    {canWrite && !selected.latest.active && !selected.latest.retired ? (
                      <button type="button" className="btn btn-sm btn-outline" onClick={() => activation.ask(selected.latest)}>
                        Activate {selected.latest.tag}
                      </button>
                    ) : null}
                    {canWrite ? (
                      <Link className="btn btn-sm btn-ghost" to={`/scenarios/${encodeURIComponent(selected.name)}/yaml?v=${encodeURIComponent(selected.latest.tag ?? '')}`}>
                        Edit
                      </Link>
                    ) : null}
                  </div>
                  <table className="table table-xs" aria-label="Versions">
                    <tbody>
                      {selected.versions.map((v) => (
                        <tr key={v.tag}>
                          <td>
                            <Link className="link font-mono" to={`/scenarios/${encodeURIComponent(selected.name)}?v=${encodeURIComponent(v.tag ?? '')}`}>
                              {v.tag}
                            </Link>
                          </td>
                          <td>
                            {v.active ? <span className="badge badge-success badge-xs">active</span> : null}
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
      {activation.dialog}
    </Page>
  );
}

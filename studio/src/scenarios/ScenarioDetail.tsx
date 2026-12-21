import { useMemo } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { Crumbs } from '../components/Page';
import { CodeView, DiffView } from '../components/CodeView';
import { ErrorBanner } from '../components/ErrorBanner';
import { RetiredBadge, retiredText, useRetire } from '../components/retire';
import { useStoredFlag } from '../components/useStoredFlag';
import { useCanWrite } from '../session/SessionProvider';
import { StoredTopology } from '../topology/StoredTopology';
import { useActivation } from './activation';
import { filed, shortHash, useScenarioText, useScenarios } from './data';
import { loadGears, parseScenario } from './yamlDoc';

export function ScenarioDetail() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { state, reload } = useScenarios();
  // The list of versions can be put away to give the document the whole width.
  const [listOpen, setListOpen] = useStoredFlag('fluxrig-studio-versions', true);
  const activation = useActivation(reload);
  const retire = useRetire('scenario', reload);
  const canWrite = useCanWrite();

  const versions = useMemo(() => (state.status === 'ready' ? state.value.filter((v) => v.name === name) : []), [state, name]);
  // The version the page shows: the one in the address, else the active one, else the latest.
  const wanted = params.get('v');
  const shown = versions.find((v) => v.tag === wanted) ?? versions.find((v) => v.active) ?? versions[0];
  // The page shows the document, or the topology that the document describes.
  const topology = params.get('view') === 'topology';
  const compareTag = params.get('compare') ?? '';
  const compared = topology ? undefined : versions.find((v) => v.tag === compareTag && v.tag !== shown?.tag);

  const text = useScenarioText(name, shown?.tag);
  const otherText = useScenarioText(name, compared?.tag);
  // A version that has a sim_load gear has test cases to edit.
  const editable = useMemo(() => (text.status === 'ready' ? loadGears(parseScenario(text.value)).length > 0 : false), [text]);

  const choose = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  if (state.status === 'loading') return <span className="loading loading-spinner" role="status" aria-label="Loading the scenario" />;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;

  return (
    <section className="flex flex-col gap-3">
      <Crumbs crumbs={[{ to: '/scenarios', label: 'Scenarios' }]} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">{name}</h1>
      </div>
      {versions.length === 0 || !shown ? <p className="text-base-content/70">The store has no scenario named {name}.</p> : null}
      {activation.notice}
      {retire.notice}
      {shown?.retired ? (
        <p role="note" className="alert alert-warning text-sm">
          {retiredText(shown.retired)} Restore it to activate it again.
        </p>
      ) : null}
      {shown ? (
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
          {listOpen ? (
            <aside aria-label="Versions" className="shrink-0 overflow-x-auto rounded-box bg-base-100 shadow-sm lg:w-64">
              <div className="flex items-center justify-between p-3">
                <h2 className="text-sm font-semibold">Versions</h2>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => setListOpen(false)}>
                  Hide
                </button>
              </div>
              <table className="table table-sm" aria-label="Versions of the scenario">
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.tag} className={v.tag === shown.tag ? 'bg-base-200' : ''}>
                      <td>
                        <div className="flex flex-wrap items-center gap-1">
                          <button type="button" className="link mr-1 font-mono" aria-pressed={v.tag === shown.tag} onClick={() => choose({ v: v.tag ?? null })}>
                            {v.tag}
                          </button>
                          {v.active ? <span className="badge badge-success badge-xs">active</span> : null}
                          {v.latest ? <span className="badge badge-ghost badge-xs">latest</span> : null}
                          <RetiredBadge retired={v.retired} />
                        </div>
                        <div className="mt-0.5 font-mono text-xs text-base-content/60" title={v.hash}>
                          {shortHash(v.hash)}
                        </div>
                        <div className="text-xs text-base-content/60">{filed(v.imported_at)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </aside>
          ) : null}

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {listOpen ? null : (
                <>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setListOpen(true)}>
                    Show versions
                  </button>
                  <select aria-label="Version shown" className="select select-bordered select-sm font-mono" value={shown.tag} onChange={(e) => choose({ v: e.target.value })}>
                    {versions.map((v) => (
                      <option key={v.tag} value={v.tag}>
                        {v.tag}
                        {v.active ? ' (active)' : ''}
                        {v.retired ? ' (retired)' : ''}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <h2 className="font-mono text-lg">{shown.urn}</h2>
              <div className="join" role="group" aria-label="What the page shows">
                <button type="button" className={`btn btn-sm join-item ${topology ? '' : 'btn-active'}`} aria-pressed={!topology} onClick={() => choose({ view: null })}>
                  Document
                </button>
                <button
                  type="button"
                  className={`btn btn-sm join-item ${topology ? 'btn-active' : ''}`}
                  aria-pressed={topology}
                  onClick={() => choose({ view: 'topology' })}
                >
                  Topology
                </button>
              </div>
              {topology ? null : (
              <label className="flex items-center gap-2 text-sm">
                Compare with
                <select className="select select-bordered select-sm" value={compared?.tag ?? ''} onChange={(e) => choose({ compare: e.target.value || null })}>
                  <option value="">nothing</option>
                  {versions
                    .filter((v) => v.tag !== shown.tag)
                    .map((v) => (
                      <option key={v.tag} value={v.tag}>
                        {v.tag}
                      </option>
                    ))}
                </select>
              </label>
              )}
              {canWrite ? (
                <>
                  <Link className="btn btn-sm btn-outline ml-auto" to={`/scenarios/${encodeURIComponent(name)}/yaml?v=${encodeURIComponent(shown.tag ?? '')}`}>
                    Edit scenario
                  </Link>
                  {editable ? (
                    <Link className="btn btn-sm btn-outline" to={`/scenarios/${encodeURIComponent(name)}/edit?v=${encodeURIComponent(shown.tag ?? '')}`}>
                      Edit test cases
                    </Link>
                  ) : null}
                  {shown.retired ? (
                    <button type="button" className="btn btn-sm btn-outline" disabled={retire.busy} onClick={() => retire.restore(shown)}>
                      Restore
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={shown.active || retire.busy}
                      title={shown.active ? 'The version the Racks run cannot be retired: activate another first.' : 'Keep it in the store, marked, so it is not activated by mistake.'}
                      onClick={() => retire.ask(shown)}
                    >
                      Retire
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={shown.active || !!shown.retired}
                    title={shown.retired ? 'A retired version cannot be activated. Restore it first.' : undefined}
                    onClick={() => activation.ask(shown)}
                  >
                    {shown.active ? 'Already active' : 'Activate'}
                  </button>
                </>
              ) : null}
            </div>
            {topology && shown.tag ? <StoredTopology name={name} tag={shown.tag} urn={shown.urn ?? `${name}:${shown.tag}`} /> : null}
            {!topology && text.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the document" /> : null}
            {!topology && text.status === 'failed' ? <ErrorBanner message={text.message} /> : null}
            {!topology && text.status === 'ready' && !compared ? <CodeView text={text.value} label={`Document of ${shown.urn}`} /> : null}
            {compared && text.status === 'ready' && otherText.status === 'ready' ? (
              <>
                <p className="text-sm text-base-content/70">
                  {compared.tag} on the left, {shown.tag} on the right.
                </p>
                <DiffView before={otherText.value} after={text.value} label={`Differences between ${compared.urn} and ${shown.urn}`} />
              </>
            ) : null}
            {compared && otherText.status === 'failed' ? <ErrorBanner message={otherText.message} /> : null}
          </div>
        </div>
      ) : null}
      {activation.dialog}
      {retire.dialog}
    </section>
  );
}

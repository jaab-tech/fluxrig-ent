import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { api, describeError } from '../api/client';
import { Crumbs } from '../components/Page';
import { CodeView, DiffView } from '../components/CodeView';
import { ErrorBanner } from '../components/ErrorBanner';
import { RetiredBadge, retiredText, useRetire } from '../components/retire';
import { useStoredFlag } from '../components/useStoredFlag';
import { PLUGINS } from '../plugins';
import { filed, shortHash } from '../scenarios/data';
import { useCanWrite } from '../session/SessionProvider';
import type { Loaded } from '../topology/data';
import { useSpecs, useSpecText, versionsOf, type SpecVersion } from './data';

type View = 'document' | 'reference';

// SpecDetail is one spec: its versions, the document of one of them, what
// changed from another, and the reference the Mixer renders from it.
export function SpecDetail() {
  const { name = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { state, reload } = useSpecs();
  const retire = useRetire('spec', reload);
  const [listOpen, setListOpen] = useStoredFlag('fluxrig-studio-versions', true);
  const canWrite = useCanWrite();

  const versions = useMemo(() => (state.status === 'ready' ? versionsOf(state.value, name) : []), [state, name]);
  // The version the page shows: the one in the address, else the highest.
  const shown = versions.find((v) => v.tag === params.get('v')) ?? versions[0];
  // The controls the plug-ins of the build add for this version.
  const actions = shown ? PLUGINS.flatMap((p) => p.specActions ?? []).map((action) => action(shown)) : [];
  const hasActions = actions.some((a) => a !== null && a !== undefined && a !== false);
  const compared = versions.find((v) => v.tag === params.get('compare') && v.tag !== shown?.tag);
  const view: View = params.get('view') === 'reference' ? 'reference' : 'document';

  const text = useSpecText(name, shown?.tag);
  const otherText = useSpecText(name, view === 'document' ? compared?.tag : undefined);
  // The references are compared in their Markdown form: what changed in the
  // messages, the fields and their values, not in the page around them.
  const reference = useReferenceText(name, view === 'reference' && compared ? shown?.tag : undefined);
  const otherReference = useReferenceText(name, view === 'reference' ? compared?.tag : undefined);

  const choose = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  if (state.status === 'loading') return <span className="loading loading-spinner" role="status" aria-label="Loading the spec" />;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;

  return (
    <section className="flex flex-col gap-3">
      <Crumbs crumbs={[{ to: '/specs', label: 'Specs' }]} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">{name}</h1>
        {shown?.title ? <span className="text-base-content/70">{shown.title}</span> : null}
      </div>
      {!shown ? <p className="text-base-content/70">The store has no spec named {name}.</p> : null}
      {retire.notice}
      {shown?.retired ? (
        <p role="note" className="alert alert-warning text-sm">
          {retiredText(shown.retired)} A scenario that names it still runs. Use another version in new work.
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
              <table className="table table-sm" aria-label="Versions of the spec">
                <tbody>
                  {versions.map((v) => (
                    <tr key={v.tag} className={v.tag === shown.tag ? 'bg-base-200' : ''}>
                      <td>
                        <div className="flex flex-wrap items-center gap-1">
                          <button type="button" className="link mr-1 font-mono" aria-pressed={v.tag === shown.tag} onClick={() => choose({ v: v.tag ?? null })}>
                            {v.tag}
                          </button>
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
                        {v.retired ? ' (retired)' : ''}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <h2 className="font-mono text-lg">{shown.urn}</h2>
              <div role="tablist" aria-label="What to show" className="tabs tabs-box tabs-sm">
                {(['document', 'reference'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="tab"
                    aria-selected={view === v}
                    className={`tab ${view === v ? 'tab-active' : ''}`}
                    onClick={() => choose({ view: v === 'document' ? null : v })}
                  >
                    {v === 'document' ? 'Document' : 'Reference'}
                  </button>
                ))}
              </div>
              {versions.length > 1 ? (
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
              ) : null}
              {hasActions ? (
                <span className="ml-auto flex gap-2">
                  {actions.map((a, i) => (
                    <Fragment key={i}>{a}</Fragment>
                  ))}
                </span>
              ) : null}
              {canWrite ? (
                <Link
                  className={`btn btn-sm btn-outline ${hasActions ? '' : 'ml-auto'}`}
                  to={`/specs/${encodeURIComponent(name)}/yaml?v=${encodeURIComponent(shown.tag ?? '')}`}
                >
                  Edit spec
                </Link>
              ) : null}
              {canWrite ? (
                shown.retired ? (
                  <button type="button" className="btn btn-sm btn-outline" disabled={retire.busy} onClick={() => retire.restore(shown)}>
                    Restore
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={retire.busy}
                    title="Keep it in the store, marked, so it is not used in new work. A scenario that names it still runs."
                    onClick={() => retire.ask(shown)}
                  >
                    Retire
                  </button>
                )
              ) : null}
            </div>
            <Facts v={shown} />
            {view === 'reference' && !compared ? <Reference name={name} tag={shown.tag ?? ''} /> : null}
            {view === 'reference' && compared ? (
              <>
                {reference.status === 'loading' || otherReference.status === 'loading' ? (
                  <span className="loading loading-spinner" role="status" aria-label="Loading the references" />
                ) : null}
                {reference.status === 'failed' ? <ErrorBanner message={`This version has no reference: ${reference.message}`} /> : null}
                {otherReference.status === 'failed' ? <ErrorBanner message={`${compared.tag} has no reference: ${otherReference.message}`} /> : null}
                {reference.status === 'ready' && otherReference.status === 'ready' ? (
                  <>
                    <p className="text-sm text-base-content/70">
                      The reference of {compared.tag} on the left, of {shown.tag} on the right, as Markdown.
                    </p>
                    <DiffView
                      before={otherReference.value}
                      after={reference.value}
                      wrap
                      label={`Differences in the reference between ${compared.urn} and ${shown.urn}`}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {view === 'reference' ? null : (
              <>
                {text.status === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the document" /> : null}
                {text.status === 'failed' ? <ErrorBanner message={text.message} /> : null}
                {text.status === 'ready' && !compared ? <CodeView text={text.value} label={`Document of ${shown.urn}`} /> : null}
                {compared && text.status === 'ready' && otherText.status === 'ready' ? (
                  <>
                    <p className="text-sm text-base-content/70">
                      {compared.tag} on the left, {shown.tag} on the right.
                    </p>
                    <DiffView before={otherText.value} after={text.value} label={`Differences between ${compared.urn} and ${shown.urn}`} />
                  </>
                ) : null}
                {compared && otherText.status === 'failed' ? <ErrorBanner message={otherText.message} /> : null}
              </>
            )}
          </div>
        </div>
      ) : null}
      {retire.dialog}
    </section>
  );
}

// What the store recorded of one version.
function Facts({ v }: { v: SpecVersion }) {
  return (
    <dl aria-label="Stored version" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {v.protocol ? (
        <div className="flex gap-1">
          <dt className="text-base-content/60">Protocol</dt>
          <dd>{v.protocol}</dd>
        </div>
      ) : null}
      <div className="flex gap-1">
        <dt className="text-base-content/60">Hash</dt>
        <dd className="font-mono break-all">{v.hash}</dd>
      </div>
      {v.imported_at ? (
        <div className="flex gap-1">
          <dt className="text-base-content/60">Filed</dt>
          <dd>{filed(v.imported_at)}</dd>
        </div>
      ) : null}
    </dl>
  );
}

// The reference of one version, as the Mixer renders it from the spec: for
// an ISO 8583 spec the same document as `fluxrig spec doc`, for a translation
// spec the fields it maps. It is asked for first, so that a version without
// one (lookup data) says why, in words. The frame runs
// the reference's own scripts (its tabs and its theme), and the sandbox keeps
// it apart from Studio.
function Reference({ name, tag }: { name: string; tag: string }) {
  const [state, setState] = useState<{ key: string; value: 'ready' | { error: string } } | null>(null);
  const key = `${name}:${tag}`;
  // The complete scope: Studio shows every element, and the reference marks
  // the ones the spec declares private.
  const url = `/api/v1/specs/${encodeURIComponent(name)}/${encodeURIComponent(tag)}/doc?scope=complete`;
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/specs/{name}/{tag}/doc', { params: { path: { name, tag }, query: { scope: 'complete' } }, parseAs: 'text' })
      .then(({ response, error }) => {
        if (!cancelled) setState({ key, value: response.ok ? 'ready' : { error: describeError(error, `The Mixer answered ${response.status}.`) } });
      })
      .catch(() => {
        if (!cancelled) setState({ key, value: { error: 'The Mixer cannot be reached.' } });
      });
    return () => {
      cancelled = true;
    };
  }, [name, tag, key]);
  const value = state?.key === key ? state.value : null;
  if (value === null) return <span className="loading loading-spinner" role="status" aria-label="Loading the reference" />;
  if (typeof value === 'object') return <ErrorBanner message={`This version has no reference: ${value.error}`} />;
  return (
    <div className="flex flex-col gap-2">
      <a className="link self-end text-sm" href={url} target="_blank" rel="noreferrer">
        Open in its own tab
      </a>
      <iframe title={`Reference of ${key}`} src={url} sandbox="allow-scripts" className="h-[calc(100vh-14rem)] w-full rounded-box border border-base-300 bg-white" />
    </div>
  );
}

// useReferenceText reads the reference of one version as Markdown. A
// tag of undefined reads nothing.
function useReferenceText(name: string, tag: string | undefined): Loaded<string> {
  const [state, setState] = useState<{ key: string; value: Loaded<string> }>({ key: '', value: { status: 'loading' } });
  const key = tag ? `${name}:${tag}` : '';
  useEffect(() => {
    if (!tag) return;
    let cancelled = false;
    void api
      .GET('/specs/{name}/{tag}/doc', { params: { path: { name, tag }, query: { format: 'markdown', scope: 'complete' } }, parseAs: 'text' })
      .then(({ data, response, error }) => {
        if (cancelled) return;
        setState({
          key,
          value:
            typeof data === 'string' && response.ok
              ? { status: 'ready', value: data }
              : { status: 'failed', message: describeError(error, `The Mixer answered ${response.status}.`) },
        });
      })
      .catch(() => {
        if (!cancelled) setState({ key, value: { status: 'failed', message: 'The Mixer cannot be reached.' } });
      });
    return () => {
      cancelled = true;
    };
  }, [name, tag, key]);
  return key && state.key === key ? state.value : { status: 'loading' };
}

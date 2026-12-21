import { useEffect, useState } from 'react';
import { useParams } from 'react-router';

import { api, describeError } from '../api/client';
import { Crumbs } from '../components/Page';
import { ErrorBanner } from '../components/ErrorBanner';

// The protocol reference of the spec that a gear of the active scenario uses:
// the messages, what each carries and what every data element means, the same
// document as `fluxrig spec doc`. The Mixer renders it; the page shows it in
// a frame, and the session cookie authenticates the frame. The frame runs the
// document's own script, which switches its tabs and its theme, in an opaque
// origin: without allow-same-origin it cannot read Studio's cookies or
// storage, call the API as the session, or reach this page.
export function SpecReference() {
  const { gear = '' } = useParams();
  const [state, setState] = useState<'loading' | 'ready' | { error: string }>('loading');
  const url = `/api/v1/scenario/active/gears/${encodeURIComponent(gear)}/spec/doc`;

  // Ask first, so that a spec that cannot be shown says why, in words, instead
  // of a frame that holds the error as bare text.
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/scenario/active/gears/{gear}/spec/doc', { params: { path: { gear } }, parseAs: 'text' })
      .then(({ response, error }) => {
        if (cancelled) return;
        setState(response.ok ? 'ready' : { error: describeError(error, `The Mixer answered ${response.status}.`) });
      })
      .catch(() => {
        if (!cancelled) setState({ error: 'The Mixer cannot be reached.' });
      });
    return () => {
      cancelled = true;
    };
  }, [gear]);

  return (
    <section className="flex flex-col gap-3">
      <Crumbs crumbs={[{ to: '/topology', label: 'Topology' }]} />
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-semibold">Protocol reference of {gear}</h1>
        {state === 'ready' ? (
          <a className="link ml-auto text-sm" href={url} target="_blank" rel="noreferrer">
            Open in its own tab
          </a>
        ) : null}
      </div>
      {state === 'loading' ? <span className="loading loading-spinner" role="status" aria-label="Loading the reference" /> : null}
      {typeof state === 'object' ? <ErrorBanner message={state.error} /> : null}
      {state === 'ready' ? (
        <iframe title={`Protocol reference of ${gear}`} src={url} sandbox="allow-scripts" className="h-[calc(100vh-11rem)] w-full rounded-box border border-base-300 bg-white" />
      ) : null}
    </section>
  );
}

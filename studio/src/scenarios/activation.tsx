import { useState } from 'react';

import { api, describeError } from '../api/client';
import { ErrorBanner } from '../components/ErrorBanner';
import { SCENARIO_ACTIVATED } from '../events';
import type { ScenarioVersion } from './data';

export type Target = Pick<ScenarioVersion, 'name' | 'tag' | 'urn' | 'hash'>;

// Activating a version changes what every Rack runs, so it asks first and names
// the version by its URN and its hash. Only one scenario is active at a time.
function ActivateDialog({ target, busy, onConfirm, onCancel }: { target: Target; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`Activate ${target.urn}`}>
      <div className="modal-box">
        <h2 className="text-lg font-semibold">Activate {target.urn}?</h2>
        <p className="mt-2">
          The Mixer makes this version the active scenario and pushes it to the Racks it names. Only one scenario is active at a time: what the
          Racks run now is replaced.
        </p>
        {target.hash ? <p className="mt-2 break-all font-mono text-xs text-base-content/70">{target.hash}</p> : null}
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>
            Activate
          </button>
        </div>
      </div>
    </div>
  );
}

export type ActivationResult = { ok: boolean; text: string };

// useActivation asks for a confirmation, activates, and keeps what the Mixer
// answered. `dialog` is to be rendered, and `notice` shows the answer.
export function useActivation(onDone?: () => void) {
  const [target, setTarget] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActivationResult | null>(null);

  async function activate(v: Target) {
    if (!v.name || !v.tag) return;
    setBusy(true);
    let failure: string | null = null;
    try {
      const { error, response } = await api.POST('/scenarios/{name}/{tag}/activate', { params: { path: { name: v.name, tag: v.tag } } });
      if (!response.ok) failure = describeError(error, `The Mixer refused the activation (${response.status}).`);
    } catch {
      failure = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setTarget(null);
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: `Activated ${v.urn}.` });
    if (!failure) {
      window.dispatchEvent(new Event(SCENARIO_ACTIVATED));
      onDone?.();
    }
  }

  return {
    ask: (v: Target) => {
      setResult(null);
      setTarget(v);
    },
    result,
    dialog: target ? <ActivateDialog target={target} busy={busy} onConfirm={() => void activate(target)} onCancel={() => setTarget(null)} /> : null,
    notice: result ? (
      result.ok ? (
        <div role="status" className="alert alert-success">
          <span>{result.text}</span>
        </div>
      ) : (
        <ErrorBanner message={result.text} />
      )
    ) : null,
  };
}

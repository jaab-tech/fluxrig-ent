import { useState } from 'react';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { ErrorBanner } from './ErrorBanner';
import { dateTime } from './time';

export type Retirement = components['schemas']['manager.Retirement'];

// What can be retired: a version of a scenario or of a spec. Retiring keeps the
// bytes in the store and marks the version, so nothing that names it breaks.
export type RetireKind = 'scenario' | 'spec';

export type RetireTarget = { name?: string; tag?: string; urn?: string; retired?: Retirement };

// The longest reason the Mixer keeps.
export const MAX_REASON = 500;

// retiredText says who retired a version, when and why.
export function retiredText(r: Retirement): string {
  const who = r.by ? ` by ${r.by}` : '';
  const when = r.at ? ` on ${dateTime(r.at)}` : '';
  return `Retired${who}${when}${r.reason ? `: ${r.reason}` : '.'}`;
}

// RetiredBadge marks a retired version, with who, when and why under the pointer.
export function RetiredBadge({ retired, size = 'xs' }: { retired?: Retirement; size?: 'xs' | 'sm' }) {
  if (!retired) return null;
  return (
    <span className={`badge badge-warning badge-${size}`} title={retiredText(retired)}>
      retired
    </span>
  );
}

async function send(kind: RetireKind, name: string, tag: string, retire: boolean, reason: string): Promise<string | null> {
  const path = { path: { name, tag } };
  try {
    const r =
      kind === 'scenario'
        ? retire
          ? await api.POST('/scenarios/{name}/{tag}/retire', { params: path, body: { reason } })
          : await api.DELETE('/scenarios/{name}/{tag}/retire', { params: path })
        : retire
          ? await api.POST('/specs/{name}/{tag}/retire', { params: path, body: { reason } })
          : await api.DELETE('/specs/{name}/{tag}/retire', { params: path });
    if (r.response.ok) return null;
    return describeError(r.error, `The Mixer refused it (${r.response.status}).`);
  } catch {
    return 'The Mixer cannot be reached.';
  }
}

function RetireDialog({
  kind,
  target,
  busy,
  onConfirm,
  onCancel,
}: {
  kind: RetireKind;
  target: RetireTarget;
  busy: boolean;
  onConfirm: (reason: string) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const urn = target.urn ?? `${target.name}:${target.tag}`;
  return (
    <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`Retire ${urn}`}>
      <div className="modal-box flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Retire {urn}?</h2>
        <p>
          {kind === 'scenario'
            ? 'The version stays in the store and in the listings, marked retired. It cannot be activated until it is restored.'
            : 'The version stays in the store, so a scenario that names it still runs. The mark tells the reader not to use it in new work.'}
        </p>
        <label className="flex flex-col gap-1 text-sm">
          Why (optional, kept in the mark and the audit trail)
          <textarea
            className="textarea textarea-bordered"
            rows={3}
            maxLength={MAX_REASON}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="modal-action">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-warning" onClick={() => onConfirm(reason.trim())} disabled={busy}>
            Retire
          </button>
        </div>
      </div>
    </div>
  );
}

// useRetire retires a version after a confirmation, and restores one at once:
// restoring only removes the mark. `dialog` is to be rendered, `notice` shows
// what the Mixer answered.
export function useRetire(kind: RetireKind, onDone?: () => void) {
  const [target, setTarget] = useState<RetireTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function run(t: RetireTarget, retire: boolean, reason = '') {
    if (!t.name || !t.tag) return;
    setBusy(true);
    const failure = await send(kind, t.name, t.tag, retire, reason);
    setBusy(false);
    setTarget(null);
    const urn = t.urn ?? `${t.name}:${t.tag}`;
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: retire ? `Retired ${urn}.` : `Restored ${urn}.` });
    if (!failure) onDone?.();
  }

  return {
    busy,
    ask: (t: RetireTarget) => {
      setResult(null);
      setTarget(t);
    },
    restore: (t: RetireTarget) => {
      setResult(null);
      void run(t, false);
    },
    dialog: target ? (
      <RetireDialog kind={kind} target={target} busy={busy} onConfirm={(reason) => void run(target, true, reason)} onCancel={() => setTarget(null)} />
    ) : null,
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

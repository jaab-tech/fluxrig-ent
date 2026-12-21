import { useState } from 'react';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { ErrorBanner } from '../components/ErrorBanner';
import { STATE_LABEL, type Rack, rackState } from './state';

type Action = 'approve' | 'suspend' | 'activate' | 'remove' | 'shutdown';

// The log levels a Rack takes, most detail first.
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error'] as const;

const WHAT: Record<Action, (name: string) => string> = {
  approve: (n) => `Approve ${n}: the Mixer admits it, signs its passport and pushes the active scenario to it.`,
  suspend: (n) => `Suspend ${n}: the Mixer tells it to stop running the scenario. It stays in the registry.`,
  activate: (n) => `Activate ${n}: the Mixer lets it run the scenario again.`,
  remove: (n) => `Remove ${n} from the registry. A Rack that is still running enrolls again and waits for approval.`,
  shutdown: (n) =>
    `Stop the process of ${n}. It finishes what it holds, up to its drain timeout, and exits. Whether it starts again is up to what runs it, such as systemd or a container runtime. Studio cannot start it.`,
};

const LABEL: Record<Action, string> = { approve: 'Approve', suspend: 'Suspend', activate: 'Activate', remove: 'Remove', shutdown: 'Shut down' };

// The actions that make sense for the Rack as it is now.
function offered(rack: Rack): Action[] {
  const state = rackState(rack);
  if (state === 'pending') return ['approve', 'remove'];
  if (state === 'suspended') return ['activate', 'shutdown', 'remove'];
  return ['suspend', 'shutdown', 'remove'];
}

export function RackActions({ rack, onDone }: { rack: Rack; onDone: () => void }) {
  const [asking, setAsking] = useState<Action | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const label = rack.name ?? rack.machine_id ?? 'this Rack';
  const configured = configuredLevel(rack);
  const [level, setLevel] = useState<string>(configured ?? 'info');

  // The level changes at once and is not kept: the Rack takes its configured
  // level again when it starts.
  async function setLogLevel() {
    const id = rack.machine_id;
    if (!id) return;
    setBusy(true);
    let failure: string | null = null;
    try {
      // The route takes {level} for log-level; its declared body is the approval's.
      const body = { level } as unknown as components['schemas']['api.ApproveRequest'];
      const { error, response } = await api.POST('/racks/{id}/{action}', { params: { path: { id, action: 'log-level' } }, body });
      if (!response.ok) failure = describeError(error, `The Mixer refused the log level (${response.status}).`);
    } catch {
      failure = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: `${label} logs at ${level} until it starts again.` });
  }

  async function run(action: Action) {
    const id = rack.machine_id;
    if (!id) return;
    setBusy(true);
    let failure: string | null = null;
    try {
      if (action === 'remove') {
        const { error, response } = await api.DELETE('/racks/{id}', { params: { path: { id } } });
        if (!response.ok) failure = describeError(error, `The Mixer refused the removal (${response.status}).`);
      } else {
        const body = action === 'approve' && name.trim() !== '' ? { name: name.trim() } : {};
        const { error, response } = await api.POST('/racks/{id}/{action}', { params: { path: { id, action } }, body });
        if (!response.ok) failure = describeError(error, `The Mixer refused the action (${response.status}).`);
      }
    } catch {
      failure = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setAsking(null);
    setName('');
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: `${LABEL[action]}: done for ${label}.` });
    if (!failure) onDone();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {offered(rack).map((a) => (
          <button
            key={a}
            type="button"
            className={`btn btn-sm ${a === 'remove' ? 'btn-outline btn-error' : a === 'shutdown' ? 'btn-outline btn-warning' : 'btn-outline'}`}
            onClick={() => setAsking(a)}
          >
            {LABEL[a]}
          </button>
        ))}
      </div>
      {rackState(rack) === 'pending' ? null : (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex items-center gap-2">
            Log level
            <select aria-label="Log level" className="select select-bordered select-sm w-auto" value={level} onChange={(e) => setLevel(e.target.value)} disabled={busy}>
              {LOG_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                  {l === configured ? ' (configured)' : ''}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void setLogLevel()} disabled={busy}>
            Set
          </button>
          <span className="text-xs text-base-content/70">Until the Rack starts again. Debug and trace write a line per message.</span>
        </div>
      )}
      {result ? (
        result.ok ? (
          <div role="status" className="alert alert-success">
            <span>{result.text}</span>
          </div>
        ) : (
          <ErrorBanner message={result.text} />
        )
      ) : null}
      {asking ? (
        <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`${LABEL[asking]} ${label}`}>
          <div className="modal-box">
            <h2 className="text-lg font-semibold">
              {LABEL[asking]} {label}?
            </h2>
            <p className="mt-2">{WHAT[asking](label)}</p>
            <p className="mt-1 text-sm text-base-content/70">It is now: {STATE_LABEL[rackState(rack)]}.</p>
            {asking === 'approve' ? (
              <label className="form-control mt-3 gap-1">
                <span className="label-text">New name (optional)</span>
                <input className="input input-bordered input-sm" value={name} onChange={(e) => setName(e.target.value)} />
              </label>
            ) : null}
            <div className="modal-action">
              <button type="button" className="btn btn-ghost" onClick={() => setAsking(null)} disabled={busy}>
                Cancel
              </button>
              <button type="button" className={`btn ${asking === 'remove' ? 'btn-error' : 'btn-primary'}`} onClick={() => void run(asking)} disabled={busy}>
                {LABEL[asking]}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// configuredLevel reads the log level in the configuration the Rack reported.
function configuredLevel(rack: Rack): string | undefined {
  const logging = (rack.config as { logging?: { level?: unknown } } | undefined)?.logging;
  const l = typeof logging?.level === 'string' ? logging.level.toLowerCase() : undefined;
  return l && (LOG_LEVELS as readonly string[]).includes(l) ? l : undefined;
}

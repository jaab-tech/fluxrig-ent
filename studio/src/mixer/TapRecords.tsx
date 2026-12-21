import { useState } from 'react';
import { Link } from 'react-router';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { ErrorBanner } from '../components/ErrorBanner';
import { dateTime } from '../components/time';
import { answered, useFetched, type Answer } from '../components/useFetched';
import { useCanWrite } from '../session/SessionProvider';
import { bytes } from './format';

type TapStorage = components['schemas']['api.TapStorageResponse'];
type StoredPort = components['schemas']['api.TapStoragePort'];

// The storage of tap records changes as the taps write, so it is read again
// this often while the panel shows it.
export const TAP_STORAGE_EVERY_MS = 30_000;

// readTapStorage gives what the Mixer stores of the taps opened with a keep.
// A Mixer that stores no tap records answers 501, which is not an error.
export async function readTapStorage(): Promise<Answer<TapStorage>> {
  return answered(await api.GET('/taps/storage'), [501]);
}

// A purge of the records of one port, or of every stored record.
export type PurgeTarget = { rack?: string; gear?: string; port?: string };

export function purgeTitle(t: PurgeTarget): string {
  return t.gear && t.port ? `the stored records of ${t.gear}.${t.port} on ${t.rack}` : 'every stored tap record';
}

const when = (t?: string) => dateTime(t);

// TapRecords shows what the Mixer stores of the taps, by port, and
// lets a write session remove it. A purge asks first: it cannot be undone,
// and the audit trail records it.
export function TapRecords() {
  const canWrite = useCanWrite();
  const { state, reload } = useFetched('tap-storage', readTapStorage, TAP_STORAGE_EVERY_MS);
  const [target, setTarget] = useState<PurgeTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function purge(t: PurgeTarget) {
    setBusy(true);
    let text: string;
    let ok = false;
    try {
      const query = t.gear && t.port ? { rack: t.rack, gear: t.gear, port: t.port } : { all: true };
      const { data, error, response } = await api.DELETE('/taps/records', { params: { query } });
      ok = response.ok;
      text = ok ? `Removed ${(data?.rows ?? 0).toLocaleString()} records: ${purgeTitle(t)}.` : describeError(error, `The Mixer refused the purge (${response.status}).`);
    } catch {
      text = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setTarget(null);
    setResult({ ok, text });
    reload();
  }

  if (state.status === 'loading') return <span className="loading loading-spinner loading-sm" role="status" aria-label="Loading the tap records" />;
  if (state.status === 'none') return <p className="text-sm text-base-content/70">The Mixer stores no tap records: tap.store.enabled is off.</p>;
  if (state.status !== 'ready') return <ErrorBanner message={state.status === 'failed' ? state.message : 'The tap records cannot be read.'} />;
  const ports: StoredPort[] = state.value.ports ?? [];
  const total = ports.reduce((n, g) => n + (g.rows ?? 0), 0);
  const size = ports.reduce((n, g) => n + (g.bytes ?? 0), 0);
  return (
    <div className="flex flex-col gap-2 text-sm">
      {ports.length === 0 ? (
        <p className="text-base-content/70">No record is stored. A tap opened with a keep, or declared by the scenario, stores its records here.</p>
      ) : (
        <table aria-label="Stored tap records" className="table table-xs">
          <thead>
            <tr>
              <th>Port</th>
              {canWrite ? <th aria-label="Actions" /> : null}
            </tr>
          </thead>
          <tbody>
            {ports.map((g) => {
              const point = `${g.gear}.${g.port}`;
              return (
                <tr key={`${g.rack}/${point}`}>
                  <td>
                    {/* A long port name wraps at its dot, not inside a word. */}
                    <Link className="link font-mono [overflow-wrap:anywhere]" to={`/traffic/${encodeURIComponent(g.rack ?? '')}?port=${encodeURIComponent(point)}`}>
                      {g.gear}.<wbr />
                      {g.port}
                    </Link>
                    <span className="block text-xs text-base-content/60" title={`${g.files ?? 0} files`}>
                      {g.rack}, {(g.rows ?? 0).toLocaleString()} records, <span className="whitespace-nowrap">{bytes(g.bytes)}</span>
                    </span>
                    <span className="block text-xs text-base-content/60 tabular-nums">
                      Seen {when(g.oldest)}
                      {g.newest && g.newest !== g.oldest ? ` to ${when(g.newest)}` : ''}
                    </span>
                  </td>
                  {canWrite ? (
                    <td className="w-0 align-top">
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs"
                        aria-label={`Remove the stored records of ${point} on ${g.rack}`}
                        onClick={() => {
                          setResult(null);
                          setTarget({ rack: g.rack, gear: g.gear, port: g.port });
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="text-xs text-base-content/60">
        {total.toLocaleString()} records, {bytes(size)}. The Mixer keeps a record for at most {state.value.max_keep}, and at most{' '}
        {(state.value.max_rows ?? 0).toLocaleString()} records in all.
      </p>
      {canWrite && ports.length > 0 ? (
        <button
          type="button"
          className="btn btn-outline btn-error btn-xs self-start"
          onClick={() => {
            setResult(null);
            setTarget({});
          }}
        >
          Remove every stored record
        </button>
      ) : null}
      {result ? (
        result.ok ? (
          <div role="status" className="alert alert-success py-2 text-sm">
            {result.text}
          </div>
        ) : (
          <ErrorBanner message={result.text} />
        )
      ) : null}
      {target ? (
        <div className="modal modal-open" role="dialog" aria-modal="true" aria-label="Remove the stored records">
          <div className="modal-box">
            <h2 className="text-lg font-semibold">Remove {purgeTitle(target)}?</h2>
            <p className="mt-2">
              The Mixer removes the records from its store. They cannot be read again. The taps stay open, and the records they store from now on
              are kept. The audit trail records the removal and how many records it removed.
            </p>
            <div className="modal-action">
              <button type="button" className="btn btn-ghost" onClick={() => setTarget(null)} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn-error" onClick={() => void purge(target)} disabled={busy}>
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

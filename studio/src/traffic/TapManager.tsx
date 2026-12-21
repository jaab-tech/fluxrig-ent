import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';

import { api, describeError } from '../api/client';
import { ErrorBanner } from '../components/ErrorBanner';
import { Page, PageHeader, Toolbar } from '../components/Page';
import { dateTime, hourMinute } from '../components/time';
import { bytes } from '../mixer/format';
import { count } from '../runs/format';
import { useCanWrite } from '../session/SessionProvider';
import { useRacks } from '../topology/data';
import { keepText, tapBadge, tapTitle } from '../topology/taps';
import { fromScenario, live, pointOf, readOpenTaps, rackPointOf, type OpenTap, type OpenTaps } from './openTaps';
import { useTapStorage, type TapStorage } from './storage';

// A row of the page: a port that a tap is open on, or whose records the
// Mixer still stores after its tap closed.
export type TapRow = {
  rack: string;
  gear: string;
  port: string;
  tap?: OpenTap;
  rows: number;
  bytes: number;
  oldest?: string;
  newest?: string;
};

// tapRows joins the open taps and the stored records by port, in the order
// of their Rack, gear and port.
export function tapRows(taps: OpenTaps, storage: TapStorage | null | undefined): TapRow[] {
  const by = new Map<string, TapRow>();
  const at = (rack: string, gear: string, port: string): TapRow => {
    const k = rackPointOf(rack, gear, port);
    let r = by.get(k);
    if (!r) {
      r = { rack, gear, port, rows: 0, bytes: 0 };
      by.set(k, r);
    }
    return r;
  };
  for (const [rack, ports] of taps) for (const t of ports.values()) at(rack, t.gear, t.port).tap = t;
  for (const s of storage?.ports ?? []) {
    if (!s.rack || !s.gear || !s.port) continue;
    const r = at(s.rack, s.gear, s.port);
    r.rows += s.rows ?? 0;
    r.bytes += s.bytes ?? 0;
    if (s.oldest && (!r.oldest || s.oldest < r.oldest)) r.oldest = s.oldest;
    if (s.newest && (!r.newest || s.newest > r.newest)) r.newest = s.newest;
  }
  return [...by.values()].sort((a, b) => rackPointOf(a.rack, a.gear, a.port).localeCompare(rackPointOf(b.rack, b.gear, b.port)));
}

// stateOf names what a row is now.
function stateOf(r: TapRow): React.ReactNode {
  if (!r.tap) return <span className="badge badge-ghost badge-xs">closed</span>;
  return (
    <span className={`badge badge-xs ${live(r.tap) ? 'badge-neutral' : 'badge-ghost'}`} title={tapTitle(r.tap)}>
      {tapBadge(r.tap)}
    </span>
  );
}

function useOpenTapsOf(racks: string[], tick: number): OpenTaps | undefined {
  const [taps, setTaps] = useState<OpenTaps>();
  const key = [...racks].sort().join('|');
  useEffect(() => {
    const names = key ? key.split('|') : [];
    let on = true;
    const read = () => void readOpenTaps(names).then((t) => on && setTaps(t));
    read();
    const timer = setInterval(read, 15_000);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [key, tick]);
  return taps;
}

// TapManagerPage lists the taps open on each Rack and what the Mixer stores
// of them. A writer closes the part the viewers hold of a tap.
export function TapManagerPage() {
  const canWrite = useCanWrite();
  const { racks, error } = useRacks();
  const [tick, setTick] = useState(0);
  const names = useMemo(() => racks.filter((r) => r.status === 'active' && r.name).map((r) => r.name!), [racks]);
  const taps = useOpenTapsOf(names, tick);
  const storage = useTapStorage(tick);
  const rows = useMemo(() => tapRows(taps ?? new Map(), storage), [taps, storage]);
  const [closing, setClosing] = useState<TapRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const silent = names.filter((n) => taps && !taps.has(n));

  async function close(r: TapRow) {
    setBusy(true);
    let failure: string | null = null;
    try {
      const { error: err, response } = await api.DELETE('/racks/{rack}/gears/{gear}/ports/{port}/tap', { params: { path: { rack: r.rack, gear: r.gear, port: r.port } } });
      if (!response.ok) failure = describeError(err, `The Mixer refused it (${response.status}).`);
    } catch {
      failure = 'The Mixer cannot be reached.';
    }
    setBusy(false);
    setClosing(null);
    const name = rackPointOf(r.rack, r.gear, r.port);
    setResult(failure ? { ok: false, text: failure } : { ok: true, text: `Closed the viewers' tap on ${name}.` });
    setTick((t) => t + 1);
  }

  const totalRows = rows.reduce((n, r) => n + r.rows, 0);
  const totalBytes = rows.reduce((n, r) => n + r.bytes, 0);
  return (
    <Page label="Taps">
      <PageHeader
        title="Taps"
        description="The taps open on each Rack, who holds them, and the records the Mixer stores of them."
        actions={
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTick((t) => t + 1)}>
            Refresh
          </button>
        }
      />
      {error ? <ErrorBanner message={error} /> : null}
      {result ? (
        result.ok ? (
          <div role="status" className="alert alert-success">
            <span>{result.text}</span>
          </div>
        ) : (
          <ErrorBanner message={result.text} />
        )
      ) : null}
      {silent.length > 0 ? <p className="text-sm text-base-content/70">No answer from {silent.join(', ')}: its taps are not listed.</p> : null}
      <Toolbar count={`${count(rows.length)} ${rows.length === 1 ? 'port' : 'ports'}`}>
        {storage === null ? (
          <span className="text-sm text-base-content/70">This Mixer stores no tap records.</span>
        ) : storage ? (
          <span className="text-sm text-base-content/70">
            {count(totalRows)} records stored, {bytes(totalBytes)}
            {storage.max_rows ? `, at most ${count(storage.max_rows)}` : ''}
            {storage.max_keep ? `, kept at most ${storage.max_keep}` : ''}. A record leaves the store when its keep ends.
          </span>
        ) : null}
      </Toolbar>
      {taps === undefined ? <span className="loading loading-spinner" role="status" aria-label="Loading the taps" /> : null}
      {taps !== undefined && rows.length === 0 ? <p className="text-sm text-base-content/70">No tap is open, and the Mixer stores no record.</p> : null}
      {rows.length > 0 ? (
        <div className="overflow-x-auto rounded-box bg-base-100 shadow-sm">
          <table className="table table-sm" aria-label="Taps">
            <thead>
              <tr>
                <th>Port</th>
                <th>State</th>
                <th>Viewers</th>
                <th>Live until</th>
                <th>Values</th>
                <th>Kept for</th>
                <th className="text-right">Stored</th>
                <th>Since</th>
                <th className="text-right">Size</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const name = rackPointOf(r.rack, r.gear, r.port);
                const t = r.tap;
                const keep = Math.max(t?.keepMs ?? 0, t?.scenarioKeepMs ?? 0);
                return (
                  <tr key={name}>
                    <td className="font-mono whitespace-nowrap">{name}</td>
                    <td>{stateOf(r)}</td>
                    <td className="tabular-nums">{t && live(t) ? (t.viewers ?? '') : ''}</td>
                    <td className="whitespace-nowrap">{t?.expires ? hourMinute(t.expires) : ''}</td>
                    <td>{t ? (t.clear || t.scenarioClear ? 'clear' : 'masked') : ''}</td>
                    <td className="whitespace-nowrap">
                      {keep > 0 ? keepText(keep) : ''}
                      {t && fromScenario(t) ? <span className="ml-1 text-xs text-base-content/60">(scenario)</span> : null}
                    </td>
                    <td className="text-right tabular-nums">{r.rows > 0 ? count(r.rows) : ''}</td>
                    <td className="whitespace-nowrap">{r.oldest ? dateTime(r.oldest) : ''}</td>
                    <td className="text-right tabular-nums">{r.bytes > 0 ? bytes(r.bytes) : ''}</td>
                    <td className="whitespace-nowrap text-right">
                      <Link className="btn btn-xs btn-ghost" to={`/traffic/${encodeURIComponent(r.rack)}?port=${encodeURIComponent(pointOf(r.gear, r.port))}`}>
                        Watch
                      </Link>
                      {canWrite && t && live(t) ? (
                        <button type="button" className="btn btn-xs btn-ghost" onClick={() => setClosing(r)}>
                          Close
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {closing ? (
        <div className="modal modal-open" role="dialog" aria-modal="true" aria-label={`Close the tap on ${rackPointOf(closing.rack, closing.gear, closing.port)}`}>
          <div className="modal-box">
            <h2 className="text-lg font-semibold">Close the tap on {rackPointOf(closing.rack, closing.gear, closing.port)}?</h2>
            <p className="mt-2">
              This ends the part of every viewer{(closing.tap?.viewers ?? 0) > 1 ? `, ${closing.tap?.viewers} of them` : ''}: their traffic views stop receiving
              messages from it. A viewer that is still watching opens it again at its next renewal.
              {closing.tap && fromScenario(closing.tap) ? ' The scenario keeps storing its records: a viewer cannot close that.' : ''} The records already stored stay
              until their keep ends.
            </p>
            <div className="modal-action">
              <button type="button" className="btn btn-ghost" onClick={() => setClosing(null)} disabled={busy}>
                Cancel
              </button>
              <button type="button" className="btn btn-warning" onClick={() => void close(closing)} disabled={busy}>
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </Page>
  );
}

import { useCallback } from 'react';
import { Link, useSearchParams } from 'react-router';

import { ErrorBanner } from '../components/ErrorBanner';
import { When } from '../components/time';
import { useFetched } from '../components/useFetched';
import { count } from '../runs/format';
import { shortHash } from '../scenarios/data';
import { lease, readCounters, readLogStats, readStatus, readStoreStats, RECORD_COUNTERS, type MixerStatus } from './data';
import { useCanWrite } from '../session/SessionProvider';
import { rackState } from '../topology/state';
import { bySeverity, bytes, plural, severityBadge, windowLabel, WINDOWS } from './format';
import { TapRecords } from './TapRecords';

// The status is cheap to read and changes with the Racks, so it follows them.
export const STATUS_EVERY_MS = 5000;

// The window of the totals of the panel.
export const SUMMARY_WINDOW = '1h';

// The totals of the last hour are read again this often. They come from the
// metrics, the log counts and the store, never from the audit trail, so a read
// of them is not itself recorded.
export const SUMMARY_EVERY_MS = 30_000;

const spinner = (label: string) => <span className="loading loading-spinner loading-sm" role="status" aria-label={label} />;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-base-content/60">{label}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </>
  );
}

function Status({ s }: { s: MixerStatus }) {
  const held = lease(s.self);
  const synced = s.topology?.sync_status;
  return (
    <dl aria-label="Mixer status" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <Row label="Health">
        <span className={`badge badge-sm ${s.health.status === 'ok' ? 'badge-success' : 'badge-error'}`}>{s.health.status ?? 'unknown'}</span>
      </Row>
      <Row label="Version">
        <span className="font-mono">{s.health.version ?? '-'}</span>
      </Row>
      <Row label="Entity">
        <span className="font-mono" title={s.health.entity_id}>
          {s.self?.entity_name || shortHash(s.health.entity_id)}
        </span>
      </Row>
      <Row label="Scenario">
        {s.topology?.active_scenario && s.topology.active_scenario !== 'none' ? `${s.topology.active_scenario} ${s.topology.active_ver ?? ''}` : 'none active'}
      </Row>
      {synced ? (
        <Row label="Racks in step">
          <span className={`badge badge-sm ${synced === 'synchronized' ? 'badge-success' : 'badge-warning'}`}>{synced}</span>
        </Row>
      ) : null}
      <Row label="Racks online">
        <span className={s.racksOnline < s.racksTotal ? 'text-warning' : ''}>
          {s.racksOnline} of {s.racksTotal}
        </span>
      </Row>
      {held === null ? null : (
        <Row label="Write lease">
          <span className={`badge badge-sm ${held ? 'badge-success' : 'badge-ghost'}`}>{held ? 'held' : 'not held'}</span>
        </Row>
      )}
    </dl>
  );
}

function AuditCounters({ mixer, since = SUMMARY_WINDOW }: { mixer: string; since?: string }) {
  const fetcher = useCallback(() => readCounters(mixer, since), [mixer, since]);
  const { state } = useFetched(`counters|${mixer}|${since}`, fetcher, SUMMARY_EVERY_MS);
  if (state.status === 'loading') return spinner('Loading the audit counters');
  if (state.status === 'none') return <p className="text-sm text-base-content/70">The Mixer sends its telemetry to a collector and keeps no counters.</p>;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;
  return (
    <dl aria-label="Audit trail counters" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      {RECORD_COUNTERS.map((c) => {
        const t = state.value.find((v) => v.name === c.name);
        const total = t?.total ?? 0;
        return (
          <Row key={c.name} label={c.label}>
            <span className={c.failure && total > 0 ? 'font-semibold text-error' : ''}>
              {t?.partial ? 'at least ' : ''}
              {count(total)}
            </span>
          </Row>
        );
      })}
    </dl>
  );
}

function LogSummary() {
  const { state } = useFetched(`logs|${SUMMARY_WINDOW}`, () => readLogStats({ since: SUMMARY_WINDOW }), SUMMARY_EVERY_MS);
  if (state.status === 'loading') return spinner('Loading the log counts');
  if (state.status === 'none') return <p className="text-sm text-base-content/70">The Mixer sends its telemetry to a collector and keeps no logs.</p>;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;
  const s = state.value;
  const troubled = (s.entities ?? []).filter((e) => (e.by_severity?.ERROR ?? 0) + (e.by_severity?.FATAL ?? 0) > 0).slice(0, 5);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        <span className="font-semibold">{count(s.total)}</span> lines from {count(s.entities?.length)} {s.entities?.length === 1 ? 'entity' : 'entities'}
      </p>
      <ul aria-label="Logs by severity" className="flex flex-wrap gap-1">
        {bySeverity(s.by_severity).map(([sev, n]) => (
          <li key={sev}>
            <Link className={`badge badge-sm ${severityBadge(sev)}`} to={`/logs/lines?since=${SUMMARY_WINDOW}&level=${sev}`}>
              {sev} {count(n)}
            </Link>
          </li>
        ))}
      </ul>
      {troubled.length > 0 ? (
        <ul aria-label="Entities with errors" className="flex flex-col gap-0.5">
          {troubled.map((e) => (
            <li key={e.entity_name} className="flex justify-between gap-2">
              <Link className="link truncate" to={`/logs/lines?since=${SUMMARY_WINDOW}&level=ERROR&entity=${encodeURIComponent(e.entity_name ?? '')}`}>
                {e.entity_name}
              </Link>
              <span className="text-error">{plural((e.by_severity?.ERROR ?? 0) + (e.by_severity?.FATAL ?? 0), 'error')}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <Link className="link text-xs" to={`/logs?since=${SUMMARY_WINDOW}`}>
        Open the logs
      </Link>
    </div>
  );
}

function StoreSummary() {
  const { state } = useFetched('store', readStoreStats, SUMMARY_EVERY_MS);
  if (state.status === 'loading') return spinner('Loading the store totals');
  if (state.status !== 'ready') return <ErrorBanner message={state.status === 'failed' ? state.message : 'The store cannot be read.'} />;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <table aria-label="Store totals" className="table table-xs">
        <thead>
          <tr>
            <th>Kind</th>
            <th className="text-right">Names</th>
            <th className="text-right">Versions</th>
            <th className="text-right">Size</th>
          </tr>
        </thead>
        <tbody>
          {(state.value.kinds ?? []).map((k) => (
            <tr key={k.kind}>
              <td>{k.kind}</td>
              {k.error ? (
                <td colSpan={3} className="text-right text-error" title={k.error}>
                  cannot be read
                </td>
              ) : (
                <>
                  <td className="text-right tabular-nums">{k.names}</td>
                  <td className="text-right tabular-nums">{k.versions}</td>
                  <td className="text-right tabular-nums">{bytes(k.bytes)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <Link className="link text-xs" to="/store">
        Open the store
      </Link>
    </div>
  );
}

// MixerSummary is the state of the Mixer: its status, which follows the Racks,
// and the totals of the last hour, read again every SUMMARY_EVERY_MS. The panel
// of the Mixer on the canvas shows it, and links to the Mixer page for more.
// `level` is the level of its headings, under the heading of the place it is in.
export function MixerSummary({ level = 2 }: { level?: 2 | 3 }) {
  const { state } = useFetched('status', readStatus, STATUS_EVERY_MS);
  const H = level === 3 ? 'h3' : 'h2';
  return (
    <>
      {state.status === 'loading' ? spinner('Loading the Mixer status') : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      {state.status === 'ready' ? <Status s={state.value} /> : null}
      <H className="text-sm font-semibold">Audit trail, last hour</H>
      {state.status === 'ready' && state.value.self?.entity_name ? (
        <AuditCounters mixer={state.value.self.entity_name} />
      ) : state.status === 'ready' ? (
        <p className="text-sm text-base-content/70">The Mixer has not reported its counters yet.</p>
      ) : null}
      <H className="text-sm font-semibold">Logs, last hour</H>
      <LogSummary />
      <H className="text-sm font-semibold">Store</H>
      <StoreSummary />
      <H className="text-sm font-semibold">Tap records</H>
      <TapRecords />
    </>
  );
}


function Card({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col gap-2 rounded-box border border-base-300 p-3 ${wide ? 'lg:col-span-2' : ''}`}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

// Racks lists the Racks the Mixer knows, with their state.
function Racks({ s }: { s: MixerStatus }) {
  if (s.racks.length === 0) return <p className="text-sm text-base-content/70">No Rack enrolled.</p>;
  return (
    <table aria-label="Racks" className="table table-xs">
      <thead>
        <tr>
          <th>Rack</th>
          <th>State</th>
          <th>Version</th>
          <th>Last seen</th>
        </tr>
      </thead>
      <tbody>
        {s.racks.map((r) => {
          const state = rackState(r);
          return (
            <tr key={r.machine_id ?? r.name}>
              <td>
                <Link className="link" to={`/traffic/${encodeURIComponent(r.name ?? '')}`}>
                  {r.name}
                </Link>
              </td>
              <td>
                <span className={`badge badge-sm ${state === 'online' ? 'badge-success' : state === 'offline' ? 'badge-ghost' : 'badge-warning'}`}>{state}</span>
              </td>
              <td className="font-mono">{r.version}</td>
              <td className="whitespace-nowrap">{r.last_seen ? <When at={r.last_seen} /> : null}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

// SelfMetrics is the latest batch of every metric the Mixer reports about
// itself. Counters are what happened in that batch, gauges their value.
function SelfMetrics({ s }: { s: MixerStatus }) {
  const metrics = Object.entries(s.self?.metrics ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (metrics.length === 0) return <p className="text-sm text-base-content/70">The Mixer has not reported its metrics yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table aria-label="Metrics of this Mixer" className="table table-xs">
        <thead>
          <tr>
            <th>Metric</th>
            <th>Type</th>
            <th className="text-right">Latest batch</th>
            <th>Reported</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map(([name, m]) => (
            <tr key={name}>
              <td className="font-mono">{name.replace(/^flux\.mixer\./, '')}</td>
              <td>{m.type}</td>
              <td className="text-right tabular-nums">{typeof m.value === 'number' ? count(m.value) : ''}</td>
              <td className="whitespace-nowrap">{m.timestamp ? <When at={m.timestamp} /> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// LogTable counts the log lines of the window by entity and severity, the
// entities with errors first. Each count opens those lines.
function LogTable({ since }: { since: string }) {
  const { state } = useFetched(`logs|${since}`, () => readLogStats({ since }), SUMMARY_EVERY_MS);
  if (state.status === 'loading') return spinner('Loading the log counts');
  if (state.status === 'none') return <p className="text-sm text-base-content/70">The Mixer sends its telemetry to a collector and keeps no logs.</p>;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;
  const errors = (e: { by_severity?: Record<string, number> }) => (e.by_severity?.ERROR ?? 0) + (e.by_severity?.FATAL ?? 0);
  const entities = [...(state.value.entities ?? [])].sort((a, b) => errors(b) - errors(a) || (b.total ?? 0) - (a.total ?? 0));
  const levels = ['ERROR', 'WARN', 'INFO', 'DEBUG'].filter((l) => entities.some((e) => (e.by_severity?.[l] ?? 0) > 0));
  const lines = (entity: string, level?: string) =>
    `/logs/lines?since=${since}${level ? `&level=${level}` : ''}&entity=${encodeURIComponent(entity)}`;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        <span className="font-semibold">{count(state.value.total)}</span> lines from {count(entities.length)} {entities.length === 1 ? 'entity' : 'entities'}
      </p>
      <div className="overflow-x-auto">
        <table aria-label="Log lines by entity" className="table table-xs">
          <thead>
            <tr>
              <th>Entity</th>
              {levels.map((l) => (
                <th key={l} className="text-right">
                  {l}
                </th>
              ))}
              <th className="text-right">Total</th>
            </tr>
          </thead>
          <tbody>
            {entities.map((e) => (
              <tr key={e.entity_name}>
                <td>
                  <Link className="link" to={lines(e.entity_name ?? '')}>
                    {e.entity_name}
                  </Link>
                </td>
                {levels.map((l) => {
                  const n = e.by_severity?.[l] ?? 0;
                  return (
                    <td key={l} className={`text-right tabular-nums ${n > 0 && (l === 'ERROR' || l === 'FATAL') ? 'font-semibold text-error' : ''}`}>
                      {n > 0 ? (
                        <Link className="link" to={lines(e.entity_name ?? '', l)}>
                          {count(n)}
                        </Link>
                      ) : (
                        <span className="text-base-content/40">0</span>
                      )}
                    </td>
                  );
                })}
                <td className="text-right tabular-nums">{count(e.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// MixerPage is the Mixer section: a page of its own, wider than the panel of
// the Mixer on the canvas. Besides the summary it lists the Racks, every
// metric the Mixer reports about itself, and the log lines of every entity,
// over a window the operator picks.
export function MixerPage() {
  const { state } = useFetched('status', readStatus, STATUS_EVERY_MS);
  const canWrite = useCanWrite();
  const [params, setParams] = useSearchParams();
  const asked = params.get('window') ?? SUMMARY_WINDOW;
  const since = WINDOWS.some((w) => w.id === asked) ? asked : SUMMARY_WINDOW;
  const s = state.status === 'ready' ? state.value : null;
  const span = windowLabel(since).toLowerCase();
  return (
    <section className="flex flex-col gap-3">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="text-lg font-semibold">Mixer</h1>
        {s?.self?.entity_name ? <span className="font-mono text-sm text-base-content/70">{s.self.entity_name}</span> : null}
        {s ? (
          <span className={`badge badge-sm ${s.health.status === 'ok' ? 'badge-success' : 'badge-error'}`}>{s.health.status ?? 'unknown'}</span>
        ) : null}
        <label className="ml-auto flex items-center gap-2 text-sm">
          <span className="text-base-content/70">Totals of the</span>
          <select
            aria-label="Window of the totals"
            className="select select-sm select-bordered w-40"
            value={since}
            onChange={(e) => {
              const next = new URLSearchParams(params);
              next.set('window', e.target.value);
              setParams(next, { replace: true });
            }}
          >
            {WINDOWS.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label.toLowerCase()}
              </option>
            ))}
          </select>
        </label>
      </header>
      {state.status === 'loading' ? spinner('Loading the Mixer status') : null}
      {state.status === 'failed' ? <ErrorBanner message={state.message} /> : null}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card title="State">{s ? <Status s={s} /> : null}</Card>
        <Card title="Racks">{s ? <Racks s={s} /> : null}</Card>
        <Card title={`Audit trail, ${span}`}>
          {s?.self?.entity_name ? (
            <AuditCounters mixer={s.self.entity_name} since={since} />
          ) : s ? (
            <p className="text-sm text-base-content/70">The Mixer has not reported its counters yet.</p>
          ) : null}
          {canWrite ? (
            <Link className="link text-xs" to="/audit">
              Open the audit trail
            </Link>
          ) : null}
        </Card>
        <Card title="Store">
          <StoreSummary />
        </Card>
        <Card title={`Logs, ${span}`} wide>
          <LogTable since={since} />
        </Card>
        <Card title="Metrics of this Mixer">{s ? <SelfMetrics s={s} /> : null}</Card>
        <Card title="Tap records">
          <TapRecords />
        </Card>
      </div>
    </section>
  );
}

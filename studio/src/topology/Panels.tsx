import { Link } from 'react-router';

import { Chart } from '../components/Chart';
import { ConfigTree } from '../components/ConfigTree';
import { ErrorBanner } from '../components/ErrorBanner';
import { dateTime } from '../components/time';
import { andList } from '../runs/format';
import { MixerSummary } from '../mixer/Mixer';
import { clamp, ResizeHandle, useStoredWidth } from '../components/resize';
import { live, pointOf, tapsOfGear, type OpenTaps } from '../traffic/openTaps';
import { mixerTip, type ClusterMixer } from './cluster';
import { useMixerConfig, type GearConfig, type Telemetry } from './data';
import { socketOf, type NodeInfo, type RelInfo } from './diagram';
import { formatMs, formatRate, gearMetrics, portEntity, portMetrics, rackMetrics, wireEntity, wireMetrics, type EntityStats } from './metrics';
import type { PortRow } from './ports';
import { useCanWrite } from '../session/SessionProvider';
import { GearControl, type GearState } from './GearControl';
import { RackActions } from './RackActions';
import { rackState, STATE_LABEL, type Rack } from './state';
import { tapBadge, tapTitle } from './taps';

function Row({ label, value }: { label: string; value?: string | number | null }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <>
      <dt className="text-base-content/60">{label}</dt>
      <dd className="break-all">{value}</dd>
    </>
  );
}

const when = (iso?: string): string | undefined => (iso ? dateTime(iso) : undefined);

function uptime(seconds?: number): string | undefined {
  if (!seconds) return undefined;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

const COLLAPSE = 'Collapse the panel';
const EXPAND = 'Expand the panel';

// The panel on the right of the canvas. It collapses to a strip on the edge, as
// the menu on the left does, to give the canvas the width.
// The widths of the panel: its usual one, the narrowest, and the widest as a
// share of the window.
export const PANEL_WIDTH = 384;
export const PANEL_MIN = 280;
const PANEL_MAX_SHARE = 0.6;

function Panel({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const [stored, setWidth] = useStoredWidth('fluxrig.studio.panel.width');
  const max = Math.max(PANEL_MIN, window.innerWidth * PANEL_MAX_SHARE);
  const width = clamp(stored ?? PANEL_WIDTH, PANEL_MIN, max);
  return (
    // isolate keeps the resize handle, which stands over its neighbours, inside
    // the panel: without it the handle rose over a sheet opened above the canvas,
    // and a drag there resized the panel hidden behind the sheet.
    <aside aria-label={label} className="relative isolate shrink-0 border-l border-base-300 bg-base-100" style={{ width }}>
      <ResizeHandle label="Resize the panel" edge="left" width={width} min={PANEL_MIN} max={max} onWidth={setWidth} onReset={() => setWidth(null)} />
      <div className="flex h-full flex-col gap-3 overflow-auto p-4">
        <button type="button" className="btn btn-square btn-ghost btn-sm self-end text-base-content/70" aria-label={COLLAPSE} title={COLLAPSE} onClick={onClose}>
          <span aria-hidden className="text-base leading-none">
            »
          </span>
        </button>
        {children}
      </div>
    </aside>
  );
}

// The panel with nothing selected: what the canvas lets the operator do.
export function HintPanel({ hint, onClose }: { hint: string; onClose: () => void }) {
  return (
    <Panel label="Selection" onClose={onClose}>
      <p className="text-sm text-base-content/60">{hint}</p>
    </Panel>
  );
}

// The panel collapsed: a strip on the right edge that expands it again.
export function CollapsedPanel({ onExpand }: { onExpand: () => void }) {
  return (
    <div className="flex w-12 shrink-0 flex-col items-center border-l border-base-300 bg-base-100 py-2">
      <button type="button" className="btn btn-square btn-ghost btn-sm text-base-content/70" aria-label={EXPAND} title={EXPAND} onClick={onExpand}>
        <span aria-hidden className="text-base leading-none">
          «
        </span>
      </button>
    </div>
  );
}

export function specRef(config?: Record<string, unknown>): string | undefined {
  for (const key of ['spec_path', 'spec']) {
    const v = config?.[key];
    if (typeof v === 'string' && v !== '') return v;
  }
  return undefined;
}

// The ports of a gear, each joined to the other ends of its wires or empty.
function Ports({
  rows,
  nodes,
  sockets,
  onSelectEdge,
  onSelectPort,
}: {
  rows: PortRow[];
  nodes: Map<string, NodeInfo>;
  sockets: RelInfo[];
  onSelectEdge: (relId: string) => void;
  onSelectPort: (row: PortRow) => void;
}) {
  const group = (dir: 'input' | 'output', title: string) => {
    const list = rows.filter((r) => r.dir === dir);
    if (list.length === 0) return null;
    return (
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/60">{title}</h4>
        <ul className="mt-1 flex flex-col gap-1.5">
          {list.map((r) => (
            <li key={`${r.dir}:${r.name}`} className="rounded-box border border-base-300 px-2 py-1.5 text-sm" title={r.summary}>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="link font-mono" onClick={() => onSelectPort(r)} aria-label={`Port ${r.name}`}>
                  {r.name}
                </button>
                {r.role ? <span className="text-xs text-base-content/60">{r.role}</span> : null}
                {r.peers.length > 0 ? (
                  <span className="badge badge-success badge-sm ml-auto">connected{r.peers.length > 1 ? ` (${r.peers.length})` : ''}</span>
                ) : r.declared ? (
                  <span className="badge badge-ghost badge-sm ml-auto">empty</span>
                ) : null}
                {!r.declared ? <span className="badge badge-warning badge-sm">not declared by the gear</span> : null}
              </div>
              {r.peers.map((p) => (
                <button
                  key={p.relId}
                  type="button"
                  className="link mt-0.5 block text-left text-xs"
                  onClick={() => onSelectEdge(p.relId)}
                >
                  {r.dir === 'input' ? 'from' : 'to'} {nodes.get(p.node)?.name ?? p.node}
                  {p.port ? `.${p.port}` : ''}
                </button>
              ))}
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">Ports</h3>
      {rows.length === 0 ? <p className="text-xs text-base-content/60">This gear type declares no ports.</p> : null}
      {group('input', 'Inputs')}
      {group('output', 'Outputs')}
      {sockets.length > 0 ? (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wide text-base-content/60">Sockets</h4>
          <ul className="mt-1 flex flex-col gap-1">
            {sockets.map((s) => (
              <li key={s.id}>
                <button type="button" className="link text-left text-sm" onClick={() => onSelectEdge(s.id)}>
                  {socketOf(s).role === 'server' ? 'Server' : 'Client'}, {socketOf(s).address}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}


// What an entity did over the latest batch of metrics, and a line of the last
// batches seen since the page opened.
function Metrics({ stats, telemetry, kind }: { stats?: EntityStats; telemetry: Telemetry; kind: 'gear' | 'rack' }) {
  if (telemetry.unavailable && !stats) {
    return (
      <section className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Metrics</h3>
        <p className="text-xs text-base-content/60">{telemetry.unavailable}</p>
      </section>
    );
  }
  const name = stats?.entity_name ?? '';
  const g = gearMetrics(stats, telemetry.now);
  const r = rackMetrics(stats, telemetry.now);
  const idle = kind === 'gear' ? g.idle : r.idle;
  const age = kind === 'gear' ? g.ageSeconds : r.ageSeconds;
  const history = telemetry.history.get(name);
  // A gear that only emits (a source) has no input to chart.
  const series = history && history.in.some((p) => p.value > 0) ? history.in : (history?.out ?? []);
  const seriesName = history && history.in.some((p) => p.value > 0) ? 'in' : 'out';
  const last = series[series.length - 1];
  return (
    <section className="flex flex-col gap-2" aria-label="Metrics">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">Metrics</h3>
        {!stats ? (
          <span className="badge badge-ghost badge-sm">no data yet</span>
        ) : idle ? (
          <span className="badge badge-ghost badge-sm" title="No batch of metrics in the last few seconds">
            idle{age !== undefined ? `, last batch ${Math.round(age)} s ago` : ''}
          </span>
        ) : (
          <span className="badge badge-success badge-sm">live</span>
        )}
      </div>
      {stats ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {kind === 'gear' ? (
            <>
              <Row label="Messages in" value={`${formatRate(g.messagesIn)} /s`} />
              <Row label="Messages out" value={`${formatRate(g.messagesOut)} /s`} />
              <Row label="Errors" value={`${formatRate(g.errors)} /s`} />
              <Row label="Time per message" value={formatMs(g.meanMs)} />
            </>
          ) : (
            <>
              <Row label="Published" value={`${formatRate(r.published)} msg/s`} />
              <Row label="Received" value={`${formatRate(r.received)} msg/s`} />
              <Row label="Publish time" value={r.publishMeanMs === 0 ? 'under 1 ms' : formatMs(r.publishMeanMs)} />
            </>
          )}
        </dl>
      ) : null}
      {kind === 'gear' && series.length >= 2 ? (
        <div>
          <Chart
            kind="line"
            x={series.map((p) => Math.round((p.at - series[series.length - 1].at) / 1000))}
            y={series.map((p) => p.value)}
            yLabel={`messages ${seriesName}`}
            yUnit="/s"
            height={110}
            label={`Messages ${seriesName} per second of ${name}, last ${series.length} batches`}
          />
          <p className="text-xs text-base-content/60">
            Batches seen since this page opened{last ? `, the latest ${formatRate(last.value)} /s` : ''}.
          </p>
        </div>
      ) : null}
    </section>
  );
}

// What passed through a port or a wire over the latest batch, under the name
// the Mixer gives the entity, and a line of the batches seen since the page opened.
function Traffic({ entity, kind, telemetry }: { entity: string; kind: 'input' | 'output' | 'wire'; telemetry: Telemetry }) {
  const stats = telemetry.byName.get(entity);
  if (telemetry.unavailable && !stats) {
    return (
      <section className="flex flex-col gap-1" aria-label="Metrics">
        <h3 className="text-sm font-semibold">Metrics</h3>
        <p className="text-xs text-base-content/60">{telemetry.unavailable}</p>
      </section>
    );
  }
  const m = kind === 'wire' ? wireMetrics(stats, telemetry.now) : portMetrics(stats, kind, telemetry.now);
  const history = telemetry.history.get(entity);
  const series = (kind === 'output' ? history?.out : history?.in) ?? [];
  return (
    <section className="flex flex-col gap-2" aria-label="Metrics">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">Metrics</h3>
        {!stats ? (
          <span className="badge badge-ghost badge-sm" title="Nothing has passed through it since the Mixer started">
            no data yet
          </span>
        ) : m.idle ? (
          <span className="badge badge-ghost badge-sm" title="No batch of metrics in the last few seconds">
            idle{m.ageSeconds !== undefined ? `, last batch ${Math.round(m.ageSeconds)} s ago` : ''}
          </span>
        ) : (
          <span className="badge badge-success badge-sm">live</span>
        )}
      </div>
      {stats ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <Row label={kind === 'wire' ? 'Messages delivered' : kind === 'input' ? 'Messages in' : 'Messages out'} value={`${formatRate(m.messages)} /s`} />
          {kind === 'wire' ? <Row label="Not processed" value={`${formatRate(m.errors)} /s`} /> : null}
        </dl>
      ) : null}
      {series.length >= 2 ? (
        <Chart
          kind="line"
          x={series.map((p) => Math.round((p.at - series[series.length - 1].at) / 1000))}
          y={series.map((p) => p.value)}
          yLabel="messages"
          yUnit="/s"
          height={110}
          label={`Messages per second of ${entity}, last ${series.length} batches`}
        />
      ) : null}
      <p className="text-xs text-base-content/60">
        In the metrics as <span className="font-mono">{entity}</span>.
      </p>
    </section>
  );
}

// TapState says whether the messages of some ports of a gear can be watched
// now, and leads to them. A writer opens a tap from the traffic view; a reader
// can only follow the taps that are open, so for a reader a port with no tap
// shows nothing there, and the panel says so instead of a button that waits
// forever.
function TapState({ rack, gear, ports, openTaps, canWrite }: { rack: string; gear: string; ports: string[]; openTaps?: OpenTaps; canWrite: boolean }) {
  const known = openTaps?.has(rack) === true;
  const taps = tapsOfGear(openTaps ?? new Map(), rack, gear).filter((t) => ports.includes(t.port));
  const liveHere = taps.filter(live).map((t) => t.port);
  const elsewhere = [...(openTaps?.get(rack)?.values() ?? [])]
    .filter((t) => live(t) && !(t.gear === gear && ports.includes(t.port)))
    .map((t) => pointOf(t.gear, t.port))
    .sort();
  const to = (points: string[]) => `/traffic/${encodeURIComponent(rack)}?${new URLSearchParams(points.map((p) => ['port', p])).toString()}`;
  const notes = taps.map((t) => (
    <p key={t.port} className="text-xs text-base-content/70">
      <span className={`badge badge-xs mr-1 ${live(t) ? 'badge-neutral' : 'badge-ghost'}`}>{tapBadge(t)}</span>
      {tapTitle(t)}
    </p>
  ));
  const one = ports.length === 1;
  if (canWrite || !known || liveHere.length > 0) {
    // A reader watches the ports whose tap is live; a writer opens the others.
    const watch = canWrite || !known ? ports : liveHere;
    return (
      <div className="flex flex-col gap-1">
        <Link className="btn btn-sm btn-outline" to={to(watch.map((p) => pointOf(gear, p)))}>
          Watch traffic{one ? '' : ` on ${andList(watch)}`}
        </Link>
        {notes}
        {known && taps.length === 0 ? (
          <p className="text-xs text-base-content/70">No tap is open on {one ? 'this port' : 'the ports of this gear'}. Watching opens one.</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm text-base-content/70">
        No viewer holds a tap open on {one ? 'this port' : 'the ports of this gear'}, so its messages cannot be watched live from this session. The counts below
        are always live.
      </p>
      {notes}
      {elsewhere.length > 0 ? (
        <Link className="btn btn-sm btn-outline" to={to(elsewhere)}>
          Watch {andList(elsewhere)} instead
        </Link>
      ) : null}
    </div>
  );
}

export function NodePanel({
  node,
  rack,
  gear,
  ports,
  sockets,
  nodes,
  telemetry,
  openTaps,
  gearStates,
  onGearsChanged,
  onSelectEdge,
  onSelectPort,
  onChanged,
  onClose,
}: {
  node: NodeInfo;
  // The states of the gears of the Rack of a gear node, where it answered.
  gearStates?: Map<string, GearState>;
  onGearsChanged?: () => void;
  // The taps open now, by Rack, or undefined where they are not read.
  openTaps?: OpenTaps;
  rack?: Rack;
  gear?: GearConfig;
  telemetry: Telemetry;
  // The ports of a gear, or undefined while the catalog answers.
  ports?: PortRow[];
  sockets: RelInfo[];
  nodes: Map<string, NodeInfo>;
  onSelectEdge: (relId: string) => void;
  onSelectPort: (row: PortRow) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const canWrite = useCanWrite();
  const state = rack ? rackState(rack) : undefined;
  const ref = node.kind === 'gear' ? specRef(gear?.config) : undefined;
  return (
    <Panel label="Selected node" onClose={onClose}>
      <h2 className="text-lg font-semibold">{node.name}</h2>
      <p className="text-sm text-base-content/70">{node.description}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Row label="Kind" value={node.kind} />
        <Row label="State" value={state ? STATE_LABEL[state] : undefined} />
        <Row label="Gear type" value={node.gearType} />
        <Row label="Category" value={node.category} />
        <Row label="Rack" value={node.kind === 'gear' ? node.rack : undefined} />
        {node.kind === 'rack' && rack ? (
          <>
            <Row label="Version" value={rack.version} />
            <Row label="Last heartbeat" value={when(rack.last_seen)} />
            <Row label="First seen" value={when(rack.first_seen)} />
            <Row label="Registry status" value={rack.status} />
            <Row label="Address" value={rack.ip ? `${rack.ip}${rack.port ? `:${rack.port}` : ''}` : undefined} />
            <Row label="Machine ID" value={rack.machine_id} />
            <Row label="Uptime" value={uptime(rack.stats?.uptime)} />
            <Row label="CPU" value={rack.stats?.cpu_usage ? `${rack.stats.cpu_usage.toFixed(1)} %` : undefined} />
            <Row label="Memory" value={rack.stats?.mem_usage ? `${rack.stats.mem_usage.toFixed(1)} %` : undefined} />
          </>
        ) : null}
      </dl>
      {node.kind === 'rack' && !rack ? <p className="text-sm">The registry does not know this Rack yet.</p> : null}
      {ref ? (
        <Link className="btn btn-sm btn-outline" to={`/spec/${encodeURIComponent(node.gear ?? node.name)}`}>
          Protocol reference: {ref}
        </Link>
      ) : null}
      {node.kind === 'gear' && node.rack ? (
        <GearControl rack={node.rack} gear={node.gear ?? node.name} state={gearStates?.get(node.gear ?? node.name)} canWrite={canWrite} onChanged={onGearsChanged ?? (() => {})} />
      ) : null}
      {node.kind === 'gear' && node.rack && ports && ports.length > 0 ? (
        <TapState rack={node.rack} gear={node.gear ?? node.name} ports={ports.map((r) => r.name)} openTaps={openTaps} canWrite={canWrite} />
      ) : null}
      {node.kind === 'gear' || (node.kind === 'rack' && rack) ? (
        <Metrics stats={telemetry.byName.get(node.kind === 'rack' ? (rack?.name ?? node.name) : node.name)} telemetry={telemetry} kind={node.kind === 'rack' ? 'rack' : 'gear'} />
      ) : null}
      {node.kind === 'gear' && ports ? <Ports rows={ports} nodes={nodes} sockets={sockets} onSelectEdge={onSelectEdge} onSelectPort={onSelectPort} /> : null}
      {node.kind === 'gear' && gear ? <ConfigTree title="Configuration (read only)" value={gear.config} /> : null}
      {node.kind === 'rack' && rack ? <ConfigTree title="Rack configuration (read only)" value={rack.config} /> : null}
      {node.docs ? (
        <a className="link text-sm" href={node.docs} target="_blank" rel="noreferrer">
          Documentation of the gear
        </a>
      ) : null}
      {node.kind === 'rack' && canWrite ? (
        <Link className="link text-sm" to={`/audit?rack=${encodeURIComponent(node.name)}`}>
          Audit records of this Rack
        </Link>
      ) : null}
      {node.kind === 'rack' && rack && canWrite ? <RackActions rack={rack} onDone={onChanged} /> : null}
    </Panel>
  );
}

// A read session does not see the configuration: the Mixer refuses it to a
// reader, for its file paths and addresses.
export function MixerPanel({ node, mixers = [], onClose }: { node: NodeInfo; mixers?: ClusterMixer[]; onClose: () => void }) {
  const canWrite = useCanWrite();
  const config = useMixerConfig(canWrite);
  const holders = mixers.filter((m) => m.holds).length;
  return (
    <Panel label="Selected node" onClose={onClose}>
      <h2 className="text-lg font-semibold">{node.name}</h2>
      <p className="text-sm text-base-content/70">{node.description}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Row label="Kind" value={node.kind} />
        <Row label="Mixers" value={mixers.length > 0 ? String(mixers.length) : undefined} />
      </dl>
      {/* The same state as the Mixer section shows, from the same component. */}
      <MixerSummary level={3} />
      <Link className="link text-sm" to="/mixer" title="Open the Mixer section, beside the canvas">
        Open the Mixer
      </Link>
      {mixers.length > 0 ? (
        <section aria-label="Mixers of the cluster" className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Mixers of the cluster</h3>
          {holders === 0 ? <p className="text-sm text-warning">No Mixer holds the write lease: changes wait until one does.</p> : null}
          <ul className="flex flex-col gap-1 text-sm">
            {mixers.map((m) => (
              <li key={m.entityId} className="flex flex-wrap items-center gap-1" title={mixerTip(m)}>
                <span className={`font-mono ${m.reporting ? '' : 'text-base-content/50'}`}>{m.name}</span>
                {m.holds ? <span className="badge badge-success badge-sm">lease</span> : null}
                {m.answering ? <span className="badge badge-info badge-sm">this Studio</span> : null}
                {m.reporting ? null : <span className="badge badge-ghost badge-sm">not reporting</span>}
              </li>
            ))}
          </ul>
          <p className="text-xs text-base-content/60">
            The Mixer that holds the lease applies every change. Any Mixer answers this Studio; behind a balancer, the next request can reach another one.
          </p>
        </section>
      ) : null}
      {canWrite && config.status === 'loading' ? <span className="loading loading-spinner loading-sm" role="status" aria-label="Loading the configuration" /> : null}
      {canWrite && config.status === 'failed' ? <ErrorBanner message={config.message} /> : null}
      {canWrite && config.status === 'ready' ? <ConfigTree title="Mixer configuration (read only)" value={config.value} /> : null}
    </Panel>
  );
}

// An edge of the diagram: a wire between two gears, or a socket to the outside.
export function EdgePanel({
  rel,
  nodes,
  telemetry,
  onSelect,
  onClose,
}: {
  rel: RelInfo;
  nodes: Map<string, NodeInfo>;
  telemetry: Telemetry;
  onSelect: (nodeId: string) => void;
  onClose: () => void;
}) {
  const entity = rel.kind === 'wire' && rel.fromGear && rel.fromPort && rel.toGear && rel.toPort ? wireEntity(rel.fromGear, rel.fromPort, rel.toGear, rel.toPort) : undefined;
  const socket = rel.kind === 'socket' ? socketOf(rel) : undefined;
  const end = (id: string) => (
    <button type="button" className="link text-left" onClick={() => onSelect(id)}>
      {nodes.get(id)?.name ?? id}
    </button>
  );
  return (
    <Panel label="Selected relationship" onClose={onClose}>
      <h2 className="text-lg font-semibold">
        {rel.kind === 'wire' ? 'Wire' : rel.kind === 'socket' ? `Socket, ${socket?.role}` : 'Relationship'}
      </h2>
      <p className="text-sm text-base-content/70">{socket ? socket.long : rel.description}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Row label="Id" value={rel.id} />
        <Row label="Role" value={socket ? (socket.role === 'server' ? 'Server: the gear listens' : 'Client: the gear connects out') : undefined} />
        <Row label="Address" value={socket?.address} />
        <dt className="text-base-content/60">From</dt>
        <dd>{end(rel.source)}</dd>
        <dt className="text-base-content/60">To</dt>
        <dd>{end(rel.destination)}</dd>
        <Row label="Output port" value={rel.fromPort} />
        <Row label="Input port" value={rel.toPort} />
        <Row label="Protocol" value={rel.protocol} />
        <Row label="Lane" value={rel.lane} />
      </dl>
      {entity ? <Traffic entity={entity} kind="wire" telemetry={telemetry} /> : null}
    </Panel>
  );
}

// One port of a gear: what it is for, and what it is joined to.
export function PortPanel({
  row,
  gear,
  nodes,
  telemetry,
  openTaps,
  onSelectEdge,
  onSelectNode,
  onClose,
}: {
  row: PortRow;
  gear: NodeInfo;
  nodes: Map<string, NodeInfo>;
  telemetry: Telemetry;
  // The taps open now, by Rack, or undefined where they are not read.
  openTaps?: OpenTaps;
  onSelectEdge: (relId: string) => void;
  onSelectNode: (id: string) => void;
  onClose: () => void;
}) {
  const canWrite = useCanWrite();
  const state = row.peers.length > 0 ? `Joined to ${row.peers.length}` : row.declared ? 'Empty: nothing is joined to it' : 'Not declared by the gear, though a wire uses it';
  return (
    <Panel label="Selected port" onClose={onClose}>
      <h2 className="text-lg font-semibold">
        Port <span className="font-mono">{row.name}</span>
      </h2>
      <p className="text-sm text-base-content/70">{row.summary}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <Row label="Direction" value={row.dir} />
        <Row label="Role" value={row.role} />
        <Row label="State" value={state} />
        <dt className="text-base-content/60">Gear</dt>
        <dd>
          <button type="button" className="link text-left" onClick={() => onSelectNode(gear.id)}>
            {gear.name}
          </button>
        </dd>
        <Row label="Gear type" value={gear.gearType} />
        <Row label="Instance of a pattern" value={row.dynamic ? 'yes: named by the scenario' : undefined} />
      </dl>
      {row.peers.length > 0 ? (
        <section>
          <h3 className="text-sm font-semibold">{row.dir === 'input' ? 'Fed by' : 'Feeds'}</h3>
          <ul className="mt-1 flex flex-col gap-1">
            {row.peers.map((p) => (
              <li key={p.relId}>
                <button type="button" className="link text-left text-sm" onClick={() => onSelectEdge(p.relId)}>
                  {nodes.get(p.node)?.name ?? p.node}
                  {p.port ? `.${p.port}` : ''}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {gear.rack ? <TapState rack={gear.rack} gear={gear.gear ?? gear.name} ports={[row.name]} openTaps={openTaps} canWrite={canWrite} /> : null}
      <Traffic entity={portEntity(gear.gear ?? gear.name, row.name)} kind={row.dir} telemetry={telemetry} />
    </Panel>
  );
}

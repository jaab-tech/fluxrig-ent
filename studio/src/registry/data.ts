import { api } from '../api/client';
import type { components } from '../api/schema';
import { answered, type Answer } from '../components/useFetched';
import { gearMetrics, rackMetrics, rateOf, type EntityStats } from '../topology/metrics';

export type Entity = components['schemas']['registry.Entity'];
export type Manifest = components['schemas']['sdk.Manifest'];
export type Wasm = components['schemas']['catalog.WasmMetadata'];

// What the Registry screen reads: the registry of the Mixer, and what it can
// run. A part that cannot be read is named in problems, and the others are
// still shown.
export type RegistryData = {
  active: { name?: string; version?: string; activated_at?: number } | null;
  nodes: Entity[];
  scenario: Entity[];
  gears: Manifest[] | null;
  wasm: Wasm[] | null;
  problems: string[];
};

// readRegistry reads the registry, the gear catalog and, for a write session,
// the Wasm catalog, which the Mixer refuses to a reader.
export async function readRegistry(withWasm: boolean): Promise<Answer<RegistryData>> {
  const [reg, gears, wasm] = await Promise.all([api.GET('/registry'), api.GET('/gears'), withWasm ? api.GET('/wasm/catalog') : Promise.resolve(null)]);
  const problems: string[] = [];
  const r = answered(reg, [501]);
  if ('failed' in r) problems.push(`The registry cannot be read: ${r.failed}`);
  if ('none' in r) problems.push('This Mixer does not list its registry.');
  const listing = 'value' in r ? r.value : null;
  problems.push(...(listing?.problems ?? []));
  const g = answered(gears);
  if ('failed' in g) problems.push(`The gear catalog cannot be read: ${g.failed}`);
  let modules: Wasm[] | null = null;
  if (wasm) {
    const w = answered(wasm);
    if ('value' in w) modules = w.value;
    else if ('failed' in w) problems.push(`The Wasm catalog cannot be read: ${w.failed}`);
  }
  return {
    value: {
      active: listing?.active ?? null,
      nodes: listing?.nodes ?? [],
      scenario: listing?.scenario ?? [],
      gears: 'value' in g ? [...g.value].sort((a, b) => (a.type ?? '').localeCompare(b.type ?? '')) : null,
      wasm: modules,
      problems,
    },
  };
}

// The latest metrics of each entity, by its ID, with the time of the Mixer
// from the Date header of its answer.
export type RegistryStats = { byID: Map<string, EntityStats>; now: number };

export async function readStats(): Promise<Answer<RegistryStats>> {
  const r = await api.GET('/entities/stats');
  if (!r.data) return r.response.status === 503 ? { none: true } : { failed: `The Mixer answered ${r.response.status} to the metrics.` };
  const t = Date.parse(r.response.headers.get('date') ?? '');
  const byID = new Map<string, EntityStats>();
  for (const s of r.data as unknown as EntityStats[]) if (s.entity_id) byID.set(s.entity_id, s);
  return { value: { byID, now: Number.isNaN(t) ? Date.now() : t } };
}

// The groups of the nodes and of the scenario entities, in the order the
// table groups them, each with the test that puts an entity in it.
export const NODE_GROUPS: Array<{ label: string; of: (e: Entity) => boolean }> = [
  { label: 'Mixers', of: (e) => e.type === 'MIXER' },
  { label: 'Racks', of: (e) => e.type === 'RACK' && !e.kind },
  { label: 'Robot runners', of: (e) => e.kind === 'robot-runner' },
  { label: 'Snakes', of: (e) => e.type === 'SNAKE' },
  // A Rack of another kind. A type no group names falls here too, after the
  // scenario groups: see groupOf.
  { label: 'Other nodes', of: (e) => e.type === 'RACK' && !!e.kind && e.kind !== 'robot-runner' },
];

export const SCENARIO_GROUPS: Array<{ label: string; of: (e: Entity) => boolean }> = [
  { label: 'Scenarios', of: (e) => e.type === 'SCENARIO' },
  { label: 'Gears', of: (e) => e.type === 'GEAR' },
  { label: 'Input ports', of: (e) => e.type === 'PORT_INPUT' },
  { label: 'Output ports', of: (e) => e.type === 'PORT_OUTPUT' },
  { label: 'Wires', of: (e) => e.type === 'WIRE' },
];

// The name of a type for a reader.
export const TYPE_LABEL: Record<string, string> = {
  MIXER: 'Mixer',
  RACK: 'Rack',
  SNAKE: 'Snake',
  SCENARIO: 'Scenario',
  GEAR: 'Gear',
  PORT_INPUT: 'Input port',
  PORT_OUTPUT: 'Output port',
  WIRE: 'Wire',
};

export const typeLabel = (e: Entity) => (e.kind === 'robot-runner' ? 'Robot runner' : (TYPE_LABEL[e.type ?? ''] ?? e.type ?? ''));

// matches says whether an entity answers a search: a part of its name, of its
// type, or the start of one of its IDs.
export function matches(e: Entity, text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return true;
  return (
    (e.name ?? '').toLowerCase().includes(t) ||
    typeLabel(e).toLowerCase().includes(t) ||
    String(e.attributes?.gear_type ?? '').toLowerCase().includes(t) ||
    [e.entity_id, e.machine_id].some((id) => (id ?? '').toLowerCase().startsWith(t))
  );
}

// The address of an entity and of a gear type: the Registry page with the row
// selected.
export const entityPath = (e: Entity) => `/registry?id=${encodeURIComponent(e.entity_id ?? '')}`;
export const gearTypePath = (type: string) => `/registry?view=types&id=${encodeURIComponent(type)}`;

// groupOf is the group of an entity, as the type filter names it.
export function groupOf(e: Entity): string {
  return [...NODE_GROUPS, ...SCENARIO_GROUPS].find((g) => g.of(e))?.label ?? 'Other nodes';
}

const NODE_TYPES = new Set(['MIXER', 'RACK', 'SNAKE']);
export const isNode = (e: Entity) => NODE_TYPES.has(e.type ?? '');

// A row of the registry table: an entity, with what the table sorts and
// groups it by, and its traffic over the latest batch of its metrics.
export type EntityRow = {
  entity: Entity;
  name: string;
  type: string;
  group: string;
  // The Rack or the Mixer an entity of the scenario runs on.
  runsOn: string;
  // The gear type of a gear, the version of a node or a scenario.
  detail: string;
  status: string;
  // Online or offline, for a node only.
  presence: string;
  // Messages a second in and out; the mean time to handle one, in ms.
  in?: number;
  out?: number;
  meanMs?: number;
  // When the entity last reported a metric, in ms.
  reported?: number;
};

// entityRows builds the rows of the table. stats are the latest metrics of
// each entity by its ID, and now the time of the Mixer in ms.
export function entityRows(d: RegistryData, stats: Map<string, EntityStats>, now: number): EntityRow[] {
  const hosts = new Map<string, string>();
  for (const n of d.nodes) if (n.machine_id && (n.type === 'RACK' || (n.type === 'MIXER' && !hosts.has(n.machine_id)))) hosts.set(n.machine_id, n.name ?? '');
  return [...d.nodes, ...d.scenario].map((e) => {
    const s = stats.get(e.entity_id ?? '');
    let traffic: Pick<EntityRow, 'in' | 'out' | 'meanMs'> = {};
    if (s) {
      switch (e.type) {
        case 'GEAR': {
          const g = gearMetrics(s, now);
          traffic = { in: g.messagesIn, out: g.messagesOut, meanMs: g.meanMs };
          break;
        }
        case 'RACK': {
          const r = rackMetrics(s, now);
          traffic = { in: r.received, out: r.published, meanMs: r.publishMeanMs };
          break;
        }
        case 'PORT_INPUT':
          traffic = { in: rateOf(s, 'flux.port.messages_in', now) ?? 0 };
          break;
        case 'PORT_OUTPUT':
          traffic = { out: rateOf(s, 'flux.port.messages_out', now) ?? 0 };
          break;
        case 'WIRE':
          traffic = { in: rateOf(s, 'flux.wire.messages_received', now) ?? 0 };
          break;
      }
    }
    let reported: number | undefined;
    for (const m of Object.values(s?.metrics ?? {})) {
      const t = Date.parse(m.timestamp ?? '');
      if (!Number.isNaN(t) && (reported === undefined || t > reported)) reported = t;
    }
    return {
      entity: e,
      name: e.name ?? '',
      type: typeLabel(e),
      group: groupOf(e),
      runsOn: isNode(e) ? '' : (hosts.get(e.machine_id ?? '') ?? ''),
      detail: e.type === 'GEAR' ? String(e.attributes?.gear_type ?? '') : (e.version ?? ''),
      status: e.status ?? '',
      presence: isNode(e) ? (e.online ? 'online' : 'offline') : '',
      ...traffic,
      reported,
    };
  });
}

export { compareBy, groupRows } from '../components/table';

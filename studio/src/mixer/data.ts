import { api } from '../api/client';
import type { components } from '../api/schema';
import { answered, type Answer } from '../components/useFetched';
import type { EntityStats } from '../topology/metrics';
import { rackState, type Rack } from '../topology/state';

export type Health = { status?: string; version?: string; machine_id?: string; entity_id?: string };
export type TopologyStatus = components['schemas']['api.TopologyStatusResponse'];
export type LogStats = components['schemas']['api.LogStats'];
export type StoreStats = components['schemas']['api.StoreStats'];

export type MixerStatus = {
  health: Health;
  topology: TopologyStatus | null;
  racksOnline: number;
  racksTotal: number;
  rackNames: string[];
  racks: Rack[];
  // The time of the Mixer, in ms, from the Date header of its stats.
  now: number;
  // The Mixer's own metrics, found by the entity ID that health gives.
  self: EntityStats | null;
};

// readStatus reads what the Mixer says about itself. Health is the one read
// that must answer: without it the Mixer is not reachable. The others fill in
// what they can.
export async function readStatus(): Promise<Answer<MixerStatus>> {
  const [health, topology, racks, stats] = await Promise.all([
    api.GET('/health'),
    api.GET('/topology/status').catch(() => null),
    api.GET('/racks').catch(() => null),
    api.GET('/entities/stats').catch(() => null),
  ]);
  if (!health.data) return { failed: `The Mixer answered ${health.response.status} to its health check.` };
  const h = health.data as Health;
  const list: Rack[] = racks?.data ?? [];
  const entities = (stats?.data ?? []) as unknown as EntityStats[];
  return {
    value: {
      health: h,
      topology: topology?.data ?? null,
      racksOnline: list.filter((r) => rackState(r) === 'online').length,
      racksTotal: list.length,
      rackNames: list.map((r) => r.name ?? '').filter(Boolean),
      racks: list,
      now: mixerTime(stats?.response),
      self: entities.find((e) => e.entity_id === h.entity_id) ?? null,
    },
  };
}

// mixerTime is the time of the Mixer from the Date header of one of its
// answers, or the time of the browser without one.
function mixerTime(response: Response | undefined): number {
  const t = Date.parse(response?.headers.get('date') ?? '');
  return Number.isNaN(t) ? Date.now() : t;
}

// The counters of the audit trail that the Mixer reports, and which of them are
// failures: a failure is shown in red when it is not zero.
export const RECORD_COUNTERS = [
  { name: 'flux.mixer.record.entries', label: 'Records written', failure: false },
  { name: 'flux.mixer.record.seals', label: 'Seals', failure: false },
  { name: 'flux.mixer.record.rejected_entries', label: 'Records refused', failure: true },
  { name: 'flux.mixer.record.seal_failures', label: 'Seal failures', failure: true },
  { name: 'flux.mixer.record.sink_failures', label: 'Sink failures', failure: true },
  { name: 'flux.mixer.record.sink_mismatches', label: 'Sink mismatches', failure: true },
] as const;

// The most points read for one counter. The Mixer reports every 5 s, so an
// hour is 720 points; at the limit the total is a lower bound and says so.
export const MAX_POINTS = 1000;

export type CounterTotal = { name: string; total: number; partial: boolean };

// readCounters adds up the points that the Mixer reported for each counter in
// the window. The counters are deltas: each point is what happened in its batch.
// One read asks for every counter: with several names the Mixer applies the
// limit to each name, so a busy counter does not crowd out a quiet one.
export async function readCounters(mixer: string, since: string): Promise<Answer<CounterTotal[]>> {
  const r = await api.GET('/telemetry/{type}', {
    params: { path: { type: 'metrics' }, query: { name: RECORD_COUNTERS.map((c) => c.name), entity: [mixer], since, limit: MAX_POINTS } },
  });
  if (r.response.status === 501) return { none: true };
  if (!r.data) {
    const failed = answered(r);
    return 'failed' in failed ? failed : { failed: 'The Mixer gave no points.' };
  }
  const byName = new Map<string, { total: number; points: number }>();
  for (const p of r.data as Array<{ name?: string; value?: number }>) {
    const t = byName.get(p.name ?? '') ?? { total: 0, points: 0 };
    t.total += p.value ?? 0;
    t.points += 1;
    byName.set(p.name ?? '', t);
  }
  return {
    value: RECORD_COUNTERS.map((c) => {
      const t = byName.get(c.name) ?? { total: 0, points: 0 };
      return { name: c.name, total: t.total, partial: t.points >= MAX_POINTS };
    }),
  };
}

export async function readLogStats(query: {
  since?: string;
  until?: string;
  min_level?: string;
  entity?: string[];
  q?: string;
  message_id?: string;
  trace_id?: string;
  attr?: string[];
}): Promise<Answer<LogStats>> {
  return answered(await api.GET('/telemetry/logs/stats', { params: { query } }), [501]);
}

export async function readStoreStats(): Promise<Answer<StoreStats>> {
  return answered(await api.GET('/store/stats'));
}

// The Mixer's lease, when it runs with others: whether it holds the write lease.
export function lease(self: EntityStats | null): boolean | null {
  const held = self?.metrics?.['flux.mixer.lease.held']?.value;
  return held === undefined ? null : held >= 1;
}

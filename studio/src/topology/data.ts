import { useCallback, useEffect, useRef, useState } from 'react';
import { parse } from 'yaml';

import { api, describeError } from '../api/client';
import type { components } from '../api/schema';
import { SCENARIO_ACTIVATED } from '../events';
import type { Architecture } from './diagram';
import { BATCH_SECONDS, gearMetrics, push, type EntityStats, type Point } from './metrics';
import { RACK_POLL_MS, type Rack } from './state';

export type Loaded<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'none' } | { status: 'failed'; message: string };

// useArchitecture reads the CALM architecture of the active scenario. 404
// means that no scenario is active, which is a state and not an error.
export function useArchitecture(): { state: Loaded<Architecture>; reload: () => void } {
  const [state, setState] = useState<Loaded<Architecture>>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void api
      .GET('/topology/calm')
      .then(({ data, response, error }) => {
        if (cancelled) return;
        if (data) setState({ status: 'ready', value: data });
        else if (response.status === 404) setState({ status: 'none' });
        else setState({ status: 'failed', message: describeError(error, 'The Mixer could not draw the topology.') });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'failed', message: 'The Mixer cannot be reached.' });
      });
    return () => {
      cancelled = true;
    };
  }, [tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  // Another part of Studio activated a scenario: draw the one now active.
  useEffect(() => {
    window.addEventListener(SCENARIO_ACTIVATED, reload);
    return () => window.removeEventListener(SCENARIO_ACTIVATED, reload);
  }, [reload]);
  return { state, reload };
}

// useStoredArchitecture reads the CALM architecture of one stored version of
// a scenario, active or not. It is read once: a stored version does not change.
export function useStoredArchitecture(name: string, tag: string | undefined): Loaded<Architecture> {
  const [state, setState] = useState<{ key: string; value: Loaded<Architecture> }>({ key: '', value: { status: 'loading' } });
  const key = tag ? `${name}:${tag}` : '';
  useEffect(() => {
    if (!tag) return;
    let cancelled = false;
    void api
      .GET('/scenarios/{name}/{tag}/calm', { params: { path: { name, tag } } })
      .then(({ data, error }) => {
        if (cancelled) return;
        setState({ key, value: data ? { status: 'ready', value: data } : { status: 'failed', message: describeError(error, 'The Mixer could not draw this version.') } });
      })
      .catch(() => {
        if (!cancelled) setState({ key, value: { status: 'failed', message: 'The Mixer cannot be reached.' } });
      });
    return () => {
      cancelled = true;
    };
  }, [name, tag, key]);
  // Until the answer for this version arrives, there is none: not the last one's.
  return key && state.key === key ? state.value : { status: 'loading' };
}

// useRacks polls the registry every RACK_POLL_MS.
export function useRacks(): { racks: Rack[]; error: string | null; refresh: () => void } {
  const [racks, setRacks] = useState<Rack[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const poll = () =>
      void api
        .GET('/racks')
        .then(({ data, error: err }) => {
          if (cancelled) return;
          if (data) {
            setRacks(data);
            setError(null);
          } else {
            setError(describeError(err, 'The Racks could not be read.'));
          }
        })
        .catch(() => {
          if (!cancelled) setError('The Mixer cannot be reached.');
        });
    poll();
    const timer = window.setInterval(poll, RACK_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { racks, error, refresh };
}

export type Telemetry = {
  // The stats of each entity by its name: a gear, a Rack or the Mixer.
  byName: Map<string, EntityStats>;
  // Every entity as the Mixer reported it, also several under one name.
  all: EntityStats[];
  // The time of the Mixer, in ms, from the Date header of its answer.
  now: number;
  // The rate in and out of each entity over the batches seen since the page opened.
  history: Map<string, { in: Point[]; out: Point[] }>;
  // Set when the Mixer keeps no metrics (503) or cannot be reached.
  unavailable: string | null;
};

const NO_TELEMETRY: Telemetry = { byName: new Map(), all: [], now: 0, history: new Map(), unavailable: null };

// useTelemetry polls the latest batch of metrics of every entity. It does not
// read the history of the Mixer: the points of the charts are the batches seen
// while the page is open.
export function useTelemetry(): Telemetry {
  const [state, setState] = useState<Telemetry>(NO_TELEMETRY);
  const history = useRef(new Map<string, { in: Point[]; out: Point[] }>());
  useEffect(() => {
    let cancelled = false;
    const poll = () =>
      void api
        .GET('/entities/stats')
        .then(({ data, response }) => {
          if (cancelled) return;
          if (!data) {
            setState((s) => ({
              ...s,
              unavailable: response.status === 503 ? 'The Mixer keeps no metrics.' : 'The metrics could not be read.',
            }));
            return;
          }
          const header = Date.parse(response.headers.get('date') ?? '');
          const now = Number.isNaN(header) ? Date.now() : header;
          const all = data as unknown as EntityStats[];
          const byName = new Map<string, EntityStats>();
          for (const s of all) {
            if (!s.entity_name) continue;
            // Two entities with one name (a gear deployed on several Racks):
            // the one that reported last is shown.
            const seen = byName.get(s.entity_name);
            if (seen && Date.parse(seen.last_update ?? '') > Date.parse(s.last_update ?? '')) continue;
            byName.set(s.entity_name, s);
          }
          for (const [name, s] of byName) {
            const g = gearMetrics(s, now);
            // A port counts in or out, and a wire what it delivered: the same
            // two lines as a gear.
            const msgs = (n: string) => (g.idle ? 0 : (s.metrics?.[n]?.value ?? 0) / BATCH_SECONDS);
            const h = history.current.get(name) ?? { in: [], out: [] };
            // A current batch is a point at its own time. An entity that sends
            // nothing is idle, and its zero is a point at the time of the poll.
            const at = g.idle ? now : g.batchAt;
            history.current.set(name, {
              in: push(h.in, at, g.messagesIn + msgs('flux.port.messages_in') + msgs('flux.wire.messages_received')),
              out: push(h.out, at, g.messagesOut + msgs('flux.port.messages_out')),
            });
          }
          setState({ byName, all, now, history: new Map(history.current), unavailable: null });
        })
        .catch(() => {
          if (!cancelled) setState((s) => ({ ...s, unavailable: 'The Mixer cannot be reached.' }));
        });
    poll();
    const timer = window.setInterval(poll, RACK_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return state;
}

// GearConfig is a gear of the active scenario: its type, where it runs, its
// configuration and the ports the scenario names for it.
export type GearConfig = { type?: string; deploy?: string; config: Record<string, unknown>; ports: string[] };

type ScenarioDoc = {
  gears?: Array<{ name?: string; type?: string; deploy?: unknown; config?: Record<string, unknown>; taps?: Record<string, unknown> }>;
  wires?: Array<{ from?: unknown; to?: unknown }>;
};

// gearsOf reads the gears of a scenario. The ports of a gear are those its
// wires use, those its config.ports declares, and those the scenario taps; a
// gear the scenario names no port for has in and out, which every gear has.
export function gearsOf(doc: ScenarioDoc | null | undefined): Map<string, GearConfig> {
  const ports = new Map<string, Set<string>>();
  const add = (gear: string, port: string) => {
    if (!gear || !port) return;
    let set = ports.get(gear);
    if (!set) ports.set(gear, (set = new Set()));
    set.add(port);
  };
  // A wire end is gear.port or rack.gear.port.
  const end = (v: unknown) => {
    if (typeof v !== 'string') return;
    const parts = v.split('.');
    if (parts.length === 2 || parts.length === 3) add(parts[parts.length - 2], parts[parts.length - 1]);
  };
  for (const w of doc?.wires ?? []) {
    end(w.from);
    end(w.to);
  }
  const next = new Map<string, GearConfig>();
  for (const g of doc?.gears ?? []) {
    if (!g.name) continue;
    const declared = (g.config?.ports ?? {}) as { inputs?: unknown; outputs?: unknown };
    for (const list of [declared.inputs, declared.outputs]) if (Array.isArray(list)) for (const p of list) if (typeof p === 'string') add(g.name, p);
    for (const p of Object.keys(g.taps ?? {})) add(g.name, p);
    const named = [...(ports.get(g.name) ?? [])];
    next.set(g.name, {
      type: g.type,
      deploy: typeof g.deploy === 'string' ? g.deploy : undefined,
      config: g.config ?? {},
      ports: (named.length > 0 ? named : ['in', 'out']).sort(),
    });
  }
  return next;
}

// useGearConfigs reads the active scenario and keeps the configuration of each
// gear by name. Credential-like values are hidden where it is shown.
export function useGearConfigs(active: boolean): Map<string, GearConfig> {
  const [gears, setGears] = useState<Map<string, GearConfig>>(new Map());
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api
      .GET('/scenario/active', { parseAs: 'text' })
      .then(({ data }) => {
        if (cancelled || typeof data !== 'string') return;
        setGears(gearsOf(parse(data) as ScenarioDoc));
      })
      .catch(() => {
        // The panel then shows a gear without its configuration.
      });
    return () => {
      cancelled = true;
    };
  }, [active]);
  return gears;
}

// useMixerConfig reads the configuration of the Mixer once, when it is wanted.
// The Mixer answers with the keys of its Go structures; the credentials it
// keeps are not in the answer, and the tree hides what looks like one.
export function useMixerConfig(wanted: boolean): Loaded<Record<string, unknown>> {
  const [state, setState] = useState<Loaded<Record<string, unknown>>>({ status: 'loading' });
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    void api
      .GET('/config')
      .then(({ data, error }) => {
        if (cancelled) return;
        if (data) setState({ status: 'ready', value: data as Record<string, unknown> });
        else setState({ status: 'failed', message: describeError(error, 'The configuration of the Mixer could not be read.') });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'failed', message: 'The Mixer cannot be reached.' });
      });
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return state;
}

export type Manifest = components['schemas']['sdk.Manifest'];

// The catalog of gear types does not change while the Mixer runs, so it is
// asked for once.
let catalog: Map<string, Manifest> | undefined;

// useGearCatalog reads what each gear type declares (its ports, among others).
// It answers undefined while it loads, and when the Mixer does not answer.
export function useGearCatalog(): Map<string, Manifest> | undefined {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (catalog) return;
    let cancelled = false;
    void api
      .GET('/gears')
      .then(({ data }) => {
        if (data) catalog = new Map(data.filter((m) => m.type).map((m) => [m.type as string, m]));
        if (!cancelled) setTick((n) => n + 1);
      })
      .catch(() => {
        // The panel then lists the wires without what the gear declares.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return catalog;
}

// resetGearCatalog forgets the catalog, for the tests of a Mixer that differs.
export function resetGearCatalog(): void {
  catalog = undefined;
}

// What the Mixer keeps of the telemetry of each entity, and how it is read.
//
// The exporter sends counters and histograms as DELTAS: the value of a metric
// is what happened in one batch, not a total since the start. The Mixer keeps
// the latest batch of each metric, with the time it arrived. So:
//
//   rate  = value of the latest batch / seconds of a batch
//   mean  = sum / count, both of the same batch
//
// An entity that did nothing in a batch sends nothing for it. A metric whose
// batch is older than a few batches therefore reads as zero, not as its last
// value: a gear that stopped is idle, and the page must say so.

export type MetricValue = { name?: string; type?: string; value?: number; timestamp?: string };

export type EntityStats = {
  entity_id?: string;
  entity_name?: string;
  entity_type?: string;
  last_update?: string;
  metrics?: Record<string, MetricValue>;
};

// The seconds between two batches of an entity. The Mixer and the Racks start
// with 5 s; a Rack that sets another value shows rates scaled by the ratio.
export const BATCH_SECONDS = 5;

// A batch counts as current for this many seconds of batch time. Two batches
// absorb the jitter between the clocks and the delay of the pipeline.
export const FRESH_BATCHES = 2.5;

export type GearMetrics = {
  // Messages per second over the latest batch, or 0 when no batch is current.
  messagesIn: number;
  messagesOut: number;
  errors: number;
  // Mean time to process a message in the latest batch, in ms; undefined without one.
  meanMs?: number;
  // Seconds since the newest batch of any metric of the entity; undefined when it never reported.
  ageSeconds?: number;
  // True when the entity has not reported for FRESH_BATCHES batches.
  idle: boolean;
  // The time of the newest batch, to tell one batch from the next.
  batchAt?: number;
};

const ms = (iso?: string): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

function current(m: MetricValue | undefined, now: number, batch: number): number | undefined {
  const t = ms(m?.timestamp);
  if (t === undefined || typeof m?.value !== 'number') return undefined;
  return (now - t) / 1000 <= batch * FRESH_BATCHES ? m.value : undefined;
}

// rateOf is the rate a second of one counter over its latest batch, or
// undefined when the entity has no current batch of it.
export function rateOf(stats: EntityStats | undefined, name: string, now: number, batch = BATCH_SECONDS): number | undefined {
  const v = current(stats?.metrics?.[name], now, batch);
  return v === undefined ? undefined : v / batch;
}

// gearMetrics reads the metrics of one gear. now is the time of the Mixer in
// milliseconds, so that a skewed clock of the browser does not make every
// entity look idle.
export function gearMetrics(stats: EntityStats | undefined, now: number, batch = BATCH_SECONDS): GearMetrics {
  const m = stats?.metrics ?? {};
  const rate = (name: string) => (current(m[name], now, batch) ?? 0) / batch;
  const sum = current(m['flux.gear.processing_time_ms.sum'], now, batch);
  const count = current(m['flux.gear.processing_time_ms.count'], now, batch);
  let newest: number | undefined;
  for (const v of Object.values(m)) {
    const t = ms(v.timestamp);
    if (t !== undefined && (newest === undefined || t > newest)) newest = t;
  }
  const age = newest === undefined ? undefined : Math.max(0, (now - newest) / 1000);
  return {
    messagesIn: rate('flux.gear.messages_in'),
    messagesOut: rate('flux.gear.messages_out'),
    errors: rate('flux.gear.errors'),
    meanMs: sum !== undefined && count !== undefined && count > 0 ? sum / count : undefined,
    ageSeconds: age,
    idle: age === undefined || age > batch * FRESH_BATCHES,
    batchAt: newest,
  };
}

// A Rack reports what its bus did. The bytes it publishes are not a line: that
// counter is not sent with every batch, so a rate of it would read as zero
// beside a Rack that is publishing.
export type RackMetrics = {
  published: number;
  received: number;
  publishMeanMs?: number;
  ageSeconds?: number;
  idle: boolean;
  batchAt?: number;
};

export function rackMetrics(stats: EntityStats | undefined, now: number, batch = BATCH_SECONDS): RackMetrics {
  const m = stats?.metrics ?? {};
  const rate = (name: string) => (current(m[name], now, batch) ?? 0) / batch;
  const sum = current(m['flux.nats.publish_latency_ms.sum'], now, batch);
  const count = current(m['flux.nats.publish_latency_ms.count'], now, batch);
  let newest: number | undefined;
  for (const v of Object.values(m)) {
    const t = ms(v.timestamp);
    if (t !== undefined && (newest === undefined || t > newest)) newest = t;
  }
  const age = newest === undefined ? undefined : Math.max(0, (now - newest) / 1000);
  return {
    published: rate('flux.nats.messages_published'),
    received: rate('flux.nats.messages_received'),
    publishMeanMs: sum !== undefined && count !== undefined && count > 0 ? sum / count : undefined,
    ageSeconds: age,
    idle: age === undefined || age > batch * FRESH_BATCHES,
    batchAt: newest,
  };
}

// The names the Mixer gives a port and a wire in its metrics, built from the
// scenario: "gear.port", and "from_gear.port->to_gear.port".
export const portEntity = (gear: string, port: string) => `${gear}.${port}`;
export const wireEntity = (fromGear: string, fromPort: string, toGear: string, toPort: string) =>
  `${portEntity(fromGear, fromPort)}->${portEntity(toGear, toPort)}`;

// What passed through a port or a wire over the latest batch.
export type TrafficMetrics = {
  // Messages per second, or 0 when no batch is current.
  messages: number;
  // Messages per second the target gear did not process; a wire only.
  errors: number;
  ageSeconds?: number;
  idle: boolean;
  batchAt?: number;
};

function traffic(stats: EntityStats | undefined, now: number, batch: number, messages: string, errors?: string): TrafficMetrics {
  const m = stats?.metrics ?? {};
  const rate = (name: string) => (current(m[name], now, batch) ?? 0) / batch;
  let newest: number | undefined;
  for (const v of Object.values(m)) {
    const t = ms(v.timestamp);
    if (t !== undefined && (newest === undefined || t > newest)) newest = t;
  }
  const age = newest === undefined ? undefined : Math.max(0, (now - newest) / 1000);
  return {
    messages: rate(messages),
    errors: errors ? rate(errors) : 0,
    ageSeconds: age,
    idle: age === undefined || age > batch * FRESH_BATCHES,
    batchAt: newest,
  };
}

// portMetrics reads a port: an input counts what arrives, an output what leaves.
export function portMetrics(stats: EntityStats | undefined, dir: 'input' | 'output', now: number, batch = BATCH_SECONDS): TrafficMetrics {
  return traffic(stats, now, batch, dir === 'input' ? 'flux.port.messages_in' : 'flux.port.messages_out');
}

// wireMetrics reads a wire: what it delivered, and what its target gear did not process.
export function wireMetrics(stats: EntityStats | undefined, now: number, batch = BATCH_SECONDS): TrafficMetrics {
  return traffic(stats, now, batch, 'flux.wire.messages_received', 'flux.wire.errors');
}

// How many points of history a chart keeps: ten minutes of 5 s batches.
export const HISTORY_POINTS = 120;

export type Point = { at: number; value: number };

// push adds a point to a history unless it repeats the batch already there, and
// keeps the newest HISTORY_POINTS.
export function push(history: Point[], at: number | undefined, value: number): Point[] {
  if (at === undefined) return history;
  const last = history[history.length - 1];
  if (last && last.at >= at) return history;
  const next = [...history, { at, value }];
  return next.length > HISTORY_POINTS ? next.slice(next.length - HISTORY_POINTS) : next;
}

export function formatRate(perSecond: number): string {
  if (perSecond === 0) return '0';
  if (perSecond >= 100) return perSecond.toFixed(0);
  if (perSecond >= 10) return perSecond.toFixed(1);
  return perSecond.toFixed(2);
}

export function formatMs(v: number | undefined): string | undefined {
  if (v === undefined) return undefined;
  return v < 1 ? `${(v * 1000).toFixed(0)} µs` : `${v.toFixed(v < 10 ? 2 : 1)} ms`;
}

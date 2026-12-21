// The shapes the Studio routes of the Mixer answer (fluxrig-ent, /studio/api/runs).
// They are not in the engine's OpenAPI spec, so they are written here, beside the
// code that reads them, and a test checks a real answer against them.

export type RunState = 'closed' | 'open';
export type Verdict = 'pass' | 'fail' | 'inconclusive' | 'not_evaluated' | '';

export type Run = {
  id: number;
  run_id: string;
  rack: string;
  subject: string;
  state: RunState;
  started_at?: string;
  closed_at?: string;
  test_case?: string;
  scenario_urn?: string;
  scenario_hash?: string;
  verdict?: Verdict;
  status?: string;
  sent: number;
  matched: number;
  sent_tps: number;
  round_trip_p50_ms: number;
  round_trip_p90_ms: number;
  round_trip_p99_ms: number;
};

export type Bucket = { up_to_ms: number; count: number };

export type Criterion = {
  name: string;
  threshold: unknown;
  measured?: unknown;
  result: 'pass' | 'fail' | 'not_measurable';
  note?: string;
};

export type TargetReport = {
  gear: string;
  role: string;
  protocol?: string;
  sent?: number;
  received?: number;
  answered?: number;
  matched?: number;
  unmatched?: number;
  expired?: number;
  in_flight?: number;
  errors?: number;
  dropped?: number;
};

export type RunDetail = Run & {
  duration?: string;
  window_sec: number;
  targets: number;
  received: number;
  answered: number;
  observed: number;
  unmatched: number;
  expired: number;
  in_flight: number;
  duplicates: number;
  dropped: number;
  errors: number;
  codes?: Record<string, number>;
  criteria?: Criterion[];
  missing?: string[];
  round_trip: Bucket[];
  service: Bucket[];
  reports: TargetReport[];
};

export type LiveState = 'running' | 'stalled' | 'stopping' | 'ended';

export type LiveGear = {
  gear: string;
  role: string;
  rack: string;
  final: boolean;
  sent?: number;
  received?: number;
  answered?: number;
  matched?: number;
  errors?: number;
};

export type LiveRun = {
  controller: string;
  run_id: string;
  state: LiveState;
  started_at: number;
  updated_at: number;
  elapsed_sec: number;
  sent: number;
  observed: number;
  matched: number;
  unmatched: number;
  expired: number;
  in_flight: number;
  answered: number;
  errors: number;
  sent_tps: number;
  matched_tps: number;
  p50_ms: number;
  p90_ms: number;
  p99_ms: number;
  latency_source?: string;
  codes?: Record<string, number>;
  gears: LiveGear[];
  history: Array<{ at: number; sent_tps: number }>;
};

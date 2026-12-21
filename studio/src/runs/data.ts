import { useCallback, useEffect, useRef, useState } from 'react';

import { checkSessionAfterStreamError, signalUnauthorized } from '../api/client';
import type { Loaded } from '../topology/data';
import type { LiveRun, Run, RunDetail } from './types';

// getJSON reads one of Studio's own routes with the session. A 401 sends
// the operator back to sign in, as it does for the API; any other refusal comes
// back with the Mixer's words.
async function getJSON<T>(path: string): Promise<{ ok: true; value: T } | { ok: false; status: number; message: string }> {
  try {
    const response = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (response.status === 401) signalUnauthorized();
    if (!response.ok) return { ok: false, status: response.status, message: (await response.text()).trim() || `The Mixer answered ${response.status}.` };
    return { ok: true, value: (await response.json()) as T };
  } catch {
    return { ok: false, status: 0, message: 'The Mixer cannot be reached.' };
  }
}

// What a refusal of the trail means for the screen.
export type TrailProblem = { kind: 'off' } | { kind: 'broken'; message: string } | { kind: 'failed'; message: string };

function problem(status: number, message: string): TrailProblem {
  if (status === 501) return { kind: 'off' };
  if (status === 409) return { kind: 'broken', message };
  return { kind: 'failed', message };
}

export type TrailState<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'problem'; problem: TrailProblem };

// useRuns lists the runs of the audit trail. It reads when it is asked, and not
// on a timer: the Mixer records each read of the trail.
export function useRuns(): { state: TrailState<Run[]>; refresh: () => void } {
  const [state, setState] = useState<{ key: number; value: TrailState<Run[]> } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void getJSON<Run[]>('/studio/api/runs').then((r) => {
      if (cancelled) return;
      setState({ key: tick, value: r.ok ? { status: 'ready', value: r.value } : { status: 'problem', problem: problem(r.status, r.message) } });
    });
    return () => {
      cancelled = true;
    };
  }, [tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { state: state?.key === tick ? state.value : { status: 'loading' }, refresh };
}

export function useRun(id: string): { state: TrailState<RunDetail> | { status: 'missing' } } {
  const [state, setState] = useState<{ id: string; value: TrailState<RunDetail> | { status: 'missing' } } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getJSON<RunDetail>(`/studio/api/runs/${encodeURIComponent(id)}`).then((r) => {
      if (cancelled) return;
      setState({
        id,
        value: r.ok ? { status: 'ready', value: r.value } : r.status === 404 ? { status: 'missing' } : { status: 'problem', problem: problem(r.status, r.message) },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [id]);
  return { state: state?.id === id ? state.value : { status: 'loading' } };
}

export type Live = {
  // connected is whether the stream is open; the runs are those it has told of.
  connected: boolean;
  runs: LiveRun[];
  // dropped is how many events this browser missed, because it fell behind.
  dropped: number;
};

const LIVE_URL = '/studio/api/runs/live';

// useLiveRuns follows the runs that are going on. The browser reconnects by
// itself when the stream breaks, and the Mixer sends a snapshot each time, so
// what was missed is not.
export function useLiveRuns(enabled = true): Live {
  const [connected, setConnected] = useState(false);
  const [runs, setRuns] = useState<LiveRun[]>([]);
  const [dropped, setDropped] = useState(0);
  const source = useRef<EventSource | null>(null);

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const es = new EventSource(LIVE_URL, { withCredentials: true });
    source.current = es;
    es.onopen = () => setConnected(true);
    es.onerror = () => {
      setConnected(false);
      checkSessionAfterStreamError();
    };
    es.addEventListener('snapshot', (e) => {
      setConnected(true);
      setRuns(JSON.parse((e as MessageEvent<string>).data) as LiveRun[]);
    });
    es.addEventListener('run', (e) => {
      const run = JSON.parse((e as MessageEvent<string>).data) as LiveRun;
      setRuns((prev) => [run, ...prev.filter((r) => !(r.controller === run.controller && r.run_id === run.run_id))]);
    });
    es.addEventListener('dropped', (e) => {
      setDropped((n) => n + (JSON.parse((e as MessageEvent<string>).data) as { count: number }).count);
    });
    return () => {
      es.close();
      source.current = null;
    };
  }, [enabled]);

  return { connected, runs, dropped };
}

export type { Loaded };

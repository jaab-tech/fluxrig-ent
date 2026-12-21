import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Loaded } from '../topology/data';

// What one read of the Mixer gave: a value, a state that is not an error (the
// Mixer keeps no such thing), or why the read failed.
export type Answer<T> = { value: T } | { none: true } | { failed: string };

// useFetched reads with fetcher when key changes, when reload is called, and
// every everyMs when it is set. A new key shows loading until its answer
// arrives; a reload or a poll keeps the last answer on the screen meanwhile.
export function useFetched<T>(key: string, fetcher: () => Promise<Answer<T>>, everyMs = 0): { state: Loaded<T>; reload: () => void } {
  const [state, setState] = useState<{ key: string; value: Loaded<T> } | null>(null);
  const [tick, setTick] = useState(0);
  // The read uses the fetcher of the last render, which closes over its filters.
  // A layout effect runs before the effect that reads.
  const latest = useRef(fetcher);
  useLayoutEffect(() => {
    latest.current = fetcher;
  });

  useEffect(() => {
    let cancelled = false;
    const read = () => {
      void latest
        .current()
        .then((a) => {
          if (cancelled) return;
          const value: Loaded<T> =
            'value' in a ? { status: 'ready', value: a.value } : 'none' in a ? { status: 'none' } : { status: 'failed', message: a.failed };
          setState({ key, value });
        })
        .catch(() => {
          if (!cancelled) setState({ key, value: { status: 'failed', message: 'The Mixer cannot be reached.' } });
        });
    };
    read();
    const timer = everyMs > 0 ? window.setInterval(read, everyMs) : undefined;
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, [key, tick, everyMs]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { state: state?.key === key ? state.value : { status: 'loading' }, reload };
}

// answered turns a call of the typed client into an Answer: the statuses in
// none are states to say, not errors.
export function answered<T>(r: { data?: T; error?: unknown; response: Response }, none: number[] = []): Answer<T> {
  if (r.data !== undefined && r.response.ok) return { value: r.data };
  if (none.includes(r.response.status)) return { none: true };
  return { failed: typeof r.error === 'string' && r.error.trim() !== '' ? r.error.trim() : `The Mixer answered ${r.response.status}.` };
}

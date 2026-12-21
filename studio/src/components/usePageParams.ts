import { useCallback } from 'react';
import { useSearchParams } from 'react-router';

// usePageParams keeps the state of a screen in its address, so that its
// filters, its order and the row selected can be shared and come back with
// Back. An empty value removes its key.
export function usePageParams() {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (changes: Record<string, string | null>) => {
      const next = new URLSearchParams(params);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      setParams(next, { replace: true });
    },
    [params, setParams],
  );
  return {
    params,
    set,
    get: (key: string, empty = '') => params.get(key) ?? empty,
    // The order of a table: a column, and whether it goes down. desc is the
    // way the first column goes when none is chosen.
    sort: params.get('sort') ?? '',
    desc: (fallbackDesc = false) => (params.has('sort') ? params.get('desc') === '1' : fallbackDesc),
    onSort: (key: string, current: string, desc: boolean) => set({ sort: key, desc: current === key && !desc ? '1' : null }),
  };
}

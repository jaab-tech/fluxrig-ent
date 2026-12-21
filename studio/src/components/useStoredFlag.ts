import { useCallback, useState } from 'react';

// A yes or no that the operator chose for the layout, kept in this browser. The
// page works without storage: the choice then lasts for the visit.
export function useStoredFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, setValue] = useState<boolean>(() => {
    try {
      const stored = window.localStorage.getItem(key);
      return stored === null ? initial : stored === 'true';
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: boolean) => {
      setValue(v);
      try {
        window.localStorage.setItem(key, String(v));
      } catch {
        // Not kept.
      }
    },
    [key],
  );
  return [value, set];
}

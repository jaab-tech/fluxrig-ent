import { useEffect, useState } from 'react';

// NARROW is the width under which Studio lays itself out for a phone.
export const NARROW = '(max-width: 639px)';

const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(NARROW) : null);

// useNarrow says whether the window is narrower than a small tablet, and
// follows it when the window changes size or the phone turns.
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const q = query();
    if (!q) return;
    const change = () => setNarrow(q.matches);
    q.addEventListener('change', change);
    return () => q.removeEventListener('change', change);
  }, []);
  return narrow;
}

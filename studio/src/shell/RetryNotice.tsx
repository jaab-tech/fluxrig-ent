import { useSyncExternalStore } from 'react';

import { onRetrying, retryingNow } from '../api/client';

// RetryNotice says that Studio is sending requests again because the
// Mixers cannot apply them yet, as during a failover. It is empty otherwise.
export function RetryNotice() {
  const waiting = useSyncExternalStore((cb) => onRetrying(cb), retryingNow);
  if (waiting === 0) return null;
  return (
    <span role="status" aria-label="Requests waiting" className="badge badge-warning gap-1 text-sm">
      <span className="loading loading-spinner loading-xs" aria-hidden />
      The Mixers cannot answer yet. Studio sends {waiting === 1 ? 'the request' : `${waiting} requests`} again.
    </span>
  );
}

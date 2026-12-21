import { useState } from 'react';

import { pageVersion, release, skew, useHealth } from '../health/health';

// VersionNotice asks for a reload when the Mixer that answers runs another
// version than the binary that served this page: after an upgrade, or behind a
// balancer while the Mixers are upgraded one by one. It is empty otherwise.
// A development version names the commit of each part, so the notice gives the
// release and keeps the whole version for the pointer.
export function VersionNotice() {
  const health = useHealth();
  const [page] = useState(() => pageVersion());
  const now = skew(page, health);
  if (!page || !now) return null;
  const text =
    release(page) === release(now)
      ? `This page is from another build of ${release(now)} than the Mixer runs.`
      : `This page is from version ${release(page)}; the Mixer runs ${release(now)}.`;
  return (
    <span
      role="status"
      aria-label="Version changed"
      title={`This page: ${page}\nThe Mixer: ${now}`}
      className="badge badge-info h-auto min-w-0 gap-2 py-1 text-sm"
    >
      <span className="truncate">{text}</span>
      <button type="button" className="btn btn-xs shrink-0" onClick={() => window.location.reload()}>
        Reload
      </button>
    </span>
  );
}

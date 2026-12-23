import { useState } from 'react';

import { pageVersion, partCommit, release, studioVersion, useHealth } from '../health/health';

// BuildVersion names, beside the name of Studio, the release of Studio and the
// release of fluxrig that the Mixer runs: "v0.3.1 · fluxrig v0.19.1". Studio is
// named by its commit when the build did not stamp its release. The pointer
// shows each whole version, with the commits of every part.
export function BuildVersion() {
  const health = useHealth();
  const [page] = useState(() => pageVersion());
  const [studio] = useState(() => studioVersion());
  const core = health?.version || page;
  const entCommit = page ? partCommit(page, 'ent') : null;
  const studioText = studio ?? (entCommit ? `build ${entCommit}` : null);
  if (!core && !studioText) return null;
  const title = [
    `Studio: ${studio ?? 'release not stamped in this build'}${entCommit ? ` (fluxrig-ent ${entCommit})` : ''}`,
    core ? `fluxrig on the Mixer: ${core}` : null,
    page && page !== core ? `This page was served by: ${page}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span className="min-w-0 truncate text-xs text-base-content/60 tabular-nums" title={title} aria-label="Versions">
      {[studioText, core ? `fluxrig ${release(core)}` : null].filter(Boolean).join(' · ')}
    </span>
  );
}

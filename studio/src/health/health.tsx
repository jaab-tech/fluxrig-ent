import { createContext, useContext, useEffect, useState } from 'react';

import { api } from '../api/client';
import { RACK_POLL_MS } from '../topology/state';

// What the Mixer that answers says about itself. lease is absent when the
// Mixer runs alone.
export type Health = {
  status?: string;
  version?: string;
  machine_id?: string;
  entity_id?: string;
  lease?: { held?: boolean; holder?: string; error?: string };
};

// The Mixer names the version of the binary that served this page in a meta
// element. It is the string the Mixer reports in /health.
export const VERSION_META = 'fluxrig-version';

// pageVersion gives the version of the binary that served this page, or null
// when the page does not carry one (a page served by the development server).
export function pageVersion(doc: Document = document): string | null {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${VERSION_META}"]`)?.content || null;
}

// The Mixer names Studio's own release, the version of fluxrig-ent that built
// it, in a second meta element. A build that did not set it carries none.
export const STUDIO_VERSION_META = 'fluxrig-studio-version';

// studioVersion gives Studio's own release, or null when the page carries none.
export function studioVersion(doc: Document = document): string | null {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${STUDIO_VERSION_META}"]`)?.content || null;
}

// partCommit gives the short commit a version names for one part of the build:
// f126f86 for ent in v0.19.1+f14d701…+ent.f126f86…, or null when it names none.
export function partCommit(version: string, part: string): string | null {
  const tag = version
    .split('+')
    .slice(1)
    .find((p) => p.startsWith(`${part}.`));
  return tag ? tag.slice(part.length + 1, part.length + 8) : null;
}

// release is the version without its build metadata: v0.19.0-dev of
// v0.19.0-dev+4e14e24…+ent.f11134e…, which names the commits of each part.
export function release(version: string): string {
  return version.split('+')[0];
}

// skew gives the version the Mixer runs now when it differs from the version of
// this page, and null when they match or one of them is unknown.
export function skew(page: string | null, health: Health | null): string | null {
  const now = health?.version;
  if (!page || !now || now === page) return null;
  return now;
}

const HealthContext = createContext<Health | null>(null);

// HealthProvider reads /health on the poll of the canvas and shares the latest
// answer. A failed read keeps the previous answer: the other screens say when
// the Mixer cannot be reached.
export function HealthProvider({ children }: { children: React.ReactNode }) {
  const [health, setHealth] = useState<Health | null>(null);
  useEffect(() => {
    let cancelled = false;
    const poll = () =>
      void api
        .GET('/health')
        .then(({ data }) => {
          if (!cancelled && data) setHealth(data as Health);
        })
        .catch(() => {});
    poll();
    const timer = window.setInterval(poll, RACK_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);
  return <HealthContext.Provider value={health}>{children}</HealthContext.Provider>;
}

// useHealth gives the latest answer of /health, or null before the first one
// and outside a HealthProvider.
export function useHealth(): Health | null {
  return useContext(HealthContext);
}

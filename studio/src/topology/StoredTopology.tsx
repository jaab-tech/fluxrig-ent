import { useEffect, useMemo, useRef, useState } from 'react';

import { ErrorBanner } from '../components/ErrorBanner';
import { useTheme } from '../theme/ThemeProvider';
import { useGearCatalog, useStoredArchitecture } from './data';
import { ARRANGEMENTS, bestFit, draw, nodeInfo, relationshipInfo, sizeOf } from './diagram';
import { portsOf, type PortRow } from './ports';

// The shape of the space the drawing is fitted to: wider than tall, as the
// document column of the scenario page.
const CANVAS = { width: 16, height: 9 };

// StoredTopology draws one stored version of a scenario, active or not, with
// the layout of the Topology screen. It shows the design only: no Rack state,
// no rates and no taps, because a stored version may run nowhere.
export function StoredTopology({ name, tag, urn }: { name: string; tag: string; urn: string }) {
  const { theme } = useTheme();
  const state = useStoredArchitecture(name, tag);
  const catalog = useGearCatalog();
  const host = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<SVGSVGElement | null>(null);
  const [drawError, setDrawError] = useState<string | null>(null);

  const architecture = state.status === 'ready' ? state.value : null;
  const portsByNode = useMemo(() => {
    const out = new Map<string, PortRow[]>();
    if (!architecture || !catalog) return out;
    const rels = relationshipInfo(architecture);
    for (const n of nodeInfo(architecture).values()) {
      const manifest = n.kind === 'gear' && n.gearType ? catalog.get(n.gearType) : undefined;
      if (manifest) out.set(n.id, portsOf(manifest.ports ?? [], rels.values(), n.id));
    }
    return out;
  }, [architecture, catalog]);

  // Each arrangement is laid out, and the one that shows largest is kept.
  useEffect(() => {
    if (!architecture) return;
    let cancelled = false;
    void Promise.all(ARRANGEMENTS.map((a) => draw(architecture, a, theme === 'dark', portsByNode)))
      .then((svgs) => {
        if (cancelled) return;
        const best = svgs[bestFit(svgs.map(sizeOf), CANVAS)] ?? null;
        best?.setAttribute('width', '100%');
        best?.setAttribute('height', 'auto');
        setDrawn(best);
        setDrawError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setDrawError(e instanceof Error ? e.message : 'The diagram could not be drawn.');
      });
    return () => {
      cancelled = true;
    };
  }, [architecture, theme, portsByNode]);

  useEffect(() => {
    if (host.current && drawn) host.current.replaceChildren(drawn);
  }, [drawn]);

  if (state.status === 'loading') return <span className="loading loading-spinner" role="status" aria-label="Drawing the topology" />;
  if (state.status === 'failed') return <ErrorBanner message={state.message} />;
  if (state.status === 'none') return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-base-content/70">
        The design of {urn}, drawn from the document. It shows no live state: the Racks, the rates and the taps are on the Topology screen, for the active
        scenario only.
      </p>
      {drawError ? <ErrorBanner message={drawError} /> : null}
      <div ref={host} role="img" aria-label={`Topology of ${urn}`} className="overflow-auto rounded-box bg-base-100 p-2 shadow-sm" />
    </div>
  );
}

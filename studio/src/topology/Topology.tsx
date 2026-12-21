import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { Link } from 'react-router';

import { ErrorBanner } from '../components/ErrorBanner';
import { useStoredFlag } from '../components/useStoredFlag';
import { useHealth } from '../health/health';
import { count, liveRate } from '../runs/format';
import { going, livePath, useLive } from '../runs/live';
import { useTheme } from '../theme/ThemeProvider';
import { useOpenTaps } from '../traffic/openTaps';
import { CLUSTER_LINE, clusterLines, clusterOf, drawCluster } from './cluster';
import { useArchitecture, useGearCatalog, useGearConfigs, useRacks, useTelemetry } from './data';
import { ARRANGEMENTS, bestFit, draw, nodeInfo, paint, relationshipInfo, sizeOf, type Direction, type NodeInfo, type Selection } from './diagram';
import { drawFlow, type RunPart } from './flow';
import { CollapsedPanel, EdgePanel, HintPanel, MixerPanel, NodePanel, PortPanel } from './Panels';
import { parsePortKey, portKey, portsOf, type PortRow } from './ports';
import { RACK_POLL_MS, STATE_COLOR, STATE_LABEL, rackState, type RackState } from './state';
import { drawPaused, useGearStates } from './GearControl';
import { drawTaps } from './taps';

const STATES = Object.keys(STATE_LABEL) as RackState[];

// The canvas: the wheel zooms around the pointer, and a drag on the empty
// background moves the drawing. A button zooms by one step.
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
// A wheel notch of a mouse is about 100 and a trackpad sends many small ones;
// the same factor of the distance serves both.
const WHEEL_SENSITIVITY = 0.002;
// The room between the toolbar and the drawing under it.
const TOOLBAR_GAP_PX = 8;

// A press that moves less than this is a click, not a drag.
const DRAG_THRESHOLD_PX = 4;

const clamp = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

// How the drawing is laid out: one direction for everything, or the
// arrangement that fills the canvas best.
type LayoutChoice = Direction | 'FILL';
const LAYOUTS: Array<{ value: LayoutChoice; label: string; title: string }> = [
  { value: 'RIGHT', label: 'Left to right', title: 'Lay every gear and Rack out left to right' },
  { value: 'DOWN', label: 'Top down', title: 'Lay every gear and Rack out top down' },
  { value: 'FILL', label: 'Fill the canvas', title: 'Arrange the Racks and their gears in the way that shows largest in the canvas' },
];

// The shape a canvas is taken to have before it is measured.
const USUAL_CANVAS = { width: 4, height: 3 };

// The room the canvas leaves to a drawing: its size less its padding, which
// keeps room at the top for the toolbar that floats over it.
function roomOf(el: HTMLElement): { width: number; height: number } {
  const style = getComputedStyle(el);
  const pad = (a: string, b: string) => (parseFloat(a) || 8) + (parseFloat(b) || 8);
  return {
    width: el.clientWidth - pad(style.paddingLeft, style.paddingRight),
    height: el.clientHeight - pad(style.paddingTop, style.paddingBottom),
  };
}

// `crowded` says a docked sheet is beside the canvas: the panel collapses for
// it, and can be expanded again.
export function Topology({ crowded = false }: { crowded?: boolean }) {
  const { theme } = useTheme();
  const { state: arch, reload } = useArchitecture();
  const { racks, error: racksError, refresh } = useRacks();
  // The canvas opens with the arrangement that shows the drawing largest.
  const [layout, setLayout] = useState<LayoutChoice>('FILL');
  const [selection, setSelection] = useState<Selection>(null);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  // The scale that Fit gives now, for the zoom level to show.
  const [fitPercent, setFitPercent] = useState<number | null>(null);
  // The drawings laid out: one for a direction, one for each arrangement to
  // fill the canvas with.
  const [drawings, setDrawings] = useState<SVGSVGElement[]>([]);
  const [canvas, setCanvas] = useState<{ width: number; height: number } | null>(null);
  const [drawError, setDrawError] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  // The panel on the right starts collapsed to a strip, so the canvas has the
  // width when Studio opens, and it opens when something is selected. The
  // strip expands it too. A docked sheet collapses it for as long as it stays
  // docked, without changing that state; the operator can still expand it
  // beside the sheet.
  const [panelKept, setPanelKept] = useState(false);
  const [crowdedChoice, setCrowdedChoice] = useState<boolean | null>(null);
  const [wasCrowded, setWasCrowded] = useState(crowded);
  if (crowded !== wasCrowded) {
    setWasCrowded(crowded);
    setCrowdedChoice(null);
  }
  const panelOpen = crowded ? (crowdedChoice ?? false) : panelKept;
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (crowded) setCrowdedChoice(open);
      else setPanelKept(open);
    },
    [crowded, setPanelKept],
  );
  const host = useRef<HTMLDivElement>(null);
  // The toolbar floats over the top of the canvas, and wraps to more rows when
  // the canvas is narrow, beside a docked sheet. The canvas keeps room for it as tall
  // as it is, so the toolbar never covers the drawing.
  const toolbar = useRef<HTMLDivElement>(null);
  const [toolbarRoom, setToolbarRoom] = useState<number | null>(null);
  useEffect(() => {
    const el = toolbar.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      // Below the toolbar: its offset from the top of the canvas, and a gap.
      const room = Math.ceil(el.offsetTop + el.offsetHeight + TOOLBAR_GAP_PX);
      setToolbarRoom((was) => (was === room ? was : room));
    };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const justDragged = useRef(false);

  const architecture = arch.status === 'ready' ? arch.value : null;
  const info = useMemo(() => (architecture ? nodeInfo(architecture) : new Map<string, NodeInfo>()), [architecture]);
  const rels = useMemo(() => (architecture ? relationshipInfo(architecture) : new Map()), [architecture]);
  const byName = useMemo(() => new Map(racks.map((r) => [r.name ?? '', r])), [racks]);
  const gears = useGearConfigs(architecture !== null);
  const telemetry = useTelemetry();
  const catalog = useGearCatalog();
  // The Mixers of a cluster, each a line in the Mixer node. The node grows for
  // them, so the layout runs again only when their number changes.
  const health = useHealth();
  const mixers = useMemo(() => clusterOf(telemetry.all, telemetry.now, health), [telemetry.all, telemetry.now, health]);
  const lines = clusterLines(mixers.length);
  const taller = useMemo(() => {
    const out = new Map<string, number>();
    if (lines > 0) for (const n of info.values()) if (n.kind === 'mixer') out.set(n.id, lines * CLUSTER_LINE);
    return out;
  }, [info, lines]);
  // The rates of the gears are written on the canvas unless the operator hides them.
  const [ratesShown, setRatesShown] = useStoredFlag('fluxrig.studio.rates', true);
  // The runs going on, and the part each gear takes in them.
  const live = useLive();
  const running = useMemo(() => live.runs.filter(going), [live.runs]);
  const parts = useMemo(() => {
    const out = new Map<string, RunPart>();
    for (const r of running) {
      // The gear that drives the run reports as its controller, and may not be among its gears.
      if (!out.has(r.controller)) out.set(r.controller, { run: r.run_id, role: 'controller' });
      for (const g of r.gears) if (!out.has(g.gear)) out.set(g.gear, { run: r.run_id, role: g.role });
    }
    return out;
  }, [running]);
  // The ports of every gear, from what its type declares and from the wires.
  const portsByNode = useMemo(() => {
    const out = new Map<string, PortRow[]>();
    if (!catalog) return out;
    for (const n of info.values()) {
      const manifest = n.kind === 'gear' && n.gearType ? catalog.get(n.gearType) : undefined;
      if (manifest) out.set(n.id, portsOf(manifest.ports ?? [], rels.values(), n.id));
    }
    return out;
  }, [catalog, info, rels]);

  // The layout runs when the architecture, the layout chosen, the theme or the
  // ports the gears declare change; a poll of the Racks only repaints.
  useEffect(() => {
    if (!architecture) return;
    let cancelled = false;
    const arrangements = layout === 'FILL' ? ARRANGEMENTS : [{ direction: layout }];
    void Promise.all(arrangements.map((a) => draw(architecture, a, theme === 'dark', portsByNode, taller)))
      .then((svgs) => {
        if (cancelled) return;
        setDrawings(svgs);
        setDrawError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setDrawError(e instanceof Error ? e.message : 'The diagram could not be drawn.');
      });
    return () => {
      cancelled = true;
    };
  }, [architecture, layout, theme, portsByNode, taller]);

  // To fill the canvas, the drawings follow its size: each is laid out once,
  // and a resize only picks again.
  const choosing = drawings.length > 1;
  useEffect(() => {
    const el = host.current;
    if (!choosing || !el) return;
    const measure = () => {
      const room = roomOf(el);
      if (room.width <= 0 || room.height <= 0) return;
      // In steps of 8 pixels, so a drag does not pick again at each pixel.
      const step = (v: number) => Math.round(v / 8) * 8;
      setCanvas((was) => (was && was.width === step(room.width) && was.height === step(room.height) ? was : { width: step(room.width), height: step(room.height) }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const watcher = new ResizeObserver(measure);
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [choosing, architecture]);
  const drawn = useMemo(
    () => (drawings.length > 1 ? drawings[bestFit(drawings.map(sizeOf), canvas ?? USUAL_CANVAS)] : (drawings[0] ?? null)),
    [drawings, canvas],
  );

  useEffect(() => {
    if (host.current && drawn) host.current.replaceChildren(drawn);
  }, [drawn]);

  // Each node and each port of the drawing is a button a keyboard reaches,
  // named for a screen reader.
  useEffect(() => {
    if (!drawn) return;
    for (const g of Array.from(drawn.querySelectorAll<SVGGElement>('g[data-node-id]'))) {
      const n = info.get(g.getAttribute('data-node-id') ?? '');
      g.setAttribute('tabindex', '0');
      g.setAttribute('role', 'button');
      g.setAttribute('aria-label', n ? `${n.name}, ${n.gearType ?? n.kind}` : (g.getAttribute('data-node-id') ?? ''));
    }
    for (const m of Array.from(drawn.querySelectorAll<SVGElement>('[data-port-id]'))) {
      const key = parsePortKey(m.getAttribute('data-port-id') ?? '');
      if (!key) continue;
      m.setAttribute('tabindex', '0');
      m.setAttribute('role', 'button');
      m.setAttribute('aria-label', `${key.dir === 'input' ? 'Input' : 'Output'} port ${key.name} of ${info.get(key.nodeId)?.name ?? key.nodeId}`);
    }
  }, [drawn, info]);

  // The scale that shows the whole drawing in the canvas. A canvas with no
  // size yet (it is not laid out) falls back to the width of the panel.
  const fitScale = useCallback((): number | null => {
    const el = host.current;
    const box = drawn?.viewBox.baseVal;
    if (!el || !box?.width || !el.clientWidth || !el.clientHeight) return null;
    const room = roomOf(el);
    return clamp(Math.min(room.width / box.width, room.height / box.height));
  }, [drawn]);

  const apply = useCallback(
    (z: number | 'fit') => {
      if (!drawn) return;
      const box = drawn.viewBox.baseVal;
      const scale = z === 'fit' ? fitScale() : z;
      if (scale === null || !box.width) {
        drawn.setAttribute('width', '100%');
        drawn.setAttribute('height', 'auto');
      } else {
        drawn.setAttribute('width', String(Math.round(box.width * scale)));
        drawn.setAttribute('height', String(Math.round(box.height * scale)));
      }
    },
    [drawn, fitScale],
  );

  useEffect(() => {
    apply(zoom);
    if (zoom !== 'fit' || !host.current || typeof ResizeObserver === 'undefined') return;
    // Fit follows the size of the canvas. The observer also reports the size
    // once when it starts, which gives the zoom level its first value.
    const watcher = new ResizeObserver(() => {
      apply('fit');
      const scale = fitScale();
      setFitPercent(scale === null ? null : Math.round(scale * 100));
    });
    watcher.observe(host.current);
    return () => watcher.disconnect();
  }, [zoom, apply, fitScale]);

  // The scale the drawing has now. It is read from the drawing and not from the
  // state, because a wheel sends several events before the page renders again.
  const currentScale = useCallback((): number => {
    const el = host.current;
    const box = drawn?.viewBox.baseVal;
    if (!drawn || !el || !box?.width) return 1;
    const width = drawn.getAttribute('width') ?? '';
    if (width.endsWith('%') || width === '') return fitScale() ?? (el.clientWidth / box.width || 1);
    return Number(width) / box.width || 1;
  }, [drawn, fitScale]);

  // zoomAt scales by a factor and keeps the point under the pointer where it is.
  const zoomAt = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const el = host.current;
      if (!el || !drawn) return;
      const before = currentScale();
      const after = clamp(before * factor);
      if (after === before) return;
      const rect = el.getBoundingClientRect();
      const cx = clientX === undefined ? el.clientWidth / 2 : clientX - rect.left;
      const cy = clientY === undefined ? el.clientHeight / 2 : clientY - rect.top;
      const px = (el.scrollLeft + cx) / before;
      const py = (el.scrollTop + cy) / before;
      setZoom(after);
      apply(after);
      el.scrollLeft = px * after - cx;
      el.scrollTop = py * after - cy;
    },
    [drawn, currentScale, apply],
  );

  // A listener of the page's own, because React registers wheel handlers as
  // passive and a passive handler cannot stop the page from scrolling.
  useEffect(() => {
    const el = host.current;
    if (!el || !drawn) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(Math.exp(-e.deltaY * WHEEL_SENSITIVITY), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [drawn, zoomAt]);

  useEffect(() => {
    if (drawn) paint(drawn, info, byName, selection);
  }, [drawn, info, byName, selection]);

  useEffect(() => {
    if (drawn) drawFlow(drawn, info, telemetry, parts, ratesShown, rels);
  }, [drawn, info, telemetry, parts, ratesShown, rels]);

  useEffect(() => {
    if (drawn) drawCluster(drawn, info, mixers);
  }, [drawn, info, mixers]);

  // The ports whose messages can be watched now: a tap is open on them.
  const tapRacks = useMemo(() => [...new Set([...info.values()].map((n) => (n.kind === 'gear' ? n.rack : undefined)).filter((r): r is string => !!r))], [info]);
  const openTaps = useOpenTaps(tapRacks);
  useEffect(() => {
    if (drawn) drawTaps(drawn, info, openTaps);
  }, [drawn, info, openTaps]);
  // Whether each gear runs or is paused, on every Rack of the drawing.
  const gearStates = useGearStates(tapRacks);
  useEffect(() => {
    if (drawn) drawPaused(drawn, info, gearStates.gears);
  }, [drawn, info, gearStates.gears]);

  function onMouseDown(e: ReactMouseEvent) {
    const el = host.current;
    if (!el || e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
  }

  function onMouseMove(e: ReactMouseEvent) {
    const d = drag.current;
    const el = host.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    d.moved = true;
    setPanning(true);
    el.scrollLeft = d.left - dx;
    el.scrollTop = d.top - dy;
  }

  function endDrag() {
    if (drag.current?.moved) justDragged.current = true;
    drag.current = null;
    setPanning(false);
  }

  function pick(e: ReactMouseEvent) {
    // The click that ends a drag is not a selection.
    if (justDragged.current) {
      justDragged.current = false;
      return;
    }
    selectFrom(e.target as Element);
  }

  // Enter or Space on a node or a port of the drawing selects it, as a click
  // does.
  function pickByKey(e: ReactKeyboardEvent) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (!(e.target as Element).closest('[data-port-id], [data-edge-id], [data-node-id]')) return;
    e.preventDefault();
    selectFrom(e.target as Element);
  }

  function selectFrom(target: Element) {
    const el = target.closest('[data-port-id], [data-edge-id], [data-node-id]');
    if (!el) return setSelection(null);
    const port = el.getAttribute('data-port-id');
    const edge = el.getAttribute('data-edge-id');
    setSelection(port ? { kind: 'port', id: port } : edge ? { kind: 'edge', id: edge } : { kind: 'node', id: el.getAttribute('data-node-id') ?? '' });
    setPanelOpen(true);
  }

  const node = selection?.kind === 'node' ? info.get(selection.id) : undefined;
  const rel = selection?.kind === 'edge' ? rels.get(selection.id) : undefined;
  const ports = node?.kind === 'gear' ? portsByNode.get(node.id) : undefined;
  const sockets = useMemo(() => (node ? [...rels.values()].filter((r) => r.kind === 'socket' && r.gear === node.gear) : []), [node, rels]);
  const portSel = selection?.kind === 'port' ? parsePortKey(selection.id) : null;
  const portRow = portSel ? portsByNode.get(portSel.nodeId)?.find((r) => r.dir === portSel.dir && r.name === portSel.name) : undefined;
  const selectPort = (nodeId: string, row: PortRow) => {
    setSelection({ kind: 'port', id: portKey(nodeId, row.dir, row.name) });
    setPanelOpen(true);
  };
  const counts = useMemo(() => {
    const c: Record<RackState, number> = { online: 0, offline: 0, pending: 0, suspended: 0 };
    for (const r of racks) c[rackState(r)] += 1;
    return c;
  }, [racks]);
  const percent = zoom === 'fit' ? fitPercent : Math.round(zoom * 100);

  const hint = 'Select a node, a port or a relationship to see its details. Scroll to zoom, drag to move.';

  return (
    <section aria-label="Topology" className="absolute inset-0 flex">
      <div className="relative min-w-0 flex-1">
        {architecture ? (
          <div
            ref={host}
            role="group"
            aria-label={`Topology of ${architecture.name ?? 'the active scenario'}`}
            className={`absolute inset-0 overflow-auto bg-base-100 p-2 pt-14 ${panning ? 'cursor-grabbing' : 'cursor-grab'}`}
            style={toolbarRoom === null ? undefined : { paddingTop: toolbarRoom }}
            onClick={pick}
            onKeyDown={pickByKey}
            onMouseDown={onMouseDown}
            onMouseMove={onMouseMove}
            onMouseUp={endDrag}
            onMouseLeave={endDrag}
          />
        ) : null}

        <div ref={toolbar} className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start gap-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-box bg-base-100/95 px-3 py-1.5 shadow">
            <h1 className="text-sm font-semibold">Topology</h1>
            {architecture?.name ? <span className="font-mono text-xs text-base-content/60">{architecture.name}</span> : null}
            <div className="join" role="group" aria-label="Layout">
              {LAYOUTS.map((l) => (
                <button
                  key={l.value}
                  type="button"
                  className={`btn btn-xs join-item ${layout === l.value ? 'btn-active' : ''}`}
                  aria-pressed={layout === l.value}
                  title={l.title}
                  onClick={() => setLayout(l.value)}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs" title="Write in each gear the messages a second it received and emitted, over its latest batch">
              <input type="checkbox" className="toggle toggle-xs" checked={ratesShown} onChange={(e) => setRatesShown(e.target.checked)} />
              Message rates
            </label>
            <details className="dropdown">
              <summary className="btn btn-ghost btn-xs" title="What the colours, the marks and the lines of the drawing mean">
                Legend
              </summary>
              <div className="dropdown-content z-20 mt-1 flex w-72 flex-col gap-2 rounded-box bg-base-100 p-3 text-sm shadow-lg">
                <ul aria-label="Legend" className="flex flex-col gap-1">
                  {STATES.map((s) => (
                    <li key={s} className="flex items-center gap-1">
                      <span aria-hidden className="inline-block h-3 w-3 rounded-sm border-2" style={{ borderColor: STATE_COLOR[s] }} />
                      {STATE_LABEL[s]} ({counts[s]})
                    </li>
                  ))}
                </ul>
                <ul aria-label="Port legend" className="flex flex-col gap-1">
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-full border-2" style={{ borderColor: '#1d4ed8', background: '#3b82f6' }} />
                    <span aria-hidden className="inline-block h-3 w-3 rounded-full border-2" style={{ borderColor: '#7e22ce', background: '#a855f7' }} />
                    Port joined
                  </li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-full border-2 border-dashed bg-white" style={{ borderColor: '#1d4ed8' }} />
                    <span aria-hidden className="inline-block h-3 w-3 rounded-full border-2 border-dashed bg-white" style={{ borderColor: '#7e22ce' }} />
                    Port empty
                  </li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-full border-2" style={{ borderColor: '#b91c1c', background: '#fde047' }} />
                    Not declared
                  </li>
                  <li className="text-base-content/60">Blue in, violet out</li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-sm border-2" style={{ borderColor: '#0f766e', background: '#14b8a6' }} />
                    Socket, server: the gear listens
                  </li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-sm border-2 bg-white" style={{ borderColor: '#0f766e' }} />
                    Socket, client: the gear connects out
                  </li>
                  <li className="text-base-content/60">A socket is a connection outside fluxrig, not a port</li>
                </ul>
                <ul aria-label="Traffic legend" className="flex flex-col gap-1">
                  <li>
                    <span className="font-mono text-xs font-semibold">12 in · 12 out /s</span>: messages a second through a gear, over its latest batch. Errors
                    are in red.
                  </li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-3 w-3 rounded-sm border-2 border-sky-500 shadow-[0_0_5px_#0ea5e9]" />
                    The gear takes part in a run going on
                  </li>
                  <li className="flex items-center gap-1">
                    <span aria-hidden className="inline-block h-1 w-5 rounded bg-base-content/70" />
                    <span aria-hidden className="inline-block h-0.5 w-5 rounded bg-red-600" />A wider wire carries more messages; red, some were not processed
                  </li>
                </ul>
                <span className="text-xs text-base-content/60">Racks and rates refresh every {RACK_POLL_MS / 1000} s</span>
              </div>
            </details>
          </div>

          {architecture ? (
            <div className="pointer-events-auto ml-auto flex items-center gap-2" role="group" aria-label="Zoom">
              <div className="join bg-base-100 shadow">
                <button type="button" className="btn btn-sm join-item" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt(1 / ZOOM_STEP)}>
                  -
                </button>
                <button
                  type="button"
                  className={`btn btn-sm join-item ${zoom === 'fit' ? 'btn-active' : ''}`}
                  title="Scale the drawing so all of it shows in the canvas, and keep it so when the canvas changes size"
                  onClick={() => setZoom('fit')}
                >
                  Fit
                </button>
                <button type="button" className="btn btn-sm join-item" title="Show the drawing at its own size" onClick={() => setZoom(1)}>
                  100%
                </button>
                <button type="button" className="btn btn-sm join-item" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt(ZOOM_STEP)}>
                  +
                </button>
              </div>
              <span
                className="rounded bg-base-100/80 px-1.5 py-0.5 text-xs tabular-nums text-base-content/80"
                aria-label="Zoom level"
                title={zoom === 'fit' ? 'The scale that fits the drawing in the canvas now. Scroll on the canvas to zoom.' : 'The scale of the drawing now. Scroll on the canvas to zoom.'}
              >
                {percent === null ? 'Fit' : `${percent}%`}
              </span>
            </div>
          ) : null}

          <div className="pointer-events-auto flex w-full max-w-xl flex-col gap-2">
            {racksError ? <ErrorBanner message={`${racksError} The colours may be out of date.`} /> : null}
            {arch.status === 'failed' ? (
              <div className="flex items-center gap-3">
                <ErrorBanner message={arch.message} />
                <button type="button" className="btn btn-sm" title="Read the active scenario again" onClick={reload}>
                  Try again
                </button>
              </div>
            ) : null}
            {drawError ? <ErrorBanner message={drawError} /> : null}
          </div>
        </div>

        {/* The runs going on, each a link to its sheet, in a corner of the canvas. */}
        {running.length > 0 ? (
          <ul aria-label="Runs going on" className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-wrap gap-2">
            {running.map((r) => (
              <li key={`${r.controller}/${r.run_id}`}>
                <Link
                  to={livePath(r)}
                  className="flex items-center gap-2 rounded-box bg-base-100/95 px-3 py-1.5 text-xs shadow hover:bg-base-200"
                  title="Open the run"
                >
                  <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${r.state === 'running' ? 'bg-sky-500' : 'bg-warning'}`} />
                  <span className="font-mono font-semibold">{r.run_id}</span>
                  <span className="tabular-nums text-base-content/70">
                    {r.state === 'running' ? `${count(r.sent)} sent · ${liveRate(r.sent_tps, r.sent)}` : r.state === 'stalled' ? 'stalled' : 'stopping'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}

        {arch.status === 'none' ? (
          <p className="absolute inset-0 grid place-items-center text-base-content/70">No scenario is active. Activate one to see its topology.</p>
        ) : null}
        {arch.status === 'loading' ? (
          <span className="loading loading-spinner absolute left-1/2 top-1/2" role="status" aria-label="Loading the topology" />
        ) : null}
      </div>

      {architecture && !panelOpen ? <CollapsedPanel onExpand={() => setPanelOpen(true)} /> : null}
      {architecture && panelOpen ? (
        node ? (
          node.kind === 'mixer' ? (
            <MixerPanel node={node} mixers={mixers} onClose={() => setPanelOpen(false)} />
          ) : (
            <NodePanel
              node={node}
              rack={node.rack ? byName.get(node.rack) : node.kind === 'rack' ? byName.get(node.name) : undefined}
              gear={node.gear ? gears.get(node.gear) : undefined}
              ports={ports}
              sockets={sockets}
              nodes={info}
              telemetry={telemetry}
              openTaps={openTaps}
              gearStates={node.rack ? gearStates.gears.get(node.rack) : undefined}
              onGearsChanged={gearStates.reload}
              onSelectEdge={(id) => setSelection({ kind: 'edge', id })}
              onSelectPort={(row) => selectPort(node.id, row)}
              onChanged={refresh}
              onClose={() => setPanelOpen(false)}
            />
          )
        ) : portSel && portRow && info.get(portSel.nodeId) ? (
          <PortPanel
            row={portRow}
            gear={info.get(portSel.nodeId)!}
            nodes={info}
            telemetry={telemetry}
            openTaps={openTaps}
            onSelectEdge={(id) => setSelection({ kind: 'edge', id })}
            onSelectNode={(id) => setSelection({ kind: 'node', id })}
            onClose={() => setPanelOpen(false)}
          />
        ) : rel ? (
          <EdgePanel rel={rel} nodes={info} telemetry={telemetry} onSelect={(id) => setSelection({ kind: 'node', id })} onClose={() => setPanelOpen(false)} />
        ) : (
          <HintPanel hint={hint} onClose={() => setPanelOpen(false)} />
        )
      ) : null}
    </section>
  );
}

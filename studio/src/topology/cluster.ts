// The Mixers of a cluster, on the canvas and in the panel of the Mixer.
//
// The architecture has one Mixer node: the scenario does not say how many
// Mixers run it. The Mixers are found in the metrics instead. When Mixers run
// together they share a write lease, and each one reports
// flux.mixer.lease.held, 1 while it holds the lease and 0 otherwise, in every
// batch. A Mixer that runs alone has no lease and reports no such metric, so
// the canvas shows no cluster for it.
//
// Each Mixer takes a new entity ID when it starts, and the Mixer that answers
// keeps the metrics of every entity it saw. A Mixer that restarted is
// therefore seen twice under one name: the newer entity is the one shown. A
// Mixer that stopped stays, marked as not reporting.
import type { Health } from '../health/health';
import type { NodeInfo } from './diagram';
import { BATCH_SECONDS, FRESH_BATCHES, type EntityStats } from './metrics';

export const LEASE_METRIC = 'flux.mixer.lease.held';

export type ClusterMixer = {
  name: string;
  entityId: string;
  // It holds the write lease, by its latest batch.
  holds: boolean;
  // It reported within the last few batches.
  reporting: boolean;
  // It is the Mixer that answered the latest health check of this Studio.
  answering: boolean;
};

const time = (iso?: string): number => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? 0 : t;
};

// clusterOf finds the Mixers in the metrics of every entity. now is the time of
// the Mixer in milliseconds. health, when known, names the Mixer that answers
// and says whether it holds the lease now, which is fresher than its batch.
export function clusterOf(stats: EntityStats[], now: number, health: Health | null = null): ClusterMixer[] {
  const byName = new Map<string, EntityStats>();
  for (const s of stats) {
    const held = s.metrics?.[LEASE_METRIC];
    if (!s.entity_name || !s.entity_id || typeof held?.value !== 'number') continue;
    const seen = byName.get(s.entity_name);
    if (seen && time(seen.last_update) >= time(s.last_update)) continue;
    byName.set(s.entity_name, s);
  }
  const out: ClusterMixer[] = [];
  for (const [name, s] of byName) {
    const held = s.metrics?.[LEASE_METRIC];
    const at = time(held?.timestamp ?? s.last_update);
    const reporting = at > 0 && (now - at) / 1000 <= BATCH_SECONDS * FRESH_BATCHES;
    const answering = s.entity_id === health?.entity_id;
    const fromHealth = answering ? health?.lease?.held : undefined;
    const holds = typeof fromHealth === 'boolean' ? fromHealth : reporting && (held?.value ?? 0) >= 1;
    out.push({ name, entityId: s.entity_id ?? '', holds, reporting, answering });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The marks of a Mixer, in the words the canvas and the panel use.
export function marks(m: ClusterMixer): string[] {
  const out: string[] = [];
  if (m.holds) out.push('lease');
  if (m.answering) out.push('this Studio');
  if (!m.reporting) out.push('not reporting');
  return out;
}

// mixerTip says in a sentence what the marks of a Mixer mean.
export function mixerTip(m: ClusterMixer): string {
  const parts = [`Mixer ${m.name}`];
  parts.push(m.holds ? 'holds the write lease: it applies every change' : 'does not hold the write lease');
  if (m.answering) parts.push('answered the latest health check of this Studio');
  if (!m.reporting) parts.push('has not reported for the last few batches');
  return `${parts.join(', ')}.`;
}

// The height of one line of a Mixer in the Mixer node, and the most lines the
// node holds. Past it, the last line says how many more Mixers there are.
export const CLUSTER_LINE = 13;
export const CLUSTER_MAX_LINES = 5;

// clusterLines gives the number of lines the Mixer node needs for n Mixers.
export function clusterLines(n: number): number {
  return Math.min(n, CLUSTER_MAX_LINES);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

// drawCluster writes one line for each Mixer inside the Mixer node, above its
// bottom edge. The layout made the node tall enough for clusterLines lines. It
// moves nothing: a poll writes again over the same drawing.
export function drawCluster(svg: SVGSVGElement, info: Map<string, NodeInfo>, mixers: ClusterMixer[]): void {
  svg.querySelectorAll('.calm-cluster').forEach((el) => el.remove());
  const lines = clusterLines(mixers.length);
  if (lines === 0) return;
  const shown = mixers.length > lines ? mixers.slice(0, lines - 1) : mixers;
  const rest = mixers.length - shown.length;
  for (const g of Array.from(svg.querySelectorAll<SVGGElement>('g.calm-node[data-node-id]'))) {
    if (info.get(g.getAttribute('data-node-id') ?? '')?.kind !== 'mixer') continue;
    const rect = g.querySelector(':scope > rect');
    if (!rect) continue;
    const x = Number(rect.getAttribute('x') ?? 0);
    const bottom = Number(rect.getAttribute('y') ?? 0) + Number(rect.getAttribute('height') ?? 0) - 8;
    const fill = g.querySelector(':scope > text')?.getAttribute('fill') ?? 'currentColor';
    const write = (i: number, content: string, cls: string, tip: string) => {
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', `calm-cluster${cls ? ` ${cls}` : ''}`);
      text.setAttribute('x', String(x + 8));
      text.setAttribute('y', String(bottom - (lines - 1 - i) * CLUSTER_LINE));
      text.setAttribute('fill', fill);
      text.textContent = content;
      const title = document.createElementNS(SVG_NS, 'title');
      title.textContent = tip;
      text.prepend(title);
      g.append(text);
    };
    shown.forEach((m, i) => {
      const mk = marks(m);
      const cls = !m.reporting ? 'calm-cluster-quiet' : m.holds ? 'calm-cluster-lease' : '';
      write(i, mk.length ? `${m.name} · ${mk.join(' · ')}` : m.name, cls, mixerTip(m));
    });
    if (rest > 0) write(lines - 1, `${rest} more Mixers`, 'calm-cluster-quiet', 'Select the Mixer to see every Mixer of the cluster.');
  }
}

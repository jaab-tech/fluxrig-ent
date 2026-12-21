// What passes through each gear, written on the canvas while it happens.
//
// Under the name of a gear that has traffic, the rates of its latest batch:
// messages in, out and errors a second. A gear that takes part in a run going
// on is marked, and says when it reports nothing, so a run can be followed on
// the drawing without opening a panel. The text sits inside the gear, above its
// bottom edge: the ports and the sockets are on the outline, and the space
// between two gears belongs to the wires.
import type { Telemetry } from './data';
import type { NodeInfo, RelInfo } from './diagram';
import { BATCH_SECONDS, formatRate, gearMetrics, wireEntity, wireMetrics, type GearMetrics } from './metrics';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Where a gear takes part in a run going on: the run and the role of the gear in it.
export type RunPart = { run: string; role: string };

// flowText is the line written in a gear: rates a second, errors only when there are some.
export function flowText(m: GearMetrics): string {
  const parts = [`${formatRate(m.messagesIn)} in`, `${formatRate(m.messagesOut)} out`];
  if (m.errors > 0) parts.push(`${formatRate(m.errors)} err`);
  return `${parts.join(' · ')} /s`;
}

const QUIET = 'no traffic';

// drawFlow writes the rates in the gears and marks the gears of a run. It
// moves nothing: a poll of the metrics writes again over the same drawing.
// With shown false, only the marks of the runs stay.
export function drawFlow(
  svg: SVGSVGElement,
  info: Map<string, NodeInfo>,
  telemetry: Telemetry,
  runs: Map<string, RunPart>,
  shown: boolean,
  rels: Map<string, RelInfo> = new Map(),
): void {
  svg.querySelectorAll('.calm-flow').forEach((el) => el.remove());
  drawWires(svg, rels, telemetry, shown);
  // A node nested in several containers is drawn once in each.
  for (const g of Array.from(svg.querySelectorAll<SVGGElement>('g.calm-node[data-node-id]'))) {
    const node = info.get(g.getAttribute('data-node-id') ?? '');
    const name = node?.kind === 'gear' ? (node.gear ?? node.name) : undefined;
    const part = name ? runs.get(name) : undefined;
    g.classList.toggle('calm-run', part !== undefined);
    const rect = g.querySelector(':scope > rect');
    if (!name || !rect || !shown) continue;
    const stats = telemetry.byName.get(name);
    const m = gearMetrics(stats, telemetry.now);
    // An idle gear says nothing, unless a run expects traffic from it.
    if (m.idle && !part) continue;
    const x = Number(rect.getAttribute('x') ?? 0);
    const y = Number(rect.getAttribute('y') ?? 0);
    const height = Number(rect.getAttribute('height') ?? 0);
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('class', `calm-flow${m.idle ? ' calm-flow-quiet' : m.errors > 0 ? ' calm-flow-errors' : ''}`);
    text.setAttribute('x', String(x + 8));
    text.setAttribute('y', String(y + height - 8));
    // The colour of the gear's own name, which the layout chose for its fill.
    text.setAttribute('fill', g.querySelector(':scope > text')?.getAttribute('fill') ?? 'currentColor');
    text.textContent = m.idle ? QUIET : flowText(m);
    const title = document.createElementNS(SVG_NS, 'title');
    const what = m.idle
      ? `${name} reported nothing for the last few batches.`
      : `${name}, messages a second over its latest batch of ${BATCH_SECONDS} s: ${flowText(m)}.`;
    title.textContent = part ? `${what} It is ${part.role} in run ${part.run}.` : what;
    text.prepend(title);
    g.append(text);
  }
}

// The width of a wire that carries traffic grows with the order of magnitude of
// its rate: 1 a second is a little wider than idle, 1000 a second is the widest.
const WIRE_IDLE_WIDTH = 1.5;
const WIRE_MAX_WIDTH = 6;
export function wireWidth(perSecond: number): number {
  if (perSecond <= 0) return WIRE_IDLE_WIDTH;
  return Math.min(WIRE_MAX_WIDTH, WIRE_IDLE_WIDTH + 1.5 * Math.log10(1 + perSecond));
}

// drawWires draws each wire by what it delivered over the latest batch, and in
// red when its target gear did not process some of it. An idle wire, or every
// wire when the rates are hidden, keeps the width the layout gave it.
function drawWires(svg: SVGSVGElement, rels: Map<string, RelInfo>, telemetry: Telemetry, shown: boolean): void {
  for (const line of Array.from(svg.querySelectorAll<SVGPolylineElement>('polyline.calm-edge[data-edge-id]'))) {
    const rel = rels.get(line.getAttribute('data-edge-id') ?? '');
    if (rel?.kind !== 'wire' || !rel.fromGear || !rel.fromPort || !rel.toGear || !rel.toPort) continue;
    if (!line.hasAttribute('data-base-width')) line.setAttribute('data-base-width', line.getAttribute('stroke-width') ?? String(WIRE_IDLE_WIDTH));
    const entity = wireEntity(rel.fromGear, rel.fromPort, rel.toGear, rel.toPort);
    const m = wireMetrics(telemetry.byName.get(entity), telemetry.now);
    const busy = shown && !m.idle && m.messages > 0;
    line.setAttribute('stroke-width', busy ? wireWidth(m.messages).toFixed(2) : (line.getAttribute('data-base-width') ?? String(WIRE_IDLE_WIDTH)));
    line.classList.toggle('calm-edge-busy', busy);
    line.classList.toggle('calm-edge-errors', busy && m.errors > 0);
    if (!busy) continue;
    const title = document.createElementNS(SVG_NS, 'title');
    title.setAttribute('class', 'calm-flow');
    title.textContent = `${entity}: ${formatRate(m.messages)} messages a second delivered${m.errors > 0 ? `, ${formatRate(m.errors)} not processed` : ''}, over its latest batch.`;
    line.append(title);
  }
}

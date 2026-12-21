// The ports whose messages can be watched now are marked on the canvas: a tap
// is open on them. Their counts are always drawn; their messages only while a
// tap lives, so the marks tell which ports the traffic view can show.
import { hourMinute } from '../components/time';
import { fromScenario, live, pointOf, type OpenTap, type OpenTaps } from '../traffic/openTaps';
import type { NodeInfo } from './diagram';
import { parsePortKey } from './ports';

const SVG_NS = 'http://www.w3.org/2000/svg';
const BADGE = { width: 30, height: 14, inset: 6 };
// The ring around the dot of a tapped port.
const RING_RADIUS = 8;

// keepText writes a keep in ms as hours and minutes: 1h, 1h30m, 45m.
export function keepText(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const min = Math.round(ms / 60_000);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h > 0 ? `${h}h` : ''}${m > 0 || h === 0 ? `${m}m` : ''}`;
}

// tapTitle says what the tap of a port does: whether its messages arrive live,
// and how long the Mixer keeps its records.
export function tapTitle(tap: OpenTap): string {
  const name = pointOf(tap.gear, tap.port);
  const parts: string[] = [];
  if (live(tap)) {
    const until = hourMinute(tap.expires!);
    parts.push(`A tap is open on ${name} until ${until}: the traffic view shows its messages, ${tap.clear ? 'with clear values' : 'masked'}.`);
    if ((tap.viewers ?? 0) > 1) parts.push(`${tap.viewers} viewers hold it open. It closes when the last one stops renewing it.`);
    else if (tap.viewers === 1) parts.push('One viewer holds it open. It closes when that viewer stops renewing it.');
  }
  if (fromScenario(tap)) {
    const what = tap.scenarioClear ? 'with clear values' : 'masked';
    parts.push(
      live(tap)
        ? `The scenario also stores its records for ${keepText(tap.scenarioKeepMs!)}, ${what}. A viewer cannot shorten or close that.`
        : `The scenario stores the records of ${name} for ${keepText(tap.scenarioKeepMs!)}, ${what}. No viewer has a tap open, so no message arrives live.`,
    );
  }
  if ((tap.keepMs ?? 0) > 0 && (tap.keepMs ?? 0) > (tap.scenarioKeepMs ?? 0)) parts.push(`A viewer asked the Mixer to keep its records for ${keepText(tap.keepMs!)}.`);
  return parts.join(' ') || `A tap is open on ${name}.`;
}

// tapBadge is the short mark of a tap: TAP when its messages arrive live, REC
// when only the scenario stores them.
export function tapBadge(tap: OpenTap): string {
  return live(tap) ? 'TAP' : 'REC';
}

// gearBadge is the mark of a gear with tapped ports: TAP when the messages of
// one of them arrive live, REC when the scenario only stores them.
export function gearBadge(taps: OpenTap[]): string {
  return taps.some(live) ? 'TAP' : 'REC';
}

// drawTaps marks each gear with a tapped port with a small badge in its top
// right corner, TAP or REC as gearBadge says, and rings the dot of each tapped
// port. It moves nothing, and draws again over the same drawing.
export function drawTaps(svg: SVGSVGElement, info: Map<string, NodeInfo>, taps: OpenTaps): void {
  svg.querySelectorAll('.calm-tap').forEach((el) => el.remove());
  // A node nested in several containers is drawn once in each.
  for (const g of Array.from(svg.querySelectorAll<SVGGElement>('g.calm-node[data-node-id]'))) {
    const node = info.get(g.getAttribute('data-node-id') ?? '');
    if (node?.kind !== 'gear') continue;
    const gear = node.gear ?? node.name;
    const onRack = node.rack ? taps.get(node.rack) : undefined;
    const tapped = [...(onRack?.values() ?? [])].filter((t) => t.gear === gear).sort((a, b) => a.port.localeCompare(b.port));
    g.classList.toggle('calm-tapped', tapped.length > 0);
    const rect = g.querySelector(':scope > rect');
    if (tapped.length === 0 || !rect) continue;
    const x = Number(rect.getAttribute('x') ?? 0) + Number(rect.getAttribute('width') ?? 0) - BADGE.width - BADGE.inset;
    const y = Number(rect.getAttribute('y') ?? 0) + BADGE.inset;
    const badge = document.createElementNS(SVG_NS, 'g');
    badge.setAttribute('class', 'calm-tap');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = tapped.map(tapTitle).join('\n');
    const pill = document.createElementNS(SVG_NS, 'rect');
    for (const [k, v] of Object.entries({ x, y, width: BADGE.width, height: BADGE.height, rx: BADGE.height / 2, fill: '#1f2937', stroke: '#f9fafb', 'stroke-width': 1 }))
      pill.setAttribute(k, String(v));
    const text = document.createElementNS(SVG_NS, 'text');
    for (const [k, v] of Object.entries({ x: x + BADGE.width / 2, y: y + BADGE.height / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 8, 'font-weight': 700, fill: '#f9fafb' }))
      text.setAttribute(k, String(v));
    text.textContent = gearBadge(tapped);
    badge.append(title, pill, text);
    g.append(badge);
  }
  for (const mark of Array.from(svg.querySelectorAll<SVGGElement>('.calm-port[data-port-id]'))) {
    const key = parsePortKey(mark.getAttribute('data-port-id') ?? '');
    const node = key ? info.get(key.nodeId) : undefined;
    if (!key || node?.kind !== 'gear' || !node.rack) continue;
    const tap = taps.get(node.rack)?.get(pointOf(node.gear ?? node.name, key.name));
    mark.classList.toggle('calm-port-tapped', tap !== undefined);
    const dot = mark.querySelector('.calm-port-dot');
    if (!tap || !dot) continue;
    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('class', `calm-tap calm-tap-ring${live(tap) ? '' : ' calm-tap-ring-rec'}`);
    for (const a of ['cx', 'cy']) ring.setAttribute(a, dot.getAttribute(a) ?? '0');
    ring.setAttribute('r', String(RING_RADIUS));
    mark.append(ring);
  }
}

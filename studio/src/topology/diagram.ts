import type { components } from '../api/schema';
import { layOut, type PlacedPort, type PlacedSocket } from './layout';
import { socketOf } from './socket';
import { portKey, type PortRow } from './ports';
import { rackState, STATE_COLOR, STATE_LABEL, type Rack, type RackState } from './state';

export type Architecture = components['schemas']['calm.Architecture'];

const SVG_NS = 'http://www.w3.org/2000/svg';

// What a node says about itself, in metadata.fluxrig of the CALM document.
export type NodeInfo = {
  id: string;
  kind: string;
  name: string;
  nodeType: string;
  description: string;
  rack?: string;
  gear?: string;
  gearType?: string;
  category?: string;
  docs?: string;
};

export function nodeInfo(arch: Architecture): Map<string, NodeInfo> {
  const out = new Map<string, NodeInfo>();
  for (const n of arch.nodes ?? []) {
    const id = n['unique-id'];
    if (!id) continue;
    const f = (n.metadata?.fluxrig ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    out.set(id, {
      id,
      kind: str(f.kind) ?? '',
      name: n.name ?? id,
      nodeType: n['node-type'] ?? '',
      description: n.description ?? '',
      rack: str(f.rack),
      gear: str(f.gear),
      gearType: str(f.gear_type),
      category: str(f.category),
      docs: str(f.docs),
    });
  }
  return out;
}

// What a relationship says about itself. A wire between two gears and a socket
// to the outside are both `connects`; the rest is in metadata.fluxrig.
export type RelInfo = {
  id: string;
  kind: string;
  description: string;
  protocol?: string;
  source: string;
  destination: string;
  fromPort?: string;
  toPort?: string;
  // The gears at the two ends of a wire, by name.
  fromGear?: string;
  toGear?: string;
  lane?: string;
  gear?: string;
};

// The protocol of a relationship. CALM 1.4 has it on an interface of a node, and
// the relationship names that interface: the socket of an I/O gear, or the bus
// of the Mixer. A document written for CALM 1.3 has it on the relationship.
function protocols(arch: Architecture): (r: NonNullable<Architecture['relationships']>[number]) => string | undefined {
  const byInterface = new Map<string, string>();
  for (const n of arch.nodes ?? []) {
    for (const i of n.interfaces ?? []) {
      if (n['unique-id'] && i['unique-id'] && i.protocol) byInterface.set(`${n['unique-id']}\u0000${i['unique-id']}`, i.protocol);
    }
  }
  return (r) => {
    const old = (r as { protocol?: unknown }).protocol;
    if (typeof old === 'string') return old;
    const c = r['relationship-type']?.connects;
    for (const end of [c?.destination, c?.source]) {
      for (const id of end?.interfaces ?? []) {
        const p = byInterface.get(`${end?.node}\u0000${id}`);
        if (p) return p;
      }
    }
    return undefined;
  };
}

export function relationshipInfo(arch: Architecture): Map<string, RelInfo> {
  const out = new Map<string, RelInfo>();
  const protocolOf = protocols(arch);
  for (const r of arch.relationships ?? []) {
    const id = r['unique-id'];
    const c = r['relationship-type']?.connects;
    if (!id || !c?.source?.node || !c.destination?.node) continue;
    const f = (r.metadata?.fluxrig ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    out.set(id, {
      id,
      kind: str(f.kind) ?? 'connects',
      description: r.description ?? '',
      protocol: protocolOf(r),
      source: c.source.node,
      destination: c.destination.node,
      fromPort: str(f.from_port),
      toPort: str(f.to_port),
      fromGear: str(f.from),
      toGear: str(f.to),
      lane: str(f.lane),
      gear: str(f.gear),
    });
  }
  return out;
}


// The ports of each gear are drawn as markers on its outline, where the layout
// put them: an input on the side the wires enter, an output on the side they
// leave, each wire ending on its own. A port that is joined to a wire is filled;
// one that nothing is joined to is hollow; one the wires use and the gear does
// not declare says so by its colour.
const PORT_MARK_R = 4.5;
const PORT_HIT_R = 8;

export function drawPorts(svg: SVGSVGElement, direction: Direction, ports: Map<string, PortRow[]>, placed: PlacedPort[]): void {
  svg.querySelectorAll('.calm-ports').forEach((g) => g.remove());
  const layers = new Map<string, SVGGElement>();
  for (const at of placed) {
    const row = ports.get(at.nodeId)?.find((r) => r.dir === at.dir && r.name === at.name);
    if (!row) continue;
    let layer = layers.get(at.nodeId);
    if (!layer) {
      layer = document.createElementNS(SVG_NS, 'g');
      layer.setAttribute('class', 'calm-ports');
      layer.setAttribute('data-ports-of', at.nodeId);
      layers.set(at.nodeId, layer);
    }
    const { x: cx, y: cy, dir } = at;
    const state = !row.declared ? 'undeclared' : row.peers.length > 0 ? 'joined' : 'empty';
    const mark = document.createElementNS(SVG_NS, 'g');
    mark.setAttribute('class', `calm-port calm-port-${dir} calm-port-${state}`);
    mark.setAttribute('data-port-id', portKey(at.nodeId, dir, row.name));
    mark.setAttribute('data-rels', row.peers.map((p) => p.relId).join(' '));
    const hit = document.createElementNS(SVG_NS, 'circle');
    hit.setAttribute('cx', String(cx));
    hit.setAttribute('cy', String(cy));
    hit.setAttribute('r', String(PORT_HIT_R));
    hit.setAttribute('class', 'calm-port-hit');
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', String(cx));
    dot.setAttribute('cy', String(cy));
    dot.setAttribute('r', String(PORT_MARK_R));
    dot.setAttribute('class', 'calm-port-dot');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = `${row.name} (${dir}): ${state === 'undeclared' ? 'not declared by the gear' : state === 'joined' ? `joined to ${row.peers.length}` : 'empty'}`;
    mark.append(title, hit, dot);
    layer.append(mark);

    // The name, shown only while the pointer is on the port (index.css); the
    // panel names every port of a gear that is selected.
    const label = document.createElementNS(SVG_NS, 'text');
    label.setAttribute('class', 'calm-port-label');
    label.textContent = row.name;
    if (direction === 'RIGHT') {
      // Outside the gear, so a name never covers the gear's own.
      label.setAttribute('x', String(dir === 'input' ? cx - 8 : cx + 8));
      label.setAttribute('y', String(cy + 3));
      label.setAttribute('text-anchor', dir === 'input' ? 'end' : 'start');
    } else {
      label.setAttribute('x', String(cx));
      label.setAttribute('y', String(dir === 'input' ? cy - 9 : cy + 15));
      label.setAttribute('text-anchor', 'middle');
    }
    layer.append(label);
  }
  for (const layer of layers.values()) svg.append(layer);
}

// A socket is marked where it meets its gear: a square, not a dot, filled when
// the gear is the server (it listens, the outside connects) and hollow when it
// is the client (it connects out), with its role and port beside it. A click on
// it selects the socket.
const SOCKET_MARK = 9;

export { socketOf, type SocketRole } from './socket';

export function drawSockets(svg: SVGSVGElement, direction: Direction, placed: PlacedSocket[], rels: Map<string, RelInfo>): void {
  svg.querySelectorAll('.calm-ios').forEach((g) => g.remove());
  if (placed.length === 0) return;
  const layer = document.createElementNS(SVG_NS, 'g');
  layer.setAttribute('class', 'calm-ios');
  for (const at of placed) {
    const rel = rels.get(at.relId);
    if (!rel) continue;
    const { role, short, long } = socketOf(rel);
    const mark = document.createElementNS(SVG_NS, 'g');
    mark.setAttribute('class', `calm-io calm-io-${role}`);
    mark.setAttribute('data-edge-id', rel.id);
    mark.setAttribute('data-io-of', at.nodeId);
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = long;
    const hit = document.createElementNS(SVG_NS, 'circle');
    hit.setAttribute('cx', String(at.x));
    hit.setAttribute('cy', String(at.y));
    hit.setAttribute('r', '9');
    hit.setAttribute('class', 'calm-port-hit');
    const square = document.createElementNS(SVG_NS, 'rect');
    square.setAttribute('x', String(at.x - SOCKET_MARK / 2));
    square.setAttribute('y', String(at.y - SOCKET_MARK / 2));
    square.setAttribute('width', String(SOCKET_MARK));
    square.setAttribute('height', String(SOCKET_MARK));
    square.setAttribute('rx', '1.5');
    square.setAttribute('class', 'calm-io-mark');
    const label = document.createElementNS(SVG_NS, 'text');
    label.setAttribute('class', 'calm-io-label');
    label.textContent = short;
    // Beside the square, clear of the gear's name: inside the gear under the
    // top edge, or outside it where the layout kept room for the label.
    if (at.label) {
      label.setAttribute('x', String(at.label.x + at.label.width));
      label.setAttribute('y', String(at.label.y + at.label.height - 2));
      label.setAttribute('text-anchor', 'end');
    } else if (direction === 'RIGHT') {
      label.setAttribute('x', String(at.x + 8));
      label.setAttribute('y', String(at.y + 12));
    } else {
      label.setAttribute('x', String(at.x - 8));
      label.setAttribute('y', String(at.y - 7));
      label.setAttribute('text-anchor', 'end');
    }
    mark.append(title, hit, square, label);
    layer.append(mark);
  }
  svg.append(layer);
}

// The state a node takes: a Rack its own, a gear that of the Rack it runs in.
export function stateOfNode(info: NodeInfo, racks: Map<string, Rack>): RackState | undefined {
  if (info.kind !== 'rack' && info.kind !== 'gear') return undefined;
  const rack = info.rack ? racks.get(info.rack) : undefined;
  return rack ? rackState(rack) : undefined;
}

export type Direction = 'RIGHT' | 'DOWN';

// How a drawing runs: its gears one way, and its containers, with the nodes
// outside them, the same way unless `across` says another.
export type Arrangement = { direction: Direction; across?: Direction };

// The arrangements the canvas can be filled with: each direction alone, and
// the containers across the gears either way. The first is kept on a tie.
export const ARRANGEMENTS: Arrangement[] = [
  { direction: 'RIGHT' },
  { direction: 'DOWN' },
  { direction: 'RIGHT', across: 'DOWN' },
  { direction: 'DOWN', across: 'RIGHT' },
];

// The size of a drawing, from its viewBox.
export function sizeOf(svg: SVGSVGElement): { width: number; height: number } {
  const [, , width, height] = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  return { width: width || 0, height: height || 0 };
}

// bestFit gives the index of the drawing that shows largest in a canvas of the
// given size: the one whose scale to fit, the smaller of the two ratios, is
// the greatest. The first wins a tie.
export function bestFit(sizes: Array<{ width: number; height: number }>, canvas: { width: number; height: number }): number {
  let best = 0;
  let bestScale = -1;
  sizes.forEach((s, i) => {
    if (!s.width || !s.height) return;
    const scale = Math.min(canvas.width / s.width, canvas.height / s.height);
    if (scale > bestScale + 1e-9) {
      best = i;
      bestScale = scale;
    }
  });
  return best;
}

// draw lays the architecture out, with the ports of each gear, and returns the
// SVG, made safe for a page that allows no inline style. The drawing writes
// style attributes, and a browser that enforces the Content Security Policy
// refuses them as soon as they are parsed, and a document made by DOMParser
// counts: it takes the policy of the page. So the clean-up happens in the
// text, before the parse: any <style> element is dropped (the rules are in
// index.css), and each style attribute is renamed data-style and applied
// through the CSS object model, which the policy does not cover.
export async function draw(
  arch: Architecture,
  arrangement: Direction | Arrangement,
  dark: boolean,
  ports: Map<string, PortRow[]> = new Map(),
  taller: Map<string, number> = new Map(),
): Promise<SVGSVGElement> {
  const { direction, across } = typeof arrangement === 'string' ? { direction: arrangement, across: undefined } : arrangement;
  const laid = await layOut(arch, { direction, across, dark, ports, rels: relationshipInfo(arch), taller });
  const raw = laid.svg;
  const text = raw.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/(\s)style="/g, `$1${STYLE_HOLDER}="`);
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') {
    throw new Error('the layout returned an SVG that does not parse');
  }
  doc.querySelectorAll('script, foreignObject').forEach((el) => el.remove());
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.toLowerCase().startsWith('on')) el.removeAttribute(attr.name);
    }
  }
  const svg = document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
  for (const el of [svg, ...Array.from(svg.querySelectorAll(`[${STYLE_HOLDER}]`))]) {
    const css = el.getAttribute(STYLE_HOLDER) ?? '';
    el.removeAttribute(STYLE_HOLDER);
    for (const decl of css.split(';')) {
      const at = decl.indexOf(':');
      if (at > 0) (el as SVGElement).style.setProperty(decl.slice(0, at).trim(), decl.slice(at + 1).trim());
    }
  }
  drawPorts(svg, direction, ports, laid.ports);
  drawSockets(svg, direction, laid.sockets, relationshipInfo(arch));
  svg.setAttribute('class', 'calm-diagram');
  return svg;
}

const STYLE_HOLDER = 'data-style';

// paint colours each Rack and gear by the state of its Rack, marks the
// selected node, and names the state in a tooltip. It does not move anything:
// a poll of the Racks repaints without a new layout.
export type Selection = { kind: 'node' | 'edge' | 'port'; id: string } | null;

export function paint(
  svg: SVGSVGElement,
  info: Map<string, NodeInfo>,
  racks: Map<string, Rack>,
  selected: Selection,
): void {
  // The wires of the selected port are marked.
  const related = new Set(
    selected?.kind === 'port' ? (svg.querySelector(`.calm-port[data-port-id="${CSS.escape(selected.id)}"]`)?.getAttribute('data-rels') ?? '').split(' ') : [],
  );
  for (const line of Array.from(svg.querySelectorAll('.calm-edge'))) {
    const id = line.getAttribute('data-edge-id') ?? '';
    line.classList.toggle('calm-edge-selected', selected?.kind === 'edge' && id === selected.id);
    line.classList.toggle('calm-edge-related', related.has(id));
  }
  for (const mark of Array.from(svg.querySelectorAll('.calm-io'))) {
    mark.classList.toggle('calm-io-selected', selected?.kind === 'edge' && mark.getAttribute('data-edge-id') === selected.id);
  }
  for (const mark of Array.from(svg.querySelectorAll('.calm-port'))) {
    mark.classList.toggle('calm-port-selected', selected?.kind === 'port' && mark.getAttribute('data-port-id') === selected.id);
  }
  for (const g of Array.from(svg.querySelectorAll<SVGGElement>('g[data-node-id]'))) {
    const id = g.getAttribute('data-node-id') ?? '';
    const node = info.get(id);
    g.classList.toggle('calm-selected', selected?.kind === 'node' && id === selected.id);
    g.querySelector(':scope > title')?.remove();
    const rect = g.querySelector(':scope > rect');
    if (!node || !rect) continue;
    const state = stateOfNode(node, racks);
    if (!state) continue;
    rect.setAttribute('stroke', STATE_COLOR[state]);
    rect.setAttribute('stroke-width', node.kind === 'rack' ? '3' : '2.5');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = `${node.name}: ${STATE_LABEL[state]}`;
    g.prepend(title);
  }
}

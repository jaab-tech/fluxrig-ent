// The layout of the topology, with the ports of each gear.
//
// calm-diagram lays a CALM architecture out with ELK, and knows no ports: a wire
// ends anywhere on the side of a gear. Studio needs a wire to end on the
// port it is joined to, so it builds the ELK graph itself: each gear has its
// ports in the order its type declares them, inputs on the side the wires enter
// and outputs on the side they leave, and each wire runs from its output port to
// its input port. It reuses what calm-diagram reads from the CALM document (the
// containers and the edges of each relationship) and how it draws a node and a
// container, unedited.
//
// A socket is not a port: it is how a gear meets the world outside fluxrig, a
// TCP connection it listens on or dials. It gets an IO port of its own, on the
// side across the flow (the top when the layout runs right, the left when it
// runs down), so it never reads as a wire that missed its port.
//
// The containers can run another way than the gears: a Rack below the other,
// each with its gears left to right, fills a wide canvas better than one long
// row. ELK routes the edges across the containers only when it lays the whole
// graph out at once, in one direction. So when the two directions differ, each
// container is laid out apart, and an edge that crosses the side of a
// container is cut there, on a port of the container, into pieces that ELK
// routes each in its own container. The pieces are joined again for drawing.
import '@finos/calm-diagram';
import ELKImport from 'elkjs/lib/elk.bundled.js';

import { planContainment, isNestedContainment, type ContainmentPlan } from '../../third_party/finos-calm/calm-diagram/src/render/containment';
import { renderEdgeMarkers } from '../../third_party/finos-calm/calm-diagram/src/render/edgeRenderer';
import { renderContainerSvg, renderNodeSvg } from '../../third_party/finos-calm/calm-diagram/src/render/nodeRenderer';
import { expandEdgesToInstances, freeId, relationshipToEdges } from '../../third_party/finos-calm/calm-diagram/src/render/relationshipEdges';
import type { CalmArchitecture } from '../../third_party/finos-calm/calm-diagram/src/types';
import type { Architecture, Direction, RelInfo } from './diagram';
import { portKey, type PortRow } from './ports';
import { socketOf } from './socket';

type Elk = { layout: (graph: unknown) => Promise<unknown> };
// elk.bundled.js is CommonJS, so its default export can come nested.
const ELK = ((ELKImport as unknown as { default?: new () => Elk }).default ?? ELKImport) as unknown as new () => Elk;

const NODE_WIDTH = 180;
const NODE_HEIGHT = 70;
// The room each port takes along the side of a gear.
const PORT_STEP = 16;
const PADDING = 40;
// The size ELK reserves for the label of a socket, in the font Studio draws
// it in (8px, semibold): a width per character, and the height of a line.
const SOCKET_LABEL_CHAR = 5.2;
const SOCKET_LABEL_HEIGHT = 10;
// Past this many extra drawings of nodes nested in several containers, each is
// nested in its first container only.
const MAX_COPIES = 1000;

// A port as laid out: on the outline of its gear, in the coordinates of the drawing.
export type PlacedPort = { nodeId: string; dir: 'input' | 'output'; name: string; x: number; y: number };

// A box in the coordinates of the drawing.
export type Box = { x: number; y: number; width: number; height: number };

// The gear end of a socket, laid out like a port. label is where ELK put its
// label, when the layout reserved room for it outside the gear.
export type PlacedSocket = { nodeId: string; relId: string; x: number; y: number; label?: Box };

// The drawing, with its size, and the ports and sockets placed on it.
export type Layout = { svg: string; width: number; height: number; ports: PlacedPort[]; sockets: PlacedSocket[] };

type ElkLabel = { text: string; x?: number; y?: number; width?: number; height?: number };
type ElkPort = { id: string; x?: number; y?: number; width?: number; height?: number; labels?: ElkLabel[]; layoutOptions?: Record<string, string> };
type ElkNode = {
  id: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  labels?: ElkLabel[];
  layoutOptions?: Record<string, string>;
  ports?: ElkPort[];
  children?: ElkNode[];
};
type ElkPoint = { x: number; y: number };
type ElkSection = { startPoint?: ElkPoint; endPoint?: ElkPoint; bendPoints?: ElkPoint[] };
type ElkEdge = { id: string; sources: string[]; targets: string[]; sections?: ElkSection[] };
type ElkGraph = ElkNode & { edges?: ElkEdge[] };

// The widths of a wire and of a socket. An arrowhead keeps the size it has on a
// line of this width: the canvas draws a wire wider by its load, and an arrow
// that grew with it would cover the port it points at.
const WIRE_WIDTH = 1.5;
const SOCKET_WIDTH = 2;

// fixedMarkers sizes the arrow markers in the units of the drawing instead of
// the width of the line that uses them, at the size they have on a line of the
// given width. The marker content keeps its own 10 by 10 box.
function fixedMarkers(defs: string, width: number): string {
  const size = 10 * width;
  return defs.replace(/markerWidth="10" markerHeight="10"/g, `markerUnits="userSpaceOnUse" viewBox="0 0 10 10" markerWidth="${size}" markerHeight="${size}"`);
}

// The sides of a gear: inputs where the wires come in, outputs where they leave.
const SIDES: Record<Direction, { input: string; output: string; io: string }> = {
  RIGHT: { input: 'WEST', output: 'EAST', io: 'NORTH' },
  DOWN: { input: 'NORTH', output: 'SOUTH', io: 'WEST' },
};

// The colour of a socket, in each theme.
export const SOCKET_COLOR = { light: '#0d9488', dark: '#2dd4bf' };

// ELK numbers fixed ports clockwise round the node, so on the west and south
// sides the first index is at the bottom or the right. The index is reversed
// there, so the ports read in the order of the manifest, down or across.
function portIndex(side: string, i: number, count: number): number {
  return side === 'WEST' || side === 'SOUTH' ? count - 1 - i : i;
}

// The id of the port where an edge crosses the side of a container, going out
// of it or into it. The pieces of a cut edge are numbered from its source.
const crossing = (container: string, way: 'out' | 'in', edge: string) => `${container}|cross|${way}|${edge}`;

// The side of a container where an edge crosses it, when the containers run
// `across`: out on the side they run towards, in on the side they come from.
// Left free, ELK puts the port on any side, and the edge goes round the
// container to reach it.
const CROSS_SIDES: Record<Direction, { out: string; in: string }> = {
  RIGHT: { out: 'EAST', in: 'WEST' },
  DOWN: { out: 'SOUTH', in: 'NORTH' },
};
const piece = (edge: string, i: number) => `${edge}|piece|${i}`;

// joined makes one section of the pieces of a cut edge, in order: each piece
// starts where the one before it ends, on the port between them.
function joined(pieces: ElkSection[]): ElkSection {
  const bends: ElkPoint[] = [];
  pieces.forEach((p, i) => {
    bends.push(...(p.bendPoints ?? []));
    if (i < pieces.length - 1 && p.endPoint) bends.push(p.endPoint);
  });
  return { startPoint: pieces[0]?.startPoint, bendPoints: bends, endPoint: pieces[pieces.length - 1]?.endPoint };
}

// The id of the IO port of a socket on a drawing of its gear.
const socketPort = (node: string, relId: string) => `${node}|io|${relId}`;

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// How many extra drawings there are when each node is drawn in every container
// that claims it.
function copies(plan: ContainmentPlan): number {
  const memo = new Map<string, number>();
  const count = (id: string): number => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const parents = plan.parentsOf.get(id) ?? [];
    const n = parents.length === 0 ? 1 : parents.reduce((sum, p) => sum + count(p), 0);
    memo.set(id, n);
    return n;
  };
  let extra = 0;
  for (const id of plan.parentsOf.keys()) extra += count(id) - 1;
  return extra;
}

// layOut places the nodes, the ports and the wires of an architecture and draws
// them as SVG text. `ports` lists the ports of each gear, by its CALM id;
// `rels` tells which relationships are wires and the ports they join.
export async function layOut(
  architecture: Architecture,
  options: {
    direction: Direction;
    // The way the containers and the nodes outside them run, when it is not
    // the way of the gears.
    across?: Direction;
    dark: boolean;
    ports: Map<string, PortRow[]>;
    rels: Map<string, RelInfo>;
    taller?: Map<string, number>;
  },
): Promise<Layout> {
  const { direction, dark, ports, rels } = options;
  const across = options.across ?? direction;
  const apart = across !== direction;
  // The height a node without ports needs beyond the usual one, by its CALM id:
  // the Mixer node holds a line for each Mixer of a cluster.
  const taller = options.taller ?? new Map<string, number>();
  const arch = architecture as unknown as CalmArchitecture;
  const nodes = arch.nodes ?? [];
  const relationships = arch.relationships ?? [];
  if (nodes.length === 0) {
    const fill = dark ? '#ccc' : '#999';
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150" viewBox="0 0 300 150"><text x="150" y="75" text-anchor="middle" font-family="sans-serif" font-size="14" fill="${fill}">No nodes</text></svg>`,
      width: 300,
      height: 150,
      ports: [],
      sockets: [],
    };
  }

  const known = new Set(nodes.map((n) => n['unique-id']));
  let plan = planContainment(relationships, known);
  if (copies(plan) > MAX_COPIES) plan = planContainment(relationships, known, { sharedMembers: false });
  const edges = relationships.filter((r) => !isNestedContainment(r)).flatMap((r) => relationshipToEdges(r));
  const byId = new Map(nodes.map((n) => [n['unique-id'], n]));
  const sides = SIDES[direction];
  const outsideLabels = direction === 'DOWN';
  // The sockets of each gear, by its CALM id.
  const socketsOf = new Map<string, RelInfo[]>();
  for (const r of rels.values()) {
    if (r.kind === 'socket' && r.gear) socketsOf.set(r.gear, [...(socketsOf.get(r.gear) ?? []), r]);
  }

  // Each drawing of a node: the first keeps its CALM id, a copy in another
  // container gets an id of its own.
  const calmIdOf = new Map<string, string>();
  const instancesOf = new Map<string, string[]>();
  const ancestorsOf = new Map<string, string[]>();
  const taken = new Set(known);
  const containers = new Map<string, ElkNode>();
  const elkNode = (id: string, parent?: string, ancestors: string[] = []): ElkNode => {
    const renderId = parent === plan.parentsOf.get(id)?.[0] ? id : freeId(`${id}__in__${parent}`, taken);
    calmIdOf.set(renderId, id);
    instancesOf.set(id, [...(instancesOf.get(id) ?? []), renderId]);
    ancestorsOf.set(renderId, ancestors);
    const labels = [{ text: byId.get(id)?.name ?? id }];
    const members = plan.childrenOf.get(id);
    if (members?.length) {
      const container: ElkNode = {
        id: renderId,
        labels,
        // Laid out apart, a container runs its gears its own way.
        layoutOptions: {
          'elk.padding': '[top=44.0,left=16.0,bottom=16.0,right=16.0]',
          ...(apart ? { 'elk.direction': direction, 'elk.portConstraints': 'FIXED_SIDE' } : {}),
        },
        children: members.map((m) => elkNode(m, renderId, [...ancestors, renderId])),
      };
      containers.set(renderId, container);
      return container;
    }
    const rows = ports.get(id) ?? [];
    const sockets = socketsOf.get(id) ?? [];
    if (rows.length === 0 && sockets.length === 0) return { id: renderId, labels, width: NODE_WIDTH, height: NODE_HEIGHT + (taller.get(id) ?? 0) };
    const inputs = rows.filter((r) => r.dir === 'input');
    const outputs = rows.filter((r) => r.dir === 'output');
    // A gear is long enough for its ports to keep apart.
    const across = (Math.max(inputs.length, outputs.length) + 1) * PORT_STEP;
    const elkPorts = (side: string, list: PortRow[]) =>
      list.map((r, i) => ({
        id: portKey(renderId, r.dir, r.name),
        width: 1,
        height: 1,
        layoutOptions: { 'elk.port.side': side, 'elk.port.index': String(portIndex(side, i, list.length)) },
      }));
    return {
      id: renderId,
      labels,
      width: direction === 'RIGHT' ? NODE_WIDTH : Math.max(NODE_WIDTH, across),
      height: direction === 'RIGHT' ? Math.max(NODE_HEIGHT, across) : NODE_HEIGHT,
      // Top down, the label of a socket stands outside the gear, beside it, so
      // ELK keeps the neighbours of the gear clear of it. Left to right it
      // stands inside the gear, under the top edge, and takes no room.
      layoutOptions: { 'elk.portConstraints': 'FIXED_ORDER', ...(outsideLabels ? { 'elk.portLabels.placement': 'OUTSIDE' } : {}) },
      ports: [
        ...elkPorts(sides.input, inputs),
        ...elkPorts(sides.output, outputs),
        ...sockets.map((r, i) => {
          const text = socketOf(r).short;
          return {
            id: socketPort(renderId, r.id),
            width: 1,
            height: 1,
            layoutOptions: { 'elk.port.side': sides.io, 'elk.port.index': String(portIndex(sides.io, i, sockets.length)) },
            ...(outsideLabels ? { labels: [{ text, width: Math.ceil(text.length * SOCKET_LABEL_CHAR), height: SOCKET_LABEL_HEIGHT }] } : {}),
          };
        }),
      ],
    };
  };
  const top = [...known].filter((id) => !plan.parentsOf.has(id)).map((id) => elkNode(id));
  const drawn = expandEdgesToInstances([...edges, ...plan.fallbackEdges], instancesOf, ancestorsOf);

  // A wire leaves from its output port and arrives at its input port, when the
  // gear at that end has the port; otherwise it ends on the gear.
  const portIds = new Set<string>();
  const collect = (n: ElkNode) => {
    n.ports?.forEach((p) => portIds.add(p.id));
    n.children?.forEach(collect);
  };
  top.forEach(collect);
  const end = (node: string, dir: 'input' | 'output', port: string | undefined) => {
    const id = port ? portKey(node, dir, port) : '';
    return portIds.has(id) ? id : node;
  };
  // A socket ends on the IO port of its gear, and on the outside node as it is.
  const socketEnd = (node: string, rel: RelInfo) => {
    const id = socketPort(node, rel.id);
    return portIds.has(id) ? id : node;
  };
  const relOf = new Map<string, string>();
  const variantOf = new Map<string, string>();
  const elkEdges: ElkEdge[] = drawn.map((e) => {
    relOf.set(e.id, e.relationshipId);
    variantOf.set(e.id, e.variant);
    const rel = rels.get(e.relationshipId);
    if (rel?.kind === 'socket') return { id: e.id, sources: [socketEnd(e.source, rel)], targets: [socketEnd(e.target, rel)] };
    const wire = rel?.kind === 'wire';
    return {
      id: e.id,
      sources: [wire ? end(e.source, 'output', rel.fromPort) : e.source],
      targets: [wire ? end(e.target, 'input', rel.toPort) : e.target],
    };
  });

  // Laid out apart, an edge is cut on the side of each container it leaves
  // or enters: up from its source to the container it shares with its target,
  // then down to its target.
  const piecesOf = new Map<string, string[]>();
  const sentEdges: ElkEdge[] = [];
  drawn.forEach((e, i) => {
    const edge = elkEdges[i];
    const up = ancestorsOf.get(e.source) ?? [];
    const down = ancestorsOf.get(e.target) ?? [];
    let shared = 0;
    while (shared < up.length && shared < down.length && up[shared] === down[shared]) shared++;
    const sides = apart
      ? [
          ...up.slice(shared).reverse().map((c) => ({ c, way: 'out' as const })),
          ...down.slice(shared).map((c) => ({ c, way: 'in' as const })),
        ].filter(({ c }) => c !== e.source && c !== e.target && containers.has(c))
      : [];
    if (sides.length === 0) {
      sentEdges.push(edge);
      return;
    }
    const stops = [
      edge.sources[0],
      ...sides.map(({ c, way }) => {
        const id = crossing(c, way, edge.id);
        const box = containers.get(c);
        if (box) box.ports = [...(box.ports ?? []), { id, width: 1, height: 1, layoutOptions: { 'elk.port.side': CROSS_SIDES[across][way] } }];
        return id;
      }),
      edge.targets[0],
    ];
    const ids = stops.slice(1).map((_, k) => piece(edge.id, k));
    piecesOf.set(edge.id, ids);
    ids.forEach((id, k) => sentEdges.push({ id, sources: [stops[k]], targets: [stops[k + 1]] }));
  });

  const graph: ElkGraph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': across,
      // Laid out apart, the containers line up side by side. The default
      // placement shifts each one to straighten the edge that enters it, so a
      // Rack starts where the one before it ends, and the drawing grows by
      // the length of a Rack for nothing.
      ...(apart ? { 'elk.layered.nodePlacement.strategy': 'SIMPLE' } : {}),
      'elk.layered.spacing.nodeNodeBetweenLayers': '80',
      'elk.spacing.nodeNode': '60',
      // The sections of the edges come in the coordinates of the drawing.
      'org.eclipse.elk.json.edgeCoords': 'ROOT',
      // Edges are routed across the containers, unless each container is
      // laid out apart and the edges that cross one come cut.
      'elk.hierarchyHandling': apart ? 'SEPARATE_CHILDREN' : 'INCLUDE_CHILDREN',
    },
    children: top,
  };
  const laid = (await new ELK().layout({ ...graph, edges: sentEdges })) as ElkGraph;

  // The edges as laid out, wherever ELK put them, with each cut edge whole again.
  const laidEdges = new Map<string, ElkEdge>();
  const gather = (n: ElkGraph) => {
    for (const e of n.edges ?? []) laidEdges.set(e.id, e);
    (n.children as ElkGraph[] | undefined)?.forEach(gather);
  };
  gather(laid);
  const routed = elkEdges.map((edge) => {
    const ids = piecesOf.get(edge.id);
    if (!ids) return laidEdges.get(edge.id) ?? edge;
    const sections = ids.map((id) => laidEdges.get(id)?.sections?.[0]);
    return sections.every((s): s is ElkSection => !!s) ? { ...edge, sections: [joined(sections)] } : edge;
  });

  // The nodes with their place in the drawing; ELK gives each one relative to
  // its container.
  type Placed = { id: string; x: number; y: number; width: number; height: number; label: string; depth: number; container: boolean };
  const placed: Placed[] = [];
  const placedPorts: PlacedPort[] = [];
  const placedSockets: PlacedSocket[] = [];
  const place = (children: ElkNode[] | undefined, dx: number, dy: number, depth: number) => {
    for (const c of children ?? []) {
      const x = (c.x ?? 0) + dx;
      const y = (c.y ?? 0) + dy;
      const width = c.width ?? NODE_WIDTH;
      const height = c.height ?? NODE_HEIGHT;
      const calmId = calmIdOf.get(c.id) ?? c.id;
      placed.push({ id: c.id, x, y, width, height, label: c.labels?.[0]?.text ?? c.id, depth, container: (plan.childrenOf.get(calmId)?.length ?? 0) > 0 });
      for (const p of c.ports ?? []) {
        const [, dir, ...name] = p.id.slice(c.id.length).split('|');
        if (dir === 'io') {
          // On the outline, in the middle of the port along the side.
          const along = (v: number | undefined, size: number | undefined) => (v ?? 0) + (size ?? 0) / 2;
          const sx = sides.io === 'WEST' ? x : x + along(p.x, p.width);
          const sy = sides.io === 'NORTH' ? y : y + along(p.y, p.height);
          // ELK gives a port label relative to its port, and the port relative to its gear.
          const l = p.labels?.[0];
          const label =
            l && l.x !== undefined && l.y !== undefined
              ? { x: x + (p.x ?? 0) + l.x, y: y + (p.y ?? 0) + l.y, width: l.width ?? 0, height: l.height ?? 0 }
              : undefined;
          placedSockets.push({ nodeId: calmId, relId: name.join('|'), x: sx, y: sy, label });
          continue;
        }
        if (dir !== 'input' && dir !== 'output') continue;
        const side = sides[dir];
        // On the outline, in the middle of the port along the side.
        const px = side === 'WEST' ? x : side === 'EAST' ? x + width : x + (p.x ?? 0) + (p.width ?? 0) / 2;
        const py = side === 'NORTH' ? y : side === 'SOUTH' ? y + height : y + (p.y ?? 0) + (p.height ?? 0) / 2;
        placedPorts.push({ nodeId: calmId, dir, name: name.join('|'), x: px, y: py });
      }
      place(c.children, x, y, depth + 1);
    }
  };
  place(laid.children, 0, 0, 0);

  const outer = placed.filter((p) => p.depth === 0);
  const width = Math.max(400, ...outer.map((p) => p.x + p.width + PADDING));
  const height = Math.max(200, ...outer.map((p) => p.y + p.height + PADDING));
  const style = (p: Placed) => {
    const calmId = calmIdOf.get(p.id) ?? p.id;
    const node = byId.get(calmId);
    return { id: p.id, calmId, x: p.x, y: p.y, width: p.width, height: p.height, name: p.label, nodeType: node?.['node-type'] ?? 'system', description: node?.description ?? '' };
  };

  const socketColor = SOCKET_COLOR[dark ? 'dark' : 'light'];
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" style="background:${dark ? '#1e1e1e' : 'transparent'}">`,
    fixedMarkers(renderEdgeMarkers('calm'), WIRE_WIDTH),
    fixedMarkers(
      `<defs><marker id="calm-arrow-socket" markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${socketColor}"/></marker></defs>`,
      SOCKET_WIDTH,
    ),
  ];
  // Containers first, the outermost under the rest, then the wires, then the
  // gears and other nodes over them.
  for (const p of placed.filter((n) => n.container).sort((a, b) => a.depth - b.depth)) {
    parts.push(renderContainerSvg({ ...style(p), theme: dark ? 'dark' : 'light' }));
  }
  const stroke = dark ? '#aaa' : '#555';
  for (const e of routed) {
    const rel = escapeXml(relOf.get(e.id) ?? e.id);
    const dashed = variantOf.get(e.id) === 'interacts';
    const socket = rels.get(relOf.get(e.id) ?? '')?.kind === 'socket';
    for (const s of e.sections ?? []) {
      const pts = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].filter((p): p is ElkPoint => !!p);
      if (pts.length < 2) continue;
      const points = pts.map((p) => `${p.x},${p.y}`).join(' ');
      // A wider, transparent copy under the line, so that a thin line can be clicked.
      parts.push(`<polyline class="calm-edge-hit" data-edge-id="${rel}" points="${points}" fill="none" stroke="transparent" stroke-width="14" pointer-events="stroke"/>`);
      // A socket is drawn apart from the wires: in its own colour, dashed,
      // with its arrow from the side that dials.
      parts.push(
        socket
          ? `<polyline class="calm-edge calm-edge-socket" data-edge-id="${rel}" points="${points}" fill="none" stroke="${socketColor}" stroke-width="${SOCKET_WIDTH}" stroke-dasharray="5,3" marker-end="url(#calm-arrow-socket)"/>`
          : `<polyline class="calm-edge" data-edge-id="${rel}" points="${points}" fill="none" stroke="${stroke}" stroke-width="${WIRE_WIDTH}"${dashed ? ' stroke-dasharray="6,3"' : ''} marker-end="url(#calm-${dashed ? 'arrow-dashed' : 'arrow'})"/>`,
      );
    }
  }
  for (const p of placed.filter((n) => !n.container)) parts.push(renderNodeSvg(style(p)));
  parts.push('</svg>');
  return { svg: parts.join('\n'), width, height, ports: placedPorts, sockets: placedSockets };
}

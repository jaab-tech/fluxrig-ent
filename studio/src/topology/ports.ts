import type { components } from '../api/schema';
import type { RelInfo } from './diagram';

export type Port = components['schemas']['sdk.Port'];

// One end of a wire, as seen from the gear that is selected.
export type Peer = { relId: string; node: string; port?: string };

// A port of the gear and what it is joined to. A port the gear declares with a
// fixed name is one row. A port declared as a pattern, such as out_<name>,
// has a row for each name the scenario uses, or a single empty row when none.
export type PortRow = {
  name: string;
  dir: 'input' | 'output';
  role?: string;
  summary?: string;
  dynamic: boolean;
  declared: boolean;
  peers: Peer[];
};

// A pattern with <placeholders> matches the names that fill them. The names of
// ports have no dots.
function patternRegex(pattern: string): RegExp {
  const parts = pattern.split(/<[^>]*>/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('[^.]+')}$`);
}

// How much of a pattern is fixed text; the more specific pattern wins when two
// match, so out_response_<origin> is not taken for out_<name>.
function fixedLength(pattern: string): number {
  return pattern.replace(/<[^>]*>/g, '').length;
}

// portsOf lists the ports of the gear that a node stands for, from what its
// type declares and from the wires of the scenario, each marked with the other
// ends it is joined to. A port nothing is joined to has no peers. The rows come
// in the order the type declares its ports, the names that fill a pattern in
// its place, and the ports it does not declare last.
export function portsOf(declared: Port[], rels: Iterable<RelInfo>, nodeId: string): PortRow[] {
  // Each declared port in order: a fixed one is its row, a pattern the rows
  // of the names that fill it.
  const order: Array<PortRow | Map<string, PortRow>> = [];
  const strays: PortRow[] = [];
  const fixed = new Map<string, PortRow>();
  const patterns: Array<{ re: RegExp; port: Port; rows: Map<string, PortRow>; length: number }> = [];

  for (const p of declared) {
    if (!p.name || (p.dir !== 'input' && p.dir !== 'output')) continue;
    const base = { dir: p.dir, role: p.role, summary: p.summary, dynamic: !!p.dynamic, declared: true, peers: [] as Peer[] };
    if (p.dynamic) {
      const filled = new Map<string, PortRow>();
      patterns.push({ re: patternRegex(p.name), port: p, rows: filled, length: fixedLength(p.name) });
      order.push(filled);
    } else {
      const row: PortRow = { name: p.name, ...base };
      fixed.set(`${p.dir}:${p.name}`, row);
      order.push(row);
    }
  }
  patterns.sort((a, b) => b.length - a.length);

  const attach = (dir: 'input' | 'output', name: string, peer: Peer) => {
    const exact = fixed.get(`${dir}:${name}`);
    if (exact) return exact.peers.push(peer);
    const hit = patterns.find((p) => p.port.dir === dir && p.re.test(name));
    if (hit) {
      let row = hit.rows.get(name);
      if (!row) {
        row = { name, dir, role: hit.port.role, summary: hit.port.summary, dynamic: true, declared: true, peers: [] };
        hit.rows.set(name, row);
      }
      return row.peers.push(peer);
    }
    // A wire on a port the gear does not declare is shown, and said to be so.
    const stray = fixed.get(`${dir}:${name}`) ?? { name, dir, dynamic: false, declared: false, peers: [] };
    fixed.set(`${dir}:${name}`, stray);
    if (!strays.includes(stray)) strays.push(stray);
    return stray.peers.push(peer);
  };

  for (const r of rels) {
    if (r.kind !== 'wire') continue;
    if (r.source === nodeId && r.fromPort) attach('output', r.fromPort, { relId: r.id, node: r.destination, port: r.toPort });
    if (r.destination === nodeId && r.toPort) attach('input', r.toPort, { relId: r.id, node: r.source, port: r.fromPort });
  }

  // A pattern that no wire uses is still a port the gear has: one empty row.
  for (const p of patterns) {
    if (p.rows.size === 0) {
      p.rows.set('', { name: p.port.name ?? '', dir: p.port.dir as 'input' | 'output', role: p.port.role, summary: p.port.summary, dynamic: true, declared: true, peers: [] });
    }
  }
  return [...order.flatMap((o) => (o instanceof Map ? [...o.values()] : [o])), ...strays];
}

// A port is named by its gear, its direction and its name in the selection and
// in the drawing.
export const portKey = (nodeId: string, dir: string, name: string) => `${nodeId}|${dir}|${name}`;

export function parsePortKey(key: string): { nodeId: string; dir: 'input' | 'output'; name: string } | null {
  const [nodeId, dir, ...rest] = key.split('|');
  if (!nodeId || (dir !== 'input' && dir !== 'output') || rest.length === 0) return null;
  return { nodeId, dir, name: rest.join('|') };
}

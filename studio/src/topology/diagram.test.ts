import { describe, expect, it } from 'vitest';

import fixture from './__fixtures__/payment_switch.json';
import calm13Fixture from './__fixtures__/payment_switch_calm13.json';
import nestedFixture from './__fixtures__/nested_placement.json';
import { ARRANGEMENTS, bestFit, draw, nodeInfo, paint, relationshipInfo, sizeOf, type Architecture } from './diagram';
import { layOut, type Box } from './layout';
import { portsOf, type Port, type PortRow } from './ports';
import type { Rack } from './state';

const arch = fixture as unknown as Architecture;

describe('the protocol of a relationship', () => {
  // CALM 1.4, as the Mixer writes it: the protocol is on the interface that
  // the relationship names, on either end.
  const doc = {
    nodes: [
      { 'unique-id': 'mixer', interfaces: [{ 'unique-id': 'mixer-bus', type: 'bus', role: 'server', protocol: 'NATS' }] },
      { 'unique-id': 'rack-a' },
      {
        'unique-id': 'uplink',
        interfaces: [
          { 'unique-id': 'uplink-in', type: 'port', name: 'in', direction: 'in' },
          { 'unique-id': 'uplink-socket', type: 'socket', role: 'client', protocol: 'TLS', host: 'scheme.example', port: 9001 },
        ],
      },
      { 'unique-id': 'encode', interfaces: [{ 'unique-id': 'encode-out', type: 'port', name: 'out', direction: 'out' }] },
      { 'unique-id': 'external-uplink' },
    ],
    relationships: [
      {
        'unique-id': 'socket-uplink',
        description: 'socket scheme.example:9001',
        'relationship-type': { connects: { source: { node: 'uplink', interfaces: ['uplink-socket'] }, destination: { node: 'external-uplink' } } },
        metadata: { fluxrig: { kind: 'socket', gear: 'uplink' } },
      },
      {
        'unique-id': 'bus-rack-a',
        'relationship-type': { connects: { source: { node: 'rack-a' }, destination: { node: 'mixer', interfaces: ['mixer-bus'] } } },
        metadata: { fluxrig: { kind: 'bus' } },
      },
      {
        'unique-id': 'wire-encode-uplink',
        'relationship-type': { connects: { source: { node: 'encode', interfaces: ['encode-out'] }, destination: { node: 'uplink', interfaces: ['uplink-in'] } } },
        metadata: { fluxrig: { kind: 'wire', from_port: 'out', to_port: 'in' } },
      },
    ],
  } as unknown as Architecture;

  it('comes from the interface the relationship names', () => {
    const rels = relationshipInfo(doc);
    expect(rels.get('socket-uplink')?.protocol).toBe('TLS');
    expect(rels.get('bus-rack-a')?.protocol).toBe('NATS');
    expect(rels.get('wire-encode-uplink')?.protocol, 'a port names no protocol').toBeUndefined();
  });

  it('is still read from a relationship of a CALM 1.3 document', () => {
    const socket = [...relationshipInfo(calm13Fixture as unknown as Architecture).values()].find((r) => r.kind === 'socket');
    expect(socket?.protocol).toBe('TCP');
  });
});

describe('diagram', () => {
  it('draws every node and leaves nothing a strict Content Security Policy refuses', async () => {
    const svg = await draw(arch, 'RIGHT', false);
    const ids = new Set(Array.from(svg.querySelectorAll('[data-node-id]')).map((e) => e.getAttribute('data-node-id')));
    for (const n of arch.nodes ?? []) {
      expect(ids.has(n['unique-id'] ?? ''), n['unique-id']).toBe(true);
    }
    expect(svg.querySelector('style')).toBeNull();
    expect(svg.querySelector('script')).toBeNull();
    // The cursor the library asked for in a style attribute is kept, set through
    // the CSS object model, which the policy does not cover.
    const node = svg.querySelector<SVGGElement>('.calm-node');
    expect(node?.style.cursor).toBe('pointer');
  }, 30_000);

  it('colours a Rack and its gears by the Rack state, and only those', async () => {
    const svg = await draw(arch, 'DOWN', true);
    const racks = new Map<string, Rack>([
      ['rack-east', { name: 'rack-east', status: 'active', online: true }],
      ['rack-west', { name: 'rack-west', status: 'pending', online: false }],
    ]);
    paint(svg, nodeInfo(arch), racks, { kind: 'node', id: 'decode-west' });
    const stroke = (id: string) => svg.querySelector(`[data-node-id="${id}"] > rect`)?.getAttribute('stroke');
    expect(stroke('rack-east')).toBe('#16a34a');
    expect(stroke('decode-east')).toBe('#16a34a');
    expect(stroke('rack-west')).toBe('#d97706');
    expect(stroke('decode-west')).toBe('#d97706');
    expect(stroke('mixer')).not.toBe('#16a34a');
    expect(svg.querySelector('[data-node-id="decode-west"]')?.classList.contains('calm-selected')).toBe(true);
    expect(svg.querySelector('[data-node-id="decode-west"] > title')?.textContent).toBe('decode-west: Waiting for approval');

    // A second paint with new states replaces the first, and no title piles up.
    racks.set('rack-west', { name: 'rack-west', status: 'active', online: false });
    paint(svg, nodeInfo(arch), racks, null);
    expect(stroke('decode-west')).toBe('#6b7280');
    expect(svg.querySelectorAll('[data-node-id="decode-west"] > title')).toHaveLength(1);
  }, 30_000);

  it('names every drawn edge by the relationship it stands for, and lets it be selected', async () => {
    const svg = await draw(arch, 'RIGHT', false);
    const rels = relationshipInfo(arch);
    const edges = Array.from(svg.querySelectorAll<SVGPolylineElement>('polyline.calm-edge'));
    // One edge for each connects relationship, each with a distinct id.
    expect(edges).toHaveLength(rels.size);
    const ids = edges.map((e) => e.getAttribute('data-edge-id') ?? '');
    expect(new Set(ids).size).toBe(rels.size);
    for (const id of ids) expect(rels.has(id), id).toBe(true);
    // Each has a wider, transparent copy so that a thin line can be clicked.
    for (const id of ids) {
      const hit = svg.querySelector(`polyline.calm-edge-hit[data-edge-id="${id}"]`);
      expect(hit?.getAttribute('stroke-width')).toBe('14');
      expect(hit?.getAttribute('marker-end')).toBeNull();
    }
    // The edge named for a wire runs from its source gear to its destination gear.
    const wire = rels.get('wire-terminals-east-decode-east')!;
    const line = svg.querySelector<SVGPolylineElement>('polyline.calm-edge[data-edge-id="wire-terminals-east-decode-east"]')!;
    const pts = line.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
    const box = (id: string) => {
      const r = svg.querySelector(`g[data-node-id="${id}"] > rect`)!;
      const x = Number(r.getAttribute('x'));
      const y = Number(r.getAttribute('y'));
      return { x1: x, y1: y, x2: x + Number(r.getAttribute('width')), y2: y + Number(r.getAttribute('height')) };
    };
    const near = (p: number[], b: ReturnType<typeof box>) => p[0] >= b.x1 - 3 && p[0] <= b.x2 + 3 && p[1] >= b.y1 - 3 && p[1] <= b.y2 + 3;
    expect(near(pts[0], box(wire.source))).toBe(true);
    expect(near(pts[pts.length - 1], box(wire.destination))).toBe(true);

    paint(svg, nodeInfo(arch), new Map(), { kind: 'edge', id: 'wire-terminals-east-decode-east' });
    expect(svg.querySelectorAll('.calm-edge-selected')).toHaveLength(1);
    expect(line.classList.contains('calm-edge-selected')).toBe(true);
  }, 30_000);

  it('ends each wire on its port, in both directions, with the ports in the order the gear declares them', async () => {
    const rels = relationshipInfo(arch);
    // The conductor declares its ports in this order; the other gears declare
    // none, so their ports come from the wires alone and are marked so.
    const conductor: Port[] = [
      { name: 'in', dir: 'input' },
      { name: 'in_reply', dir: 'input' },
      { name: 'out_response', dir: 'output' },
      { name: 'out_<name>', dir: 'output', dynamic: true },
      { name: 'error', dir: 'output' },
      { name: 'audit', dir: 'output' },
    ];
    const ports = new Map<string, PortRow[]>();
    for (const n of nodeInfo(arch).values()) {
      if (n.kind === 'gear') ports.set(n.id, portsOf(n.id === 'conductor-east' ? conductor : [], rels.values(), n.id));
    }
    for (const arr of ARRANGEMENTS) {
      const direction = arr.direction;
      const how = arr.across ? `${arr.direction} across ${arr.across}` : arr.direction;
      const svg = await draw(arch, arr, false, ports);
      const mark = (node: string, dir: string, name: string) => {
        const dot = svg.querySelector(`[data-port-id="${node}|${dir}|${name}"] .calm-port-dot`);
        expect(dot, `${how} ${node} ${dir} ${name}`).not.toBeNull();
        return [Number(dot!.getAttribute('cx')), Number(dot!.getAttribute('cy'))];
      };
      const near = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 2;
      let wires = 0;
      for (const rel of rels.values()) {
        if (rel.kind !== 'wire') continue;
        const line = svg.querySelector(`polyline.calm-edge[data-edge-id="${rel.id}"]`)!;
        const pts = line.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
        expect(near(pts[0], mark(rel.source, 'output', rel.fromPort!)), `${how} ${rel.id} starts on its port`).toBe(true);
        expect(near(pts[pts.length - 1], mark(rel.destination, 'input', rel.toPort!)), `${how} ${rel.id} ends on its port`).toBe(true);
        wires += 1;
      }
      expect(wires).toBe(35);

      // The ports sit on the side of the gear the wires enter or leave.
      const r = svg.querySelector('g[data-node-id="conductor-east"] > rect')!;
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(r.getAttribute(a)));
      const [inX, inY] = mark('conductor-east', 'input', 'in');
      const [outX, outY] = mark('conductor-east', 'output', 'out_response');
      if (direction === 'RIGHT') expect([inX, outX]).toEqual([x, x + w]);
      else expect([inY, outY]).toEqual([y, y + h]);

      // In the order the gear declares them, down the side or across it; a
      // name that fills a pattern takes the place of the pattern.
      const along = (dir: string, name: string) => mark('conductor-east', dir, name)[direction === 'RIGHT' ? 1 : 0];
      const outs = ['out_response', 'out_scheme_a', 'out_scheme_a2', 'out_scheme_b', 'out_west', 'out_response_west', 'error', 'audit'];
      const spots = outs.map((n) => along('output', n));
      expect(spots).toEqual([...spots].sort((a, b) => a - b));
      expect(new Set(spots).size).toBe(outs.length);
      expect(along('input', 'in')).toBeLessThan(along('input', 'in_reply'));

      // Each port is drawn once, with its state.
      const cls = (dir: string, name: string) => svg.querySelector(`[data-port-id="conductor-east|${dir}|${name}"]`)!.getAttribute('class')!;
      expect(cls('input', 'in_reply')).toContain('calm-port-joined');
      expect(cls('output', 'audit')).toContain('calm-port-empty');
      expect(svg.querySelector('[data-port-id="decode-east|input|in"]')!.getAttribute('class')).toContain('calm-port-undeclared');
      expect(svg.querySelectorAll('[data-port-id="conductor-east|input|in_reply"]')).toHaveLength(1);
      // A gear with no ports given has no marks.
      expect(svg.querySelector('[data-ports-of="mixer"]')).toBeNull();
    }
  }, 60_000);
  it('marks each socket on its gear apart from the ports, as a server or a client', async () => {
    const rels = relationshipInfo(arch);
    const sockets = [...rels.values()].filter((r) => r.kind === 'socket');
    expect(sockets).toHaveLength(7);
    for (const arr of ARRANGEMENTS) {
      const direction = arr.direction;
      const how = arr.across ? `${arr.direction} across ${arr.across}` : arr.direction;
      const svg = await draw(arch, arr, false);
      for (const rel of sockets) {
        const square = svg.querySelector(`.calm-io[data-edge-id="${rel.id}"] .calm-io-mark`);
        expect(square, `${how} ${rel.id}`).not.toBeNull();
        const cx = Number(square!.getAttribute('x')) + Number(square!.getAttribute('width')) / 2;
        const cy = Number(square!.getAttribute('y')) + Number(square!.getAttribute('height')) / 2;
        // On the side across the flow: the top, or the left when it runs down.
        const r = svg.querySelector(`g[data-node-id="${rel.gear}"] > rect`)!;
        const [x, y, w] = ['x', 'y', 'width'].map((a) => Number(r.getAttribute(a)));
        if (direction === 'RIGHT') {
          expect(cy).toBe(y);
          expect(cx).toBeGreaterThan(x);
          expect(cx).toBeLessThan(x + w);
        } else {
          expect(cx).toBe(x);
        }
        // The socket line ends on the square, and is drawn apart from the wires.
        const line = svg.querySelector(`polyline.calm-edge[data-edge-id="${rel.id}"]`)!;
        expect(line.classList.contains('calm-edge-socket')).toBe(true);
        const pts = line.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
        const gearEnd = rel.source === rel.gear ? pts[0] : pts[pts.length - 1];
        expect(Math.hypot(gearEnd[0] - cx, gearEnd[1] - cy), `${how} ${rel.id}`).toBeLessThanOrEqual(2);
      }
      const label = (id: string) => svg.querySelector(`.calm-io[data-edge-id="${id}"] .calm-io-label`)?.textContent;
      expect(label('socket-terminals-east')).toBe('server :8583');
      expect(label('socket-uplink-scheme-a-east')).toBe('client :9001');
      // A server is filled and a client hollow, by class.
      expect(svg.querySelector('.calm-io[data-edge-id="socket-terminals-east"]')!.classList.contains('calm-io-server')).toBe(true);
      expect(svg.querySelector('.calm-io[data-edge-id="socket-uplink-scheme-a-east"]')!.classList.contains('calm-io-client')).toBe(true);
      expect(svg.querySelector('.calm-io[data-edge-id="socket-uplink-scheme-a-east"] > title')?.textContent).toBe(
        'TLS client: uplink-scheme-a-east connects to scheme-a.east.example:9001',
      );
      // Selecting the socket marks its square too.
      paint(svg, nodeInfo(arch), new Map(), { kind: 'edge', id: 'socket-terminals-east' });
      expect(svg.querySelector('.calm-io[data-edge-id="socket-terminals-east"]')!.classList.contains('calm-io-selected')).toBe(true);
    }
  }, 60_000);

  // The scenario places its Racks in two levels (region, then zone), the Mixer
  // and the terminals in a zone, and the schemes in a region only. Each box is
  // drawn inside the containers CALM composes it into, and outside the others.
  it('draws containers inside containers, with the far side of a socket where its labels place it', async () => {
    const nested = nestedFixture as unknown as Architecture;
    for (const arr of ARRANGEMENTS) {
      const how = arr.across ? `${arr.direction} across ${arr.across}` : arr.direction;
      const svg = await draw(nested, arr, false);
      const box = (id: string) => {
        const rect = svg.querySelector(`[data-node-id="${id}"] rect`);
        expect(rect, `${how} ${id}`).not.toBeNull();
        const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(rect!.getAttribute(a)));
        return { x, y, w, h };
      };
      const inside = (inner: string, outer: string) => {
        const a = box(inner);
        const b = box(outer);
        return a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
      };
      for (const [region, zone, rack] of [
        ['zone-region-east', 'zone-region-east-zone-east-a', 'rack-east'],
        ['zone-region-west', 'zone-region-west-zone-west-a', 'rack-west'],
      ]) {
        expect(inside(zone, region), `${how} ${zone} in ${region}`).toBe(true);
        expect(inside(rack, zone), `${how} ${rack} in ${zone}`).toBe(true);
      }
      expect(inside('mixer', 'zone-region-east-zone-east-a'), `${how} mixer`).toBe(true);
      expect(inside('external-terminals-east', 'zone-region-east-zone-east-a'), `${how} terminals east`).toBe(true);
      expect(inside('external-terminals-west', 'zone-region-west-zone-west-a'), `${how} terminals west`).toBe(true);
      for (const [scheme, region, zone] of [
        ['external-uplink-scheme-a-east', 'zone-region-east', 'zone-region-east-zone-east-a'],
        ['external-uplink-scheme-b-west', 'zone-region-west', 'zone-region-west-zone-west-a'],
      ]) {
        expect(inside(scheme, region), `${how} ${scheme} in ${region}`).toBe(true);
        expect(inside(scheme, zone), `${how} ${scheme} not in ${zone}`).toBe(false);
      }
    }
  }, 30_000);

  // Top down, the label of a socket stands outside its gear, on the left. The
  // layout keeps room for it, so no gear and no outside box covers it.
  it('keeps the label of each socket clear of every node when the drawing runs down', async () => {
    for (const a of [arch, nestedFixture as unknown as Architecture]) {
      const rels = relationshipInfo(a);
      const laid = await layOut(a, { direction: 'DOWN', dark: false, ports: new Map(), rels });
      const doc = new DOMParser().parseFromString(laid.svg, 'image/svg+xml');
      const boxes = Array.from(doc.querySelectorAll('g.calm-node > rect')).map((r) => {
        const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((k) => Number(r.getAttribute(k)));
        return { id: r.parentElement!.getAttribute('data-node-id'), x, y, width, height };
      });
      const overlap = (p: Box, q: Box) => p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
      const sockets = [...rels.values()].filter((r) => r.kind === 'socket');
      expect(laid.sockets).toHaveLength(sockets.length);
      for (const s of laid.sockets) {
        expect(s.label, s.relId).toBeDefined();
        const hit = boxes.filter((b) => overlap(s.label!, b)).map((b) => b.id);
        expect(hit, `${s.relId} label covers`).toEqual([]);
      }
      // The label is drawn where the layout kept its room.
      const svg = await draw(a, 'DOWN', false);
      for (const s of laid.sockets) {
        const text = svg.querySelector(`.calm-io[data-edge-id="${s.relId}"] .calm-io-label`)!;
        expect(Number(text.getAttribute('x'))).toBe(s.label!.x + s.label!.width);
      }
    }
  }, 60_000);

  // With the containers across the gears, each container is laid out apart
  // and an edge that leaves one is cut on its side. It is drawn whole again:
  // one line for each relationship, and no mark where it was cut.
  it('draws an edge that crosses a container laid out apart as one line', async () => {
    const rels = relationshipInfo(arch);
    for (const arr of ARRANGEMENTS.filter((x) => x.across)) {
      const svg = await draw(arch, arr, false);
      const edges = Array.from(svg.querySelectorAll<SVGPolylineElement>('polyline.calm-edge'));
      expect(edges).toHaveLength(rels.size);
      expect(svg.innerHTML).not.toContain('|cross|');
      expect(svg.innerHTML).not.toContain('|piece|');
      for (const e of edges) {
        // A joined line has no gap: each step is straight across or along.
        const pts = e.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
        expect(pts.length, e.getAttribute('data-edge-id')!).toBeGreaterThanOrEqual(2);
      }
    }
  }, 60_000);

  it('lays the Racks of a wide scenario under each other when the gears run left to right across them', async () => {
    const row = sizeOf(await draw(arch, { direction: 'RIGHT' }, false));
    const stacked = sizeOf(await draw(arch, { direction: 'RIGHT', across: 'DOWN' }, false));
    expect(stacked.width).toBeLessThan(row.width);
    expect(stacked.height).toBeGreaterThan(row.height);
  }, 60_000);

  // The Racks of the fixture are joined by a socket. Laid out side by side,
  // they start level: the second does not start where the first ends.
  it('lines the Racks up side by side, not in steps, when the gears run down across them', async () => {
    const svg = await draw(arch, { direction: 'DOWN', across: 'RIGHT' }, false);
    const top = (id: string) => Number(svg.querySelector(`[data-node-id="${id}"] > rect`)!.getAttribute('y'));
    const height = (id: string) => Number(svg.querySelector(`[data-node-id="${id}"] > rect`)!.getAttribute('height'));
    expect(Math.abs(top('rack-east') - top('rack-west'))).toBeLessThan(Math.min(height('rack-east'), height('rack-west')) / 2);
  }, 60_000);

  // A socket leaves the Rack of its gear, or enters it, on the side the Racks
  // run towards or come from, so it does not go round the Rack.
  it('crosses the side of a Rack that faces the way the Racks run', async () => {
    const rels = relationshipInfo(arch);
    const info = nodeInfo(arch);
    for (const arr of ARRANGEMENTS.filter((x) => x.across)) {
      const svg = await draw(arch, arr, false);
      const box = (id: string) => {
        const r = svg.querySelector(`[data-node-id="${id}"] > rect`)!;
        const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((a) => Number(r.getAttribute(a)));
        return { x, y, w, h };
      };
      for (const rel of [...rels.values()].filter((r) => r.kind === 'socket')) {
        const rack = info.get(rel.gear!)?.rack;
        if (!rack) continue;
        const b = box(rack);
        const leaving = rel.source === rel.gear;
        const pts = svg.querySelector(`polyline.calm-edge[data-edge-id="${rel.id}"]`)!.getAttribute('points')!.split(' ').map((p) => p.split(',').map(Number));
        const near = (a: number, c: number) => Math.abs(a - c) <= 2;
        const onSide = pts.some(([x, y]) =>
          arr.across === 'DOWN'
            ? near(y, leaving ? b.y + b.h : b.y) && x >= b.x - 2 && x <= b.x + b.w + 2
            : near(x, leaving ? b.x + b.w : b.x) && y >= b.y - 2 && y <= b.y + b.h + 2,
        );
        expect(onSide, `${arr.direction} across ${arr.across}: ${rel.id} ${leaving ? 'leaves' : 'enters'} ${rack}`).toBe(true);
      }
    }
  }, 60_000);

  it('picks the drawing that shows largest in the canvas', () => {
    const wide = { width: 2400, height: 200 };
    const tall = { width: 300, height: 1300 };
    const square = { width: 1500, height: 800 };
    // A 4 by 3 canvas shows the square one largest.
    expect(bestFit([wide, tall, square], { width: 1200, height: 900 })).toBe(2);
    // A narrow, tall canvas shows the tall one largest.
    expect(bestFit([wide, tall, square], { width: 400, height: 1400 })).toBe(1);
    // A long strip shows the wide one largest.
    expect(bestFit([wide, tall, square], { width: 2400, height: 220 })).toBe(0);
    // The first wins a tie, and a drawing with no size is never picked.
    expect(bestFit([wide, wide], { width: 1200, height: 900 })).toBe(0);
    expect(bestFit([{ width: 0, height: 0 }, tall], { width: 1200, height: 900 })).toBe(1);
  });

  it('sizes the arrowheads in the units of the drawing, so a wider wire keeps its arrow', async () => {
    const svg = await draw(arch, 'RIGHT', false);
    const arrow = svg.querySelector('marker#calm-arrow')!;
    expect(arrow.getAttribute('markerUnits')).toBe('userSpaceOnUse');
    expect(arrow.getAttribute('markerWidth')).toBe('15');
    expect(svg.querySelector('marker#calm-arrow-socket')!.getAttribute('markerWidth')).toBe('20');
  });
});

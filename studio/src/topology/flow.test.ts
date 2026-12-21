import { describe, expect, it } from 'vitest';

import type { Telemetry } from './data';
import type { NodeInfo, RelInfo } from './diagram';
import { drawFlow, flowText, wireWidth } from './flow';
import { gearMetrics } from './metrics';

const NOW = Date.parse('2026-12-14T12:00:10Z');
const at = (age: number) => new Date(NOW - age * 1000).toISOString();

function svgWith(ids: string[]): SVGSVGElement {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">${ids
      .map((id, i) => `<g class="calm-node" data-node-id="${id}"><rect x="${i * 200}" y="10" width="180" height="70"/><text fill="#123456">${id}</text></g>`)
      .join('')}</svg>`,
    'image/svg+xml',
  );
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
}

const gear = (id: string): NodeInfo => ({
  id,
  kind: 'gear',
  name: id,
  gear: id,
  nodeType: 'service',
  description: '',
});

function telemetry(entries: Record<string, { in: number; out: number; errors?: number; age: number }>): Telemetry {
  const byName = new Map(
    Object.entries(entries).map(([name, e]) => [
      name,
      {
        entity_name: name,
        metrics: {
          'flux.gear.messages_in': { value: e.in, timestamp: at(e.age) },
          'flux.gear.messages_out': { value: e.out, timestamp: at(e.age) },
          ...(e.errors ? { 'flux.gear.errors': { value: e.errors, timestamp: at(e.age) } } : {}),
        },
      },
    ]),
  );
  return { byName, all: [...byName.values()], now: NOW, history: new Map(), unavailable: null };
}

const flowOf = (svg: SVGSVGElement, id: string) => svg.querySelector(`[data-node-id="${id}"] > .calm-flow`);

describe('flowText', () => {
  it('writes the rates a second, and the errors only when there are some', () => {
    const t = telemetry({
      a: { in: 500, out: 495, age: 1 },
      b: { in: 50, out: 40, errors: 10, age: 1 },
    });
    expect(flowText(gearMetrics(t.byName.get('a'), NOW))).toBe('100 in · 99.0 out /s');
    expect(flowText(gearMetrics(t.byName.get('b'), NOW))).toBe('10.0 in · 8.00 out · 2.00 err /s');
  });
});

describe('drawFlow', () => {
  const info = new Map(['busy', 'idle', 'driver', 'faulty'].map((id) => [id, gear(id)]));
  const t = telemetry({
    busy: { in: 500, out: 500, age: 1 },
    idle: { in: 500, out: 500, age: 600 },
    faulty: { in: 50, out: 40, errors: 10, age: 1 },
  });

  it('writes the rates in a gear with traffic, inside it above its bottom edge, and nothing in an idle gear', () => {
    const svg = svgWith([...info.keys()]);
    drawFlow(svg, info, t, new Map(), true);
    const busy = flowOf(svg, 'busy')!;
    expect(busy.textContent).toContain('100 in · 100 out /s');
    expect(busy.getAttribute('x')).toBe('8');
    expect(busy.getAttribute('y')).toBe('72');
    expect(busy.getAttribute('fill')).toBe('#123456');
    expect(flowOf(svg, 'idle')).toBeNull();
    expect(flowOf(svg, 'faulty')!.classList.contains('calm-flow-errors')).toBe(true);
  });

  it('marks the gears of a run, and says when one of them has no traffic', () => {
    const svg = svgWith([...info.keys()]);
    drawFlow(svg, info, t, new Map([['driver', { run: 'smoke-1', role: 'driver' }]]), true);
    expect(svg.querySelector('[data-node-id="driver"]')!.classList.contains('calm-run')).toBe(true);
    expect(svg.querySelector('[data-node-id="busy"]')!.classList.contains('calm-run')).toBe(false);
    const quiet = flowOf(svg, 'driver')!;
    expect(quiet.classList.contains('calm-flow-quiet')).toBe(true);
    expect(quiet.querySelector('title')!.textContent).toBe('driver reported nothing for the last few batches. It is driver in run smoke-1.');
  });

  it('writes again over the same drawing, and hides the rates but keeps the marks when asked', () => {
    const svg = svgWith([...info.keys()]);
    const parts = new Map([['busy', { run: 'smoke-1', role: 'target' }]]);
    drawFlow(svg, info, t, parts, true);
    drawFlow(svg, info, t, parts, true);
    expect(svg.querySelectorAll('[data-node-id="busy"] > .calm-flow')).toHaveLength(1);
    drawFlow(svg, info, t, parts, false);
    expect(svg.querySelectorAll('.calm-flow')).toHaveLength(0);
    expect(svg.querySelector('[data-node-id="busy"]')!.classList.contains('calm-run')).toBe(true);
    drawFlow(svg, info, t, new Map(), false);
    expect(svg.querySelector('.calm-run')).toBeNull();
  });
});

describe('drawWires', () => {
  const rel: RelInfo = { id: 'w1', kind: 'wire', description: '', source: 'a', destination: 'b', fromGear: 'a', fromPort: 'out_x', toGear: 'b', toPort: 'in' };
  const wireSvg = () =>
    document.importNode(
      new DOMParser().parseFromString(
        '<svg xmlns="http://www.w3.org/2000/svg"><polyline class="calm-edge-hit" data-edge-id="w1"/><polyline class="calm-edge" data-edge-id="w1" stroke-width="1.5"/></svg>',
        'image/svg+xml',
      ).documentElement,
      true,
    ) as unknown as SVGSVGElement;
  const stats = (received: number, errors: number, age: number): Telemetry => ({
    byName: new Map([
      [
        'a.out_x->b.in',
        {
          entity_name: 'a.out_x->b.in',
          metrics: {
            'flux.wire.messages_received': { value: received, timestamp: at(age) },
            ...(errors ? { 'flux.wire.errors': { value: errors, timestamp: at(age) } } : {}),
          },
        },
      ],
    ]),
    all: [],
    now: NOW,
    history: new Map(),
    unavailable: null,
  });
  const line = (svg: SVGSVGElement) => svg.querySelector('polyline.calm-edge')!;

  it('widens a wire by the order of magnitude of its rate, up to a limit', () => {
    expect(wireWidth(0)).toBe(1.5);
    expect(wireWidth(9)).toBeCloseTo(3);
    expect(wireWidth(99)).toBeCloseTo(4.5);
    expect(wireWidth(1e6)).toBe(6);
  });

  it('draws a wire by what it delivered, in red when some was not processed, and back when it is idle or the rates are hidden', () => {
    const svg = wireSvg();
    const rels = new Map([['w1', rel]]);
    drawFlow(svg, new Map(), stats(495, 0, 1), new Map(), true, rels);
    expect(line(svg).getAttribute('stroke-width')).toBe(wireWidth(99).toFixed(2));
    expect(line(svg).classList.contains('calm-edge-busy')).toBe(true);
    expect(line(svg).querySelector('title')!.textContent).toBe('a.out_x->b.in: 99.0 messages a second delivered, over its latest batch.');
    // The wider copy under the line, for the pointer, is left as it is.
    expect(svg.querySelector('polyline.calm-edge-hit')!.getAttribute('stroke-width')).toBeNull();

    drawFlow(svg, new Map(), stats(495, 5, 1), new Map(), true, rels);
    expect(line(svg).classList.contains('calm-edge-errors')).toBe(true);
    expect(line(svg).querySelectorAll('title')).toHaveLength(1);

    drawFlow(svg, new Map(), stats(495, 5, 600), new Map(), true, rels);
    expect(line(svg).getAttribute('stroke-width')).toBe('1.5');
    expect(line(svg).classList.contains('calm-edge-busy')).toBe(false);
    expect(line(svg).classList.contains('calm-edge-errors')).toBe(false);

    drawFlow(svg, new Map(), stats(495, 0, 1), new Map(), false, rels);
    expect(line(svg).getAttribute('stroke-width')).toBe('1.5');
    expect(line(svg).querySelector('title')).toBeNull();
  });
});

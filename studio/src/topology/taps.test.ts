import { describe, expect, it } from 'vitest';

import type { OpenTap, OpenTaps } from '../traffic/openTaps';
import type { NodeInfo } from './diagram';
import { drawTaps, keepText, tapBadge, tapTitle } from './taps';

function svgWith(ids: string[]): SVGSVGElement {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">${ids
      .map((id, i) => `<g class="calm-node" data-node-id="${id}"><rect x="${i * 200}" y="10" width="180" height="70"/><text>${id}</text></g>`)
      .join('')}</svg>`,
    'image/svg+xml',
  );
  return document.importNode(doc.documentElement, true) as unknown as SVGSVGElement;
}

const SOON = new Date(Date.now() + 120_000).toISOString();

const gear = (id: string, rack: string): NodeInfo => ({ id, kind: 'gear', name: id, gear: id, rack, nodeType: 'service', description: '' });

describe('drawTaps', () => {
  const info = new Map([
    ['a', gear('a', 'rack-1')],
    ['b', gear('b', 'rack-1')],
    ['c', gear('c', 'rack-2')],
  ]);

  it('marks only the gears with a tapped port on their own Rack', () => {
    const svg = svgWith(['a', 'b', 'c']);
    const taps: OpenTaps = new Map([
      ['rack-1', new Map<string, OpenTap>([['a.in', { gear: 'a', port: 'in', clear: true, expires: SOON }]])],
      ['rack-2', new Map<string, OpenTap>([['a.out', { gear: 'a', port: 'out', clear: false }]])],
    ]);
    drawTaps(svg, info, taps);
    const badges = svg.querySelectorAll('.calm-tap');
    expect(badges).toHaveLength(1);
    expect(badges[0].closest('[data-node-id]')!.getAttribute('data-node-id')).toBe('a');
    expect(badges[0].querySelector('title')!.textContent).toMatch(/^A tap is open on a\.in until .*: .* with clear values\.$/);
    expect(svg.querySelector('[data-node-id="a"]')!.classList.contains('calm-tapped')).toBe(true);
    expect(svg.querySelector('[data-node-id="c"]')!.classList.contains('calm-tapped')).toBe(false);
  });

  it('rings the dot of each tapped port', () => {
    const svg = svgWith(['a']);
    const mark = (name: string) =>
      `<g class="calm-port" data-port-id="a|${name === 'in' ? 'input' : 'output'}|${name}"><circle class="calm-port-dot" cx="5" cy="6" r="4"/></g>`;
    svg.insertAdjacentHTML('beforeend', mark('in') + mark('out'));
    drawTaps(svg, info, new Map([['rack-1', new Map<string, OpenTap>([['a.out', { gear: 'a', port: 'out', clear: false, scenarioKeepMs: 3_600_000 }]])]]));
    const rings = svg.querySelectorAll('.calm-tap-ring');
    expect(rings).toHaveLength(1);
    expect(rings[0].closest('[data-port-id]')!.getAttribute('data-port-id')).toBe('a|output|out');
    expect(rings[0].classList.contains('calm-tap-ring-rec')).toBe(true);
    expect(svg.querySelector('[data-port-id="a|input|in"]')!.classList.contains('calm-port-tapped')).toBe(false);
  });

  it('draws again over the same drawing, and clears a tap that ended', () => {
    const svg = svgWith(['a']);
    const open: OpenTaps = new Map([['rack-1', new Map<string, OpenTap>([['a.in', { gear: 'a', port: 'in', clear: false }]])]]);
    drawTaps(svg, info, open);
    drawTaps(svg, info, open);
    expect(svg.querySelectorAll('.calm-tap')).toHaveLength(1);
    drawTaps(svg, info, new Map([['rack-1', new Map<string, OpenTap>()]]));
    expect(svg.querySelectorAll('.calm-tap')).toHaveLength(0);
    expect(svg.querySelector('[data-node-id="a"]')!.classList.contains('calm-tapped')).toBe(false);
  });

  it('marks a gear whose taps only the scenario declares as REC, and as TAP when one is live', () => {
    const svg = svgWith(['a']);
    const rec: OpenTap = { gear: 'a', port: 'in', clear: false, scenarioKeepMs: 86_400_000 };
    drawTaps(svg, info, new Map([['rack-1', new Map<string, OpenTap>([['a.in', rec]])]]));
    expect(svg.querySelector('.calm-tap text')!.textContent).toBe('REC');
    drawTaps(svg, info, new Map([['rack-1', new Map<string, OpenTap>([['a.in', rec], ['a.out', { gear: 'a', port: 'out', clear: false, expires: SOON }]])]]));
    expect(svg.querySelector('.calm-tap text')!.textContent).toBe('TAP');
  });
});

describe('tapTitle', () => {
  it('says a scenario tap stores records and sends nothing live', () => {
    const tap: OpenTap = { gear: 'a', port: 'out', clear: false, scenarioKeepMs: 86_400_000, scenarioClear: true };
    expect(tapBadge(tap)).toBe('REC');
    expect(tapTitle(tap)).toBe('The scenario stores the records of a.out for 24h, with clear values. No viewer has a tap open, so no message arrives live.');
  });

  it('says a viewer cannot shorten the keep of the scenario', () => {
    const tap: OpenTap = { gear: 'a', port: 'out', clear: false, expires: SOON, scenarioKeepMs: 3_600_000 };
    expect(tapBadge(tap)).toBe('TAP');
    expect(tapTitle(tap)).toMatch(/^A tap is open on a\.out until .*: the traffic view shows its messages, masked\. The scenario also stores its records for 1h, masked\. A viewer cannot shorten or close that\.$/);
  });

  it('names a viewer keep that is longer than the scenario one', () => {
    expect(tapTitle({ gear: 'a', port: 'out', clear: false, expires: SOON, keepMs: 5_400_000 })).toMatch(/A viewer asked the Mixer to keep its records for 1h30m\.$/);
  });

  it('writes keeps as hours and minutes', () => {
    expect(keepText(86_400_000)).toBe('24h');
    expect(keepText(2_700_000)).toBe('45m');
    expect(keepText(5_400_000)).toBe('1h30m');
    expect(keepText(30_000)).toBe('30s');
  });
});

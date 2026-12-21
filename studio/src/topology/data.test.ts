import { describe, expect, it } from 'vitest';

import { gearsOf } from './data';

describe('the gears of a scenario', () => {
  it('names the ports of each gear from its wires, its declared ports and its taps', () => {
    const gears = gearsOf({
      gears: [
        { name: 'listen', type: 'tcp_server', deploy: 'rack-1' },
        { name: 'route', type: 'router', config: { ports: { inputs: ['in'], outputs: ['issuer', 'acquirer'] } } },
        { name: 'decode', type: 'codec_iso8583', taps: { audit: { keep: '1h' } } },
        { name: 'alone', type: 'log' },
      ],
      wires: [
        { from: 'listen.out', to: 'route.in' },
        { from: 'rack-1.route.issuer', to: 'decode.in' },
      ],
    });
    expect(gears.get('listen')).toMatchObject({ deploy: 'rack-1', ports: ['out'] });
    expect(gears.get('route')?.ports).toEqual(['acquirer', 'in', 'issuer']);
    expect(gears.get('decode')?.ports).toEqual(['audit', 'in']);
    // A gear the scenario wires to nothing still has the two common ports.
    expect(gears.get('alone')?.ports).toEqual(['in', 'out']);
  });

  it('reads no gear from no scenario', () => {
    expect(gearsOf(null).size).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';

import { switchedPoints, trafficPath } from './TrafficNav';

describe('moving between one Rack and every Rack', () => {
  it('keeps the ports the other view can show', () => {
    expect(switchedPoints('rack-1', '', ['a.in', 'b.out'])).toEqual(['rack-1/a.in', 'rack-1/b.out']);
    expect(switchedPoints('', 'rack-2', ['rack-1/a.in', 'rack-2/b.out'])).toEqual(['b.out']);
    expect(switchedPoints('rack-1', 'rack-2', ['a.in'])).toEqual([]);
  });

  it('writes the address of the traffic', () => {
    expect(trafficPath('', ['rack-1/a.in'])).toBe('/traffic?port=rack-1%2Fa.in');
    expect(trafficPath('rack 1')).toBe('/traffic/rack%201');
  });
});

import { describe, expect, it } from 'vitest';

import { rackState, type Rack } from './state';

const rack = (over: Partial<Rack>): Rack => ({ name: 'r', status: 'active', online: true, ...over });

describe('rackState', () => {
  it('shows presence for an active Rack', () => {
    expect(rackState(rack({}))).toBe('online');
    expect(rackState(rack({ online: false }))).toBe('offline');
  });
  it('shows the decision for a Rack that waits or is suspended, whatever its presence', () => {
    expect(rackState(rack({ status: 'pending', online: true }))).toBe('pending');
    expect(rackState(rack({ status: 'inactive', online: true }))).toBe('suspended');
    expect(rackState(rack({ status: 'inactive', online: false }))).toBe('suspended');
  });
});

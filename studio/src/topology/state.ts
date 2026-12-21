import type { components } from '../api/schema';

export type Rack = components['schemas']['api.RackResponse'];

// How often Studio asks the Mixer for the Racks. It is shown on screen.
export const RACK_POLL_MS = 5000;

export type RackState = 'online' | 'offline' | 'pending' | 'suspended';

export const STATE_LABEL: Record<RackState, string> = {
  online: 'Online',
  offline: 'Offline',
  pending: 'Waiting for approval',
  suspended: 'Suspended',
};

// The legend and the side panel say the state in words as well, so the
// drawing does not rely on hue alone.
export const STATE_COLOR: Record<RackState, string> = {
  online: '#16a34a',
  offline: '#6b7280',
  pending: '#d97706',
  suspended: '#dc2626',
};

// The Mixer says whether a heartbeat arrived within registry.liveness_ttl
// (`online`) and what an operator decided (`status`). A Rack that is waiting
// or suspended shows that; an active one shows its presence.
export function rackState(rack: Rack): RackState {
  if (rack.status === 'pending') return 'pending';
  if (rack.status === 'inactive') return 'suspended';
  return rack.online ? 'online' : 'offline';
}

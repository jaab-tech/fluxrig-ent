import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import type { TrafficRecord } from './data';
import { RecordActions } from './Detail';

// A plug-in that acts on an ISO 8583 record with a raw frame only.
vi.mock('../plugins', async () => {
  const { Link } = await import('react-router');
  return {
    PLUGINS: [
      { name: 'none' },
      {
        name: 'test',
        recordActions: [(rec: TrafficRecord) => (rec.raw_hex && rec.mti ? <Link to="/plugged">Act on the frame</Link> : null)],
      },
    ],
  };
});

const rec = (over: Partial<TrafficRecord>) => ({ rack: 'r', gear: 'g', port: 'in', time: '2026-12-23T10:00:00Z', ...over }) as TrafficRecord;

describe('the actions a plug-in adds under a raw frame', () => {
  it('shows the action for a record it applies to', () => {
    render(
      <MemoryRouter>
        <RecordActions rec={rec({ raw_hex: '30323030', mti: '0200' })} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: 'Act on the frame' }).getAttribute('href')).toBe('/plugged');
  });

  it('shows nothing for a record it does not apply to', () => {
    render(
      <MemoryRouter>
        <RecordActions rec={rec({})} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });
});

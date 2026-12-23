import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TapManagerPage, tapRows } from './TapManager';
import type { OpenTaps } from './openTaps';

type Call = { method: string; path: string };

let calls: Call[];
let open: boolean;

beforeEach(() => {
  calls = [];
  open = true;
  vi.stubGlobal('fetch', async (r: Request) => {
    const path = new URL(r.url).pathname;
    calls.push({ method: r.method, path });
    if (path === '/api/v1/racks') return Response.json([{ name: 'rack-1', status: 'active', machine_id: 'm1' }, { name: 'rack-off', status: 'inactive' }]);
    if (path === '/api/v1/racks/rack-1/taps')
      return Response.json({
        rack: 'rack-1',
        taps: open ? [{ gear: 'codec', port: 'in', clear: false, expires: '2026-12-20T10:05:00Z', viewers: 2, keep_ms: 3_600_000 }] : [],
      });
    if (path === '/api/v1/taps/storage')
      return Response.json({
        max_keep: '24h',
        max_rows: 1000000,
        ports: [
          { rack: 'rack-1', gear: 'codec', port: 'in', rows: 40, bytes: 2048, oldest: '2026-12-20T09:00:00Z' },
          { rack: 'rack-1', gear: 'codec', port: 'out', rows: 10, bytes: 1024, oldest: '2026-12-20T08:00:00Z' },
        ],
      });
    if (path === '/api/v1/racks/rack-1/gears/codec/ports/in/tap' && r.method === 'DELETE') {
      open = false;
      return Response.json({ rack: 'rack-1', taps: [] });
    }
    return new Response('not found', { status: 404 });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('the rows of the taps page', () => {
  it('joins the open taps and the stored records by port', () => {
    const taps: OpenTaps = new Map([['rack-1', new Map([['codec.in', { gear: 'codec', port: 'in', clear: false, expires: 'x' }]])]]);
    const rows = tapRows(taps, {
      ports: [
        { rack: 'rack-1', gear: 'codec', port: 'in', rows: 4, bytes: 10, oldest: '2026-12-20T09:00:00Z' },
        { rack: 'rack-1', gear: 'codec', port: 'in', rows: 1, bytes: 5, oldest: '2026-12-20T08:00:00Z' },
        { rack: 'rack-1', gear: 'a', port: 'out', rows: 2, bytes: 1 },
      ],
    });
    expect(rows.map((r) => `${r.gear}.${r.port}`)).toEqual(['a.out', 'codec.in']);
    expect(rows[1]).toMatchObject({ rows: 5, bytes: 15, oldest: '2026-12-20T08:00:00Z' });
    expect(rows[1].tap?.expires).toBe('x');
    expect(rows[0].tap).toBeUndefined();
  });
});

describe('the taps page', () => {
  it('lists the taps of the active Racks with their viewers and what is stored, and closes the viewers part after a confirmation', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <TapManagerPage />
      </MemoryRouter>,
    );
    const table = await screen.findByRole('table', { name: 'Taps' });
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(3));
    // The stored records and the open taps come from two requests: the rows
    // can show before the taps do, so wait for the open tap as well.
    await waitFor(() => expect(within(within(table).getAllByRole('row')[1]).getByText('TAP')).toBeTruthy());
    const [, inRow, outRow] = within(table).getAllByRole('row');
    expect(inRow.textContent).toContain('rack-1/codec.in');
    expect(within(inRow).getByText('2')).toBeTruthy();
    expect(inRow.textContent).toContain('masked');
    expect(outRow.textContent).toContain('closed');
    expect(within(outRow).queryByRole('button', { name: 'Close' })).toBeNull();
    expect(screen.getByText(/50 records stored, 3.0 KiB, at most 1,000,000, kept at most 24h/)).toBeTruthy();
    // Only the active Rack is asked.
    expect(calls.some((c) => c.path === '/api/v1/racks/rack-off/taps')).toBe(false);

    await user.click(within(inRow).getByRole('button', { name: 'Close' }));
    const dialog = screen.getByRole('dialog', { name: 'Close the tap on rack-1/codec.in' });
    expect(dialog.textContent).toContain('2 of them');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(await screen.findByText("Closed the viewers' tap on rack-1/codec.in.")).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/racks/rack-1/gears/codec/ports/in/tap')).toBe(true);
    await waitFor(() => expect(within(screen.getByRole('table', { name: 'Taps' })).getAllByText('closed')).toHaveLength(2));
  });
});

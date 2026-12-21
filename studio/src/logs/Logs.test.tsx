import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LogStats } from '../mixer/data';

import { CUSTOM, filtersOf, fromLocalInput, groups, LogLines, LogsPage, LogsProvider, matches, paramsOf, toLocalInput, totalOf } from './Logs';

const MIXER_ID = 'mixer-id';
const FLUX_ID = '01a28a44-70f5-79d9-8937-426ee2a2e328';

function mixer() {
  const asked: string[] = [];
  const state = { lines: 3 };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    asked.push(url.pathname + url.search);
    switch (url.pathname) {
      case '/api/v1/health':
        return Response.json({ status: 'ok', entity_id: MIXER_ID });
      case '/api/v1/racks':
        return Response.json([{ name: 'rack-a', status: 'active', online: true }]);
      case '/api/v1/entities/stats':
        return Response.json([{ entity_id: MIXER_ID, entity_name: 'mixer-1', metrics: {} }]);
      case '/api/v1/topology/status':
        return Response.json({});
      case '/api/v1/telemetry/logs/stats':
        return Response.json({
          since: '2026-12-15T09:00:00Z',
          total: 3510,
          by_severity: { INFO: 3500, ERROR: 10 },
          entities: [
            { entity_name: 'rack-a', total: 600, by_severity: { INFO: 600 } },
            { entity_name: 'issuer', total: 2900, by_severity: { INFO: 2890, ERROR: 10 } },
            { entity_name: 'mixer-1', total: 10, by_severity: { INFO: 10 } },
          ],
        });
      case '/api/v1/telemetry/logs': {
        const n = Math.min(state.lines, Number(url.searchParams.get('limit')));
        return Response.json(
          Array.from({ length: n }, (_, i) => ({
            timestamp: `2026-12-15T09:0${i}:00Z`,
            entity_name: 'issuer',
            severity: i === 0 ? 'ERROR' : 'INFO',
            body: i === 0 ? 'decline from the issuer' : `message ${i}`,
            attributes: i === 2 ? { stan: `00012${i}`, flux_id: FLUX_ID } : { stan: `00012${i}` },
          })),
        );
      }
    }
    return new Response('not found', { status: 404 });
  };
  return { asked, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function Where() {
  const l = useLocation();
  return <output aria-label="address">{l.pathname + l.search}</output>;
}

function screenAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/logs/*"
          element={
            <LogsProvider>
              <Routes>
                <Route index element={<LogsPage />} />
                <Route path="lines" element={<LogLines />} />
              </Routes>
            </LogsProvider>
          }
        />
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

const asked = (prefix: string) => server.asked.filter((a) => a.startsWith(prefix));

describe('the logs', () => {
  it('counts the window by entity, the Mixer and the Racks first', async () => {
    screenAt('/logs?since=3h');
    const table = await screen.findByRole('table', { name: 'Sources of logs' });
    const order = within(table)
      .getAllByRole('row')
      .map((r) => r.textContent ?? '');
    const at = (text: string) => order.findIndex((t) => t.includes(text));
    // Grouped by role: the Mixer, then the Racks, then the gears.
    expect(at('mixer-1')).toBeLessThan(at('rack-a'));
    expect(at('rack-a')).toBeLessThan(at('issuer'));
    expect(order[at('issuer')]).toContain('10');
    expect(screen.getByText(/3,510 lines in the last 3 hours/)).toBeInTheDocument();
    expect(server.asked).toContain('/api/v1/telemetry/logs/stats?since=3h');
  });

  it('opens the lines of an entity, one page at a time', async () => {
    screenAt('/logs');
    const table = await screen.findByRole('table', { name: 'Sources of logs' });
    await userEvent.click(within(table).getByRole('button', { name: 'Show issuer' }));
    await userEvent.click(within(screen.getByRole('complementary', { name: 'Details' })).getByRole('link', { name: 'Read its lines' }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer');
    const lines = await screen.findByLabelText('Log lines');
    expect(within(lines).getAllByRole('listitem')).toHaveLength(3);
    expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&entity=issuer&limit=100');
    // The crumb leads back to the counts, with the sources chosen.
    expect(screen.getByRole('link', { name: 'Logs' })).toHaveAttribute('href', '/logs?entity=issuer');
  });

  it('ticks sources on the counts and reads them together', async () => {
    screenAt('/logs');
    await screen.findByRole('table', { name: 'Sources of logs' });
    await userEvent.click(screen.getByLabelText('Read issuer with the other sources ticked'));
    await userEvent.click(screen.getByLabelText('Read rack-a with the other sources ticked'));
    await userEvent.click(screen.getByRole('link', { name: 'Read the 2 sources ticked' }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&entity=rack-a');
  });

  it('reads several sources together', async () => {
    screenAt('/logs/lines');
    await screen.findByLabelText('Log lines');
    await userEvent.click(screen.getByText('Sources: Every source'));
    await userEvent.click(await screen.findByLabelText('Read issuer with the other sources ticked'));
    await userEvent.click(screen.getByLabelText('Read rack-a with the other sources ticked'));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&entity=rack-a');
    await waitFor(() => expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&entity=issuer&entity=rack-a&limit=100'));
    expect(screen.getByRole('heading', { name: 'Logs of 2 sources' })).toBeInTheDocument();
  });

  it('filters by the severity pills, with their counts', async () => {
    screenAt('/logs/lines?entity=issuer');
    const pills = await screen.findByRole('group', { name: 'Severities' });
    await waitFor(() => expect(within(pills).getByRole('button', { name: /ERROR 10/ })).toBeInTheDocument());
    await userEvent.click(within(pills).getByRole('button', { name: /ERROR/ }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&level=ERROR');
    expect(within(pills).getByRole('button', { name: /ERROR/ })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&entity=issuer&level=ERROR&limit=100'));
  });

  it('searches on the Mixer when the operator presses Enter', async () => {
    screenAt('/logs/lines?entity=issuer');
    await screen.findByLabelText('Log lines');
    await userEvent.type(screen.getByLabelText('Search the lines'), 'decline{Enter}');
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&q=decline');
    await waitFor(() => expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&q=decline&entity=issuer&limit=100'));
    expect(server.asked).toContain('/api/v1/telemetry/logs/stats?since=1h&q=decline');
  });

  it('pages through the lines, with the total from the counts', async () => {
    screenAt('/logs/lines?entity=issuer');
    await screen.findByLabelText('Log lines');
    const pages = screen.getAllByRole('navigation', { name: 'Pages' })[0];
    await waitFor(() => expect(within(pages).getByText('Page 1 of 29')).toBeInTheDocument());
    await userEvent.click(within(pages).getByRole('button', { name: 'Next page' }));
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&page=2');
    await waitFor(() => expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&entity=issuer&limit=100&offset=100'));
    expect(await screen.findByLabelText('Lines shown')).toHaveTextContent('Lines 101 to 103 of 2,900.');
  });

  it('orders the lines on the Mixer, and a new filter goes back to the first page', async () => {
    screenAt('/logs/lines?entity=issuer&page=3');
    await screen.findByLabelText('Log lines');
    await userEvent.selectOptions(screen.getByLabelText('Order'), 'oldest');
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&order=oldest');
    await waitFor(() => expect(server.asked).toContain('/api/v1/telemetry/logs?since=1h&entity=issuer&order=oldest&limit=100'));
  });

  it('adds a filter from an attribute of a line', async () => {
    screenAt('/logs/lines?entity=issuer');
    const lines = await screen.findByLabelText('Log lines');
    await userEvent.click(within(lines).getByText('message 1'));
    await userEvent.click(within(lines).getAllByRole('button', { name: 'Filter' })[1]);
    expect(screen.getByLabelText('address').textContent).toBe('/logs/lines?entity=issuer&attr=stan%3D000121');
    await waitFor(() => expect(asked('/api/v1/telemetry/logs?').some((a) => a.includes('attr=stan%3D000121'))).toBe(true));
  });

  it('opens the page of the message from the flux_id of a line', async () => {
    screenAt('/logs/lines?entity=issuer');
    const lines = await screen.findByLabelText('Log lines');
    await userEvent.click(within(lines).getByText('message 2'));
    const link = within(lines).getByRole('link', { name: FLUX_ID });
    expect(link).toHaveAttribute('title', 'Open the message');
    await userEvent.click(link);
    expect(screen.getByLabelText('address').textContent).toBe(`/id/${FLUX_ID}`);
  });

  it('reads a custom range', async () => {
    screenAt('/logs/lines?since=custom&from=2026-12-15T09%3A00%3A00Z&to=2026-12-15T10%3A00%3A00Z');
    await screen.findByLabelText('Log lines');
    expect(server.asked).toContain('/api/v1/telemetry/logs?since=2026-12-15T09%3A00%3A00Z&until=2026-12-15T10%3A00%3A00Z&limit=100');
    expect(screen.getByLabelText('From')).toBeInTheDocument();
  });
});

describe('the helpers', () => {
  it('groups the entities', () => {
    const g = groups([{ entity_name: 'gear' }, { entity_name: 'm' }, { entity_name: 'r' }], 'm', new Set(['r']));
    expect(g.map((x) => [x.label, x.entities.map((e) => e.entity_name)])).toEqual([
      ['Mixer', ['m']],
      ['Racks', ['r']],
      ['Gears and others', ['gear']],
    ]);
  });
  it('matches a line by body or attribute, whatever the case', () => {
    const line = { body: 'Decline', attributes: { rc: '05' } };
    expect(matches(line, 'decl')).toBe(true);
    expect(matches(line, '"rc"')).toBe(true);
    expect(matches(line, 'approve')).toBe(false);
    expect(matches(line, '')).toBe(true);
  });
  it('writes back the filters it reads, without the defaults', () => {
    const q = 'since=custom&from=2026-12-15T09%3A00%3A00Z&entity=a&entity=b&level=ERROR&q=x&msg=m&trace=t&attr=k%3Dv&order=level&size=50&page=2';
    expect(paramsOf(filtersOf(new URLSearchParams(q))).toString()).toBe(q);
    expect(paramsOf(filtersOf(new URLSearchParams('since=1h&size=100&page=1&order=newest'))).toString()).toBe('');
    expect(filtersOf(new URLSearchParams('size=7&page=-1'))).toMatchObject({ size: 100, page: 1 });
    expect(filtersOf(new URLSearchParams(`since=${CUSTOM}`)).since).toBe(CUSTOM);
  });
  it('totals the chosen sources at the chosen levels, WARNING under WARN', () => {
    const stats: LogStats = {
      total: 16,
      by_severity: { INFO: 10, WARNING: 4, ERROR: 2 },
      entities: [
        { entity_name: 'a', total: 12, by_severity: { INFO: 8, WARNING: 4 } },
        { entity_name: 'b', total: 4, by_severity: { INFO: 2, ERROR: 2 } },
      ],
    };
    const f = filtersOf(new URLSearchParams());
    expect(totalOf(stats, f)).toBe(16);
    expect(totalOf(stats, { ...f, entities: ['a'] })).toBe(12);
    expect(totalOf(stats, { ...f, entities: ['a'], levels: ['WARN'] })).toBe(4);
    expect(totalOf(stats, { ...f, levels: ['ERROR', 'WARN'] })).toBe(6);
    expect(totalOf(null, f)).toBeNull();
  });
  it('converts a time to the field of the browser and back', () => {
    const iso = '2026-12-15T09:30:00Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
    expect(toLocalInput('')).toBe('');
    expect(fromLocalInput('not a time')).toBe('');
  });
});

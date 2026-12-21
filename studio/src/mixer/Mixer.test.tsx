import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bySeverity, bytes, kindCount, plural, severityBadge } from './format';
import { MAX_POINTS, RECORD_COUNTERS } from './data';
import { MixerPage, MixerSummary } from './Mixer';

const MIXER_ID = '01a2792d-d9c5-7729-b8c9-a45576021be7';

function mixer() {
  const state = {
    telemetry: 'kept' as 'kept' | 'elsewhere',
    lease: undefined as number | undefined,
    seals: [1, 2, 3],
    failures: [0, 1, 0],
    tapStore: true,
    stored: [
      { rack: 'rack-switch', gear: 'decode-reply', port: 'in', files: 7, bytes: 41087, rows: 140, oldest: '2026-12-18T02:20:43Z', newest: '2026-12-18T02:21:18Z' },
      { rack: 'rack-issuer', gear: 'decode-request', port: 'out', files: 1, bytes: 5305, rows: 20, oldest: '2026-12-18T02:21:18Z', newest: '2026-12-18T02:21:18Z' },
    ],
  };
  const asked: string[] = [];
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    asked.push(url.pathname + url.search);
    switch (url.pathname) {
      case '/api/v1/taps/storage':
        if (!state.tapStore) return new Response('tap.store.enabled is off', { status: 501 });
        return Response.json({ max_keep: '24h', max_rows: 1000000, ports: state.stored });
      case '/api/v1/taps/records': {
        if (request.method !== 'DELETE') break;
        const gear = url.searchParams.get('gear');
        const port = url.searchParams.get('port');
        const gone = state.stored.filter((g) => gear === null || (g.gear === gear && g.port === port));
        state.stored = state.stored.filter((g) => !gone.includes(g));
        return Response.json({ rows: gone.reduce((n, g) => n + g.rows, 0) });
      }
      case '/api/v1/health':
        return Response.json({ status: 'ok', version: 'v0.19.0', machine_id: 'm', entity_id: MIXER_ID });
      case '/api/v1/topology/status':
        return Response.json({ sync_status: 'synchronized', active_scenario: 'switch', active_ver: '1.0.0', racks_total: 2 });
      case '/api/v1/racks':
        return Response.json([
          { name: 'rack-a', status: 'active', online: true },
          { name: 'rack-b', status: 'active', online: false },
        ]);
      case '/api/v1/entities/stats': {
        const metrics: Record<string, { value: number }> = { 'flux.mixer.record.entries': { value: 0 } };
        if (state.lease !== undefined) metrics['flux.mixer.lease.held'] = { value: state.lease };
        return Response.json([
          { entity_id: 'other', entity_name: 'rack-a', metrics: {} },
          { entity_id: MIXER_ID, entity_name: 'mixer-1', metrics },
        ]);
      }
      case '/api/v1/telemetry/metrics': {
        if (state.telemetry === 'elsewhere') return new Response('telemetry is sent to the OpenTelemetry collector', { status: 501 });
        const points = url.searchParams.getAll('name').flatMap((name) => {
          const values = name === 'flux.mixer.record.seals' ? state.seals : name === 'flux.mixer.record.seal_failures' ? state.failures : [0];
          return values.map((value) => ({ name, value }));
        });
        return Response.json(points);
      }
      case '/api/v1/telemetry/logs/stats':
        return Response.json({
          since: '2026-12-15T09:00:00Z',
          total: 70,
          by_severity: { INFO: 64, WARN: 4, ERROR: 2 },
          entities: [
            { entity_name: 'rack-a', total: 60, by_severity: { INFO: 60 } },
            { entity_name: 'issuer', total: 10, by_severity: { INFO: 4, WARN: 4, ERROR: 2 } },
          ],
        });
      case '/api/v1/store/stats':
        return Response.json({
          kinds: [
            { kind: 'spec', names: 4, versions: 5, bytes: 45644 },
            { kind: 'scenario', names: 1, versions: 2, bytes: 2523 },
            { kind: 'wasm', names: 0, versions: 0, bytes: 0, error: 'the bus is down' },
          ],
        });
    }
    return new Response('not found', { status: 404 });
  };
  return { state, asked, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const panel = () =>
  render(
    <MemoryRouter>
      <MixerSummary />
    </MemoryRouter>,
  );

const page = (path = '/mixer') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <MixerPage />
    </MemoryRouter>,
  );

describe('the Mixer panel', () => {
  it('shows the status, with the Racks online of the total', async () => {
    panel();
    const dl = await screen.findByLabelText('Mixer status');
    expect(within(dl).getByText('ok')).toBeInTheDocument();
    expect(within(dl).getByText('v0.19.0')).toBeInTheDocument();
    expect(within(dl).getByText('mixer-1')).toBeInTheDocument();
    expect(within(dl).getByText('switch 1.0.0')).toBeInTheDocument();
    expect(within(dl).getByText('1 of 2')).toBeInTheDocument();
    // A single Mixer reports no lease, and the panel says nothing of one.
    expect(within(dl).queryByText('Write lease')).toBeNull();
  });

  it('shows the lease when the Mixer reports one', async () => {
    server.state.lease = 1;
    panel();
    const dl = await screen.findByLabelText('Mixer status');
    expect(within(dl).getByText('Write lease')).toBeInTheDocument();
    expect(within(dl).getByText('held')).toBeInTheDocument();
  });

  it('adds up the counters of the audit trail over the hour, of this Mixer, failures in red', async () => {
    panel();
    const dl = await screen.findByLabelText('Audit trail counters');
    expect(within(dl).getByText('6')).toBeInTheDocument();
    const failures = within(dl).getByText('Seal failures').nextElementSibling as HTMLElement;
    expect(failures.textContent).toBe('1');
    expect(failures.querySelector('.text-error')).not.toBeNull();
    const reads = server.asked.filter((a) => a.startsWith('/api/v1/telemetry/metrics'));
    expect(reads).toHaveLength(1);
    const read = new URL(reads[0], 'http://x').searchParams;
    expect(read.getAll('name')).toEqual(RECORD_COUNTERS.map((c) => c.name));
    expect(read.get('entity')).toBe('mixer-1');
    expect(read.get('since')).toBe('1h');
    expect(read.get('limit')).toBe(String(MAX_POINTS));
  });

  it('says so when the telemetry goes to a collector', async () => {
    server.state.telemetry = 'elsewhere';
    panel();
    expect(await screen.findByText(/keeps no counters/)).toBeInTheDocument();
  });

  it('counts the logs of the hour and links the entities with errors to their lines', async () => {
    panel();
    const sev = await screen.findByLabelText('Logs by severity');
    expect(
      within(sev)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['ERROR 2', 'WARN 4', 'INFO 64']);
    const troubled = screen.getByLabelText('Entities with errors');
    const link = within(troubled).getByRole('link', { name: 'issuer' });
    expect(link.getAttribute('href')).toBe('/logs/lines?since=1h&level=ERROR&entity=issuer');
    expect(within(troubled).getByText('2 errors')).toBeInTheDocument();
  });

  it('totals the store, and says which kind cannot be read', async () => {
    panel();
    const table = await screen.findByLabelText('Store totals');
    expect(within(table).getByText('44.6 KiB')).toBeInTheDocument();
    expect(within(table).getByText('cannot be read').getAttribute('title')).toBe('the bus is down');
  });
});

describe('the tap records of the Mixer', () => {
  it('shows what the Mixer stores by port, and removes the records of one port after asking', async () => {
    panel();
    const table = await screen.findByLabelText('Stored tap records');
    expect(within(table).getByRole('link', { name: 'decode-reply.in' }).getAttribute('href')).toBe('/traffic/rack-switch?port=decode-reply.in');
    expect(within(table).getByText(/rack-switch, 140 records/)).toBeInTheDocument();
    expect(screen.getByText(/160 records, 45\.3 KiB\. The Mixer keeps a record for at most 24h/)).toBeInTheDocument();

    await userEvent.click(within(table).getByRole('button', { name: 'Remove the stored records of decode-reply.in on rack-switch' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove the stored records' });
    expect(within(dialog).getByText('Remove the stored records of decode-reply.in on rack-switch?')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed 140 records: the stored records of decode-reply.in on rack-switch.')).toBeInTheDocument();
    expect(server.asked).toContain('/api/v1/taps/records?rack=rack-switch&gear=decode-reply&port=in');
    expect(await screen.findByText(/^20 records/)).toBeInTheDocument();
  });

  it('removes every record only with all=true', async () => {
    panel();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove every stored record' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed 160 records: every stored tap record.')).toBeInTheDocument();
    expect(server.asked).toContain('/api/v1/taps/records?all=true');
  });

  it('says so when the Mixer stores no tap records', async () => {
    server.state.tapStore = false;
    panel();
    expect(await screen.findByText('The Mixer stores no tap records: tap.store.enabled is off.')).toBeInTheDocument();
  });
});

describe('formatting', () => {
  it('writes sizes for a person', () => {
    expect(bytes(512)).toBe('512 B');
    expect(bytes(45644)).toBe('44.6 KiB');
    expect(bytes(3 * 1024 * 1024)).toBe('3.0 MiB');
    expect(bytes(undefined)).toBe('0 B');
  });
  it('orders severities from the worst', () => {
    expect(bySeverity({ INFO: 1, ERROR: 2, DEBUG: 3, WARN: 4, ODD: 5 }).map(([s]) => s)).toEqual(['ERROR', 'WARN', 'INFO', 'DEBUG', 'ODD']);
  });
  it('counts with the right noun', () => {
    expect(plural(1, 'error')).toBe('1 error');
    expect(plural(1200, 'error')).toBe('1,200 errors');
    expect(kindCount('spec', 1)).toBe('1 spec version');
    expect(kindCount('wasm', 0)).toBe('0 Wasm modules');
  });
  it('colours errors and warnings', () => {
    expect(severityBadge('error')).toBe('badge-error');
    expect(severityBadge('WARN')).toBe('badge-warning');
    expect(severityBadge('DEBUG')).toBe('badge-ghost');
  });
});

describe('the Mixer page', () => {
  it('lists the Racks, the metrics of the Mixer and the log lines of every entity', async () => {
    page();
    const racks = await screen.findByRole('table', { name: 'Racks' });
    expect(within(racks).getByRole('link', { name: 'rack-a' }).getAttribute('href')).toBe('/traffic/rack-a');
    expect(within(racks).getByText('offline')).toBeInTheDocument();
    const metrics = await screen.findByRole('table', { name: 'Metrics of this Mixer' });
    expect(within(metrics).getByText('record.entries')).toBeInTheDocument();
    const logs = await screen.findByRole('table', { name: 'Log lines by entity' });
    // The entity with errors comes first, and its errors open its lines.
    const rows = within(logs).getAllByRole('row');
    expect(within(rows[1]).getByRole('link', { name: 'issuer' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('link', { name: '2' }).getAttribute('href')).toBe('/logs/lines?since=1h&level=ERROR&entity=issuer');
  });

  it('reads the totals over the window the operator picks', async () => {
    const user = userEvent.setup();
    page();
    await screen.findByLabelText('Audit trail counters');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Window of the totals' }), '6h');
    expect(await screen.findByRole('region', { name: 'Audit trail, last 6 hours' })).toBeInTheDocument();
    await waitFor(() => expect(server.asked.some((a) => a.startsWith('/api/v1/telemetry/metrics') && a.includes('since=6h'))).toBe(true));
    await waitFor(() => expect(server.asked.some((a) => a.startsWith('/api/v1/telemetry/logs/stats') && a.includes('since=6h'))).toBe(true));
  });
});

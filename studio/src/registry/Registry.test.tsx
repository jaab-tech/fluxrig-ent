import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { OldRegistryAddress, RegistryPage, RegistryProvider } from './Registry';

const RACK = '0190f0a0-0000-7000-8000-000000000004';
const SCEN = '0190f0a0-0000-7000-8000-00000000000a';
const GEAR = '0190f0a0-0000-7000-8000-000000000005';
const PORT = '0190f0a0-0000-7000-8000-000000000007';

function mixer() {
  const state = { registry: 'ready' as 'ready' | 'down' };
  const respond = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    switch (path) {
      case '/api/v1/registry':
        if (state.registry === 'down') return new Response('the bus is down', { status: 503 });
        return Response.json({
          active: { name: 'showcase', version: 'v2.3.1', activated_at: Date.UTC(2026, 11, 19, 9, 38, 32) * 1e6 },
          nodes: [
            { entity_id: RACK, type: 'RACK', type_id: 4, machine_id: 'm-switch', name: 'rack-switch', status: 'active', version: 'v0.18.0', online: true, ip: '10.0.0.2', port: 9000 },
            { entity_id: 'r2', type: 'RACK', type_id: 4, kind: 'robot-runner', name: 'runner-a', status: 'active', online: false },
          ],
          scenario: [
            { entity_id: SCEN, type: 'SCENARIO', type_id: 10, name: 'showcase', version: 'v2.3.1' },
            { entity_id: GEAR, type: 'GEAR', type_id: 5, name: 'decode-request', machine_id: 'm-switch', attributes: { gear_type: 'iso8583', scenario_id: SCEN, mode: 'server' } },
            { entity_id: PORT, type: 'PORT_OUTPUT', type_id: 7, name: 'out', attributes: { gear: GEAR } },
          ],
          problems: [],
        });
      case '/api/v1/entities/stats': {
        const now = new Date().toISOString();
        return Response.json([
          { entity_id: GEAR, entity_name: 'decode-request', metrics: { 'flux.gear.messages_in': { value: 10, timestamp: now }, 'flux.gear.messages_out': { value: 5, timestamp: now } } },
        ]);
      }
      case '/api/v1/gears':
        return Response.json([
          { type: 'iso8583', category: 'protocol', status: 'stable', summary: 'ISO 8583 codec', doc_slug: 'codec-iso8583', ports: [{ name: 'in', dir: 'input', role: 'bytes' }], config_schema: '{"type":"object"}' },
          { type: 'bento', category: 'io', status: 'beta' },
        ]);
      case '/api/v1/wasm/catalog':
        return Response.json([{ hash: 'f'.repeat(64), size_bytes: 4096, status: 'Trusted: acme' }]);
    }
    return new Response('not found', { status: 404 });
  };
  return { state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});
afterEach(() => vi.unstubAllGlobals());

function Where() {
  const l = useLocation();
  return <output aria-label="Address">{l.pathname + l.search}</output>;
}

function at(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <RegistryProvider>
          <Routes>
            <Route path="/registry" element={<RegistryPage />} />
            <Route path="/registry/entity/:id" element={<OldRegistryAddress view="entities" />} />
            <Route path="/registry/gear/:id" element={<OldRegistryAddress view="types" />} />
          </Routes>
          <Where />
        </RegistryProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const table = () => screen.findByRole('table', { name: 'Registry entities' });
const names = (t: HTMLElement) => within(t).getAllByRole('button', { name: /^Show / }).map((b) => b.textContent);
const details = () => screen.getByRole('complementary', { name: 'Details' });

describe('the registry table', () => {
  it('lists the nodes and the scenario entities, with where they run and their traffic', async () => {
    at('/registry');
    const t = await table();
    expect(names(t)).toEqual(['decode-request', 'out', 'rack-switch', 'runner-a', 'showcase']);
    const gear = within(t).getByRole('button', { name: 'Show decode-request' }).closest('tr')!;
    expect(within(gear).getByText('rack-switch')).toBeInTheDocument();
    expect(within(gear).getByText('iso8583')).toBeInTheDocument();
    expect(await within(gear).findByText('2.00')).toBeInTheDocument();
    expect(within(gear).getByText('1.00')).toBeInTheDocument();
    const rack = within(t).getByRole('button', { name: 'Show rack-switch' }).closest('tr')!;
    expect(within(rack).getByText('online')).toBeInTheDocument();
    expect(within(screen.getByLabelText('Active scenario')).getByRole('link', { name: 'showcase:v2.3.1' })).toHaveAttribute('href', '/scenarios/showcase?v=v2.3.1');
  });

  it('sorts by a column, and the other way on a second click', async () => {
    const user = userEvent.setup();
    at('/registry');
    const t = await table();
    await user.click(within(t).getByRole('button', { name: /^Type/ }));
    expect(within(t).getByRole('columnheader', { name: /^Type/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(names(t)).toEqual(['decode-request', 'out', 'rack-switch', 'runner-a', 'showcase']);
    await user.click(within(t).getByRole('button', { name: /^Type/ }));
    expect(within(t).getByRole('columnheader', { name: /^Type/ })).toHaveAttribute('aria-sort', 'descending');
    expect(names(t)).toEqual(['showcase', 'runner-a', 'rack-switch', 'out', 'decode-request']);
  });

  it('filters by text and by type, and groups by a column', async () => {
    const user = userEvent.setup();
    at('/registry');
    const t = await table();
    await user.type(screen.getByRole('searchbox', { name: 'Filter the table' }), GEAR);
    expect(names(t)).toEqual(['decode-request']);
    await user.clear(screen.getByRole('searchbox', { name: 'Filter the table' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'Racks');
    expect(names(t)).toEqual(['rack-switch']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), '');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'presence');
    const groups = within(t).getAllByRole('rowheader').map((h) => h.textContent);
    expect(groups).toEqual(['offline (1)', 'online (1)', 'None (3)']);
    expect(screen.getByLabelText('Address').textContent).toContain('group=presence');
    // By type, each kind of entity of the scenario is a group of its own.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'group');
    const byType = within(t).getAllByRole('rowheader').map((h) => h.textContent);
    expect(byType).toEqual(expect.arrayContaining(['Racks (1)', 'Robot runners (1)', 'Scenarios (1)', 'Gears (1)', 'Output ports (1)']));
    expect(byType.some((g) => g?.startsWith('Other nodes'))).toBe(false);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'Gears');
    expect(names(t)).toEqual(['decode-request']);
  });

  it('shows the details of a selected row beside the table, with links that select another row', async () => {
    const user = userEvent.setup();
    at('/registry');
    const t = await table();
    // The table has the whole width until a row is selected.
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
    expect(screen.getByText('Select a row to see its details beside the table.')).toBeInTheDocument();
    await user.click(within(t).getByRole('button', { name: 'Show out' }));
    expect(within(t).getByRole('button', { name: 'Show out' })).toHaveAttribute('aria-pressed', 'true');
    const dl = within(details()).getByLabelText('Registry entity');
    expect(within(details()).getByRole('heading', { name: 'out Output port' })).toBeInTheDocument();
    await user.click(within(dl).getByRole('link', { name: 'decode-request' }));
    const gear = within(details()).getByLabelText('Registry entity');
    expect(within(gear).getByText('rack-switch')).toBeInTheDocument();
    const typeLink = new URL(within(gear).getByRole('link', { name: 'iso8583' }).getAttribute('href')!, 'http://x');
    expect([typeLink.pathname, typeLink.searchParams.get('view'), typeLink.searchParams.get('id')]).toEqual(['/registry', 'types', 'iso8583']);
    expect(within(gear).getByRole('link', { name: 'showcase' }).getAttribute('href')).toContain(`id=${SCEN}`);
  });

  it('lists the gear types and the Wasm modules, each with its details', async () => {
    const user = userEvent.setup();
    at('/registry/gear/iso8583');
    const types = await screen.findByRole('table', { name: 'Gear types' });
    expect(within(types).getByRole('button', { name: 'Show iso8583' })).toHaveAttribute('aria-pressed', 'true');
    const dl = within(details()).getByLabelText('Gear type');
    expect(within(dl).getByRole('link', { name: 'decode-request' }).getAttribute('href')).toContain(`id=${GEAR}`);
    // The slug names the page among the gear references of the docs site.
    expect(within(dl).getByRole('link', { name: 'codec-iso8583' }).getAttribute('href')).toBe('https://fluxrig.org/docs/reference/gears/codec-iso8583/');
    expect(within(details()).getByRole('table', { name: 'Ports' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Wasm modules/ }));
    const wasm = await screen.findByRole('table', { name: 'Wasm modules' });
    expect(within(wasm).getByText('Trusted: acme')).toBeInTheDocument();
  });

  it('sends the address of an entity of an earlier Studio to its row', async () => {
    at(`/registry/entity/${PORT}`);
    expect(await within(await table()).findByRole('button', { name: 'Show out' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Address').textContent).toBe(`/registry?id=${PORT}`);
  });

  it('says when the registry cannot be read, and still lists the catalog', async () => {
    const user = userEvent.setup();
    server.state.registry = 'down';
    at('/registry');
    expect(await screen.findByText('The registry cannot be read: the bus is down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Gear types/ }));
    expect(await screen.findByRole('table', { name: 'Gear types' })).toBeInTheDocument();
  });
});

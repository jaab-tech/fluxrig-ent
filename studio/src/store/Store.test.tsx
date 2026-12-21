import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { find, StoreProvider, StorePage, StoreVersion, type Version } from './Store';

const H1 = '1c8831d23bdd8458feafe6a506c5d3730605b78fd22b5d5c7f1c147043ef71af';
const H2 = '5dd8f432c33bc7a61f4cd49c8933e34a94f5586f60b878e99cdb51314ef6eacb';

function mixer() {
  const state = { wasm: 'ready' as 'ready' | 'down' };
  const respond = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    switch (path) {
      case '/api/v1/specs':
        return Response.json([{ name: 'acme-auth', tag: 'v1.0.0', hash: H1, size: 2048, latest: true, title: 'Acme authorisation', protocol: 'iso8583' }]);
      case '/api/v1/scenarios':
        return Response.json([{ name: 'switch', tag: 'v1.0.0', hash: H2, size: 900, imported_at: '2026-12-08T12:00:00Z', latest: true, active: true }]);
      case '/api/v1/wasm/catalog':
        return state.wasm === 'down'
          ? new Response('the bus is down', { status: 503 })
          : Response.json([{ hash: 'f'.repeat(64), size_bytes: 4096, status: 'Trusted: acme' }]);
      case '/api/v1/store/stats':
        return Response.json({ kinds: [{ kind: 'spec', names: 1, versions: 1, bytes: 2048 }] });
      case '/api/v1/scenarios/switch/v1.0.0':
        return new Response('meta:\n  name: switch\n', { headers: { 'Content-Type': 'application/x-yaml' } });
      case '/api/v1/specs/acme-auth/v1.0.0':
        return new Response('name: acme-auth\n', { headers: { 'Content-Type': 'application/x-yaml' } });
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

afterEach(() => {
  vi.unstubAllGlobals();
});

function at(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/store/*"
            element={
              <StoreProvider>
                <Routes>
                  <Route index element={<StorePage />} />
                  <Route path=":kind/:name/:tag" element={<StoreVersion />} />
                </Routes>
              </StoreProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const shown = (label: string) => document.querySelector(`[aria-label="${label}"]`)?.shadowRoot?.textContent ?? '';

describe('the store', () => {
  it('lists each spec and scenario once, leading to its screen, and the Wasm modules', async () => {
    const user = userEvent.setup();
    at('/store');
    const table = await screen.findByRole('table', { name: 'What the store holds' });
    // Grouped by kind: the scenarios, the specs, the Wasm modules.
    const named = within(table).getAllByRole('row').filter((r) => within(r).queryByRole('button', { name: /^Show / }));
    expect(named.map((r) => within(r).getByRole('button', { name: /^Show / }).textContent)).toEqual(['switch', 'acme-auth', 'f'.repeat(12)]);
    expect(within(table).queryByText(H1.slice(0, 12))).toBeNull();
    expect(within(named[0]).getByText('v1.0.0')).toBeInTheDocument();
    await user.click(within(named[1]).getByRole('button', { name: 'Show acme-auth' }));
    const details = () => screen.getByRole('complementary', { name: 'Details' });
    expect(within(details()).getByRole('link', { name: 'Open in Specs' })).toHaveAttribute('href', '/specs/acme-auth');
    await user.click(within(named[0]).getByRole('button', { name: 'Show switch' }));
    expect(within(details()).getByRole('link', { name: 'Open in Scenarios' })).toHaveAttribute('href', '/scenarios/switch');
    expect(within(details()).getByRole('link', { name: 'Show the stored bytes of v1.0.0' })).toHaveAttribute('href', '/store/scenario/switch/v1.0.0');
    await user.click(within(named[2]).getByRole('button', { name: /^Show / }));
    expect(within(details()).getByText('Trusted: acme')).toBeInTheDocument();
    expect(await screen.findByLabelText('Store totals')).toHaveTextContent('1 spec version (2.0 KiB).');
  });

  it('finds a version by the start of its hash, with or without sha256:', async () => {
    const user = userEvent.setup();
    at('/store');
    await screen.findByRole('table', { name: 'What the store holds' });
    await user.type(screen.getByLabelText('Find by hash or name'), `sha256:${H2.slice(0, 8)}`);
    const table = screen.getByRole('table', { name: 'What the store holds' });
    expect(within(table).queryByText('acme-auth')).toBeNull();
    await user.click(within(table).getByRole('button', { name: 'Show switch' }));
    // The version the hash found is the one the details lead to.
    expect(within(screen.getByRole('complementary', { name: 'Details' })).getByRole('link', { name: 'Open in Scenarios' })).toHaveAttribute('href', '/scenarios/switch?v=v1.0.0');
  });

  it('opens a version with what the store records and its bytes', async () => {
    at('/store/scenario/switch/v1.0.0');
    const dl = await screen.findByLabelText('Stored version');
    expect(await within(dl).findByText(`sha256:${H2}`)).toBeInTheDocument();
    expect(within(dl).getByText('900 B (900 bytes)')).toBeInTheDocument();
    expect(within(dl).getByText('the active scenario, what switch:latest resolves to')).toBeInTheDocument();
    await screen.findByLabelText('switch:v1.0.0 as stored');
    await waitFor(() => expect(shown('switch:v1.0.0 as stored')).toContain('name: switch'));
    expect(screen.getByRole('link', { name: 'Open in the scenarios' })).toHaveAttribute('href', '/scenarios/switch?v=v1.0.0');
  });

  it('reads a spec from the spec endpoint', async () => {
    at('/store/spec/acme-auth/v1.0.0');
    await screen.findByLabelText('acme-auth:v1.0.0 as stored');
    // The view exists before the spec's text arrives: wait for the text.
    await waitFor(() => expect(shown('acme-auth:v1.0.0 as stored')).toContain('name: acme-auth'));
    expect(await screen.findByText('Acme authorisation')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in the specs' })).toHaveAttribute('href', '/specs/acme-auth?v=v1.0.0');
  });

  it('says which listing fails and shows the others', async () => {
    server.state.wasm = 'down';
    at('/store');
    await screen.findByRole('table', { name: 'What the store holds' });
    expect(screen.getByText('The Wasm modules cannot be read: the bus is down')).toBeInTheDocument();
  });
});

describe('find', () => {
  const v = (name: string, hash: string): Version => ({ kind: 'spec', name, tag: 'v1', hash, size: 0, latest: true, active: false });
  it('matches the start of a hash or a part of a name', () => {
    const all = [v('acme-auth', 'abc123'), v('visa', 'def456')];
    expect(find(all, 'ABC').map((x) => x.name)).toEqual(['acme-auth']);
    expect(find(all, 'sha256:def').map((x) => x.name)).toEqual(['visa']);
    expect(find(all, 'isa').map((x) => x.name)).toEqual(['visa']);
    expect(find(all, '123')).toEqual([]);
    expect(find(all, ' ')).toHaveLength(2);
  });
});

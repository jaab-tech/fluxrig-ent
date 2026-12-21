import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SCENARIO_ACTIVATED } from '../events';
import { ThemeProvider } from '../theme/ThemeProvider';
import fixture from '../topology/__fixtures__/payment_switch.json';
import { ScenarioDetail } from './ScenarioDetail';
import { ScenariosPage } from './ScenarioList';

type Call = { method: string; path: string; headers: Headers };

const HASH1 = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);

const DOCS: Record<string, string> = {
  'v1.0.0': 'meta:\n  name: switch\n  version: "1.0.0"\ngears:\n  - name: one\n',
  'v1.0.1': 'meta:\n  name: switch\n  version: "1.0.1"\ngears:\n  - name: one\n  - name: two\n',
};

function mixer() {
  const calls: Call[] = [];
  const state = {
    store: 'ready' as 'ready' | 'none' | 'down',
    active: 'v1.0.0',
    activateAnswer: 200,
    retired: {} as Record<string, { at: string; by: string; reason: string }>,
    bodies: [] as string[],
  };
  const versions = () => [
    { name: 'switch', tag: 'v1.0.1', hash: HASH2, urn: 'switch:v1.0.1', size: 90, imported_at: '2026-12-08T10:00:00Z', latest: true, active: state.active === 'v1.0.1', retired: state.retired['switch:v1.0.1'] },
    { name: 'switch', tag: 'v1.0.0', hash: HASH1, urn: 'switch:v1.0.0', size: 70, imported_at: '2026-12-07T10:00:00Z', latest: false, active: state.active === 'v1.0.0', retired: state.retired['switch:v1.0.0'] },
    { name: 'alpha', tag: 'v0.1.0', hash: 'c'.repeat(64), urn: 'alpha:v0.1.0', size: 10, imported_at: '2026-12-01T10:00:00Z', latest: true, active: false, retired: state.retired['alpha:v0.1.0'] },
  ];
  const respond = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    calls.push({ method: request.method, path, headers: request.headers });
    if (path === '/api/v1/scenarios' && request.method === 'GET') {
      if (state.store === 'none') return new Response('no scenarios', { status: 501 });
      if (state.store === 'down') return new Response('store down', { status: 503 });
      return Response.json(versions());
    }
    const doc = /^\/api\/v1\/scenarios\/switch\/(v[\d.]+)$/.exec(path);
    if (doc && request.method === 'GET') return DOCS[doc[1]] ? new Response(DOCS[doc[1]], { headers: { 'Content-Type': 'application/x-yaml' } }) : new Response('no such version', { status: 404 });
    const calm = /^\/api\/v1\/scenarios\/switch\/(v[\d.]+)\/calm$/.exec(path);
    if (calm && request.method === 'GET') return DOCS[calm[1]] ? Response.json(fixture) : new Response('no such version', { status: 404 });
    if (path === '/api/v1/gears') return Response.json([]);
    const ret = /^\/api\/v1\/scenarios\/(\w+)\/(v[\d.]+)\/retire$/.exec(path);
    if (ret) {
      const key = `${ret[1]}:${ret[2]}`;
      if (request.method === 'POST') {
        if (state.active === ret[2] && ret[1] === 'switch') return Response.json({ code: 'active', error: 'the active version cannot be retired' }, { status: 409 });
        const body = await request.text();
        state.bodies.push(body);
        state.retired[key] = { at: '2026-12-20T10:00:00Z', by: 'operator', reason: (JSON.parse(body || '{}') as { reason?: string }).reason ?? '' };
      } else if (request.method === 'DELETE') delete state.retired[key];
      return Response.json({ kind: 'scenario', name: ret[1], tag: ret[2], urn: key, retired: state.retired[key] });
    }
    const act = /^\/api\/v1\/scenarios\/switch\/(v[\d.]+)\/activate$/.exec(path);
    if (act && request.method === 'POST') {
      if (state.activateAnswer !== 200) return new Response('Stored but activation failed: deploy target validation failed', { status: state.activateAnswer });
      state.active = act[1];
      return Response.json({ status: 'active', name: 'switch', urn: `switch:${act[1]}`, hash: HASH2 });
    }
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  window.localStorage.clear();
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function detail(path = '/scenarios/switch') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/scenarios" element={<ScenariosPage />} />
          <Route path="/scenarios/:name" element={<ScenarioDetail />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

// What an editor shows lives in its shadow root.
const shown = (label: string) => document.querySelector(`[aria-label="${label}"]`)?.shadowRoot?.textContent ?? '';

// rowsOf gives the rows of a table, the header row left out.
const rowsOf = (table: HTMLElement) => within(table).getAllByRole('row').slice(1);

describe('the Scenarios page', () => {
  it('lists each scenario once, with its latest version and which one is active', async () => {
    detail('/scenarios');
    const table = await screen.findByRole('table', { name: 'Scenarios in the store' });
    const rows = rowsOf(table);
    const alpha = rows.find((r) => within(r).queryByText('alpha'))!;
    const sw = rows.find((r) => within(r).queryByText('switch'))!;
    expect(within(sw).getByText('v1.0.1')).toBeTruthy();
    expect(within(sw).getByText('active: v1.0.0')).toBeTruthy();
    expect(within(sw).getByText('b'.repeat(12))).toBeTruthy();
    expect(within(alpha).queryByText(/^active/)).toBeNull();
    // Scenarios are in name order.
    expect(rows.indexOf(alpha)).toBeLessThan(rows.indexOf(sw));
    // A row shows its versions beside the table, and leads to the scenario.
    const user = userEvent.setup();
    await user.click(within(sw).getByRole('button', { name: 'Show switch' }));
    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(within(details).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/scenarios/switch');
    expect(within(within(details).getByRole('table', { name: 'Versions' })).getAllByRole('row')).toHaveLength(2);
    // Filtered by a word, and the active one found by "active".
    await user.type(screen.getByLabelText('Filter the scenarios'), 'active');
    expect(rowsOf(screen.getByRole('table', { name: 'Scenarios in the store' })).map((r) => within(r).getByRole('button').textContent)).toEqual(['switch']);
    expect(screen.getByText('1 of 2 scenarios')).toBeTruthy();
  });

  it('says so when the store keeps no scenarios, and offers a retry when it does not answer', async () => {
    server.state.store = 'none';
    const first = detail('/scenarios');
    expect(await screen.findByText(/keeps no scenarios/)).toBeTruthy();
    first.unmount();

    server.state.store = 'down';
    detail('/scenarios');
    expect((await screen.findByRole('alert')).textContent).toContain('store down');
    server.state.store = 'ready';
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Show switch' })).toBeTruthy();
  });
});

describe('activating from the list', () => {
  it('offers to activate the latest version of the scenario selected, after a confirmation', async () => {
    const user = userEvent.setup();
    detail('/scenarios?id=switch');
    await user.click(await screen.findByRole('button', { name: 'Activate v1.0.1' }));
    const dialog = screen.getByRole('dialog', { name: 'Activate switch:v1.0.1' });
    expect(dialog.textContent).toContain('Only one scenario is active at a time');
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false);
    // The canvas stays on screen beside the list, and is told to draw the new scenario.
    const told = vi.fn();
    window.addEventListener(SCENARIO_ACTIVATED, told);
    await user.click(within(dialog).getByRole('button', { name: 'Activate' }));
    expect((await screen.findByRole('status')).textContent).toContain('Activated switch:v1.0.1.');
    expect(told).toHaveBeenCalledTimes(1);
    window.removeEventListener(SCENARIO_ACTIVATED, told);
    // The list is read again: it now says which one is active, and offers nothing for it.
    await waitFor(() => expect(screen.getByText('active: v1.0.1')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Activate v1.0.1' })).toBeNull();
  });
});

describe('ScenarioDetail', () => {
  it('shows the versions with their hashes, and the document of the active one', async () => {
    detail();
    expect(await screen.findByRole('button', { name: 'v1.0.1' })).toBeTruthy();
    const table = screen.getByRole('table');
    const row = (tag: string) => within(table).getByRole('button', { name: tag }).closest('tr')!;
    expect(within(row('v1.0.0')).getByText('a'.repeat(12))).toBeTruthy();
    expect(within(row('v1.0.0')).getByText('active')).toBeTruthy();
    expect(within(row('v1.0.1')).getByText('latest')).toBeTruthy();
    // The active version is shown first, read only, as it was uploaded.
    expect(screen.getByRole('heading', { name: 'switch:v1.0.0' })).toBeTruthy();
    await waitFor(() => expect(shown('Document of switch:v1.0.0')).toContain('version: "1.0.0"'));
  });

  it('opens the version asked for in the address, and another when it is chosen', async () => {
    const user = userEvent.setup();
    detail('/scenarios/switch?v=v1.0.1');
    expect(await screen.findByRole('heading', { name: 'switch:v1.0.1' })).toBeTruthy();
    await waitFor(() => expect(shown('Document of switch:v1.0.1')).toContain('name: two'));
    await user.click(screen.getByRole('button', { name: 'v1.0.0' }));
    expect(await screen.findByRole('heading', { name: 'switch:v1.0.0' })).toBeTruthy();
    await waitFor(() => expect(shown('Document of switch:v1.0.0')).toContain('name: one'));
    expect(shown('Document of switch:v1.0.0')).not.toContain('name: two');
  });

  it('puts the list of versions away, keeps a way to change version, and remembers it', async () => {
    const user = userEvent.setup();
    const first = detail('/scenarios/switch?v=v1.0.1');
    const list = await screen.findByRole('complementary', { name: 'Versions' });
    await user.click(within(list).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('complementary', { name: 'Versions' })).toBeNull();
    // The version can still be changed, and the active one is said.
    const pick = screen.getByRole('combobox', { name: 'Version shown' }) as HTMLSelectElement;
    expect(pick.value).toBe('v1.0.1');
    expect(within(pick).getByRole('option', { name: 'v1.0.0 (active)' })).toBeTruthy();
    await user.selectOptions(pick, 'v1.0.0');
    expect(await screen.findByRole('heading', { name: 'switch:v1.0.0' })).toBeTruthy();
    first.unmount();

    detail();
    await screen.findByRole('heading', { name: 'switch:v1.0.0' });
    expect(screen.queryByRole('complementary', { name: 'Versions' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Show versions' }));
    expect(screen.getByRole('complementary', { name: 'Versions' })).toBeTruthy();
  });

  it('compares two versions', async () => {
    const user = userEvent.setup();
    detail('/scenarios/switch?v=v1.0.1');
    await user.selectOptions(await screen.findByLabelText('Compare with'), 'v1.0.0');
    await waitFor(() => expect(document.querySelector('[aria-label="Differences between switch:v1.0.0 and switch:v1.0.1"]')?.shadowRoot?.querySelector('.cm-mergeView')).toBeTruthy());
    const text = shown('Differences between switch:v1.0.0 and switch:v1.0.1');
    expect(text).toContain('name: two');
    expect(screen.getByText('v1.0.0 on the left, v1.0.1 on the right.')).toBeTruthy();
    // The single document is replaced by the comparison.
    expect(document.querySelector('[aria-label="Document of switch:v1.0.1"]')).toBeNull();
  });

  it('activates a version only after a confirmation that names it, and shows the Mixer answer', async () => {
    const user = userEvent.setup();
    detail('/scenarios/switch?v=v1.0.1');
    await user.click(await screen.findByRole('button', { name: 'Activate' }));
    const dialog = screen.getByRole('dialog', { name: 'Activate switch:v1.0.1' });
    expect(dialog.textContent).toContain('b'.repeat(64));
    // Nothing is sent until the operator confirms.
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Activate' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Activate' }));
    expect((await screen.findByRole('status')).textContent).toContain('Activated switch:v1.0.1.');
    const call = server.calls.find((c) => c.method === 'POST');
    expect(call?.path).toBe('/api/v1/scenarios/switch/v1.0.1/activate');
    expect(call?.headers.get('X-Fluxrig-Console')).toBe('1');
    // The list is read again: the version now says it is active, and cannot be activated twice.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Already active' }).hasAttribute('disabled')).toBe(true));
  });

  it('shows why an activation was refused', async () => {
    const user = userEvent.setup();
    server.state.activateAnswer = 409;
    detail('/scenarios/switch?v=v1.0.1');
    await user.click(await screen.findByRole('button', { name: 'Activate' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Activate' }));
    expect((await screen.findByRole('alert')).textContent).toContain('deploy target validation failed');
  });

  it('draws the topology of a version that is not active, and goes back to the document', async () => {
    const user = userEvent.setup();
    detail('/scenarios/switch?v=v1.0.1');
    await user.click(await screen.findByRole('button', { name: 'Topology' }));
    const drawing = await screen.findByRole('img', { name: 'Topology of switch:v1.0.1' });
    await waitFor(() => expect(drawing.querySelector('svg.calm-diagram')).toBeTruthy(), { timeout: 15_000 });
    // The design of the stored version, drawn from its document: not the active one.
    expect(server.calls.some((c) => c.path === '/api/v1/scenarios/switch/v1.0.1/calm')).toBe(true);
    expect(server.calls.some((c) => c.path === '/api/v1/topology/calm')).toBe(false);
    expect(screen.getByText(/It shows no live state/)).toBeTruthy();
    // The document and the comparison are for the Document view.
    expect(document.querySelector('[aria-label="Document of switch:v1.0.1"]')).toBeNull();
    expect(screen.queryByLabelText('Compare with')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Document' }));
    await waitFor(() => expect(shown('Document of switch:v1.0.1')).toContain('name: two'));
    expect(screen.queryByRole('img', { name: 'Topology of switch:v1.0.1' })).toBeNull();
  });

  it('opens the topology from the address', async () => {
    detail('/scenarios/switch?v=v1.0.0&view=topology');
    const drawing = await screen.findByRole('img', { name: 'Topology of switch:v1.0.0' });
    await waitFor(() => expect(drawing.querySelector('svg.calm-diagram')).toBeTruthy(), { timeout: 15_000 });
    expect(screen.getByRole('button', { name: 'Topology' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('says so when the store has no scenario of that name', async () => {
    detail('/scenarios/ghost');
    expect(await screen.findByText(/no scenario named ghost/)).toBeTruthy();
  });
});

describe('retiring a version', () => {
  it('retires a version with a reason, marks it, and stops its activation until it is restored', async () => {
    const user = userEvent.setup();
    detail('/scenarios/switch?v=v1.0.1');
    await user.click(await screen.findByRole('button', { name: 'Retire' }));
    const dialog = screen.getByRole('dialog', { name: 'Retire switch:v1.0.1' });
    expect(dialog.textContent).toContain('cannot be activated until it is restored');
    await user.type(within(dialog).getByLabelText(/Why/), 'sends DE 39 as 05');
    await user.click(within(dialog).getByRole('button', { name: 'Retire' }));
    expect(await screen.findByText('Retired switch:v1.0.1.')).toBeTruthy();
    expect(JSON.parse(server.state.bodies[0])).toEqual({ reason: 'sends DE 39 as 05' });
    expect((await screen.findByRole('note')).textContent).toContain('Retired by operator');
    expect(screen.getByRole('note').textContent).toContain('sends DE 39 as 05');
    const activate = screen.getByRole('button', { name: 'Activate' }) as HTMLButtonElement;
    expect(activate.disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Restored switch:v1.0.1.')).toBeTruthy();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Activate' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('does not offer to retire the active version', async () => {
    detail('/scenarios/switch?v=v1.0.0');
    const retire = (await screen.findByRole('button', { name: 'Retire' })) as HTMLButtonElement;
    expect(retire.disabled).toBe(true);
    expect(retire.title).toContain('activate another first');
  });

  it('lists a scenario whose every version is retired only on request', async () => {
    server.state.retired['alpha:v0.1.0'] = { at: '2026-12-20T10:00:00Z', by: 'operator', reason: '' };
    const user = userEvent.setup();
    detail('/scenarios');
    const table = await screen.findByRole('table', { name: 'Scenarios in the store' });
    expect(rowsOf(table).map((r) => within(r).getByRole('button').textContent)).toEqual(['switch']);
    await user.click(screen.getByLabelText('Show retired (1)'));
    const rows = rowsOf(screen.getByRole('table', { name: 'Scenarios in the store' }));
    const alpha = rows.find((r) => within(r).queryByText('alpha'))!;
    expect(within(alpha).getByText('retired')).toBeTruthy();
  });
});

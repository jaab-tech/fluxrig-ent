import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { resetGearCatalog } from '../topology/data';
import { TestCaseEditor } from './TestCaseEditor';
import { getActiveTestCase, getTestCases, parseScenario, version } from './yamlDoc';

const DOC = `# Load run of the switch.
meta:
  name: "load"
  version: "1.0.0"
gears:
  - name: "driver"
    type: "sim_load"
    config:
      run_id: "r1"
      active_test_case: "smoke"
      test_cases:
        smoke:                # a few messages
          rate_tps: 50
          seed: 7
      targets:
        - { name: t, gear_name: src, rack: rack-a, kind: source }
`;

const SCHEMA = {
  type: 'object',
  properties: {
    test_cases: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        properties: {
          rate_tps: { type: 'number', description: 'Requests per second' },
          seed: { type: 'integer' },
          criteria: {
            type: 'object',
            additionalProperties: false,
            properties: { max_error_rate: { type: 'number', minimum: 0, maximum: 1 }, allowed_codes: { type: 'array', items: { type: 'string' } } },
          },
        },
      },
    },
  },
};

type Call = { method: string; path: string; headers: Headers; body: string };

function mixer() {
  const calls: Call[] = [];
  const state = { tags: ['v1.0.0'], uploadStatus: 201, uploadError: '', catalog: true };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const body = await request.text();
    calls.push({ method: request.method, path: url.pathname, headers: request.headers, body });
    if (url.pathname === '/api/v1/scenarios/validate') {
      return Response.json({ valid: true, name: 'load', tag: `v${version(parseScenario(body))}`, issues: [] });
    }
    if (url.pathname === '/api/v1/gears') {
      return Response.json(state.catalog ? [{ type: 'sim_load', config_schema: JSON.stringify(SCHEMA) }] : []);
    }
    if (url.pathname === '/api/v1/scenarios' && request.method === 'GET') {
      return Response.json(state.tags.map((tag) => ({ name: 'load', tag, hash: 'a'.repeat(64), urn: `load:${tag}`, active: tag === 'v1.0.0', latest: false })));
    }
    if (url.pathname === '/api/v1/scenarios' && request.method === 'POST') {
      if (state.uploadStatus !== 201) return new Response(state.uploadError, { status: state.uploadStatus });
      const tag = `v${version(parseScenario(body))}`;
      state.tags.push(tag);
      return Response.json({ name: 'load', tag, urn: `load:${tag}`, hash: 'b'.repeat(64) }, { status: 201 });
    }
    if (url.pathname === '/api/v1/scenarios/load/v1.0.0') return new Response(DOC, { headers: { 'Content-Type': 'application/x-yaml' } });
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  resetGearCatalog();
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/scenarios/load/edit?v=v1.0.0']}>
        <Routes>
          <Route path="/scenarios/:name/edit" element={<TestCaseEditor />} />
          <Route path="/scenarios/:name" element={<p>the scenario</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const field = (name: RegExp | string) => screen.getByRole('spinbutton', { name }) as HTMLInputElement;
const save = () => screen.getByRole('button', { name: 'Save as new version' }) as HTMLButtonElement;
const uploads = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/scenarios');
const sent = () => parseScenario(uploads()[uploads().length - 1].body);

async function ready() {
  await screen.findByRole('button', { name: /smoke/ });
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'New version' }) as HTMLInputElement).value).toBe('1.0.1'));
}

describe('TestCaseEditor', () => {
  it('builds the form from what the gear accepts, and saves nothing until something changes', async () => {
    open();
    await ready();
    expect(field(/rate_tps/).value).toBe('50');
    expect(field(/seed/).value).toBe('7');
    expect(screen.getByText('Requests per second')).toBeTruthy();
    expect(save().disabled).toBe(true);
    expect(screen.getByText('Nothing has changed.')).toBeTruthy();
  });

  it('saves a change as a new version that differs only in what was changed', async () => {
    const user = userEvent.setup();
    open();
    await ready();
    await user.clear(field(/rate_tps/));
    await user.type(field(/rate_tps/), '80');
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());

    expect((await screen.findByRole('status', { name: 'Saved version' })).textContent).toContain('Saved as load:v1.0.1.');
    const call = uploads()[0];
    expect(call.headers.get('Content-Type')).toBe('application/yaml');
    expect(call.headers.get('X-Fluxrig-Console')).toBe('1');
    expect(call.body).toBe(DOC.replace('version: "1.0.0"', 'version: "1.0.1"').replace('rate_tps: 50', 'rate_tps: 80'));
    // The same content is not saved twice, and the version is not proposed away from under it.
    expect(save().disabled).toBe(true);
    expect((screen.getByRole('textbox', { name: 'New version' }) as HTMLInputElement).value).toBe('1.0.1');
    expect(screen.queryByText(/exists\. Choose another/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe('/scenarios/load?v=v1.0.1');
    expect(screen.getByRole('button', { name: 'Activate it' })).toBeTruthy();
  });

  it('proposes a version that no other has, and refuses one that exists', async () => {
    const user = userEvent.setup();
    server.state.tags = ['v1.0.0', 'v1.0.1', 'v1.0.2'];
    open();
    await screen.findByRole('button', { name: /smoke/ });
    const box = screen.getByRole('textbox', { name: 'New version' }) as HTMLInputElement;
    await waitFor(() => expect(box.value).toBe('1.0.3'));
    await user.type(field(/seed/), '1');
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.clear(box);
    await user.type(box, '1.0.2');
    expect(screen.getByText('The version v1.0.2 exists. Choose another.')).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it('does not let a case with a problem be saved, and says which field', async () => {
    const user = userEvent.setup();
    open();
    await ready();
    await user.type(field(/max_error_rate/), '2');
    expect(screen.getByRole('alert').textContent).toContain('Must be at most 1.');
    expect(screen.getByLabelText('1 problems')).toBeTruthy();
    expect(save().disabled).toBe(true);

    await user.clear(field(/max_error_rate/));
    // An item that is added and left empty is also a problem.
    await user.click(screen.getByRole('button', { name: 'Add item' }));
    expect(screen.getByRole('alert').textContent).toContain('Required.');
    expect(save().disabled).toBe(true);
    await user.type(screen.getByRole('textbox', { name: /allowed_codes #1/ }), '00');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(save().disabled).toBe(false));
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());
    await screen.findByRole('status', { name: 'Saved version' });
    expect(getTestCases(sent(), 0).smoke).toEqual({ rate_tps: 50, seed: 7, criteria: { allowed_codes: ['00'] } });
  });

  it('adds, duplicates, renames, removes and sets the default', async () => {
    const user = userEvent.setup();
    open();
    await ready();
    await user.click(screen.getByRole('button', { name: 'Duplicate' }));
    const name = () => screen.getByRole('textbox', { name: 'Name of the test case' }) as HTMLInputElement;
    expect(name().value).toBe('smoke-copy');
    await user.clear(name());
    await user.type(name(), 'soak');
    await user.tab();
    await user.click(screen.getByRole('checkbox', { name: 'Default test case' }));
    // A name that is taken is not accepted.
    await user.clear(name());
    await user.type(name(), 'smoke');
    await user.tab();
    expect(name().value).toBe('soak');

    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(name().value).toBe('case-3');
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());
    await screen.findByRole('status', { name: 'Saved version' });
    expect(Object.keys(getTestCases(sent(), 0))).toEqual(['smoke', 'soak']);
    expect(getTestCases(sent(), 0).soak).toEqual({ rate_tps: 50, seed: 7 });
    expect(getActiveTestCase(sent(), 0)).toBe('soak');
    expect(uploads()[0].body).toContain('# a few messages');
  });

  it('shows the changes before they are saved', async () => {
    const user = userEvent.setup();
    open();
    await ready();
    await user.type(field(/seed/), '7');
    await user.click(screen.getByRole('button', { name: 'Review changes' }));
    const region = await screen.findByRole('region', { name: 'Changes from v1.0.0' });
    await waitFor(() => expect(region.shadowRoot?.textContent).toContain('seed: 77'));
    expect(uploads()).toHaveLength(0);
  });

  it('shows why the Mixer refused, and asks for another version on a conflict', async () => {
    const user = userEvent.setup();
    open();
    await ready();
    await user.type(field(/seed/), '1');
    server.state.uploadStatus = 400;
    server.state.uploadError = 'gear driver: targets: at least one is required';
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain('at least one is required');
    server.state.uploadStatus = 409;
    await user.click(save());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Choose another version'));
  });

  it('asks before it throws away changes that are not saved', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open();
    await ready();
    await user.type(field(/seed/), '1');
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'load' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('the scenario')).toBeNull();
    confirm.mockReturnValue(true);
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'load' }));
    expect(await screen.findByText('the scenario')).toBeTruthy();
  });

  it('says so when this Mixer has no sim_load gear', async () => {
    server.state.catalog = false;
    open();
    expect(await screen.findByText(/has no sim_load gear/)).toBeTruthy();
  });
});

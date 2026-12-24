import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { SCENARIO_ACTIVATED } from './events';
import { holdUnsaved, LEAVE } from './leave';

type Call = { method: string; path: string; headers: Headers; body: string };

// A Mixer that is only as much of one as Studio talks to.
function mixer() {
  const calls: Call[] = [];
  const state: { active: boolean; token: string; rejectAll: boolean; scope?: 'read' | 'write'; version?: string } = {
    active: false,
    token: 'good',
    rejectAll: false,
  };
  const respond = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    calls.push({ method: request.method, path, headers: request.headers, body: await request.text() });
    if (state.rejectAll) return new Response('unauthorized', { status: 401 });
    if (path === '/api/v1/health' && state.version) return Response.json({ status: 'ok', version: state.version });
    if (path === '/api/v1/session' && request.method === 'GET') {
      return Response.json(state.active ? { active: true, scope: state.scope } : { active: false });
    }
    if (path === '/api/v1/session' && request.method === 'POST') {
      const body = JSON.parse(calls[calls.length - 1].body) as { token: string };
      if (body.token !== state.token) return new Response('unauthorized', { status: 401 });
      state.active = true;
      return new Response(null, { status: 204 });
    }
    if (path === '/api/v1/session' && request.method === 'DELETE') {
      state.active = false;
      return new Response(null, { status: 204 });
    }
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
  window.history.pushState({}, '', '/studio/');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Studio shell', () => {
  it('asks for the token when there is no session', async () => {
    render(<App />);
    expect(await screen.findByLabelText('API token')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Screens' })).toBeNull();
  });

  it('signs in with the token and shows the screens', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('API token'), 'good');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const nav = await screen.findByRole('navigation', { name: 'Screens' });
    for (const name of ['Topology', 'Scenarios', 'Runs', 'Audit']) {
      expect(nav.querySelector(`a[href="/studio/${name.toLowerCase()}"]`)).not.toBeNull();
    }
    // The token travels in the body of the sign-in and nowhere else.
    const signIn = server.calls.find((c) => c.method === 'POST');
    expect(signIn?.body).toBe('{"token":"good"}');
    expect(signIn?.headers.get('X-Fluxrig-Console')).toBe('1');
    expect(window.location.search).toBe('');
    expect(screen.queryByLabelText('API token')).toBeNull();
  });

  it('ignores the spaces and line breaks around a pasted token', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByLabelText('API token'));
    await user.paste('  good\n ');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('navigation', { name: 'Screens' })).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'POST')?.body).toBe('{"token":"good"}');
  });

  it('can show the token, so that what is sent can be checked', async () => {
    const user = userEvent.setup();
    render(<App />);
    const field = (await screen.findByLabelText('API token')) as HTMLInputElement;
    await user.type(field, 'good');
    expect(field.type).toBe('password');
    await user.click(screen.getByRole('checkbox', { name: 'Show the token' }));
    expect(field.type).toBe('text');
    expect(field.value).toBe('good');
    expect(field.getAttribute('autocomplete')).toBe('new-password');
  });

  it('says so when the token is not valid', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('API token'), 'bad');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The token is not valid.');
  });

  it('opens on the session the Mixer already has', async () => {
    server.state.active = true;
    render(<App />);
    expect(await screen.findByRole('navigation', { name: 'Screens' })).toBeTruthy();
    // The redirect to the first screen follows the first render of the frame.
    await waitFor(() => expect(window.location.pathname).toBe('/studio/topology'));
  });

  it('navigates every screen', async () => {
    server.state.active = true;
    const user = userEvent.setup();
    render(<App />);
    for (const name of ['Scenarios', 'Runs', 'Topology']) {
      await user.click(await screen.findByRole('link', { name }));
      expect(await screen.findByRole('heading', { name })).toBeTruthy();
    }
  });

  it('signs out and asks for the token again', async () => {
    server.state.active = true;
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByLabelText('API token')).toBeTruthy();
    const out = server.calls.find((c) => c.method === 'DELETE');
    expect(out?.headers.get('X-Fluxrig-Console')).toBe('1');
    expect(server.state.active).toBe(false);
  });

  it('returns to sign-in with the reason when the session ends', async () => {
    server.state.active = true;
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    // The Mixer drops the session; the next check on focus finds it gone.
    server.state.active = false;
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Screens' })).toBeNull());
    expect((await screen.findByRole('alert')).textContent).toContain('Your session ended');
  });

  it('returns to sign-in when a call is refused for want of a session', async () => {
    server.state.active = true;
    const { api } = await import('./api/client');
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    server.state.rejectAll = true;
    await api.GET('/racks');
    // The canvas may show an alert of its own until the page signs out.
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Screens' })).toBeNull());
    expect((await screen.findByRole('alert')).textContent).toContain('Your session ended');
  });

  it('keeps the reason when the check on focus comes after a refused call', async () => {
    server.state.active = true;
    const { api } = await import('./api/client');
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    server.state.rejectAll = true;
    server.state.active = false;
    await api.GET('/racks');
    // The canvas may show an alert of its own until the page signs out.
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Screens' })).toBeNull());
    expect((await screen.findByRole('alert')).textContent).toContain('Your session ended');
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(server.calls.filter((c) => c.path === '/api/v1/session').length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('alert').textContent).toContain('Your session ended');
  });
});

describe('a read session', () => {
  beforeEach(() => {
    server.state.active = true;
    server.state.scope = 'read';
  });

  it('shows no Runs and no Audit, and says why their addresses do not open', async () => {
    window.history.pushState({}, '', '/studio/audit');
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Screens' });
    for (const name of ['Topology', 'Scenarios', 'Logs', 'Store', 'Mixer']) {
      expect(nav.querySelector(`a[href="/studio/${name.toLowerCase()}"]`)).not.toBeNull();
    }
    for (const name of ['runs', 'audit']) {
      expect(nav.querySelector(`a[href="/studio/${name}"]`)).toBeNull();
    }
    const notice = await screen.findByRole('alert', { name: 'This screen needs a write session' });
    expect(within(notice).getByRole('link', { name: 'Back to the topology' }).getAttribute('href')).toBe('/studio/topology');
    expect(window.location.pathname).toBe('/studio/audit');
    for (const path of ['/studio/runs/new', '/studio/runs/7', '/studio/audit/1']) {
      window.history.pushState({}, '', path);
      act(() => window.dispatchEvent(new PopStateEvent('popstate')));
      expect(await screen.findByRole('alert', { name: 'This screen needs a write session' })).toBeTruthy();
    }
    // The screens ask the Mixer for nothing that it refuses to a reader.
    expect(server.calls.filter((c) => c.path.startsWith('/api/v1/records') || c.path.startsWith('/studio/api/runs')).map((c) => c.path)).toEqual([]);
  });

  it('does not follow the runs, which a writer does', async () => {
    const opened: string[] = [];
    vi.stubGlobal(
      'EventSource',
      class {
        constructor(url: string) {
          opened.push(url);
        }
        addEventListener() {}
        close() {}
      },
    );
    const { unmount } = render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    expect(opened).not.toContain('/studio/api/runs/live');
    unmount();

    server.state.scope = 'write';
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    await waitFor(() => expect(opened).toContain('/studio/api/runs/live'));
  });

  it('says in the header that the session only reads, and what a writer does besides', async () => {
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    const badge = screen.getByText('Read only');
    expect(badge.getAttribute('title')).toContain('This session can only read');
    expect(badge.getAttribute('title')).toContain('activates versions');
  });

  it('shows no read-only badge to a writer', async () => {
    server.state.scope = 'write';
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    expect(screen.queryByText('Read only')).toBeNull();
  });

  it('keeps the screens of a session that gives no scope, as a Mixer without scopes does', async () => {
    server.state.scope = undefined;
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Screens' });
    expect(nav.querySelector('a[href="/studio/runs"]')).not.toBeNull();
  });
});

describe('a Mixer that runs another version than the page', () => {
  const meta = document.createElement('meta');
  beforeEach(() => {
    meta.name = 'fluxrig-version';
    meta.content = 'v0.18.0';
    document.head.append(meta);
    server.state.active = true;
  });
  afterEach(() => meta.remove());

  it('asks for a reload', async () => {
    server.state.version = 'v0.19.0';
    render(<App />);
    const notice = await screen.findByRole('status', { name: 'Version changed' });
    expect(notice.textContent).toContain('This page is from version v0.18.0; the Mixer runs v0.19.0.');
    expect(within(notice).getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('gives the release of a development build, and the whole version under the pointer', async () => {
    meta.content = 'v0.19.0-dev+7ab2acf50c53ee7d608b9728ee0ae0af6f2ec62d+ent.bfebb9d6aaebf36fbc3ad580fd1362d4883f0ea4';
    server.state.version = 'v0.19.0-dev+4e14e245f4612029d6ed4b1f4269db436e2a00a0+ent.f11134e0bd231111ef2ed3b804adbca5e006917c';
    render(<App />);
    const notice = await screen.findByRole('status', { name: 'Version changed' });
    expect(notice.textContent).toContain('This page is from another build of v0.19.0-dev than the Mixer runs.');
    expect(notice.textContent).not.toContain('4e14e24');
    expect(notice.getAttribute('title')).toBe(`This page: ${meta.content}\nThe Mixer: ${server.state.version}`);
  });

  it('says nothing when the versions match', async () => {
    server.state.version = 'v0.18.0';
    render(<App />);
    await screen.findByRole('navigation', { name: 'Screens' });
    await waitFor(() => expect(server.calls.some((c) => c.path === '/api/v1/health')).toBe(true));
    expect(screen.queryByRole('status', { name: 'Version changed' })).toBeNull();
  });
});

describe('a sign-in page named by the Mixer', () => {
  const meta = document.createElement('meta');
  let assign: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    meta.name = 'fluxrig-sign-in-url';
    meta.content = '/showcase/auth/sign-in';
    document.head.append(meta);
    assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
  });
  afterEach(() => meta.remove());

  it('sends a browser with no session there, and asks for no token', async () => {
    render(<App />);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/showcase/auth/sign-in'));
    expect(screen.queryByLabelText('API token')).toBeNull();
  });

  it('ignores a page of another origin and asks for the token', async () => {
    meta.content = '//example.org/sign-in';
    render(<App />);
    expect(await screen.findByLabelText('API token')).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('the canvas and what opens over it', () => {
  const calm = () => server.calls.filter((c) => c.path === '/api/v1/topology/calm').length;
  const at = (path: string) => window.history.pushState({}, '', `/studio${path}`);

  beforeEach(() => {
    server.state.active = true;
    window.localStorage.clear();
  });

  it('keeps the canvas while sections open and close, and draws again only when a scenario is activated', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByRole('region', { name: 'Topology' })).toBeTruthy();
    await waitFor(() => expect(calm()).toBe(1));
    for (const name of ['Scenarios', 'Runs', 'Audit', 'Topology']) {
      await user.click(screen.getByRole('link', { name }));
      expect(screen.getByRole('region', { name: 'Topology' })).toBeTruthy();
    }
    expect(calm()).toBe(1);
    window.dispatchEvent(new Event(SCENARIO_ACTIVATED));
    await waitFor(() => expect(calm()).toBe(2));
  });

  it('opens a section as a page in the sheet over the canvas, which closes to the canvas', async () => {
    const user = userEvent.setup();
    at('/scenarios');
    render(<App />);
    const rail = await screen.findByRole('navigation', { name: 'Screens' });
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    expect(await within(sheet).findByRole('heading', { name: 'Scenarios' })).toBeTruthy();
    expect(within(rail).getByRole('link', { name: 'Scenarios' }).getAttribute('aria-current')).toBe('page');
    // A section has no sidebar: its page is the sheet.
    expect(screen.queryByRole('complementary', { name: /sidebar/ })).toBeNull();
    expect(within(rail).queryByRole('button', { name: 'Hide the sidebar' })).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(window.location.pathname).toBe('/studio/topology');
  });

  it('expands the rail to show the name of each screen, and keeps the choice', async () => {
    const user = userEvent.setup();
    at('/topology');
    render(<App />);
    const rail = await screen.findByRole('navigation', { name: 'Screens' });
    // Icons alone at first: each shows its name in a tooltip beside the rail, with what its screen shows.
    const scenarios = within(rail).getByRole('link', { name: 'Scenarios' });
    const tooltip = within(scenarios.parentElement!).getByRole('tooltip');
    expect(tooltip.textContent).toBe('ScenariosEach scenario, with its latest version and the one that is active');
    expect(scenarios.getAttribute('title')).toBeNull();
    expect(within(rail).getAllByRole('tooltip')).toHaveLength(within(rail).getAllByRole('link').length + 1);

    await user.click(within(rail).getByRole('button', { name: 'Expand the menu' }));
    for (const name of ['Topology', 'Scenarios', 'Runs', 'Audit']) expect(within(rail).getByText(name)).toBeTruthy();
    // Expanded, the name is on the row: no tooltips, and the title keeps the hint.
    expect(within(rail).queryAllByRole('tooltip')).toHaveLength(0);
    expect(within(rail).getByRole('link', { name: 'Scenarios' }).getAttribute('title')).toBe(
      'Scenarios: each scenario, with its latest version and the one that is active',
    );
    expect(within(rail).getByRole('button', { name: 'Collapse the menu' }).getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('fluxrig.studio.rail.expanded')).toBe('true');

    await user.click(within(rail).getByRole('button', { name: 'Collapse the menu' }));
    expect(within(rail).queryByText('Scenarios', { selector: '.truncate' })).toBeNull();
    expect(window.localStorage.getItem('fluxrig.studio.rail.expanded')).toBe('false');
  });

  it('opens an item in a sheet over the canvas from its address, and closes it to its section', async () => {
    const user = userEvent.setup();
    at('/logs/lines?level=ERROR');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    expect(screen.getByRole('region', { name: 'Topology' })).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    // The page of the section opens, with its filters.
    expect(window.location.pathname + window.location.search).toBe('/studio/logs?level=ERROR');
    expect(await within(screen.getByRole('region', { name: 'Sheet' })).findByRole('heading', { name: 'Logs' })).toBeTruthy();
  });

  it('goes back to the topology from the logo in the header', async () => {
    const user = userEvent.setup();
    at('/registry');
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'fluxrig Studio' }));
    expect(window.location.pathname).toBe('/studio/topology');
    expect(screen.getByRole('region', { name: 'Topology' })).toBeTruthy();
  });

  it('widens a sheet to the full width, leaving a strip of the canvas', async () => {
    const user = userEvent.setup();
    at('/logs/lines');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    await user.click(within(sheet).getByRole('button', { name: 'Full width' }));
    expect(window.localStorage.getItem('fluxrig.studio.sheet.full')).toBe('true');
    expect(screen.getByRole('region', { name: 'Topology' })).toBeTruthy();
  });

  it('closes the sheet with Escape, and docks it to the side and back', async () => {
    const user = userEvent.setup();
    at('/runs/new');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    // The panel of the canvas collapsing beside a docked sheet is tested with the topology.
    await user.click(within(sheet).getByRole('button', { name: 'Dock to the side' }));
    expect(within(sheet).getByRole('button', { name: 'Widen' }).getAttribute('aria-pressed')).toBe('true');
    expect(window.localStorage.getItem('fluxrig.studio.sheet.docked')).toBe('true');
    // Escape goes from the item to the page of its section.
    await user.keyboard('{Escape}');
    expect(window.location.pathname).toBe('/studio/runs');
    expect(await within(screen.getByRole('region', { name: 'Sheet' })).findByRole('heading', { name: 'Runs' })).toBeTruthy();
  });

  it('asks before a sheet with changes that are not saved closes', async () => {
    const user = userEvent.setup();
    const release = holdUnsaved();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    at('/runs/new');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(confirm).toHaveBeenCalledWith(LEAVE);
    expect(screen.getByRole('region', { name: 'Sheet' })).toBeTruthy();
    confirm.mockReturnValue(true);
    await user.keyboard('{Escape}');
    expect(window.location.pathname).toBe('/studio/runs');
    release();
    confirm.mockRestore();
  });

  it('opens the traffic of every Rack in a sheet, which closes to the canvas', async () => {
    const user = userEvent.setup();
    at('/traffic');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    expect(within(sheet).getByRole('heading', { name: 'Traffic on every Rack' })).toBeTruthy();
    expect(within(sheet).getByRole('combobox', { name: 'Rack' })).toBeTruthy();
    expect(within(sheet).getByRole('searchbox', { name: 'Message ID' })).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(window.location.pathname).toBe('/studio/topology');
  });

  it('opens the protocol reference of a gear in a sheet that closes to the canvas', async () => {
    const user = userEvent.setup();
    at('/spec/codec');
    render(<App />);
    const sheet = await screen.findByRole('region', { name: 'Sheet' });
    expect(screen.queryByRole('complementary')).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(window.location.pathname).toBe('/studio/topology');
  });
});

describe('on a phone', () => {
  beforeEach(() => {
    server.state.active = true;
    server.state.scope = 'write';
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(max-width: 639px)', media: q, addEventListener: () => {}, removeEventListener: () => {} }));
  });

  it('puts the links of the header in a menu', async () => {
    window.history.pushState({}, '', '/studio/topology');
    render(<App />);
    const menu = await screen.findByText('Menu');
    const details = menu.closest('details')!;
    expect(within(details).getByRole('button', { name: 'Sign out' })).toBeTruthy();
    expect(within(details).getByRole('group', { name: 'Theme' })).toBeTruthy();
    expect(within(details).getByRole('link', { name: 'Docs' })).toBeTruthy();
  });
});

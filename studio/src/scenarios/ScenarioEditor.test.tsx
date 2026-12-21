import { EditorView } from '@codemirror/view';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';
import { ScenarioEditor } from './ScenarioEditor';
import { header } from './yamlDoc';

const DOC = `# The switch.
meta:
  name: "switch"
  version: "1.0.0"
gears:
  - name: one
    type: bento
wires: []
`;

type Call = { method: string; path: string; headers: Headers; body: string };

// A Mixer that checks as the real one does, in little: a gear named "bad" is an
// error on its line, and the word "ghost" a warning.
function judge(doc: string) {
  const lines = doc.split('\n');
  const issues: Array<{ severity: string; message: string; line: number }> = [];
  lines.forEach((l, i) => {
    if (l.includes('name: bad')) issues.push({ severity: 'error', message: 'invalid gear name: bad', line: i + 1 });
    if (l.includes('ghost')) issues.push({ severity: 'warning', message: 'gear "one" deploys to "ghost", which is not an active Rack', line: i + 1 });
  });
  const h = header(doc);
  return { valid: !issues.some((i) => i.severity === 'error'), name: h.name, tag: `v${h.version}`, issues };
}

function mixer() {
  const calls: Call[] = [];
  const state = { tags: ['v1.0.0'], validateStatus: 200, uploadStatus: 201, active: 'v1.0.0' };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const body = await request.text();
    calls.push({ method: request.method, path: url.pathname, headers: request.headers, body });
    if (url.pathname === '/api/v1/scenarios/validate') {
      return state.validateStatus === 200 ? Response.json(judge(body)) : new Response('not found', { status: state.validateStatus });
    }
    if (url.pathname === '/api/v1/scenarios' && request.method === 'GET') {
      return Response.json(state.tags.map((tag) => ({ name: 'switch', tag, hash: 'a'.repeat(64), urn: `switch:${tag}`, active: tag === state.active })));
    }
    if (url.pathname === '/api/v1/scenarios' && request.method === 'POST') {
      if (state.uploadStatus !== 201) return new Response('the store refused it', { status: state.uploadStatus });
      const tag = `v${header(body).version}`;
      state.tags.push(tag);
      return Response.json({ name: header(body).name, tag, urn: `${header(body).name}:${tag}`, hash: 'b'.repeat(64) }, { status: 201 });
    }
    if (url.pathname.endsWith('/activate')) {
      state.active = url.pathname.split('/')[5];
      return Response.json({ status: 'active' });
    }
    if (url.pathname === '/api/v1/scenarios/switch/v1.0.0') return new Response(DOC, { headers: { 'Content-Type': 'application/x-yaml' } });
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  // CodeMirror calls these when the editor takes the focus and measures; jsdom has neither.
  document.execCommand = () => false;
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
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
      <MemoryRouter initialEntries={['/scenarios/switch/yaml?v=v1.0.0']}>
        <Routes>
          <Route path="/scenarios/:name/yaml" element={<ScenarioEditor />} />
          <Route path="/scenarios/:name" element={<p>the scenario</p>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

// The editor lives in a shadow root; a change is made as typing makes it.
async function editor(): Promise<EditorView> {
  return waitFor(() => {
    const dom = document.querySelector('[aria-label="Editor of switch:v1.0.0"]')?.shadowRoot?.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error('no editor yet');
    return view;
  });
}

async function replace(from: string, to: string) {
  const view = await editor();
  const at = view.state.doc.toString().indexOf(from);
  expect(at).toBeGreaterThanOrEqual(0);
  act(() => view.dispatch({ changes: { from: at, to: at + from.length, insert: to } }));
}

const save = () => screen.getByRole('button', { name: 'Save as new version' }) as HTMLButtonElement;
const uploads = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/scenarios');
const checks = () => server.calls.filter((c) => c.path === '/api/v1/scenarios/validate');

describe('ScenarioEditor', () => {
  it('opens the document and has it checked, and saves nothing until it changes', async () => {
    open();
    const view = await editor();
    expect(view.state.doc.toString()).toBe(DOC);
    expect(await screen.findByText('The Mixer finds nothing wrong.')).toBeTruthy();
    expect(screen.getByText('switch:v1.0.1')).toBeTruthy();
    // What is checked is the document as it would be saved, with the new version.
    expect(checks()[checks().length - 1].body).toBe(DOC.replace('"1.0.0"', '"1.0.1"'));
    expect(checks()[0].headers.get('X-Fluxrig-Console')).toBe('1');
    expect(save().disabled).toBe(true);
  });

  it('shows what is wrong on its line while it is typed, and does not save it', async () => {
    const user = userEvent.setup();
    open();
    await replace('name: one', 'name: bad');
    const findings = await screen.findByRole('region', { name: 'Findings' });
    expect(within(findings).getByText('invalid gear name: bad')).toBeTruthy();
    expect(within(findings).getByRole('heading', { name: '1 error' })).toBeTruthy();
    expect(save().disabled).toBe(true);
    // The line is marked in the editor, and a click goes there.
    const view = await editor();
    await waitFor(() => expect(view.dom.querySelector('.cm-lint-marker-error')).toBeTruthy());
    await user.click(within(findings).getByRole('button', { name: 'line 6' }));
    await waitFor(() => expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(6));

    // Putting it right clears the finding.
    await replace('name: bad', 'name: good');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Findings' })).toBeNull());
    await waitFor(() => expect(save().disabled).toBe(false));
  });

  it('lets a document with warnings be saved, and offers to activate it', async () => {
    const user = userEvent.setup();
    open();
    await replace('type: bento', 'type: bento\n    deploy: ghost');
    const findings = await screen.findByRole('region', { name: 'Findings' });
    expect(within(findings).getByRole('heading', { name: 'No errors, 1 warning' })).toBeTruthy();
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());

    expect((await screen.findByRole('status', { name: 'Saved version' })).textContent).toContain('Saved as switch:v1.0.1.');
    expect(uploads()[0].body).toBe(DOC.replace('"1.0.0"', '"1.0.1"').replace('type: bento', 'type: bento\n    deploy: ghost'));
    expect(save().disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Activate it' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Activate switch:v1.0.1' })).getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(server.calls.some((c) => c.path === '/api/v1/scenarios/switch/v1.0.1/activate')).toBe(true));
    expect(await screen.findByText('Activated switch:v1.0.1.')).toBeTruthy();
  });

  it('takes a version written in the document, and says when the name changes', async () => {
    open();
    await replace('version: "1.0.0"', 'version: "2.0.0"');
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'New version' }) as HTMLInputElement).value).toBe('2.0.0'));
    await replace('name: "switch"', 'name: "other"');
    expect(await screen.findByText(/saving files it as another scenario/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText('other:v2.0.0')).toBeTruthy());
  });

  it('can still save when the Mixer cannot check, and shows why an upload was refused', async () => {
    const user = userEvent.setup();
    server.state.validateStatus = 404;
    server.state.uploadStatus = 400;
    open();
    await replace('name: one', 'name: two');
    expect(await screen.findByText(/cannot check while you type/)).toBeTruthy();
    await waitFor(() => expect(save().disabled).toBe(false));
    await user.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain('the store refused it');
  });

  it('asks before changes that are not saved are left', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    open();
    await replace('name: one', 'name: two');
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'switch' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('the scenario')).toBeNull();
    confirm.mockReturnValue(true);
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('link', { name: 'switch' }));
    expect(await screen.findByText('the scenario')).toBeTruthy();
  });
});

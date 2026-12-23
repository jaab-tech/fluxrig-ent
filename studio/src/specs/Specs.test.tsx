import { EditorView } from '@codemirror/view';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ThemeProvider } from '../theme/ThemeProvider';

// A plug-in that offers an action for an ISO 8583 spec only, as one that reads
// messages would.
vi.mock('../plugins', async () => {
  const { Link } = await import('react-router');
  return {
    PLUGINS: [
      {
        name: 'test',
        specActions: [
          (spec: { kind?: string; urn?: string }) =>
            spec.kind === 'iso8583' ? (
              <Link to={`/plugged?${new URLSearchParams({ spec: spec.urn ?? '' }).toString()}`}>{`Act on ${spec.urn ?? ''}`}</Link>
            ) : null,
        ],
      },
    ],
  };
});
import { compareTags, specHeader, specWithVersion } from './data';
import { SpecDetail } from './SpecDetail';
import { SpecEditor } from './SpecEditor';
import { SpecsPage } from './SpecList';

const doc = (version: string, extra = '') => `# The reference spec.
spec:
  id: "ref"
  name: "Reference (ASCII)"
  version: "${version}"
  protocol: iso8583
fields:
  2: {alias: pan}${extra}
`;

const BILLERS = `"B1": {name: "Water"}\n`;

type Call = { method: string; path: string; query: string; body: string };

// A Mixer that holds two versions of the spec "ref" and one of the lookup data
// "billers". The check refuses a field 99 on its line, and a version the store
// holds with other bytes.
function mixer() {
  const calls: Call[] = [];
  const store = new Map<string, string>([
    ['ref:v1.2.0', doc('1.2.0')],
    ['ref:v1.10.0', doc('1.10.0', '\n  4: {alias: amount}')],
    ['billers:v1', BILLERS],
  ]);
  const retired = new Map<string, { at: string; by: string; reason: string }>();
  const summary = (key: string) => {
    const [name, tag] = key.split(':');
    const spec = name === 'ref';
    return {
      name,
      tag,
      urn: key,
      hash: (spec ? 'a' : 'c').repeat(64),
      kind: spec ? 'iso8583' : 'data',
      latest: key === 'ref:v1.10.0' || key === 'billers:v1',
      title: spec ? 'Reference (ASCII)' : undefined,
      protocol: spec ? 'iso8583' : undefined,
      imported_at: '2026-12-18T10:00:00Z',
      doc: `/api/v1/specs/${name}/${tag}/doc`,
      retired: retired.get(key),
    };
  };
  const judge = (text: string, url: URL) => {
    const issues: Array<{ severity: string; message: string; line?: number }> = [];
    const h = specHeader(text);
    const name = url.searchParams.get('name') || h.id;
    const tag = url.searchParams.get('tag') || (h.version ? `v${h.version}` : '');
    text.split('\n').forEach((l, i) => {
      if (l.includes('99:')) issues.push({ severity: 'error', message: 'field 99 is not in ISO 8583', line: i + 1 });
    });
    const held = store.get(`${name}:${tag}`);
    if (held !== undefined && held !== text) issues.push({ severity: 'error', message: `${name}:${tag} already names other content: change the version`, line: 5 });
    return { valid: issues.length === 0, kind: h.data ? 'data' : 'iso8583', name, tag, issues };
  };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const body = await request.text();
    calls.push({ method: request.method, path: url.pathname, query: url.search, body });
    const parts = url.pathname.split('/').slice(4);
    if (url.pathname === '/api/v1/specs/validate') return Response.json(judge(body, url));
    if (url.pathname === '/api/v1/specs' && request.method === 'GET') return Response.json([...store.keys()].map(summary));
    if (url.pathname === '/api/v1/specs' && request.method === 'POST') {
      const v = judge(body, url);
      if (!v.valid) return new Response(v.issues[0].message, { status: 400 });
      const key = `${v.name}:${v.tag}`;
      store.set(key, body);
      return Response.json({ name: v.name, tag: v.tag, urn: key, hash: 'b'.repeat(64), kind: v.kind }, { status: 201 });
    }
    if (parts.length === 3 && parts[2] === 'retire') {
      const key = `${parts[0]}:${parts[1]}`;
      if (request.method === 'POST') retired.set(key, { at: '2026-12-20T10:00:00Z', by: 'operator', reason: (JSON.parse(body || '{}') as { reason?: string }).reason ?? '' });
      else retired.delete(key);
      return Response.json({ kind: 'spec', name: parts[0], tag: parts[1], urn: key, retired: retired.get(key) });
    }
    if (parts.length === 3 && parts[2] === 'doc') {
      if (parts[0] === 'billers') return new Response('data has no protocol reference', { status: 422 });
      if (url.searchParams.get('format') === 'markdown') return new Response(`# Reference\n\nVersion ${parts[1]}\n`, { headers: { 'Content-Type': 'text/markdown' } });
      return new Response('<html>reference</html>', { headers: { 'Content-Type': 'text/html' } });
    }
    if (parts.length === 2 && store.has(`${parts[0]}:${parts[1]}`)) return new Response(store.get(`${parts[0]}:${parts[1]}`), { headers: { 'Content-Type': 'application/x-yaml' } });
    return new Response('not found', { status: 404 });
  };
  return { calls, store, retired, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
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

function at(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/specs" element={<SpecsPage />} />
          <Route path="/specs/:name" element={<SpecDetail />} />
          <Route path="/specs/:name/yaml" element={<SpecEditor />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('the specs', () => {
  it('orders versions by their numbers', () => {
    expect(['v1.9.0', 'v1.10.0', 'v1.2.0'].sort(compareTags)).toEqual(['v1.2.0', 'v1.9.0', 'v1.10.0']);
  });

  it('reads and writes the header of a spec, and knows lookup data', () => {
    expect(specHeader(doc('1.2.0'))).toEqual({ id: 'ref', version: '1.2.0', data: false });
    expect(specHeader(BILLERS)).toEqual({ id: '', version: '', data: true });
    expect(specWithVersion(doc('1.2.0'), 'v1.2.1')).toBe(doc('1.2.1'));
  });

  it('lists each spec once, with its highest version', async () => {
    at('/specs');
    const table = await screen.findByRole('table', { name: 'Specs in the store' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('button').textContent)).toEqual(['billers', 'ref']);
    expect(rows[1].textContent).toContain('v1.10.0');
    expect(rows[1].textContent).toContain('Reference (ASCII)');
    expect(within(rows[1]).getByText('ISO 8583')).toBeTruthy();
    // A row shows its versions beside the table, and leads to the spec.
    await userEvent.setup().click(within(rows[1]).getByRole('button', { name: 'Show ref' }));
    const details = screen.getByRole('complementary', { name: 'Details' });
    expect(within(details).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/specs/ref');
    expect(within(within(details).getByRole('table', { name: 'Versions' })).getAllByRole('row')).toHaveLength(2);
  });

  it('filters the specs by text and by kind', async () => {
    const user = userEvent.setup();
    at('/specs');
    await screen.findByRole('table', { name: 'Specs in the store' });
    await user.type(screen.getByLabelText('Filter the specs'), 'ascii');
    const names = () => within(screen.getByRole('table', { name: 'Specs in the store' })).getAllByRole('row').slice(1).map((r) => within(r).getByRole('button').textContent);
    expect(names()).toEqual(['ref']);
    expect(screen.getByText('1 of 2 specs')).toBeTruthy();
    await user.clear(screen.getByLabelText('Filter the specs'));
    await user.selectOptions(screen.getByLabelText('Kind'), 'iso20022');
    expect(screen.queryByRole('table', { name: 'Specs in the store' })).toBeNull();
    expect(screen.getByText('No spec matches.')).toBeTruthy();
  });

  it('shows the highest version, and what changed from another', async () => {
    const user = userEvent.setup();
    at('/specs/ref');
    const versions = await screen.findByRole('table', { name: 'Versions of the spec' });
    expect(within(versions).getAllByRole('button').map((b) => b.textContent)).toEqual(['v1.10.0', 'v1.2.0']);
    expect(await screen.findByLabelText('Document of ref:v1.10.0')).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox'), 'v1.2.0');
    expect(await screen.findByText('v1.2.0 on the left, v1.10.0 on the right.')).toBeTruthy();
    expect(screen.getByLabelText('Differences between ref:v1.2.0 and ref:v1.10.0')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit spec' }).getAttribute('href')).toBe('/specs/ref/yaml?v=v1.10.0');
  });

  it('shows the complete reference, private elements marked, in a frame that runs its own scripts', async () => {
    const user = userEvent.setup();
    at('/specs/ref?v=v1.2.0');
    await user.click(await screen.findByRole('tab', { name: 'Reference' }));
    const frame = await screen.findByTitle('Reference of ref:v1.2.0');
    expect(frame.getAttribute('src')).toBe('/api/v1/specs/ref/v1.2.0/doc?scope=complete');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('compares the protocol reference of two versions, as Markdown', async () => {
    const user = userEvent.setup();
    at('/specs/ref?view=reference');
    await screen.findByTitle('Reference of ref:v1.10.0');
    await user.selectOptions(screen.getByRole('combobox'), 'v1.2.0');
    expect(await screen.findByText('The reference of v1.2.0 on the left, of v1.10.0 on the right, as Markdown.')).toBeTruthy();
    // The reference is prose: its long lines wrap instead of scrolling.
    expect(screen.getByLabelText('Differences in the reference between ref:v1.2.0 and ref:v1.10.0').dataset.wrap).toBe('true');
    expect(screen.queryByTitle('Reference of ref:v1.10.0')).toBeNull();
    const asked = server.calls.filter((c) => c.path.endsWith('/doc') && c.query === '?format=markdown&scope=complete').map((c) => c.path);
    expect(asked.sort()).toEqual(['/api/v1/specs/ref/v1.10.0/doc', '/api/v1/specs/ref/v1.2.0/doc']);
  });

  it('shows the actions a plug-in adds for the version shown, where the plug-in offers one', async () => {
    at('/specs/ref?v=v1.2.0');
    const link = await screen.findByRole('link', { name: 'Act on ref:v1.2.0' });
    expect(link.getAttribute('href')).toBe('/plugged?spec=ref%3Av1.2.0');
  });

  it('shows no action where the plug-in offers none', async () => {
    at('/specs/billers');
    await screen.findByRole('table', { name: 'Versions of the spec' });
    expect(screen.queryByRole('link', { name: /^Act on/ })).toBeNull();
  });

  it('says why lookup data has no reference', async () => {
    at('/specs/billers?view=reference');
    expect((await screen.findByRole('alert')).textContent).toContain('This version has no reference');
  });
});

async function editor(label: string): Promise<EditorView> {
  return waitFor(() => {
    const dom = document.querySelector(`[aria-label="${label}"]`)?.shadowRoot?.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (!view) throw new Error('no editor yet');
    return view;
  });
}

async function replace(label: string, from: string, to: string) {
  const view = await editor(label);
  const pos = view.state.doc.toString().indexOf(from);
  expect(pos).toBeGreaterThanOrEqual(0);
  act(() => view.dispatch({ changes: { from: pos, to: pos + from.length, insert: to } }));
}

const save = () => screen.getByRole('button', { name: 'Save as new version' }) as HTMLButtonElement;
const checks = () => server.calls.filter((c) => c.path === '/api/v1/specs/validate');

describe('the spec editor', () => {
  it('proposes the next free version, checks while it is typed, and saves', async () => {
    const user = userEvent.setup();
    at('/specs/ref/yaml?v=v1.10.0');
    const label = 'Editor of ref:v1.10.0';
    expect((await editor(label)).state.doc.toString()).toBe(doc('1.10.0', '\n  4: {alias: amount}'));
    expect(await screen.findByText('ref:v1.10.1')).toBeTruthy();
    expect(save().disabled).toBe(true);

    await replace(label, '4: {alias: amount}', '99: {alias: nope}');
    const findings = await screen.findByRole('region', { name: 'Findings' });
    expect(within(findings).getByText('field 99 is not in ISO 8583')).toBeTruthy();
    expect(save().disabled).toBe(true);

    await replace(label, '99: {alias: nope}', '49: {alias: currency}');
    await waitFor(() => expect(save().disabled).toBe(false));
    // What is checked and saved carries the new version.
    expect(checks()[checks().length - 1].body).toContain('version: "1.10.1"');
    await user.click(save());
    expect((await screen.findByRole('status', { name: 'Saved version' })).textContent).toContain('Saved as ref:v1.10.1.');
    expect(server.store.get('ref:v1.10.1')).toContain('49: {alias: currency}');
  });

  it('files lookup data under the name of the page and the version typed', async () => {
    const user = userEvent.setup();
    at('/specs/billers/yaml');
    const label = 'Editor of billers:v1';
    await editor(label);
    expect(await screen.findByText(/This is lookup data/)).toBeTruthy();
    await replace(label, 'Water', 'Power');
    await user.type(screen.getByRole('textbox', { name: 'New version' }), 'v2');
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(checks()[checks().length - 1].query).toBe('?name=billers&tag=v2');
    await user.click(save());
    expect(await screen.findByText('Saved as billers:v2.')).toBeTruthy();
    expect(server.store.get('billers:v2')).toBe(`"B1": {name: "Power"}\n`);
  });
});

describe('retiring a spec version', () => {
  it('retires a version, says a scenario that names it still runs, and restores it', async () => {
    const user = userEvent.setup();
    at('/specs/ref?v=v1.2.0');
    await user.click(await screen.findByRole('button', { name: 'Retire' }));
    const dialog = screen.getByRole('dialog', { name: 'Retire ref:v1.2.0' });
    expect(dialog.textContent).toContain('a scenario that names it still runs');
    await user.click(within(dialog).getByRole('button', { name: 'Retire' }));
    expect(await screen.findByText('Retired ref:v1.2.0.')).toBeTruthy();
    expect(server.calls.find((c) => c.method === 'POST' && c.path === '/api/v1/specs/ref/v1.2.0/retire')?.body).toBe('{"reason":""}');
    expect((await screen.findByRole('note')).textContent).toContain('Use another version in new work');
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('Restored ref:v1.2.0.')).toBeTruthy();
    expect(server.calls.some((c) => c.method === 'DELETE' && c.path === '/api/v1/specs/ref/v1.2.0/retire')).toBe(true);
  });

  it('lists a spec whose every version is retired only on request', async () => {
    server.retired.set('billers:v1', { at: '2026-12-20T10:00:00Z', by: 'operator', reason: 'replaced' });
    const user = userEvent.setup();
    at('/specs');
    await screen.findByText('1 of 2 specs');
    await user.click(screen.getByLabelText('Show retired (1)'));
    expect(await screen.findByText('2 specs')).toBeTruthy();
  });
});

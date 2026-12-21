import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUDIT_LIMIT, AuditPage, OldAuditAddress } from './Audit';

type Call = { method: string; url: URL; headers: Headers };

const WEST = '019de49b-0000-7000-8000-00000000000f';

const entry = (seq: number, record: object) => ({ seq, subject: 'flux.record.mixer', time: `2026-12-09T10:00:0${seq}Z`, record });

// Oldest first, as the Mixer answers.
const ENTRIES = [
  entry(1, { type: 'management', action: 'rack.enroll', actor: 'rack:rack-east', object: 'rack-east', outcome: 'ok' }),
  entry(2, { type: 'management', action: 'rack.approve', actor: 'api', object: WEST, outcome: 'ok', attrs: { rack_id: WEST } }),
  entry(3, { type: 'management', action: 'scenario.activate', actor: 'api', object: 'switch:v1.0.0', outcome: 'ok', attrs: { urn: 'switch:v1.0.0', hash: 'abc123' } }),
  entry(4, { type: 'management', action: 'scenario.activate', actor: 'api', object: 'switch:v9', outcome: 'refused', reason: 'no such version' }),
];

function mixer() {
  const calls: Call[] = [];
  const state = { status: 200, truncated: false, verify: 200, exportStatus: 200 };
  const respond = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    calls.push({ method: request.method, url, headers: request.headers });
    if (url.pathname === '/api/v1/racks') return Response.json([{ name: 'rack-east', machine_id: 'e' }, { name: 'rack-west', machine_id: WEST }]);
    if (url.pathname === '/api/v1/records') {
      if (state.status !== 200) return new Response(state.status === 409 ? 'seal 3 does not verify' : 'the audit trail is off', { status: state.status });
      return Response.json({ entries: ENTRIES, seals: 2, truncated: state.truncated, missing_ranges: 0, missing_sequences: 0 });
    }
    if (url.pathname === '/api/v1/records/verify') {
      return state.verify === 200
        ? Response.json({ seals: 2, entries: 4, signers: ['b75d'], first_seq: 1, last_seq: 4, missing_ranges: 0, missing_sequences: 0 })
        : new Response('seal 2: signature does not verify', { status: 409 });
    }
    if (url.pathname === '/api/v1/records/export') {
      return state.exportStatus === 200 ? new Response('{"seq":1}\n') : new Response('the store does not answer', { status: state.exportStatus });
    }
    return new Response('not found', { status: 404 });
  };
  return { calls, state, respond };
}

let server: ReturnType<typeof mixer>;

beforeEach(() => {
  server = mixer();
  vi.stubGlobal('fetch', (request: Request) => server.respond(request));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Where() {
  const { pathname, search } = useLocation();
  return <output aria-label="Address">{pathname + search}</output>;
}

// The page of the audit section, and the address of a record in an earlier
// Studio.
const open = (path = '/audit') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/audit/:seq" element={<OldAuditAddress />} />
      </Routes>
      <Where />
    </MemoryRouter>,
  );

const reads = () => server.calls.filter((c) => c.url.pathname === '/api/v1/records');
const table = () => screen.getByRole('table', { name: 'Audit records' });
const body = () => within(table()).getAllByRole('row').filter((r) => r.querySelector('td'));
const actions = () => body().map((r) => r.querySelectorAll('td')[1]?.textContent?.trim());

describe('Audit', () => {
  it('asks for the changes of the last day, the latest at the limit, and lists them newest first', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    const q = reads()[0].url.searchParams;
    expect(q.get('from')).toBe('2026-12-08T12:00:00.000Z');
    expect(q.getAll('attr')).toEqual(['type=management']);
    expect(q.get('limit')).toBe(String(AUDIT_LIMIT));
    expect(q.get('latest')).toBe('true');
    expect(actions()).toEqual(['scenario.activate', 'scenario.activate', 'rack.approve', 'rack.enroll']);
    // A Rack named by its machine ID is shown by its name.
    expect(within(body()[2]).getByText(/rack-west/)).toBeTruthy();
    expect(within(body()[0]).getByText('refused')).toBeTruthy();
    expect(within(body()[0]).getByText('no such version')).toBeTruthy();
    expect(screen.getByText('4 records')).toBeTruthy();
  });

  it('reads the trail again only when asked, since each read is recorded', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    expect(reads()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByRole('table', { name: 'Audit records' });
    expect(reads()).toHaveLength(2);
    // Filtering what is already here does not read again.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Action' }), 'rack.approve');
    expect(reads()).toHaveLength(2);
  });

  it('asks the Mixer again for another range or kind', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Time range' }), 'all');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Kind of record' }), '');
    await waitFor(() => {
      const q = reads()[reads().length - 1].url.searchParams;
      expect(q.get('from')).toBeNull();
      expect(q.getAll('attr')).toEqual([]);
    });
  });

  it('filters by Rack, by action and by text, and takes the Rack from the address', async () => {
    const user = userEvent.setup();
    open('/audit?rack=rack-west');
    await screen.findByRole('table', { name: 'Audit records' });
    await waitFor(() => expect(actions()).toEqual(['rack.approve']));
    expect(screen.getByText('1 of 4 records')).toBeTruthy();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rack' }), 'rack-east');
    expect(actions()).toEqual(['rack.enroll']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rack' }), '');
    await user.type(screen.getByRole('searchbox', { name: 'Search the records' }), 'ABC123');
    expect(actions()).toEqual(['scenario.activate']);
    await user.clear(screen.getByRole('searchbox', { name: 'Search the records' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search the records' }), 'nothing like it');
    expect(screen.getByText('No record matches.')).toBeTruthy();
  });

  it('shows a record beside the table with all it holds, and keeps the filters without reading again', async () => {
    const user = userEvent.setup();
    open('/audit?range=week');
    await screen.findByRole('table', { name: 'Audit records' });
    const show = screen.getByRole('button', { name: 'Show record 3' });
    await user.click(show);
    expect(screen.getByLabelText('Address').textContent).toBe('/audit?range=week&seq=3');
    const record = within(screen.getByRole('complementary', { name: 'Details' })).getByRole('article', { name: 'Record 3' });
    expect(within(record).getByText('3 on flux.record.mixer')).toBeTruthy();
    expect(within(record).getByText(/"hash": "abc123"/)).toBeTruthy();
    expect(show.getAttribute('aria-pressed')).toBe('true');
    expect(reads()).toHaveLength(1);
  });

  it('sorts by a column and groups the records', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    await user.click(within(table()).getByRole('button', { name: /^Action/ }));
    expect(actions()).toEqual(['rack.approve', 'rack.enroll', 'scenario.activate', 'scenario.activate']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Group by' }), 'outcome');
    expect(within(table()).getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['ok (3)', 'refused (1)']);
  });

  it('takes the address of a record in an earlier Studio to its row', async () => {
    open('/audit/3?range=week');
    await screen.findByRole('table', { name: 'Audit records' });
    expect(screen.getByLabelText('Address').textContent).toBe('/audit?range=week&seq=3');
    expect(screen.getByRole('article', { name: 'Record 3' })).toBeTruthy();
  });

  it('verifies the chain when asked, and says when it does not verify', async () => {
    const user = userEvent.setup();
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    expect(server.calls.some((c) => c.url.pathname === '/api/v1/records/verify')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Verify the chain' }));
    const ok = await screen.findByRole('status', { name: 'Verification' });
    expect(ok.textContent).toContain('2 seals, 4 records, sequences 1 to 4');
    const call = server.calls.find((c) => c.url.pathname === '/api/v1/records/verify');
    expect(call?.headers.get('X-Fluxrig-Console')).toBe('1');
    server.state.verify = 409;
    await user.click(screen.getByRole('button', { name: 'Verify the chain' }));
    expect((await screen.findByRole('alert')).textContent).toContain('signature does not verify');
  });

  it('exports the range and the kind as a file, and says why when it cannot', async () => {
    const user = userEvent.setup();
    const make = vi.fn(() => 'blob:x');
    const revoke = vi.fn();
    URL.createObjectURL = make;
    URL.revokeObjectURL = revoke;
    let saved = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved = this.download;
    });
    open();
    await screen.findByRole('table', { name: 'Audit records' });
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(saved).toMatch(/^audit-.*\.ndjson$/));
    expect(revoke).toHaveBeenCalledWith('blob:x');
    const q = server.calls.find((c) => c.url.pathname === '/api/v1/records/export')!.url.searchParams;
    expect(q.getAll('attr')).toEqual(['type=management']);
    expect(q.get('from')).toBeTruthy();

    server.state.exportStatus = 503;
    saved = '';
    await user.click(screen.getByRole('button', { name: 'Export' }));
    expect((await screen.findByRole('alert')).textContent).toContain('the store does not answer');
    expect(saved).toBe('');
  });

  it('says when only part of the range is shown', async () => {
    server.state.truncated = true;
    open();
    expect(await screen.findByText(/Only the latest 500 records/)).toBeTruthy();
  });

  it('says that the trail is off, which is not the same as empty', async () => {
    server.state.status = 501;
    open();
    expect(await screen.findByText(/The audit trail is off/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Audit records' })).toBeNull();
  });

  it('shows no record from a chain that does not verify', async () => {
    server.state.status = 409;
    open();
    expect((await screen.findByRole('alert')).textContent).toContain('seal 3 does not verify');
    expect(screen.queryByRole('table', { name: 'Audit records' })).toBeNull();
  });
});

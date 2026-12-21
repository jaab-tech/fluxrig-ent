import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrafficRecord } from './data';
import { handedOff, handOff, messagePath } from './handoff';
import { MessagePage } from './MessagePage';
import { isMessageID } from './MessageView';
import { resetSpecCache } from './spec';
import { ThemeProvider } from '../theme/ThemeProvider';

const request: TrafficRecord = {
  time: '2026-12-18T11:28:40.123456Z',
  rack: 'rack-switch',
  gear: 'encode-request',
  port: 'out',
  direction: 'out',
  msg_id: '00000000-0000-4000-8000-000000000001',
  mti: '0200',
  mti_name: 'Settlement instruction',
  flow: 'request',
  named: true,
  fields: [{ id: 4, value: '000030937596', name: 'Amount, transaction' }],
};

const reply: TrafficRecord = {
  time: '2026-12-18T11:28:40.160Z',
  rack: 'rack-switch',
  gear: 'decode-reply',
  port: 'in',
  direction: 'in',
  msg_id: '00000000-0000-4000-8000-000000000002',
  mti: '0210',
  mti_name: 'Settlement decision',
  flow: 'response',
  request_id: '00000000-0000-4000-8000-000000000001',
  round_trip_us: 36800,
  named: true,
  fields: [{ id: 39, value: '61', name: 'Response code', value_name: 'Exceeds withdrawal amount limit' }],
};

function pageAt(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/id/:id" element={<MessagePage />} />
          <Route path="/traffic/:rack/message" element={<MessagePage />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

// storeHolds answers the read of a message with records, and keeps what was
// asked.
function storeHolds(records: TrafficRecord[], asked: string[] = []) {
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = new URL(String(input), window.location.origin);
    // The store holds no spec: the page then shows the fields by their numbers.
    if (url.pathname.startsWith('/studio/api/traffic/spec/')) return Promise.resolve(new Response('not found', { status: 404 }));
    asked.push(url.pathname + url.search);
    return Promise.resolve(Response.json({ records }));
  });
}

beforeEach(() => {
  localStorage.clear();
  resetSpecCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('the page of one message', () => {
  it('is addressed by the fluxID of the message alone', () => {
    expect(messagePath(request)).toBe('/id/00000000-0000-4000-8000-000000000001');
  });

  it('shows at once the message the traffic view handed over, with its pair', async () => {
    storeHolds([]);
    handOff([request, reply]);
    pageAt(messagePath(request));
    const msg = screen.getByRole('article', { name: 'Message' });
    expect(within(msg).getByRole('heading', { name: '0200 Settlement instruction' })).toBeTruthy();
    expect(within(msg).queryByRole('link', { name: 'Open in a new tab' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Traffic on rack-switch' }).getAttribute('href')).toBe('/traffic/rack-switch?port=encode-request.out');
    await userEvent.click(within(msg).getByRole('button', { name: /0210 Settlement decision after 36.8 ms/ }));
    expect(within(screen.getByRole('article', { name: 'Message' })).getByText('Exceeds withdrawal amount limit')).toBeTruthy();
  });

  it('reads the message by its id from the Mixer store, with every port that saw it', async () => {
    const asked: string[] = [];
    const seenLater = { ...request, rack: 'rack-issuer', gear: 'decode-request', port: 'in', direction: 'in' as const, time: '2026-12-18T11:28:40.125Z' };
    storeHolds([request, seenLater, reply], asked);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const seen = await screen.findByRole('navigation', { name: 'Seen at' });
    expect(asked).toEqual(['/studio/api/traffic/message?id=00000000-0000-4000-8000-000000000001']);
    expect(within(screen.getByRole('article', { name: 'Message' })).getByText(/emitted on/)).toBeTruthy();
    await userEvent.click(within(seen).getByRole('button', { name: 'rack-issuer decode-request.in in' }));
    expect(within(screen.getByRole('article', { name: 'Message' })).getByText(/received on/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Traffic on rack-issuer' })).toBeTruthy();
  });

  it('opens on the sighting it was handed, even when the store has an earlier one', async () => {
    const seenLater = { ...request, rack: 'rack-issuer', gear: 'decode-request', port: 'in', direction: 'in' as const, time: '2026-12-18T11:28:40.125Z' };
    storeHolds([request, seenLater]);
    handOff([seenLater]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    await screen.findByRole('navigation', { name: 'Seen at' });
    expect(within(screen.getByRole('article', { name: 'Message' })).getByText(/received on/)).toBeTruthy();
  });

  it('goes back to the topology from the logo in the header', () => {
    storeHolds([]);
    pageAt('/id/00000000-0000-4000-8000-000000000009');
    expect(screen.getByRole('link', { name: 'fluxrig Studio' }).getAttribute('href')).toBe('/topology');
  });

  it('keeps reading the address an earlier build gave', async () => {
    const asked: string[] = [];
    storeHolds([request], asked);
    pageAt('/traffic/rack-switch/message?port=encode-request.out&id=00000000-0000-4000-8000-000000000001&at=2026-12-18T11%3A28%3A40.123456Z');
    await screen.findByRole('article', { name: 'Message' });
    expect(asked).toEqual(['/studio/api/traffic/message?id=00000000-0000-4000-8000-000000000001']);
  });

  it('says why when the store does not have the message', async () => {
    storeHolds([]);
    pageAt('/id/00000000-0000-4000-8000-000000000009');
    expect((await screen.findByRole('alert')).textContent).toMatch(/The Mixer stores no message 00000000-0000-4000-8000-000000000009/);
  });

  it('names the Rack, the scenario and the spec it came from, so a print stands on its own', async () => {
    storeHolds([{ ...request, scenario_urn: 'showcase:v2.3.1', spec_id: 'reference', spec_version: '3.1.1', spec_hash: 'ab12cd34' }]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    expect(within(msg).getByText('rack-switch')).toBeTruthy();
    expect(within(msg).getByRole('link', { name: 'showcase:v2.3.1' }).getAttribute('href')).toBe('/scenarios/showcase?v=v2.3.1');
    expect(within(msg).getByRole('link', { name: 'reference 3.1.1' })).toBeTruthy();
    expect(within(msg).getByText('ab12cd34')).toBeTruthy();
  });

  it('cuts a positional field where its parts sit, and gives each part its positions', async () => {
    const value = 'S00030000000000030280000458256d16cabcc1c0dca9';
    const parts = [
      { key: '1', name: 'Fee band', digits: '1' },
      { key: '2', name: 'Fee rate', digits: '2–6' },
      { key: '3', name: 'Value', digits: '7–22' },
      { key: '4', name: 'Price', digits: '23–29' },
      { key: '5', name: 'Transaction reference', digits: '30–45' },
    ];
    const spec = { id: 'showcase', version: '2.0.0', hash: 'h48', messages: {}, fields: { '48': { de: 48, name: 'Transaction facts', parts_layout: 'positional', parts } } };
    const rec: TrafficRecord = {
      ...request,
      spec_hash: 'h48',
      fields: [
        { id: 48, value, name: 'Transaction facts' },
        ...parts.map((p) => {
          const [from, to] = p.digits.split('–').map(Number);
          return { id: 48, sub: p.key, name: p.name, value: value.slice(from - 1, to ?? from) };
        }),
      ],
    };
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = new URL(String(input), window.location.origin);
      if (url.pathname === '/studio/api/traffic/spec/h48') return Promise.resolve(Response.json(spec));
      return Promise.resolve(Response.json({ records: [rec] }));
    });
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const cut = await screen.findByLabelText('DE 48 by its parts');
    expect(Array.from(cut.children).map((c) => c.textContent)).toEqual(['.1S', '.200030', '.30000000000302800', '.40045825', '.56d16cabcc1c0dca9']);
    expect(cut.children[1].getAttribute('title')).toBe('.2 Fee rate, positions 2–6');
    const msg = screen.getByRole('article', { name: 'Message' });
    expect(within(msg).getByText('position 1')).toBeTruthy();
    expect(within(msg).getByText('positions 30–45')).toBeTruthy();
    expect(within(msg).getByText('5 positional parts')).toBeTruthy();
  });

  it('says when the record does not name its scenario', async () => {
    storeHolds([request]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    expect(within(msg).getByText(/The record does not name it/)).toBeTruthy();
  });

  it('shows the whole fluxMSG: its path, its envelope and its CBOR bytes', async () => {
    storeHolds([
      {
        ...request,
        path: [
          { gear_id: 'g-1', port_id: 'p-1', gear: 'public-source', port: 'out', at: '2026-12-18T11:28:40.100Z' },
          { gear_id: '0000-aaaa-bbbb-cccc-1234abcd', port_id: '0000-dddd-5678efgh', at: '2026-12-18T11:28:40.112Z' },
        ],
        envelope: '{"id": h\'01\', "meta": {"conn.id": "c-7"}, "data": {"pan": "4111"}, "path": [{"g": h\'02\'}], "ts": 1}',
        envelope_hex: 'a2626964',
      },
    ]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    const path = within(msg).getByRole('table', { name: 'Path' });
    expect(within(path).getAllByRole('row')).toHaveLength(3);
    expect(within(path).getByText('public-source')).toBeTruthy();
    expect(within(path).getByText('…1234abcd')).toBeTruthy();
    expect(within(path).getByText('+12 ms')).toBeTruthy();
    expect(within(msg).getByText('public-source.out')).toBeTruthy();
    const envelope = within(msg).getByLabelText('Envelope').textContent ?? '';
    expect(envelope).toContain('\n  "meta": {\n    "conn.id": "c-7"\n  },');
    expect(envelope).toContain('"data": {\n    "pan": "4111"\n  }');
    // The envelope points to the fields, decoded by the spec.
    const toFields = within(msg).getByRole('link', { name: 'Fields' });
    expect(toFields.getAttribute('href')).toBe('#fields');
    expect(msg.querySelector('#fields')?.querySelector('h3')?.textContent).toBe('Fields');
    const cbor = within(msg).getByRole('heading', { name: 'CBOR bytes' }).closest('summary');
    expect(cbor?.textContent).toBe('CBOR bytes4 bytes');
    // The fluxMSG folds, and starts open.
    const flux = within(msg).getByRole('heading', { name: 'fluxMSG' }).closest('details');
    expect(flux?.open).toBe(true);
    expect(flux?.querySelector('summary')?.textContent).toBe('fluxMSG2 hops, 4 bytes');
    await userEvent.click(within(msg).getByRole('heading', { name: 'fluxMSG' }));
    expect(flux?.open).toBe(false);
  });

  it('shows each section pretty or plain, and copies what it shows', async () => {
    const copied: string[] = [];
    vi.stubGlobal('isSecureContext', true);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void copied.push(t) } });
    storeHolds([{ ...request, envelope: '{"id": h\'01\', "meta": {"a": "b"}}', metadata: { 'peer.ip': 'rack-issuer:18583' } }]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    const pretty = '{\n  "id": h\'01\',\n  "meta": {\n    "a": "b"\n  }\n}';
    expect(within(msg).getByLabelText('Envelope').textContent).toBe(pretty);
    await userEvent.click(within(msg).getByRole('button', { name: 'Copy the envelope' }));
    await waitFor(() => expect(copied).toEqual([pretty]));
    await userEvent.click(within(msg).getByRole('checkbox', { name: 'Pretty print the envelope' }));
    expect(within(msg).getByLabelText('Envelope, plain').textContent).toBe('{"id": h\'01\', "meta": {"a": "b"}}');
    await userEvent.click(within(msg).getByRole('button', { name: 'Copy the envelope' }));
    await waitFor(() => expect(copied[1]).toBe('{"id": h\'01\', "meta": {"a": "b"}}'));
    // A table copies as JSON, and its plain view is that JSON on one line.
    await userEvent.click(within(msg).getByRole('checkbox', { name: 'Pretty print the metadata' }));
    expect(within(msg).getByLabelText('Metadata, plain').textContent).toBe('{"peer.ip":"rack-issuer:18583"}');
    await userEvent.click(within(msg).getByRole('button', { name: 'Copy the record' }));
    await waitFor(() => expect(JSON.parse(copied[2]).msg_id).toBe(request.msg_id));
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('prints in the light theme with every section open, then goes back', async () => {
    localStorage.setItem('fluxrig-studio-theme', 'dark');
    storeHolds([{ ...request, raw_hex: '30323030', envelope: '{"id": h\'01\'}', envelope_hex: 'a2626964' }]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    // The fluxMSG starts open; the sections inside it start closed.
    const sections = Array.from(msg.querySelectorAll('details')).filter((d) => !d.open);
    expect(sections.length).toBeGreaterThan(0);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(sections.every((d) => d.open)).toBe(true);
    act(() => {
      window.dispatchEvent(new Event('afterprint'));
    });
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(sections.every((d) => !d.open)).toBe(true);
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
    localStorage.removeItem('fluxrig-studio-theme');
  });

  it('copies with a selected text area where the clipboard is not offered', async () => {
    vi.stubGlobal('isSecureContext', false);
    let taken = '';
    const exec = vi.fn(() => {
      taken = (document.activeElement as HTMLTextAreaElement | null)?.value ?? '';
      return true;
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    storeHolds([{ ...request, envelope: '{"id": h\'01\'}' }]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    await userEvent.click(within(msg).getByRole('button', { name: 'Copy the envelope' }));
    await waitFor(() => expect(exec).toHaveBeenCalledWith('copy'));
    expect(taken).toBe('{\n  "id": h\'01\'\n}');
    expect(await within(msg).findByText('Copied')).toBeTruthy();
    Reflect.deleteProperty(document, 'execCommand');
  });

  it('says when the envelope leaves the data out', async () => {
    storeHolds([{ ...request, envelope: '{"id": h\'01\'}', envelope_masked: true }]);
    pageAt('/id/00000000-0000-4000-8000-000000000001');
    const msg = await screen.findByRole('article', { name: 'Message' });
    expect(within(msg).getByText(/The data and the raw payload are left out/)).toBeTruthy();
    expect(within(msg).queryByText(/CBOR bytes/)).toBeNull();
  });

  it('keeps only the latest messages handed over', () => {
    for (let i = 0; i < 25; i++) handOff([{ ...request, msg_id: `m-${i}` }]);
    expect(handedOff('m-24')).toBeDefined();
    expect(handedOff('m-4')).toBeUndefined();
    expect(handedOff('m-5')).toBeDefined();
  });
});

describe('an address that names no message', () => {
  it('says what a message ID is, and does not ask the store', async () => {
    const asked: string[] = [];
    storeHolds([], asked);
    pageAt('/id/rack-switch');
    expect((await screen.findByRole('alert')).textContent).toBe('rack-switch is not a message ID. A message ID is the fluxID that the traffic view shows.');
    expect(asked).toEqual([]);
  });

  it('reads the forms of a fluxID that the Mixer reads', () => {
    expect(isMessageID('00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isMessageID('{00000000-0000-4000-8000-000000000001}')).toBe(true);
    expect(isMessageID('urn:uuid:00000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isMessageID('00000000000040008000000000000001')).toBe(true);
    expect(isMessageID('rack-switch')).toBe(false);
  });
});
